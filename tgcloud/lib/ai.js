import { APP, estimateCost } from './config.js';
import {
  buildAskMessages,
  buildReplyMessages,
  buildSummaryMessages,
} from './prompts.js';
import {
  buildSummaryContext,
  recordAiRun,
  saveSummary,
} from './dialogs.js';
import {
  chat,
  sessionFor,
  testConnection,
} from './opencode.js';
import { chatWithTools } from './mcp-agent.js';
import {
  parseCategoryList,
  REPLY_CATEGORIES,
} from './settings.js';
import { clip, parseJsonLoose, periodRange } from './util.js';

function normalizeAction(value, reply) {
  const action = String(value || '').toLowerCase();
  if (['reply', 'skip', 'escalate'].includes(action)) return action;
  return reply ? 'reply' : 'skip';
}

function replyReasoningEffort(settings) {
  const value = String(settings?.replyReasoningEffort || '').trim().toLowerCase();
  return value && value !== 'auto' ? value : '';
}

function replyMaxTokens(effort) {
  if (effort === 'max') return 2200;
  if (effort === 'high') return 1600;
  if (effort === 'medium') return 1200;
  return 900;
}

export async function generateReply({
  appUserId,
  settings,
  connection,
  chat: chatRow,
  incoming,
  history,
  webContext,
  documentContext = '',
  memories = '',
  forceReply = false,
  replyMode = '',
  tools = [],
  toolByName = {},
  toolAudit = {},
  toolOnEvent = null,
}) {
  const started = Date.now();
  const effort = replyReasoningEffort(settings);
  const messages = buildReplyMessages({
    settings,
    connection,
    chat: chatRow,
    history,
    incoming,
    webContext,
    documentContext,
    memories,
    forceReply,
    replyMode: replyMode || settings.replyMode || 'assistant',
    toolsAvailable: tools.length > 0,
  });
  const options = {
    temperature: Number(settings.replyTemperature ?? 0.35),
    maxTokens: replyMaxTokens(effort),
    reasoningEffort: effort,
    sessionId: sessionFor('chat', chatRow.id),
  };
  let result;
  try {
    result = tools.length
      ? await chatWithTools(settings, {
          ...options,
          messages,
          tools,
          toolByName,
          audit: toolAudit,
          onEvent: toolOnEvent,
        })
      : await chat(settings, {
          ...options,
          messages,
        });
  } catch (e) {
    await recordAiRun({
      appUserId,
      connectionId: connection?.id,
      chatId: chatRow?.id,
      kind: 'reply',
      model: settings.opencodeModel,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    throw e;
  }

  const latencyMs = Date.now() - started;
  const parsed = parseJsonLoose(result.text);
  let reply = clip(String(parsed?.reply || '').trim(), APP.maxReplyChars);
  if (reply === 'null' || reply === 'undefined') reply = '';
  let action = normalizeAction(parsed?.action, reply);
  let category = 'unknown';

  // If the model ignored JSON mode and wrote a normal answer, use it as a reply.
  if (!parsed) {
    const raw = result.text.trim();
    if (raw && !raw.startsWith('{') && !raw.startsWith('```')) {
      reply = clip(raw, APP.maxReplyChars);
      action = 'reply';
      category = 'info';
    }
  }

  if (action === 'reply' && !reply) action = 'skip';

  // The owner pressed "Reply with AI": use any text the model produced even
  // if it was cautious enough to return "escalate" or "skip".
  if (forceReply && action !== 'reply' && reply) action = 'reply';

  const categoryRaw = String(parsed?.category || '').toLowerCase();
  if (REPLY_CATEGORIES[categoryRaw]) category = categoryRaw;
  else if (parsed && action === 'reply') category = 'info';

  let confidence = Number(parsed?.confidence);
  if (!Number.isFinite(confidence)) confidence = 60;
  confidence = Math.max(0, Math.min(100, Math.round(confidence)));

  // Spam should never get a reply, even if the model was tempted.
  if (category === 'spam' && action === 'reply') {
    action = 'skip';
    reply = '';
  }

  const mode = String(replyMode || settings.replyMode || 'assistant');
  const escalationList = parseCategoryList(settings.escalateCategories);
  const threshold = Math.max(
    0,
    Math.min(100, Number(settings.confidenceThreshold ?? 55)),
  );
  let draft = action === 'escalate' ? reply : '';
  let policyReason = '';

  if (!forceReply && action === 'reply') {
    if (mode === 'observer') {
      policyReason = 'Режим «Наблюдатель»: ответ не отправляется автоматически';
    } else if (escalationList.includes(category)) {
      policyReason = `Категория «${REPLY_CATEGORIES[category] || category}» в списке эскалации`;
    } else if (confidence < threshold) {
      policyReason = `Уверенность ${confidence}% ниже порога ${threshold}%`;
    }
    if (policyReason) {
      draft = reply;
      reply = '';
      action = 'escalate';
    }
  }

  if (action !== 'reply') {
    if (action === 'escalate' && !draft) draft = reply;
    reply = '';
  }

  // A forced AI reply is already the owner's decision; don't send a second
  // escalation card when the model merely flags "needs_human".
  const needsHuman =
    action === 'escalate' ||
    (!forceReply &&
      (parsed?.needs_human === true ||
        parsed?.needs_human === 1 ||
        String(parsed?.needs_human || '').toLowerCase() === 'true'));
  const topic = clip(String(parsed?.topic || 'другое').trim() || 'другое', 60);
  const sentimentRaw = String(parsed?.sentiment || '').toLowerCase();
  const urgencyRaw = String(parsed?.urgency || '').toLowerCase();
  const sentiment = ['positive', 'neutral', 'negative'].includes(sentimentRaw)
    ? sentimentRaw
    : 'neutral';
  const urgency = ['low', 'normal', 'high'].includes(urgencyRaw)
    ? urgencyRaw
    : 'normal';
  const reason = clip(
    String(parsed?.reason || policyReason || '').trim(),
    400,
  );
  const aiSummary = clip(String(parsed?.summary || parsed?.reason || '').trim(), 400);

  await recordAiRun({
    appUserId,
    connectionId: connection?.id,
    chatId: chatRow?.id,
    kind: 'reply',
    model: result.model,
    tokensIn: result.usage?.in || 0,
    tokensOut: result.usage?.out || 0,
    costUsd: estimateCost(result.model, result.usage),
    latencyMs,
    ok: true,
  });

  return {
    action,
    reply,
    draft,
    needsHuman,
    reason,
    topic,
    category,
    confidence,
    replyMode: mode,
    sentiment,
    urgency,
    aiSummary,
    usage: result.usage,
    model: result.model,
    latencyMs,
    rawText: result.text,
  };
}

export async function summarize({ appUserId, settings, scope = 'global', chat: chatRow = null, period = '24h' }) {
  const range = periodRange(period);
  const effectiveScope =
    scope === 'chat' && chatRow && (!appUserId || Number(chatRow.appUserId) === Number(appUserId))
      ? 'chat'
      : 'global';
  const context = await buildSummaryContext({
    appUserId,
    chatId: effectiveScope === 'chat' ? chatRow.id : 0,
    from: range.from,
    to: range.to,
    limitChats: 15,
    perChat: 15,
    maxChars: 18000,
    timezone: settings.timezone,
  });

  if (!context.messagesCount) {
    return {
      empty: true,
      text: '',
      periodLabel: range.label,
      chatsCount: 0,
      messagesCount: 0,
      model: settings.opencodeModel,
    };
  }

  const started = Date.now();
  let result;
  try {
    result = await chat(settings, {
      messages: buildSummaryMessages({
        settings,
        periodLabel: range.label,
        context,
        scope: effectiveScope,
        chat: chatRow,
      }),
      temperature: 0.2,
      maxTokens: 1400,
      sessionId: sessionFor('summary', effectiveScope === 'chat' ? chatRow.id : 'global'),
    });
  } catch (e) {
    await recordAiRun({
      appUserId,
      connectionId: chatRow?.connectionId || '',
      chatId: chatRow?.id || 0,
      kind: 'summary',
      model: settings.opencodeModel,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    throw e;
  }

  const text = clip(result.text.trim(), APP.maxSummaryChars);
  await saveSummary({
    appUserId,
    scope: effectiveScope,
    chatId: effectiveScope === 'chat' ? chatRow.id : 0,
    from: range.from,
    to: range.to,
    periodLabel: range.label,
    text,
    model: result.model,
    messagesCount: context.messagesCount,
    chatsCount: context.chatsCount,
  });
  await recordAiRun({
    appUserId,
    connectionId: chatRow?.connectionId || '',
    chatId: chatRow?.id || 0,
    kind: 'summary',
    model: result.model,
    tokensIn: result.usage?.in || 0,
    tokensOut: result.usage?.out || 0,
    costUsd: estimateCost(result.model, result.usage),
    latencyMs: Date.now() - started,
    ok: true,
  });

  return {
    empty: false,
    text,
    periodLabel: range.label,
    chatsCount: context.chatsCount,
    messagesCount: context.messagesCount,
    model: result.model,
    usage: result.usage,
  };
}

export async function askAboutDialogs({ appUserId, settings, question }) {
  const range = periodRange('7d');
  const context = await buildSummaryContext({
    appUserId,
    from: range.from,
    to: range.to,
    limitChats: 12,
    perChat: 12,
    maxChars: 16000,
    timezone: settings.timezone,
  });
  if (!context.messagesCount) {
    return { empty: true, text: 'За последние 7 дней сообщений нет.' };
  }

  const started = Date.now();
  let result;
  try {
    result = await chat(settings, {
      messages: buildAskMessages({ context, question: clip(question, 1500) }),
      temperature: 0.2,
      maxTokens: 1000,
      sessionId: sessionFor('ask', appUserId || 'admin'),
    });
  } catch (e) {
    await recordAiRun({
      appUserId,
      kind: 'ask',
      model: settings.opencodeModel,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    throw e;
  }

  await recordAiRun({
    appUserId,
    kind: 'ask',
    model: result.model,
    tokensIn: result.usage?.in || 0,
    tokensOut: result.usage?.out || 0,
    costUsd: estimateCost(result.model, result.usage),
    latencyMs: Date.now() - started,
    ok: true,
  });

  return {
    empty: false,
    text: clip(result.text.trim(), APP.maxSummaryChars),
    model: result.model,
    usage: result.usage,
  };
}

export async function runConnectionTest(settings, appUserId = 0) {
  const started = Date.now();
  try {
    const result = await testConnection(settings);
    await recordAiRun({
      appUserId,
      kind: 'test',
      model: result.model,
      tokensIn: result.usage?.in || 0,
      tokensOut: result.usage?.out || 0,
      costUsd: estimateCost(result.model, result.usage),
      latencyMs: result.latencyMs,
      ok: true,
    });
    return { ok: true, ...result };
  } catch (e) {
    await recordAiRun({
      appUserId,
      kind: 'test',
      model: settings.opencodeModel,
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    throw e;
  }
}
