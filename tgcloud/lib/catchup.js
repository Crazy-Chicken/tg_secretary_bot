import { listExpiredPausedChats, updateChat } from './dialogs.js';
import { notifyAdmin } from './notify.js';
import { retryUnread } from './retry.js';
import { getSettings } from './settings.js';
import { clip, esc, isWithinWorkHours } from './util.js';

const ERROR_REASONS = {
  too_old: 'Сообщение старше 24 часов — Telegram не разрешит ответить.',
  ai_error: 'OpenCode не смог сгенерировать ответ.',
  send_failed: 'Не удалось отправить ответ в чат.',
  error: 'Неожиданная ошибка при обработке.',
};

// There is no cron on Telegram Serverless. This is the scheduled catch-up used
// by the admin-only /cron command from GitHub Actions. It processes chats
// whose pause has already expired and that still have an unanswered incoming
// message. It does not run on every user action.
export async function catchUpExpiredPauses({ limit = 2 } = {}) {
  const settings = await getSettings();
  if (!settings.autoRetryExpired) return { processed: 0, results: [] };
  if (!settings.aiEnabled || !settings.opencodeApiKey) return { processed: 0, results: [] };
  if (!isWithinWorkHours(settings)) return { processed: 0, results: [] };

  const chats = await listExpiredPausedChats(limit);
  const results = [];

  for (const chat of chats) {
    // Clear the expired pause first so a failed attempt does not loop on the
    // next event. The manual "Ответить на непрочитанное" button still works.
    await updateChat(chat.id, { pausedUntil: 0 });

    let res;
    try {
      res = await retryUnread({ chatId: chat.id, force: false });
    } catch (e) {
      res = { ok: false, reason: 'error', error: e };
    }

    results.push({
      chatId: chat.id,
      title: chat.title,
      ok: Boolean(res.ok),
      reason: res.reason || '',
    });

    if (res.ok) {
      if (settings.notifyOnAiReply) {
        await notifyAdmin(
          settings,
          `🤖 <b>AI ответил после паузы</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\n\n${esc(clip(res.reply, 500))}`,
          [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
        );
      }
    } else if (ERROR_REASONS[res.reason]) {
      await notifyAdmin(
        settings,
        `⚠️ <b>Не удалось догнать паузу</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\n${esc(ERROR_REASONS[res.reason])}`,
        [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
      );
    }
  }

  return { processed: results.length, results };
}
