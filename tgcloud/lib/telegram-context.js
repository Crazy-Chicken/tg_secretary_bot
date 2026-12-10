import { clip, fmtDateTime, mediaType, MEDIA_LABELS, rawText } from './util.js';

function authorName(user) {
  if (!user) return '';
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
  if (name && user.username) return `${name} (@${user.username})`;
  if (name) return name;
  if (user.username) return `@${user.username}`;
  return '';
}

function originName(origin) {
  if (!origin) return '';
  if (origin.type === 'user') return authorName(origin.sender_user) || 'пользователь';
  if (origin.type === 'hidden_user') return origin.sender_user_name || 'скрытый пользователь';
  if (origin.type === 'chat' || origin.type === 'channel') {
    const chat = origin.chat || origin.sender_chat || {};
    const name = chat.title || chat.username || chat.id;
    return name ? String(name) : 'чат';
  }
  return '';
}

export function describeForward(message, timezone = 'Europe/Moscow') {
  if (!message) return '';
  const origin = message.forward_origin;
  let source = '';
  let date = 0;
  let sourceMessageId = 0;
  if (origin) {
    source = originName(origin);
    date = Number(origin.date || 0);
    sourceMessageId = Number(origin.message_id || 0);
  }
  if (!source) {
    if (message.forward_from) source = authorName(message.forward_from);
    else if (message.forward_sender_name) source = message.forward_sender_name;
    else if (message.forward_from_chat) {
      source = message.forward_from_chat.title || message.forward_from_chat.username || '';
    }
    date = Number(message.forward_date || 0);
    sourceMessageId = Number(message.forward_from_message_id || 0);
  }
  if (!source) return '';
  const when = date ? ` · ${fmtDateTime(date, timezone)}` : '';
  const sourceId = sourceMessageId ? ` · сообщение #${sourceMessageId}` : '';
  return `Переслано от ${source}${when}${sourceId}`;
}

export function describeReply(message, timezone = 'Europe/Moscow') {
  if (!message?.reply_to_message) return '';
  const replied = message.reply_to_message;
  const author = authorName(replied.from) || (replied.from?.is_bot ? 'бот' : 'собеседник');
  const body =
    rawText(replied) ||
    MEDIA_LABELS[mediaType(replied)] ||
    '[сообщение]';
  const id = replied.message_id ? ` #${replied.message_id}` : '';
  const forward = describeForward(replied, timezone);
  const prefix = forward ? `${forward}. ` : '';
  return `Ответ на сообщение${id} от ${author}: ${prefix}«${clip(body, 500)}»`;
}

export function describeMessageContext(message, timezone = 'Europe/Moscow') {
  return [describeForward(message, timezone), describeReply(message, timezone)]
    .filter(Boolean)
    .join('\n');
}
