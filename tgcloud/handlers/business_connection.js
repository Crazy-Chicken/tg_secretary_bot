import { effectiveSettings } from '../lib/settings.js';
import { upsertConnection } from '../lib/dialogs.js';
import { ensureUser } from '../lib/users.js';
import { notifyUser } from '../lib/notify.js';
import { esc } from '../lib/util.js';

function rightsText(rights) {
  if (!rights) return 'не переданы';
  return rights.can_reply ? 'ответы разрешены ✅' : 'ответы запрещены ⚠️';
}

export default async function (connection) {
  if (!connection?.id || !connection.user?.id) return;

  const user = await ensureUser(connection.user);
  if (!user) return;

  await upsertConnection(connection, user.id);
  const s = await effectiveSettings(user.id);

  const ownerName = [connection.user.first_name, connection.user.last_name]
    .filter(Boolean)
    .join(' ') || 'владелец';
  const rights = connection.rights || {};

  let text;
  if (connection.is_enabled) {
    text = `✅ <b>Бот подключён к аккаунту</b>

Владелец: <b>${esc(ownerName)}</b>
Права: ${rightsText(rights)}

${rights.can_reply ? '' : '⚠️ Включите право «Ответы на сообщения» в настройках автоматизации чатов, иначе AI не сможет отвечать.\n\n'}Настройте стиль, расписание и модель в меню бота. Команда /start открывает панель.`;
  } else {
    text = `⏸ <b>Подключение к аккаунту отключено</b>\n\nAI больше не будет отвечать в этих чатах, пока вы снова не подключите бота в настройках автоматизации чатов.`;
  }

  if (user.isBlocked) {
    text += '\n\n⛔ Ваш доступ к AI заблокирован администратором.';
  } else if (s && !s.aiEnabled) {
    text += '\n\nAI сейчас выключен в ваших настройках. Включите его в меню бота.';
  } else if (s && !s.opencodeApiKey) {
    text += '\n\n⚙️ OpenCode ещё не настроен администратором. AI не сможет отвечать, пока ключ не добавлен.';
  }

  await notifyUser(user, text, [[{ text: '🏠 Открыть меню', callback_data: 'main' }]]);
}
