import { listExpiredPausedChats, updateChat } from './dialogs.js';
import { notifyUser } from './notify.js';
import { processDueReminders } from './reminders.js';
import { retryUnread } from './retry.js';
import { effectiveSettings, getGlobalSettings } from './settings.js';
import { getUserById } from './users.js';
import { clip, esc } from './util.js';

// There is no cron on Telegram Serverless. This is the scheduled catch-up used
// by the admin-only /cron command, which an external cron starts through
// GitHub Actions. The admin button can also run it manually in an emergency.
// It processes chats whose pause has already expired and that still have an
// unanswered incoming message. It never runs on every user action.
export async function catchUpExpiredPauses({ limit = 2 } = {}) {
  const global = await getGlobalSettings();
  // Reminders are independent of pause catch-up and must run even when
  // autoRetryExpired is off.
  const reminderResult = await processDueReminders({ limit: 20 });
  if (!global.autoRetryExpired) {
    return { processed: 0, results: [], reminders: reminderResult };
  }
  if (!global.aiEnabled || !global.opencodeApiKey) {
    return { processed: 0, results: [], reminders: reminderResult };
  }

  const chats = await listExpiredPausedChats(limit);
  const results = [];

  for (const chat of chats) {
    const user = await getUserById(chat.appUserId);
    if (!user) continue;

    let res;
    try {
      res = await retryUnread({ chatId: chat.id, force: false });
    } catch (e) {
      res = { ok: false, reason: 'error', error: e, user };
    }

    // Keep an expired pause while retry failed (limits/AI/network) so the next
    // cron can try again. Clear it only when the pending batch is resolved.
    const resolved = res.ok || ['skipped', 'escalated', 'too_old', 'nothing', 'media'].includes(res.reason);
    if (resolved) {
      await updateChat(chat.id, { pausedUntil: 0 });
    }

    results.push({
      chatId: chat.id,
      userId: user.id,
      title: chat.title,
      ok: Boolean(res.ok),
      reason: res.reason || '',
    });

    const settings = await effectiveSettings(user.id);
    if (res.ok) {
      if (settings?.notifyOnCatchup) {
        await notifyUser(
          user,
          `🤖 <b>AI ответил после паузы</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\n\n${esc(clip(res.reply, 500))}`,
          [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
        );
      }
    } else if (res.reason === 'too_old' && settings?.notifyOnCatchup) {
      await notifyUser(
        user,
        `⚠️ <b>Пропущено сообщение после паузы</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\nСообщение старше 24 часов — Telegram не разрешит ответить.`,
        [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
      );
    }
  }

  return { processed: results.length, results, reminders: reminderResult };
}
