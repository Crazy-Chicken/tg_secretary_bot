import { api } from 'sdk';
import { APP } from './config.js';
import {
  checkReplyBudget,
  getChatById,
  getConnection,
  getHistory,
  getUnansweredIncoming,
  updateChat,
  updateIncomingClassification,
} from './dialogs.js';
import { generateReply } from './ai.js';
import { sendBusinessText } from './messaging.js';
import {
  maybeLimitNotice,
  maybeNotifyError,
  notifyEscalation,
} from './notify.js';
import { effectiveSettings, getGlobalSettings } from './settings.js';
import { checkUserBudget, getUserById, limitReasonText } from './users.js';
import {
  isWithinWorkHours,
  MEDIA_LABELS,
  nowSec,
} from './util.js';

const DAY = 24 * 60 * 60;

// Process the latest incoming message that has no AI/owner reply after it.
// Used after unpausing a chat and by the "Ответить на непрочитанное" button.
export async function retryUnread({ chatId, force = false }) {
  const chat = await getChatById(chatId);
  if (!chat) return { ok: false, reason: 'chat_not_found' };

  const connection = await getConnection(chat.connectionId);
  if (!connection?.isEnabled) return { ok: false, reason: 'connection_off' };
  if (!connection.rights?.can_reply) return { ok: false, reason: 'no_rights' };

  const user = await getUserById(connection.appUserId || chat.appUserId);
  if (!user) return { ok: false, reason: 'no_user' };
  if (user.isBlocked) {
    await maybeLimitNotice(user, 'blocked', chat);
    return { ok: false, reason: 'blocked', user };
  }

  const settings = await effectiveSettings(user.id);
  const global = await getGlobalSettings();
  if (!settings?.aiEnabled) return { ok: false, reason: 'ai_off', user };
  if (!settings.opencodeApiKey) return { ok: false, reason: 'no_key', user };

  if (!force && !chat.isEnabled) return { ok: false, reason: 'chat_off' };
  if (!force && Number(chat.pausedUntil || 0) > nowSec()) {
    return { ok: false, reason: 'paused' };
  }

  const pending = await getUnansweredIncoming(chat.id);
  if (!pending) return { ok: false, reason: 'nothing' };

  const incoming = pending.incoming;
  const age = nowSec() - Number(incoming.createdAt || 0);
  if (age > DAY) {
    return { ok: false, reason: 'too_old', incoming };
  }

  if (!force && !isWithinWorkHours(settings)) {
    return { ok: false, reason: 'off_hours', incoming, user };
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
      incoming,
      user,
    };
  }

  const budget = await checkReplyBudget(settings, chat);
  if (!budget.ok) {
    await maybeLimitNotice(user, budget.reason, chat);
    return { ok: false, reason: 'limit', incoming, user };
  }

  const stored = String(incoming.text || '').trim();
  const isMediaOnly = Boolean(incoming.mediaType) && /^\[.+\]$/.test(stored);
  if (!stored || isMediaOnly) {
    const label = MEDIA_LABELS[incoming.mediaType] || 'вложение';
    await updateIncomingClassification(incoming.id, {
      aiAction: 'escalate',
      needsHuman: true,
      aiSummary: `Вложение без текста: ${label}`,
    });
    await notifyEscalation({
      user,
      settings,
      chat,
      text: `Клиент отправил ${label} без текста.`,
      reason: 'Вложение без текста — нужно посмотреть',
      fromName: incoming.fromName,
    });
    return { ok: false, reason: 'media', incoming };
  }

  const history = await getHistory(chat.id, settings.maxContextMessages || APP.maxContextMessages);

  let result;
  try {
    result = await generateReply({
      appUserId: user.id,
      settings,
      connection,
      chat,
      incoming: {
        id: incoming.id,
        direction: 'in',
        text: stored,
        fromName: incoming.fromName,
        createdAt: incoming.createdAt,
      },
      history,
    });
  } catch (e) {
    await maybeNotifyError(user, settings, e, chat);
    return { ok: false, reason: 'ai_error', error: e, incoming, user };
  }

  await updateIncomingClassification(incoming.id, {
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

  if (result.action === 'skip') {
    return { ok: false, reason: 'skipped', result, incoming };
  }

  if (result.action === 'escalate' || result.needsHuman) {
    await notifyEscalation({
      user,
      settings,
      chat,
      text: `Клиент: ${stored}\n\nРешение AI: ${result.reason || result.aiSummary || 'нужен ответ владельца'}`,
      reason: result.reason || result.aiSummary || 'AI не уверен',
      fromName: incoming.fromName,
    });
    if (result.action === 'escalate') {
      return { ok: false, reason: 'escalated', result, incoming };
    }
  }

  if (result.action === 'reply' && result.reply) {
    const fresh = await getChatById(chat.id);
    if (
      !force &&
      (!fresh?.isEnabled || Number(fresh?.pausedUntil || 0) > nowSec())
    ) {
      return { ok: false, reason: 'paused', result, incoming };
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
          // cosmetic
        }
      }

      await sendBusinessText({
        connection,
        chat,
        settings,
        text: result.reply,
        kind: 'ai',
        responseSec: Math.max(0, nowSec() - Number(incoming.createdAt || nowSec())),
        tokensIn: result.usage?.in || 0,
        tokensOut: result.usage?.out || 0,
        latencyMs: result.latencyMs,
        aiAction: result.action,
        answeredMessageId: incoming.id,
      });

      if (result.needsHuman) {
        const after = await getChatById(chat.id);
        await updateChat(chat.id, {
          unreadCount: Math.max(1, Number(after?.unreadCount || 0)),
        });
      }

      return { ok: true, reply: result.reply, result, incoming };
    } catch (e) {
      await maybeNotifyError(user, settings, e, chat);
      return { ok: false, reason: 'send_failed', error: e, result, incoming, user };
    }
  }

  return { ok: false, reason: 'nothing', result, incoming };
}
