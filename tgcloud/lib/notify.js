import { api } from 'sdk';
import { APP } from './config.js';
import { listConnections } from './dialogs.js';
import { updateSettings } from './settings.js';
import { clip, errorText, esc, nowSec } from './util.js';

export async function adminChatId(settings) {
  if (settings?.adminUserId) return Number(settings.adminUserId);
  const conns = await listConnections();
  const active = conns.find((c) => c.isEnabled && c.userChatId);
  return active ? Number(active.userChatId) : 0;
}

export async function notifyAdmin(settings, text, keyboard) {
  const chatId = await adminChatId(settings);
  if (!chatId) return false;
  try {
    await api.sendMessage({
      chat_id: chatId,
      text: clip(text, 3900),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(keyboard?.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
    });
    return true;
  } catch (e) {
    console.warn('failed to notify admin', e?.description || e?.message || e);
    return false;
  }
}

export async function notifyEscalation({ settings, chat, text, reason, fromName }) {
  if (!settings.escalationEnabled) return false;
  const keyboard = [
    [
      { text: '✍️ Ответить', callback_data: `adm:reply:${chat.id}` },
      { text: '📝 Сводка', callback_data: `adm:sum:${chat.id}` },
    ],
    [{ text: '🔕 Выключить AI в чате', callback_data: `adm:off:${chat.id}` }],
  ];
  const body = `⚠️ <b>Нужен ответ владельца</b>

<b>Чат:</b> ${esc(chat.title || 'без названия')}${chat.username ? ` (@${esc(chat.username)})` : ''}
<b>Собеседник:</b> ${esc(fromName || chat.title || '—')}

<b>Сообщение:</b>
${esc(clip(text || '—', 900))}

<b>Причина:</b> ${esc(clip(reason || 'Нужно ваше решение', 400))}`;
  return notifyAdmin(settings, body, keyboard);
}

export async function maybeNotifyError(settings, error, chat = null) {
  if (!settings?.notifyOnError) return false;
  const now = nowSec();
  if (settings.lastErrorAt && now - Number(settings.lastErrorAt) < APP.errorNoticeCooldownSec) {
    return false;
  }

  const chatLine = chat ? `\n<b>Чат:</b> ${esc(chat.title || 'без названия')}` : '';
  const text = `⚠️ <b>Ошибка AI-секретаря</b>${chatLine}\n\n${esc(errorText(error))}`;
  await updateSettings({
    lastError: clip(errorText(error), 500),
    lastErrorAt: now,
  });
  return notifyAdmin(settings, text, [[{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }]]);
}

export async function maybeLimitNotice(settings, reason, chat) {
  const now = nowSec();
  if (settings.lastLimitNoticeAt && now - Number(settings.lastLimitNoticeAt) < 12 * 3600) {
    return false;
  }
  const why =
    reason === 'chat'
      ? 'Достигнут дневной лимит AI-ответов для этого чата.'
      : 'Достигнут общий дневной лимит AI-ответов.';
  await updateSettings({ lastLimitNoticeAt: now });
  return notifyAdmin(
    settings,
    `⏸ <b>AI временно не отвечает</b>\n\n${why}\n\nЛимиты можно изменить в настройках.`,
    [
      [{ text: '⚙️ Настройки', callback_data: 'main' }, { text: '📊 Статистика', callback_data: 'stats:24h' }],
    ],
  );
}

export async function notifyAiReply(settings, chat, reply) {
  if (!settings.notifyOnAiReply) return false;
  return notifyAdmin(
    settings,
    `🤖 <b>AI ответил</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\n\n${esc(clip(reply, 700))}`,
    [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
  );
}
