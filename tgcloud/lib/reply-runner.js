import { api } from 'sdk';
import { APP } from './config.js';
import {
  batchText,
  checkReplyBudget,
  getChatById,
  getHistory,
  getUnansweredBatch,
  recordAiRun,
  touchChatAiLock,
  updateChat,
  updateIncomingClassification,
  updateMessageText,
} from './dialogs.js';
import { generateReply } from './ai.js';
import { transcribeVoice } from './voice.js';
import { readDocument } from './documents.js';
import { describeImage } from './vision.js';
import { getAssistantToolset, getMemoryContext } from './assistant-tools.js';
import { sendBusinessText } from './messaging.js';
import {
  maybeLimitNotice,
  maybeNotifyError,
  notifyEscalation,
} from './notify.js';
import { checkUserBudget, limitReasonText } from './users.js';
import { formatWebContext, searchWeb, webSearchReady } from './websearch.js';
import { clip, MEDIA_LABELS, nowSec } from './util.js';

const DAY = 24 * 60 * 60;

function isMediaOnly(message) {
  const text = String(message?.text || '').trim();
  return Boolean(message?.mediaType) && /^\[.+\]$/.test(text);
}

function isNoReplyMessage(message) {
  const raw = String(message?.text || '').trim().replace(/^\[voice\]\s*/i, '');
  if (!raw || raw.length > 80) return false;
  if (/[?]/.test(raw)) return false;
  if (/(но|вопрос|подскаж|уточн|помог|сколько|как|что|где|когда|почему|зачем|можно|нужно|дай|сделай|расскаж|привет)/i.test(raw)) {
    return false;
  }
  if (!/[\p{L}\p{N}]/u.test(raw)) return true; // only emoji / symbols

  const text = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return true;

  return [
    /^(ок|окей|хорошо|понял|поняла|принял|принято|спасибо|благодарю|спс|до связи|пока|ясно|ладно|супер|отлично|класс|ага|угу|да|нет)( большое)?$/,
    /^(спасибо|благодарю|спс)( большое)?( всё| все)?( понял| поняла| ясно| хорошо)?$/,
    /^(всё|все) (понял|поняла|ясно)$/,
    /^(понял|поняла|принял|принято)( спасибо)?$/,
    /^(ok|okay|thanks|thank you|got it|bye|goodbye|see you|sure|great|cool)( so much)?$/,
  ].some((re) => re.test(text));
}

function lastOf(list) {
  return list[list.length - 1];
}

const WEB_QUERY_STOP = new Set([
  'а', 'бы', 'было', 'быть', 'будет', 'буду', 'будешь', 'вас', 'варианты',
  'вот', 'все', 'всё', 'вы', 'давай', 'давайте', 'дай', 'другие', 'другой',
  'его', 'её', 'ее', 'если', 'есть', 'ещё', 'еще', 'же', 'здесь', 'и', 'из',
  'иди', 'использовать', 'которые', 'которая', 'которое', 'который', 'ли',
  'меня', 'мне', 'можно', 'можешь', 'мы', 'надо', 'найди', 'нас', 'ну',
  'нужно', 'он', 'она', 'они', 'пенять', 'пж', 'плиз', 'поищи', 'покажи',
  'пожалуйста', 'пользоваться', 'посоветуй', 'посчитай', 'просто', 'продолж',
  'подбери', 'подробнее', 'подскажи', 'пришли', 'про', 'расскажи', 'с',
  'сделай', 'скинь', 'сравни', 'тебе', 'тебя', 'то', 'ты', 'уже', 'хочу',
  'хочешь', 'что-то', 'чтобы', 'эта', 'эти', 'этим', 'это', 'этот', 'я',
]);

function stripQueryWord(word) {
  return String(word || '').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function cleanWebQuery(text) {
  const words = String(text || '')
    .replace(/^\[voice\]\s*/i, '')
    .replace(/[«»"']/g, ' ')
    .split(/\s+/)
    .map(stripQueryWord)
    .filter(Boolean)
    .filter((word) => !WEB_QUERY_STOP.has(word.toLowerCase()));
  return words
    .join(' ')
    .replace(/(^|\s)мсп(?=\s*(?:-?\s*)?сервер)/gi, '$1MCP')
    .replace(/(^|\s)мсп-сервер/gi, '$1MCP-сервер')
    .replace(/(^|\s)смешнее(?=\s|$)/gi, '$1смешные')
    .replace(/(^|\s)сервера(?=\s|$)/gi, '$1серверы')
    .replace(/\s+/g, ' ')
    .trim();
}

export function webQuery(batch) {
  const messages = (batch || []).filter(
    (m) =>
      !isMediaOnly(m) &&
      !isNoReplyMessage(m) &&
      m.mediaType !== 'document' &&
      m.mediaType !== 'photo',
  );
  const cleaned = messages.map((m) => cleanWebQuery(m.text)).filter(Boolean);
  if (!cleaned.length) return '';

  const lastRaw = String(lastOf(messages)?.text || '')
    .replace(/^\[voice\]\s*/i, '')
    .trim();
  const lastClean = cleaned[cleaned.length - 1] || '';
  const followUp =
    /^(а\s+)?(ещё|еще|другие|другой|варианты|подробнее|продолж|давай|не то|неплохо)(\s|$)/i.test(
      lastRaw,
    ) || lastClean.split(/\s+/).filter(Boolean).length < 2;

  // Follow-ups like "ещё варианты" only make sense together with the previous
  // request. A normal task/question is searched on its own, without dragging
  // in older small talk.
  if (followUp) {
    return clip(cleaned.slice(-3).join(' '), 400);
  }
  return clip(lastClean, 400);
}

/**
 * Generates and sends one reply for all currently unanswered incoming messages
 * in a chat. Callers own the per-chat AI lock and the pre-checks (pause,
 * schedule, rights, global AI switch).
 */
export async function runUnansweredBatch({
  chat,
  connection,
  user,
  settings,
  global,
  force = false,
  includeEscalated = false,
  forceReply = false,
}) {
  let batch = await getUnansweredBatch(chat.id, { includeEscalated });
  if (!batch.length) return { ok: false, reason: 'nothing' };

  let last = lastOf(batch);
  if (nowSec() - Number(last.createdAt || 0) > DAY) {
    return { ok: false, reason: 'too_old', incoming: last };
  }

  // An explicit "Reply with AI" overrides the heuristic: the owner wants a
  // generated reply even for a short/closing message.
  if (!forceReply && batch.every(isNoReplyMessage)) {
    for (const message of batch) {
      await updateIncomingClassification(message.id, {
        aiAction: 'skip',
        aiSummary: 'Сообщение не требует ответа',
      });
    }
    await updateChat(chat.id, { unreadCount: 0 });
    return { ok: false, reason: 'skipped', incoming: last, user };
  }

  const userBudget = await checkUserBudget(user, global);
  if (!userBudget.ok) {
    await maybeLimitNotice(user, userBudget.reason, chat);
    return {
      ok: false,
      reason: 'limit',
      limitReason: userBudget.reason,
      limitText: limitReasonText(userBudget.reason),
      usage: userBudget.usage,
      limits: userBudget.limits,
      incoming: last,
      user,
    };
  }

  // The per-chat cap is a limit too: unlimited/admin roles must bypass it.
  const budget = userBudget.unlimited
    ? { ok: true }
    : await checkReplyBudget(settings, chat);
  if (!budget.ok) {
    await maybeLimitNotice(user, budget.reason, chat);
    return { ok: false, reason: 'limit', incoming: last, user };
  }

  // Voice notes are transcribed first; the rest of the pipeline then treats
  // them as ordinary incoming text.
  const voices = batch
    .filter(
      (m) =>
        m.mediaType === 'voice' &&
        m.mediaFileId &&
        (!String(m.text || '').trim() || /^\s*\[.*\]\s*$/.test(String(m.text || ''))),
    )
    .slice(0, 3);
  for (const voice of voices) {
    try {
      const transcript = await transcribeVoice({
        settings,
        message: voice,
        appUserId: user.id,
        chatId: chat.id,
      });
      if (transcript) {
        voice.text = `[voice] ${transcript}`;
        await updateMessageText(voice.id, voice.text);
      }
    } catch (e) {
      console.warn('voice transcription failed', e?.message || e);
    }
  }

  // Documents are downloaded and converted to text before the AI call. The
  // text is stored on the message so later replies and summaries can use it.
  const documents = batch
    .filter(
      (m) =>
        m.mediaType === 'document' &&
        m.mediaFileId &&
        (!String(m.text || '').trim() || /^\s*\[.*\]\s*$/.test(String(m.text || ''))),
    )
    .slice(0, 2);
  for (const doc of documents) {
    const started = Date.now();
    try {
      const info = await api.getFile({ file_id: doc.mediaFileId });
      const size = Number(info?.file_size || doc.mediaSize || 0);
      if (size > 15 * 1024 * 1024) {
        throw new Error('Документ больше 15 МБ.');
      }
      const bytes = await api.getFileContent(doc.mediaFileId);
      const result = await readDocument({
        bytes,
        name: doc.mediaName,
        mime: doc.mediaMime,
        maxChars: 60000,
      });
      const title = doc.mediaName || 'документ';
      doc.text = `[документ: ${title}]\n${result.text}`;
      await updateMessageText(doc.id, doc.text, 24000);
      await recordAiRun({
        appUserId: user.id,
        connectionId: connection?.id,
        chatId: chat.id,
        kind: 'document',
        model: 'local-document-reader',
        latencyMs: Date.now() - started,
        ok: true,
      });
    } catch (e) {
      await recordAiRun({
        appUserId: user.id,
        connectionId: connection?.id,
        chatId: chat.id,
        kind: 'document',
        model: 'local-document-reader',
        latencyMs: Date.now() - started,
        ok: false,
        error: e?.message || String(e),
      });
      console.warn('document extraction failed', e?.message || e);
    }
  }

  // Photos are described by a vision-capable model before the reply. The
  // caption (if any) is kept before the description.
  const photos = batch
    .filter((m) => {
      if (m.mediaType !== 'photo' || !m.mediaFileId) return false;
      const value = String(m.text || '').trim();
      if (/^\[фото\]\s+\S/i.test(value)) return false;
      return !value || /^\s*\[.*\]\s*$/.test(value) || !/^\[фото\]/i.test(value);
    })
    .slice(0, 2);
  for (const photo of photos) {
    try {
      const description = await describeImage({
        settings,
        message: photo,
        appUserId: user.id,
        chatId: chat.id,
      });
      const caption = String(photo.text || '').trim();
      const prefix = /^\s*\[.*\]\s*$/.test(caption) ? '' : caption;
      photo.text = `[фото]${prefix ? ` ${prefix}\n` : ' '}${description}`;
      await updateMessageText(photo.id, photo.text, 8000);
    } catch (e) {
      console.warn('photo description failed', e?.message || e);
    }
  }

  const documentContext = clip(
    batch
      .filter(
        (m) =>
          m.mediaType === 'document' &&
          /^\[документ:/i.test(String(m.text || '')),
      )
      .map((m) => String(m.text || ''))
      .join('\n\n'),
    12000,
  );

  // A voice note can turn out to be a simple closing after transcription.
  if (!forceReply && batch.every(isNoReplyMessage)) {
    for (const message of batch) {
      await updateIncomingClassification(message.id, {
        aiAction: 'skip',
        aiSummary: 'Сообщение не требует ответа',
      });
    }
    await updateChat(chat.id, { unreadCount: 0 });
    return { ok: false, reason: 'skipped', incoming: last, user };
  }

  if (!batch.some((m) => String(m.text || '').trim() && !isMediaOnly(m))) {
    const label = MEDIA_LABELS[last.mediaType] || 'вложение';
    await updateIncomingClassification(last.id, {
      aiAction: 'escalate',
      needsHuman: true,
      aiSummary: `Вложение без текста: ${label}`,
    });
    if (settings.escalationEnabled) {
      await notifyEscalation({
        user,
        settings,
        chat,
        text: `Клиент отправил ${label} без текста.`,
        reason: 'Вложение без текста — нужно посмотреть',
        fromName: last.fromName,
      });
    }
    return { ok: false, reason: 'media', incoming: last, user };
  }

  // Business replies must not expose owner-only tools (all chats, memory,
  // reminders, calendar). MCP is included only if the owner explicitly opted
  // in; otherwise the AI sees no tools beyond normal prompt context/web search.
  const replyMode = chat.replyMode || settings.replyMode || 'assistant';
  let toolset = { tools: [], byName: {} };
  try {
    toolset = await getAssistantToolset({
      user,
      chat,
      settings,
      context: 'business',
    });
  } catch (e) {
    console.warn('failed to load business tools', e?.message || e);
  }
  const memories = settings.businessMemoryEnabled
    ? await getMemoryContext(user.id, settings)
    : '';

  let result;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await touchChatAiLock(chat.id);
      last = lastOf(batch);
      const combined = batchText(batch);
      const history = await getHistory(
        chat.id,
        settings.maxContextMessages || APP.maxContextMessages,
      );

      let webContext = '';
      const query = webQuery(batch);
      if (webSearchReady(settings) && query) {
        try {
          webContext = formatWebContext(await searchWeb(settings, query));
        } catch (e) {
          // Search must never block the reply itself.
          console.warn('web search failed', e?.message || e);
        }
      }

      await touchChatAiLock(chat.id);
      result = await generateReply({
        appUserId: user.id,
        settings,
        connection,
        chat,
        incoming: {
          id: last.id,
          direction: 'in',
          text: combined,
          mediaType: last.mediaType || '',
          fromName: last.fromName,
          createdAt: last.createdAt,
        },
        history,
        webContext,
        documentContext,
        memories,
        forceReply,
        replyMode,
        tools: toolset.tools,
        toolByName: toolset.byName,
        toolAudit: {
          appUserId: user.id,
          chatId: chat.id,
          context: 'business',
        },
        toolOnEvent: async () => {
          await touchChatAiLock(chat.id);
        },
      });

      const newer = await getUnansweredBatch(chat.id, {
        afterId: last.id,
        includeEscalated,
      });
      if (!newer.length) break;
      batch = batch.concat(newer);
      if (attempt === 2) break;
    }
  } catch (e) {
    await maybeNotifyError(user, settings, e, chat);
    return { ok: false, reason: 'ai_error', error: e, incoming: last, user };
  }

  last = lastOf(batch);
  for (const message of batch) {
    await updateIncomingClassification(message.id, {
      aiAction: result.action,
      topic: result.topic,
      aiCategory: result.category || '',
      aiConfidence: Number(result.confidence || 0),
      sentiment: result.sentiment,
      urgency: result.urgency,
      aiSummary: result.aiSummary,
      needsHuman: result.needsHuman,
      tokensIn: message.id === last.id ? result.usage?.in || 0 : 0,
      tokensOut: message.id === last.id ? result.usage?.out || 0 : 0,
      latencyMs: result.latencyMs,
    });
  }

  if (result.action === 'skip') {
    await updateChat(chat.id, { unreadCount: 0 });
    return { ok: false, reason: 'skipped', result, incoming: last, user };
  }

  if (result.action === 'escalate' || result.needsHuman) {
    await notifyEscalation({
      user,
      settings,
      chat,
      text: `Клиент: ${batchText(batch)}\n\nРешение AI: ${result.reason || result.aiSummary || 'нужен ответ владельца'}`,
      reason: result.reason || result.aiSummary || 'AI не уверен',
      fromName: last.fromName,
      draft: result.draft || result.reply,
      topic: result.topic,
      category: result.category,
      confidence: result.confidence,
      urgency: result.urgency,
      summary: result.aiSummary,
    });
    if (result.action === 'escalate') {
      return { ok: false, reason: 'escalated', result, incoming: last, user };
    }
  }

  if (result.action === 'reply' && result.reply) {
    const fresh = await getChatById(chat.id);
    if (
      !force &&
      (!fresh?.isEnabled || Number(fresh.pausedUntil || 0) > nowSec())
    ) {
      return { ok: false, reason: 'paused', result, incoming: last, user };
    }

    try {
      if (settings.typingIndicator) {
        try {
          await api.sendChatAction({
            chat_id: chat.tgChatId,
            business_connection_id: connection.id,
            action: 'typing',
          });
        } catch {
          // Typing indicators are cosmetic.
        }
      }

      await sendBusinessText({
        connection,
        chat,
        settings,
        text: result.reply,
        kind: 'ai',
        responseSec: Math.max(0, nowSec() - Number(last.createdAt || nowSec())),
        tokensIn: result.usage?.in || 0,
        tokensOut: result.usage?.out || 0,
        latencyMs: result.latencyMs,
        aiAction: result.action,
        answeredMessageId: last.id,
      });

      if (result.needsHuman) {
        const after = await getChatById(chat.id);
        await updateChat(chat.id, {
          unreadCount: Math.max(1, Number(after?.unreadCount || 0)),
        });
      }

      return { ok: true, reply: result.reply, result, incoming: last, user };
    } catch (e) {
      await maybeNotifyError(user, settings, e, chat);
      return { ok: false, reason: 'send_failed', error: e, result, incoming: last, user };
    }
  }

  return { ok: false, reason: 'nothing', result, incoming: last, user };
}
