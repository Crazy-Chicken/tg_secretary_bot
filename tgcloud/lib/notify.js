import { api } from 'sdk';
import { db } from 'sdk/db';
import { eq } from 'sdk/db';
import { users as usersTable } from '../schema.js';
import { APP } from './config.js';
import { getHistory } from './dialogs.js';
import { formatHistory } from './prompts.js';
import { REPLY_CATEGORIES } from './settings.js';
import { markdownForTelegram } from './markdown.js';
import { updateUser } from './users.js';
import { clip, errorText, esc, nowSec } from './util.js';

async function send(chatId, text, keyboard) {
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
    console.warn('failed to send notification', e?.description || e?.message || e);
    return false;
  }
}

export async function notifyUser(user, text, keyboard) {
  return send(Number(user?.tgId || 0), text, keyboard);
}

export async function notifyAdmins(text, keyboard) {
  const admins = await db.select().from(usersTable).where(eq(usersTable.role, 'admin')).all();
  let sent = 0;
  for (const admin of admins) {
    if (await send(admin.tgId, text, keyboard)) sent += 1;
  }
  return sent;
}

export async function notifyEscalation({
  user,
  settings,
  chat,
  text,
  reason,
  fromName,
  draft = '',
  topic = '',
  category = '',
  confidence = 0,
  urgency = '',
  summary = '',
}) {
  if (!settings?.escalationEnabled) return false;

  const historyCount = Math.max(0, Number(settings.escalationHistoryCount ?? 5));
  let history = '';
  if (chat?.id && historyCount > 0) {
    try {
      const rows = await getHistory(chat.id, historyCount);
      history = clip(formatHistory(rows), 1600);
    } catch {
      history = '';
    }
  }

  const meta = [
    topic ? `Тема: ${esc(topic)}` : '',
    category ? `Категория: ${esc(REPLY_CATEGORIES[category] || category)}` : '',
    Number(confidence) ? `Уверенность: ${Number(confidence)}%` : '',
    urgency ? `Срочность: ${esc(urgency)}` : '',
  ].filter(Boolean).join(' · ');
  const draftText =
    settings.escalationIncludeDraft !== false && draft
      ? `\n\n<b>AI предлагает:</b>\n${esc(clip(draft, 700))}`
      : '';
  const summaryText =
    summary && summary !== reason
      ? `\n<b>Резюме AI:</b> ${esc(clip(summary, 400))}`
      : '';
  const historyText = history
    ? `\n\n<b>Последние сообщения:</b>\n${esc(history)}`
    : '';

  const keyboard = [
    [
      { text: '🤖 Ответить AI', callback_data: `adm:ai:${chat.id}` },
      { text: '✍️ Ответить лично', callback_data: `adm:reply:${chat.id}` },
    ],
    [
      { text: '📝 Сводка', callback_data: `adm:sum:${chat.id}` },
      { text: '🔕 Выключить AI', callback_data: `adm:off:${chat.id}` },
    ],
  ];
  const body = `⚠️ <b>Нужен ответ</b>

<b>Чат:</b> ${esc(chat.title || 'без названия')}${chat.username ? ` (@${esc(chat.username)})` : ''}
<b>Собеседник:</b> ${esc(fromName || chat.title || '—')}
${meta ? `${meta}\n` : ''}
<b>Сообщение:</b>
${esc(clip(text || '—', 900))}

<b>Причина:</b> ${esc(clip(reason || 'Нужно ваше решение', 400))}${summaryText}${draftText}${historyText}`;
  return notifyUser(user, body, keyboard);
}

export async function maybeNotifyError(user, settings, error, chat = null) {
  if (!user || !settings?.notifyOnError) return false;
  const now = nowSec();
  if (user.lastErrorAt && now - Number(user.lastErrorAt) < APP.errorNoticeCooldownSec) {
    return false;
  }

  const chatLine = chat ? `\n<b>Чат:</b> ${esc(chat.title || 'без названия')}` : '';
  const text = `⚠️ <b>Ошибка AI-секретаря</b>${chatLine}\n\n${esc(errorText(error))}`;
  await updateUser(user.id, {
    lastError: clip(errorText(error), 500),
    lastErrorAt: now,
  });
  const keyboard =
    user.role === 'admin'
      ? [[{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }]]
      : [[{ text: '🏠 Меню', callback_data: 'main' }]];
  return notifyUser(user, text, keyboard);
}

export async function maybeLimitNotice(user, reason, chat = null) {
  if (!user) return false;
  const now = nowSec();
  if (user.lastLimitNoticeAt && now - Number(user.lastLimitNoticeAt) < 12 * 3600) {
    return false;
  }
  const why = {
    blocked: 'Доступ к AI заблокирован администратором.',
    daily_requests: 'Исчерпан дневной лимит запросов.',
    monthly_requests: 'Исчерпан месячный лимит запросов.',
    daily_cost: 'Исчерпан дневной лимит расходов на API.',
    monthly_cost: 'Исчерпан месячный лимит расходов на API.',
    chat: 'Исчерпан дневной лимит AI-ответов в этом чате.',
  }[reason] || 'Лимит исчерпан.';
  await updateUser(user.id, { lastLimitNoticeAt: now });
  const chatLine = chat ? `\n<b>Чат:</b> ${esc(chat.title || 'без названия')}` : '';
  return notifyUser(
    user,
    `⏸ <b>AI временно не отвечает</b>${chatLine}\n\n${esc(why)}\n\nЛимиты можно посмотреть в разделе «Мои лимиты».`,
    [
      [
        { text: '📊 Мои лимиты', callback_data: 'limits:me' },
        { text: '🏠 Меню', callback_data: 'main' },
      ],
    ],
  );
}

export async function notifyAiReply(user, settings, chat, reply) {
  if (!user || !settings?.notifyOnAiReply) return false;
  const rendered = markdownForTelegram(reply, 700);
  const body = rendered.parse_mode ? rendered.text : esc(clip(reply, 700));
  return notifyUser(
    user,
    `🤖 <b>AI ответил</b>\n<b>Чат:</b> ${esc(chat.title || 'без названия')}\n\n${body}`,
    [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
  );
}
