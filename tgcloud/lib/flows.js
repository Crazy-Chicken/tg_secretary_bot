import { api } from 'sdk';
import { APP, PERIODS } from './config.js';
import * as D from './dialogs.js';
import { getSettings } from './settings.js';
import { getUsage, listModels } from './opencode.js';
import { askAboutDialogs, runConnectionTest, summarize } from './ai.js';
import { retryUnread } from './retry.js';
import { showScreen } from './screens.js';
import * as ui from './ui.js';
import {
  clip,
  errorText,
  esc,
  fmtDuration,
  isWithinWorkHours,
} from './util.js';

export async function sendMainScreen({ adminChatId, messageId, edit = false }) {
  const s = await getSettings();
  const [connections, chatsCount, waiting, me] = await Promise.all([
    D.listConnections(),
    D.countChats(),
    D.countWaitingChats(),
    api.getMe().catch(() => null),
  ]);
  const screen = ui.mainScreen({
    s,
    connections,
    chatsCount,
    waiting,
    businessReady: me ? Boolean(me.can_connect_to_business) : undefined,
  });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

export async function sendStyleScreen({ adminChatId, messageId, edit = false }) {
  const s = await getSettings();
  return showScreen({ chatId: adminChatId, messageId, screen: ui.styleScreen(s), edit });
}

export async function sendChatsScreen({ adminChatId, messageId, page = 0, edit = false }) {
  const pageSize = 6;
  const safePage = Math.max(0, Number(page) || 0);
  const [chats, total, waiting] = await Promise.all([
    D.listChats(pageSize, safePage * pageSize),
    D.countChats(),
    D.countWaitingChats(),
  ]);
  const screen = ui.chatsScreen({ chats, page: safePage, total, waiting });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

export async function sendChatScreen({ adminChatId, messageId, chatId, edit = false }) {
  const chat = await D.getChatById(chatId);
  if (!chat) {
    return sendMainScreen({ adminChatId, messageId, edit });
  }
  const [s, stats, recent, pending] = await Promise.all([
    getSettings(),
    D.statsChat(chat.id, '7d'),
    D.getHistory(chat.id, 5),
    D.getUnansweredIncoming(chat.id),
  ]);
  const screen = ui.chatScreen({
    s,
    chat,
    stats,
    recent,
    hasUnanswered: Boolean(pending),
  });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

export async function sendStatsScreen({ adminChatId, messageId, period = '24h', edit = false }) {
  const key = PERIODS[period] ? period : '24h';
  const stats = await D.statsGlobal(key);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.statsScreen({ stats, period: key }),
    edit,
  });
}

export async function sendSummaryMenu({ adminChatId, messageId, edit = false }) {
  const last = await D.latestSummary('global', 0);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.summaryMenu({ last }),
    edit,
  });
}

export async function sendOpenCodeScreen({ adminChatId, messageId, edit = false, withUsage = false }) {
  const s = await getSettings();
  let usage = null;
  let usageError = '';
  if (withUsage && s.opencodeApiKey) {
    try {
      usage = await getUsage(s);
    } catch (e) {
      usageError = errorText(e);
    }
  }
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.opencodeScreen({ s, usage, usageError }),
    edit,
  });
}

export async function sendModelsScreen({ adminChatId, messageId, page = 0, edit = false }) {
  const s = await getSettings();
  let models = [];
  let error = '';
  try {
    models = await listModels(s);
  } catch (e) {
    error = errorText(e);
  }
  if (!models.length) {
    models = APP.fallbackModels.map((m) => ({
      ...m,
      training: false,
      limitedRegions: false,
      context: 0,
      monthlyUsage: null,
    }));
  }

  // A secretary sees personal messages. Hide models that train on request
  // data by default; the remaining list is still sorted by price.
  const safeModels = models.filter((m) => !m.training);
  if (safeModels.length) models = safeModels;

  models.sort(
    (a, b) =>
      (a.input ?? 999) - (b.input ?? 999) ||
      (a.output ?? 999) - (b.output ?? 999) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.modelsScreen({
      models,
      page: Number(page) || 0,
      current: s.opencodeModel,
      recommended: APP.recommendedModel,
      error,
    }),
    edit,
  });
}

export async function sendNotificationsScreen({ adminChatId, messageId, edit = false }) {
  const s = await getSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.notificationsScreen(s),
    edit,
  });
}

export async function sendLimitsScreen({ adminChatId, messageId, edit = false }) {
  const s = await getSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.limitsScreen(s),
    edit,
  });
}

export async function sendScheduleScreen({ adminChatId, messageId, edit = false }) {
  const s = await getSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.scheduleScreen({ s, workingNow: isWithinWorkHours(s) }),
    edit,
  });
}

export async function sendDataScreen({ adminChatId, messageId, edit = false }) {
  const [s, counts] = await Promise.all([getSettings(), D.countsOverview()]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.dataScreen({ s, counts }),
    edit,
  });
}

export async function sendHelpScreen({ adminChatId, messageId, edit = false }) {
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.helpScreen(),
    edit,
  });
}

export async function runSummary({ adminChatId, scope = 'global', chatId = 0, period = '24h' }) {
  const s = await getSettings();
  if (!s.opencodeApiKey) {
    return showScreen({
      chatId: adminChatId,
      screen: {
        text: '⚠️ <b>Сначала настройте OpenCode</b>\n\nБез API-ключа AI не сможет собрать сводку.',
        keyboard: [[{ text: '⚙️ Настроить', callback_data: 'oc:key' }, { text: '🏠 Меню', callback_data: 'main' }]],
      },
    });
  }

  let chatRow = null;
  if (scope === 'chat') {
    chatRow = await D.getChatById(chatId);
    if (!chatRow) {
      return showScreen({
        chatId: adminChatId,
        screen: {
          text: '⚠️ Чат не найден.',
          keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
        },
      });
    }
  }

  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '📝 Собираю сводку…',
    parse_mode: 'HTML',
  });

  try {
    const res = await summarize({ settings: s, scope, chat: chatRow, period });
    const header =
      scope === 'chat'
        ? `📝 <b>Сводка по чату</b>\n<i>${esc(chatRow.title || 'Без имени')} · ${esc(res.periodLabel)}</i>`
        : `📝 <b>Сводка по диалогам</b>\n<i>${esc(res.periodLabel)}</i>`;
    const body = res.empty
      ? `За ${esc(res.periodLabel)} сообщений нет.`
      : `${header}\n<i>${res.chatsCount} чатов · ${res.messagesCount} сообщений</i>\n\n${esc(res.text)}`;
    const keyboard =
      scope === 'chat'
        ? [
            [
              { text: '⬅️ К чату', callback_data: `chat:${chatRow.id}` },
              { text: '🏠 Меню', callback_data: 'main' },
            ],
            [{ text: 'Ещё за 24 часа', callback_data: `sum:chat24:${chatRow.id}` }],
          ]
        : [
            [
              { text: '⬅️ К сводкам', callback_data: 'sum:menu' },
              { text: '🏠 Меню', callback_data: 'main' },
            ],
          ];

    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: body,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard },
    });
    return res;
  } catch (e) {
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `⚠️ <b>Не удалось собрать сводку</b>\n\n${esc(errorText(e))}`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '⚙️ OpenCode', callback_data: 'oc:menu' },
            { text: '🏠 Меню', callback_data: 'main' },
          ],
        ],
      },
    });
    return null;
  }
}

export async function runUnreadReply({ adminChatId, chatId, force = true }) {
  const chat = await D.getChatById(chatId);
  if (!chat) {
    return showScreen({
      chatId: adminChatId,
      screen: {
        text: '⚠️ Чат не найден.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
    });
  }

  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '🤖 Отвечаю на непрочитанное сообщение…',
    parse_mode: 'HTML',
  });

  let res;
  try {
    res = await retryUnread({ chatId: chat.id, force });
  } catch (e) {
    res = { ok: false, reason: 'error', error: e };
  }

  const reasons = {
    chat_not_found: 'Чат не найден.',
    connection_off: 'Подключение к аккаунту отключено. Переподключите бота в настройках автоматизации чатов.',
    no_rights: 'Нет права отвечать. Включите «Ответы на сообщения» в настройках автоматизации чатов.',
    ai_off: 'AI выключен глобально. Включите его в главном меню.',
    no_key: 'Сначала настройте OpenCode: добавьте API-ключ и выберите модель.',
    chat_off: 'AI выключен в этом чате. Включите его и попробуйте снова.',
    paused: 'Чат на паузе. Снимите паузу и попробуйте снова.',
    off_hours: 'Сейчас нерабочее время. Нажмите «Ответить сейчас», чтобы проигнорировать расписание.',
    limit: 'Достигнут дневной лимит AI-ответов. Лимиты можно изменить в настройках.',
    too_old: 'Сообщение старше 24 часов — Telegram не разрешит ответить на него.',
    media: 'AI не отвечает на вложения без текста. Владельцу отправлена эскалация.',
    skipped: 'AI решил не отвечать: спам или сообщение не требует ответа.',
    escalated: 'AI передал вопрос владельцу. Ответ в чат не отправлен.',
    nothing: 'Нет сообщений, на которые AI ещё не ответил.',
    ai_error: 'Не удалось получить ответ от OpenCode. Проверьте ключ, модель и лимиты.',
    send_failed: 'Не удалось отправить ответ в чат. Проверьте подключение и право отвечать.',
    error: 'Неожиданная ошибка. Попробуйте ещё раз.',
  };

  let text;
  if (res.ok) {
    text = `✅ <b>Ответ отправлен</b>\n\n${esc(clip(res.reply, 2800))}`;
    if (res.result?.needsHuman) {
      text += '\n\n⚠️ AI отметил, что вам стоит подключиться к диалогу.';
    }
  } else {
    const base = reasons[res.reason] || 'Не удалось обработать сообщение.';
    const details = res.error ? `\n\n<i>${esc(errorText(res.error))}</i>` : '';
    text = `⚠️ <b>Не удалось ответить</b>\n\n${base}${details}`;
  }

  const payload = {
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [
        [
          { text: 'Открыть чат', callback_data: `chat:${chat.id}` },
          { text: '🏠 Меню', callback_data: 'main' },
        ],
      ],
    },
  };
  try {
    await api.editMessageText({
      ...payload,
      message_id: placeholder.message_id,
    });
  } catch {
    await api.sendMessage(payload);
  }
  return res;
}

export async function runAsk({ adminChatId, question }) {
  const s = await getSettings();
  if (!s.opencodeApiKey) {
    return showScreen({
      chatId: adminChatId,
      screen: {
        text: '⚠️ <b>Сначала настройте OpenCode</b>',
        keyboard: [[{ text: '⚙️ Настроить', callback_data: 'oc:key' }, { text: '🏠 Меню', callback_data: 'main' }]],
      },
    });
  }
  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '💭 Ищу ответ по переписке…',
    parse_mode: 'HTML',
  });
  try {
    const res = await askAboutDialogs({ settings: s, question });
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `❓ <b>Ответ по переписке</b>\n\n${esc(clip(res.text, 3300))}`,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [
          [
            { text: '📝 Сводка', callback_data: 'sum:menu' },
            { text: '🏠 Меню', callback_data: 'main' },
          ],
        ],
      },
    });
  } catch (e) {
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `⚠️ <b>Не удалось ответить</b>\n\n${esc(errorText(e))}`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }, { text: '🏠 Меню', callback_data: 'main' }],
        ],
      },
    });
  }
}

export async function runTest({ adminChatId }) {
  const s = await getSettings();
  if (!s.opencodeApiKey) {
    return showScreen({
      chatId: adminChatId,
      screen: {
        text: '⚠️ <b>API-ключ OpenCode не задан</b>',
        keyboard: [[{ text: '🔑 Добавить ключ', callback_data: 'oc:key' }]],
      },
    });
  }
  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '🧪 Проверяю OpenCode…',
    parse_mode: 'HTML',
  });
  try {
    const res = await runConnectionTest(s);
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `✅ <b>Связь с OpenCode есть</b>\n\nМодель: <code>${esc(res.model)}</code>\nЗадержка: <b>${fmtDuration(res.latencyMs / 1000)}</b>\nОтвет: ${esc(clip(res.text, 200))}`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }, { text: '🏠 Меню', callback_data: 'main' }],
        ],
      },
    });
  } catch (e) {
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `❌ <b>Не удалось подключиться</b>\n\n${esc(errorText(e))}`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🔑 Проверить ключ', callback_data: 'oc:key' }, { text: '🌐 Base URL', callback_data: 'oc:base' }],
          [{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }],
        ],
      },
    });
  }
}
