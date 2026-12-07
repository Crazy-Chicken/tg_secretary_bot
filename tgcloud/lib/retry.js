import {
  acquireChatAiLock,
  getChatById,
  getConnection,
  releaseChatAiLock,
} from './dialogs.js';
import { maybeLimitNotice } from './notify.js';
import { runUnansweredBatch } from './reply-runner.js';
import { effectiveSettings, getGlobalSettings } from './settings.js';
import { getUserById } from './users.js';
import { isWithinWorkHours, nowSec } from './util.js';

// Process all unanswered incoming messages after an unpause or the
// "Ответить на непрочитанное" button. One AI reply covers the whole batch.
export async function retryUnread({
  chatId,
  force = false,
  includeEscalated = false,
  forceReply = false,
}) {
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
  if (!force && !isWithinWorkHours(settings)) {
    return { ok: false, reason: 'off_hours', user };
  }

  if (!(await acquireChatAiLock(chat.id))) {
    return { ok: false, reason: 'busy', user };
  }

  try {
    return await runUnansweredBatch({
      chat,
      connection,
      user,
      settings,
      global,
      force,
      includeEscalated,
      forceReply,
    });
  } finally {
    await releaseChatAiLock(chat.id);
  }
}
