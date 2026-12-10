import { api } from 'sdk';
import { APP } from '../lib/config.js';
import { effectiveSettings, getGlobalSettings } from '../lib/settings.js';
import { ensureUser, getUserById } from '../lib/users.js';
import {
  acquireChatAiLock,
  getConnection,
  hasMessage,
  insertMessage,
  maybeCleanup,
  releaseChatAiLock,
  upsertChatFromMessage,
  upsertConnection,
} from '../lib/dialogs.js';
import { sendBusinessText } from '../lib/messaging.js';
import { maybeLimitNotice, maybeNotifyError, notifyAiReply } from '../lib/notify.js';
import { runUnansweredBatch } from '../lib/reply-runner.js';
import { describeForward, describeReply } from '../lib/telegram-context.js';
import {
  clip,
  displayText,
  isWithinWorkHours,
  mediaFileId,
  mediaType,
  nowSec,
  rawText,
} from '../lib/util.js';

async function refreshConnection(bcId) {
  try {
    const fresh = await api.getBusinessConnection({ business_connection_id: bcId });
    const user = fresh?.user?.id ? await ensureUser(fresh.user) : null;
    await upsertConnection(fresh, user?.id || 0);
    return { connection: await getConnection(bcId), user };
  } catch (e) {
    console.warn('failed to refresh business connection', e?.description || e?.message || e);
    return { connection: null, user: null };
  }
}

async function handleOffHours({ user, settings, connection, chat }) {
  if (settings.offHoursMode !== 'away' || !settings.awayText) return;
  const now = nowSec();
  if (Number(chat.lastAwayAt || 0) > now - APP.awayCooldownHours * 3600) return;
  try {
    await sendBusinessText({
      connection,
      chat,
      settings,
      text: settings.awayText,
      kind: 'away',
    });
  } catch (e) {
    console.warn('failed to send away message', e?.description || e?.message || e);
  }
}

export default async function (message) {
  const bcId = message?.business_connection_id;
  if (!bcId || !message?.chat) return;
  if (message.sender_business_bot) return; // our own/other bot's outgoing message
  if (message.from?.is_bot) return;

  let connection = await getConnection(bcId);
  let user = connection?.appUserId ? await getUserById(connection.appUserId) : null;
  if (!connection || !connection.isEnabled || !connection.rights || !user) {
    const fresh = await refreshConnection(bcId);
    connection = fresh.connection;
    user = fresh.user;
  }
  if (!connection?.isEnabled || !user) return;

  const settings = await effectiveSettings(user.id);
  const global = await getGlobalSettings();
  if (!settings) return;

  const isOwner = Boolean(message.from?.id && Number(message.from.id) === Number(connection.userId));
  const direction = isOwner ? 'owner' : 'in';

  const raw = rawText(message);
  const media = mediaType(message);
  if (!raw && !media) return;

  const tgChatId = message.chat.id;
  if (await hasMessage(connection.id, tgChatId, message.message_id)) return;

  const chat = await upsertChatFromMessage(connection, message, direction, settings);
  if (!chat) return;

  const fromName =
    [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') ||
    message.from?.username ||
    '';
  const storedText = raw || displayText(message);
  const replyContext = describeReply(message, settings.timezone);
  const forwardContext = describeForward(message, settings.timezone);

  const insertedId = await insertMessage({
    appUserId: user.id,
    connectionId: connection.id,
    chatId: chat.id,
    tgChatId,
    tgMessageId: message.message_id,
    direction,
    text: clip(storedText, 4000),
    media,
    mediaFileId: mediaFileId(message),
    mediaName: message.document?.file_name || '',
    mediaMime: message.document?.mime_type || '',
    mediaSize: message.document?.file_size || 0,
    replyContext,
    forwardContext,
    fromUserId: message.from?.id || 0,
    fromName,
    createdAt: message.date || nowSec(),
  });
  if (!insertedId) return;

  // Owner wrote manually: the chat is paused for a while, no AI reply.
  if (direction === 'owner') return;

  await maybeCleanup(settings, user.id);

  if (user.isBlocked) {
    await maybeLimitNotice(user, 'blocked', chat);
    return;
  }
  if (!settings.aiEnabled) return;
  if (!settings.opencodeApiKey) {
    await maybeNotifyError(
      user,
      settings,
      new Error('OpenCode не настроен администратором. AI не может отвечать.'),
      chat,
    );
    return;
  }
  if (!connection.rights?.can_reply) return;
  if (!chat.isEnabled) return;

  const now = nowSec();
  if (Number(chat.pausedUntil || 0) > now) return;

  if (!isWithinWorkHours(settings)) {
    await handleOffHours({ user, settings, connection, chat });
    return;
  }

  if (!(await acquireChatAiLock(chat.id))) return;

  let run;
  try {
    run = await runUnansweredBatch({
      chat,
      connection,
      user,
      settings,
      global,
      force: false,
    });
  } finally {
    await releaseChatAiLock(chat.id);
  }

  if (run?.ok && run.reply) {
    await notifyAiReply(user, settings, chat, run.reply).catch(() => {});
  }
}
