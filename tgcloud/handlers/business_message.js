import { api } from 'sdk';
import { APP } from '../lib/config.js';
import { effectiveSettings, getGlobalSettings } from '../lib/settings.js';
import {
  checkUserBudget,
  ensureUser,
  getUserById,
} from '../lib/users.js';
import {
  checkReplyBudget,
  getChatById,
  getConnection,
  getHistory,
  getLastMessage,
  hasMessage,
  insertMessage,
  maybeCleanup,
  updateChat,
  updateIncomingClassification,
  upsertChatFromMessage,
  upsertConnection,
} from '../lib/dialogs.js';
import { generateReply } from '../lib/ai.js';
import { sendBusinessText } from '../lib/messaging.js';
import {
  maybeLimitNotice,
  maybeNotifyError,
  notifyAiReply,
  notifyEscalation,
} from '../lib/notify.js';
import {
  clip,
  displayText,
  isWithinWorkHours,
  MEDIA_LABELS,
  mediaType,
  nowSec,
  rawText,
} from '../lib/util.js';

async function refreshConnection(bcId) {
  try {
    const fresh = await api.getBusinessConnection({ business_connection_id: bcId });
    const user = fresh?.user?.id ? await ensureUser(fresh.user) : null;
    await upsertConnection(fresh, user?.id || 0);
    return { connection: await getConnection(bcId), user };
  } catch (e) {
    console.warn('failed to refresh business connection', e?.description || e?.message || e);
    return { connection: null, user: null };
  }
}

async function handleOffHours({ user, settings, connection, chat }) {
  if (settings.offHoursMode !== 'away' || !settings.awayText) return;
  const now = nowSec();
  if (Number(chat.lastAwayAt || 0) > now - APP.awayCooldownHours * 3600) return;
  try {
    await sendBusinessText({
      connection,
      chat,
      settings,
      text: settings.awayText,
      kind: 'away',
    });
  } catch (e) {
    console.warn('failed to send away message', e?.description || e?.message || e);
  }
}

export default async function (message) {
  const bcId = message?.business_connection_id;
  if (!bcId || !message?.chat) return;

  const fromBusinessBot = Boolean(message.sender_business_bot);
  // A business bot's message is a normal incoming message on the other side.
  // Skip only direct bot messages that are not sent on behalf of an account.
  if (!fromBusinessBot && message.from?.is_bot) return;

  let connection = await getConnection(bcId);
  let user = connection?.appUserId ? await getUserById(connection.appUserId) : null;
  if (!connection || !connection.isEnabled || !connection.rights || !user) {
    const fresh = await refreshConnection(bcId);
    connection = fresh.connection;
    user = fresh.user;
  }
  if (!connection?.isEnabled || !user) return;

  const settings = await effectiveSettings(user.id);
  const global = await getGlobalSettings();
  if (!settings) return;

  const isOwner = Boolean(message.from?.id && Number(message.from.id) === Number(connection.userId));
  const direction = isOwner ? 'owner' : 'in';

  const raw = rawText(message);
  const media = mediaType(message);
  if (!raw && !media) return;

  const tgChatId = message.chat.id;
  if (await hasMessage(connection.id, tgChatId, message.message_id)) return;

  const chat = await upsertChatFromMessage(connection, message, direction, settings);
  if (!chat) return;

  // Fetched before inserting: used to decide whether a business-bot message
  // is a direct counter-reply to the owner's recent manual message.
  const previous = await getLastMessage(chat.id);

  const fromName =
    [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') ||
    message.from?.username ||
    '';
  const storedText = raw || displayText(message);

  const insertedId = await insertMessage({
    appUserId: user.id,
    connectionId: connection.id,
    chatId: chat.id,
    tgChatId,
    tgMessageId: message.message_id,
    direction,
    text: clip(storedText, 4000),
    media,
    fromUserId: message.from?.id || 0,
    fromName,
    createdAt: message.date || nowSec(),
  });
  if (!insertedId) return;

  // Owner wrote manually: the chat is paused for a while, no AI reply.
  if (direction === 'owner') return;

  // Counter-correspondence: answer another business bot only when it replies
  // right after the owner's own message. After our AI answer the previous
  // message is 'ai', so the next bot message stops here instead of looping.
  const afterRecentOwner =
    previous?.direction === 'owner' &&
    nowSec() - Number(previous.createdAt || 0) < 600;
  const counterReply = fromBusinessBot && afterRecentOwner;
  if (fromBusinessBot && !counterReply) {
    await updateIncomingClassification(insertedId, {
      aiAction: 'skip',
      aiSummary: 'Встречный ответ бота: цепочка остановлена',
    });
    // This is a bot-to-bot message, not a customer waiting for a human.
    await updateChat(chat.id, {
      unreadCount: Math.max(0, Number(chat.unreadCount || 1) - 1),
    });
    return;
  }

  await maybeCleanup(settings, user.id);

  if (user.isBlocked) {
    await maybeLimitNotice(user, 'blocked', chat);
    return;
  }
  if (!settings.aiEnabled) return;
  if (!settings.opencodeApiKey) {
    await maybeNotifyError(
      user,
      settings,
      new Error('OpenCode не настроен администратором. AI не может отвечать.'),
      chat,
    );
    return;
  }
  if (!connection.rights?.can_reply) return;
  if (!chat.isEnabled) return;

  const now = nowSec();
  // A bot-to-bot counter-reply is allowed even while the chat is paused after
  // the owner's own message; that pause is for human conversations.
  if (Number(chat.pausedUntil || 0) > now && !counterReply) return;

  if (!isWithinWorkHours(settings)) {
    await handleOffHours({ user, settings, connection, chat });
    return;
  }

  const userBudget = await checkUserBudget(user, global);
  if (!userBudget.ok) {
    await maybeLimitNotice(user, userBudget.reason, chat);
    return;
  }

  const budget = await checkReplyBudget(settings, chat);
  if (!budget.ok) {
    await maybeLimitNotice(user, budget.reason, chat);
    return;
  }

  // Voice, photo, document, etc. without a caption: a human should look.
  if (!raw) {
    const label = MEDIA_LABELS[media] || 'вложение';
    await updateIncomingClassification(insertedId, {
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
        fromName,
      });
    }
    return;
  }

  const history = await getHistory(chat.id, settings.maxContextMessages || APP.maxContextMessages);
  const incoming = {
    id: insertedId,
    direction: 'in',
    text: storedText,
    fromName,
    createdAt: message.date || nowSec(),
  };

  let result;
  try {
    result = await generateReply({
      appUserId: user.id,
      settings,
      connection,
      chat,
      incoming,
      history,
    });
  } catch (e) {
    await maybeNotifyError(user, settings, e, chat);
    return;
  }

  await updateIncomingClassification(insertedId, {
    aiAction: result.action,
    topic: result.topic,
    sentiment: result.sentiment,
    urgency: result.urgency,
    aiSummary: result.aiSummary,
    needsHuman: result.needsHuman,
    tokensIn: result.usage?.in || 0,
    tokensOut: result.usage?.out || 0,
    latencyMs: result.latencyMs,
  });

  if (result.action === 'skip') return;

  if (result.action === 'escalate' || result.needsHuman) {
    await notifyEscalation({
      user,
      settings,
      chat,
      text: `Клиент: ${storedText}\n\nРешение AI: ${result.reason || result.aiSummary || 'нужен ответ владельца'}`,
      reason: result.reason || result.aiSummary || 'AI не уверен',
      fromName,
    });
    if (result.action === 'escalate') return;
  }

  if (result.action === 'reply' && result.reply) {
    try {
      const freshChat = await getChatById(chat.id);
      if (
        !freshChat ||
        !freshChat.isEnabled ||
        (!counterReply && Number(freshChat.pausedUntil || 0) > nowSec())
      ) {
        return;
      }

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
        responseSec: Math.max(0, nowSec() - Number(message.date || now)),
        tokensIn: result.usage?.in || 0,
        tokensOut: result.usage?.out || 0,
        latencyMs: result.latencyMs,
        aiAction: result.action,
        answeredMessageId: insertedId,
      });

      if (result.needsHuman) {
        // AI sent a holding reply, but the chat still needs a human follow-up.
        const after = await getChatById(chat.id);
        await updateChat(chat.id, {
          unreadCount: Math.max(1, Number(after?.unreadCount || 0)),
        });
      }

      await notifyAiReply(user, settings, chat, result.reply);
    } catch (e) {
      await maybeNotifyError(user, settings, e, chat);
    }
  }
}
