import { api } from 'sdk';
import { claimAdmin, getSettings } from '../lib/settings.js';
import { upsertConnection } from '../lib/dialogs.js';
import { esc } from '../lib/util.js';

function rightsText(rights) {
  if (!rights) return 'не переданы';
  return rights.can_reply ? 'ответы разрешены ✅' : 'ответы запрещены ⚠️';
}

export default async function (connection) {
  if (!connection?.id) return;

  await upsertConnection(connection);

  if (connection.is_enabled && connection.user?.id) {
    await claimAdmin(connection.user.id, { force: true });
  }

  const s = await getSettings();
  const ownerName = [connection.user?.first_name, connection.user?.last_name]
    .filter(Boolean)
    .join(' ') || 'владелец';
  const rights = connection.rights || {};
  const chatId = Number(connection.user_chat_id || 0);

  if (!chatId) return;

  let text;
  if (connection.is_enabled) {
    text = `✅ <b>Бот подключён к аккаунту</b>

Владелец: <b>${esc(ownerName)}</b>
Права: ${rightsText(rights)}

${rights.can_reply ? '' : '⚠️ Включите право «Ответы на сообщения» в настройках автоматизации чатов, иначе AI не сможет отвечать.\n\n'}Настройте стиль, модель и расписание в меню бота. Команда /start открывает панель.`;
  } else {
    text = `⏸ <b>Подключение к аккаунту отключено</b>\n\nAI больше не будет отвечать в этих чатах, пока вы снова не подключите бота в настройках автоматизации чатов.`;
  }

  if (!s.aiEnabled && connection.is_enabled) {
    text += '\n\nAI сейчас выключен глобально. Включите его в меню бота.';
  }

  try {
    await api.sendMessage({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[{ text: '🏠 Открыть меню', callback_data: 'main' }]],
      },
    });
  } catch (e) {
    console.warn('failed to notify business connection owner', e?.description || e?.message || e);
  }
}
