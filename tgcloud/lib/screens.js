import { api } from 'sdk';
import { esc, splitText } from './util.js';

function markup(keyboard) {
  if (!keyboard || !keyboard.length) return undefined;
  return { inline_keyboard: keyboard };
}

export async function showScreen({ chatId, messageId, screen, edit = false }) {
  const text = String(screen?.text || '').trim();
  const chunks = splitText(text, 3900);
  const base = {
    chat_id: chatId,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  };

  if (edit && messageId) {
    try {
      return await api.editMessageText({
        ...base,
        message_id: messageId,
        text: chunks[0],
        reply_markup: markup(screen.keyboard),
      });
    } catch (e) {
      // The message can be too old, already deleted, or unchanged. Fall through
      // to sending a fresh one.
    }
  }

  let first = null;
  for (let i = 0; i < chunks.length; i += 1) {
    const sent = await api.sendMessage({
      ...base,
      text: chunks[i],
      reply_markup: i === chunks.length - 1 ? markup(screen.keyboard) : undefined,
    });
    if (!first) first = sent;
  }
  return first;
}

export async function sendNotice(chatId, text, keyboard) {
  return showScreen({
    chatId,
    screen: {
      text: `<b>${esc('Секретарь')}</b>\n\n${text}`,
      keyboard,
    },
  });
}
