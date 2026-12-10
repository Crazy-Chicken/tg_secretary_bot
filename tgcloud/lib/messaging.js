import { api } from 'sdk';
import {
  countIncomingAfterId,
  insertMessage,
  touchChatOutgoing,
  updateChat,
} from './dialogs.js';
import { clip, nowSec } from './util.js';
import { markdownForTelegram } from './markdown.js';

export async function sendBusinessText({
  connection,
  chat,
  settings,
  text,
  kind = 'ai',
  responseSec = 0,
  tokensIn = 0,
  tokensOut = 0,
  latencyMs = 0,
  aiAction = '',
  answeredMessageId = 0,
}) {
  if (!connection?.rights?.can_reply) {
    const error = new Error('У бота нет права отвечать в этом подключении. Включите «Ответы на сообщения» в настройках автоматизации чатов.');
    error.code = 'NO_REPLY_RIGHT';
    throw error;
  }

  const body = clip(text, 4000);
  if (!body) throw new Error('Пустой текст ответа.');

  const rendered =
    kind === 'ai' && settings?.markdownEnabled !== false
      ? markdownForTelegram(body)
      : { text: body };
  const sent = await api.sendMessage({
    chat_id: chat.tgChatId,
    business_connection_id: connection.id,
    text: rendered.text,
    ...(rendered.parse_mode ? { parse_mode: rendered.parse_mode } : {}),
    link_preview_options: { is_disabled: true },
  });

  try {
    await touchChatOutgoing(chat.id, kind, body, settings);
    if (kind === 'ai' && answeredMessageId) {
      // Keep messages that arrived while the AI was thinking unread.
      const newer = await countIncomingAfterId(chat.id, answeredMessageId);
      if (newer > 0) await updateChat(chat.id, { unreadCount: newer });
    }
    await insertMessage({
      appUserId: connection.appUserId || chat.appUserId || 0,
      connectionId: connection.id,
      chatId: chat.id,
      tgChatId: chat.tgChatId,
      tgMessageId: sent.message_id,
      direction: kind === 'owner' ? 'owner' : 'ai',
      text: body,
      fromUserId: connection.userId,
      fromName: connection.ownerName || '',
      aiAction: kind === 'away' ? 'away' : aiAction || (kind === 'owner' ? 'manual' : ''),
      tokensIn,
      tokensOut,
      latencyMs,
      responseSec,
      createdAt: nowSec(),
    });
  } catch (e) {
    console.error('failed to save outgoing business message', e);
  }

  return sent;
}
