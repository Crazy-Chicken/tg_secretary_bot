import { api } from 'sdk';
import { APP } from '../lib/config.js';
import { claimAdmin, getSettings, updateSettings } from '../lib/settings.js';
import { clearAdminState, getAdminState, setAdminState } from '../lib/adminstate.js';
import { catchUpExpiredPauses } from '../lib/catchup.js';
import * as D from '../lib/dialogs.js';
import * as F from '../lib/flows.js';
import { sendBusinessText } from '../lib/messaging.js';
import { getUsage, listModels, normalizeBaseUrl } from '../lib/opencode.js';
import {
  clip,
  errorText,
  esc,
  isValidTimezone,
  nowSec,
  parseWorkTime,
} from '../lib/util.js';

function parseCommand(text) {
  if (!text || !text.startsWith('/')) return { cmd: '', args: '' };
  const [head, ...rest] = text.split(/\s+/);
  return { cmd: head.split('@')[0].toLowerCase(), args: rest.join(' ').trim() };
}

function isStartCommand(text) {
  return /^\/start(?:@\w+)?(?:\s|$)/i.test(String(text || '').trim());
}

async function ensureBusinessMode() {
  try {
    const me = await api.getMe();
    if (!me?.can_connect_to_business) {
      await api.setMySettings({ can_connect_to_business: true });
    }
  } catch (e) {
    console.warn('failed to enable business mode', e?.description || e?.message || e);
  }
}

function normalizePeriod(value, fallback = '24h') {
  const v = String(value || '').toLowerCase();
  if (!v) return fallback;
  if (['24h', '24', 'day', 'today', 'день', 'сутки'].includes(v)) return '24h';
  if (['7d', '7', 'week', 'неделя'].includes(v)) return '7d';
  if (['30d', '30', 'month', 'месяц'].includes(v)) return '30d';
  if (['all', 'всё', 'все', 'ever'].includes(v)) return 'all';
  return fallback;
}

function cmdList() {
  return `Доступные команды:\n/start — меню\n/stats — статистика\n/summary — сводка\n/chats — диалоги\n/ask &lt;вопрос&gt; — вопрос по переписке\n/ai on|off — включить или выключить AI\n/model — выбрать модель\n/test — проверить OpenCode\n/reply &lt;id&gt; &lt;текст&gt; — ответить в чат\n/id — ваши ID\n/help — помощь`;
}

async function sendHint(adminChatId, text) {
  await api.sendMessage({
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

async function manualReply({ adminChatId, chatRef, text, settings }) {
  let chat = await D.getChatById(Number(chatRef));
  if (!chat) chat = await D.findChatByTgChatId(Number(chatRef));
  if (!chat) {
    await sendHint(adminChatId, `⚠️ Чат <code>${esc(chatRef)}</code> не найден.`);
    return;
  }
  const connection = await D.getConnection(chat.connectionId);
  if (!connection?.isEnabled) {
    await sendHint(adminChatId, '⚠️ Подключение к аккаунту отключено.');
    return;
  }
  if (!connection.rights?.can_reply) {
    await sendHint(adminChatId, '⚠️ Нет права отвечать. Включите «Ответы на сообщения» в настройках автоматизации чатов.');
    return;
  }
  try {
    await sendBusinessText({
      connection,
      chat,
      settings,
      text,
      kind: 'owner',
      responseSec: chat.lastIncomingAt ? Math.max(0, nowSec() - chat.lastIncomingAt) : 0,
    });
    await api.sendMessage({
      chat_id: adminChatId,
      text: `✅ Отправлено в «${esc(chat.title || 'без названия')}»`,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[{ text: 'Открыть чат', callback_data: `chat:${chat.id}` }]],
      },
    });
  } catch (e) {
    await sendHint(adminChatId, `⚠️ Не удалось отправить: ${esc(errorText(e))}`);
  }
}

async function handleState({ state, text, message, settings, adminChatId, userId }) {
  const action = state.action;
  const data = state.data || {};

  switch (action) {
    case 'await_opencode_key': {
      const key = String(text || '').replace(/\s+/g, '');
      if (key.length < 15) {
        await sendHint(adminChatId, '⚠️ Ключ выглядит слишком коротким. Отправьте ключ OpenCode ещё раз или /cancel.');
        return;
      }
      try {
        await api.deleteMessage({ chat_id: adminChatId, message_id: message.message_id });
      } catch {
        // Deleting the secret message is best effort.
      }
      const updated = await updateSettings({ opencodeApiKey: key });
      await clearAdminState(userId);
      try {
        const models = await listModels(updated);
        if (!models.length) throw new Error('Список моделей пуст.');

        // The models endpoint is public, so it does not prove the key is valid.
        // /usage does: 401 means a bad key, 403 means the key is valid but the
        // workspace has no Go subscription (e.g. a pay-as-you-go key).
        let warning = '';
        try {
          await getUsage(updated);
        } catch (e) {
          if (e?.status === 401) throw e;
          if (e?.status === 403) {
            warning =
              '\n\n⚠️ Ключ сохранён, но OpenCode Go не активен для этого base URL. Если у вас pay-as-you-go, измените Base URL на <code>https://opencode.ai/inference</code>.';
          }
        }

        await sendHint(
          adminChatId,
          `✅ Ключ сохранён. Выберите модель — список отсортирован по цене.${warning}`,
        );
        await F.sendModelsScreen({ adminChatId, page: 0 });
      } catch (e) {
        if (e?.status === 401) {
          await updateSettings({ opencodeApiKey: '' });
          await sendHint(
            adminChatId,
            `❌ OpenCode не принял ключ. Проверьте его и попробуйте снова.\n\n<i>${esc(errorText(e))}</i>`,
          );
          await api.sendMessage({
            chat_id: adminChatId,
            text: 'Отправьте ключ ещё раз или нажмите «Отмена».',
            reply_markup: { inline_keyboard: [[{ text: '🔑 Ввести ключ', callback_data: 'oc:key' }, { text: '⬅️ Меню', callback_data: 'main' }]] },
          });
        } else {
          await sendHint(
            adminChatId,
            `✅ Ключ сохранён, но список моделей не загрузился.\n\n<i>${esc(errorText(e))}</i>\n\nМожно ввести ID модели вручную.`,
          );
          await api.sendMessage({
            chat_id: adminChatId,
            text: 'Что дальше?',
            reply_markup: {
              inline_keyboard: [
                [{ text: '🤖 Выбрать модель', callback_data: 'oc:models:0' }, { text: '✍️ Ввести ID', callback_data: 'oc:manual' }],
                [{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }],
              ],
            },
          });
        }
      }
      return;
    }

    case 'await_opencode_base': {
      const base = normalizeBaseUrl(text);
      if (!/^https:\/\//i.test(base)) {
        await sendHint(adminChatId, '⚠️ Нужен HTTPS-адрес. Пример: https://opencode.ai/inference/go');
        return;
      }
      await updateSettings({ opencodeBaseUrl: base });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Base URL сохранён: <code>${esc(base)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId });
      return;
    }

    case 'await_model_id': {
      const id = String(text || '').trim().split(/\s+/)[0];
      if (!id || !/^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await sendHint(adminChatId, '⚠️ Похоже, это не ID модели. Пример: deepseek-v4.1-flash');
        return;
      }
      await updateSettings({ opencodeModel: id });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Модель сохранена: <code>${esc(id)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId });
      return;
    }

    case 'await_instructions': {
      const value = clip(text, APP.maxInstructionsChars);
      await updateSettings({ instructions: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Инструкции сохранены.' : '✅ Инструкции очищены.');
      await F.sendStyleScreen({ adminChatId });
      return;
    }

    case 'await_knowledge': {
      const value = clip(text, APP.maxKnowledgeChars);
      await updateSettings({ knowledge: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ База знаний сохранена.' : '✅ База знаний очищена.');
      await F.sendStyleScreen({ adminChatId });
      return;
    }

    case 'await_signature': {
      const value = clip(text, APP.maxSignatureChars);
      await updateSettings({ signature: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Подпись сохранена.' : '✅ Подпись очищена.');
      await F.sendStyleScreen({ adminChatId });
      return;
    }

    case 'await_away_text': {
      const value = clip(text, APP.maxAwayChars);
      await updateSettings({ awayText: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Текст автоответа сохранён.');
      await F.sendScheduleScreen({ adminChatId });
      return;
    }

    case 'await_work_days': {
      const days = String(text || '')
        .split(/[,\s]+/)
        .map((x) => Number(x))
        .filter((n) => n >= 1 && n <= 7);
      if (!days.length) {
        await sendHint(adminChatId, '⚠️ Нужны номера дней от 1 до 7, например <code>1,2,3,4,5</code>.');
        return;
      }
      const unique = [...new Set(days)].sort((a, b) => a - b);
      await updateSettings({ workDays: unique.join(',') });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Дни недели: <code>${unique.join(',')}</code>`);
      await F.sendScheduleScreen({ adminChatId });
      return;
    }

    case 'await_timezone': {
      const value = String(text || '').trim();
      if (!isValidTimezone(value)) {
        await sendHint(adminChatId, '⚠️ Не знаю такой часовой пояс. Пример: Europe/Moscow, Europe/Berlin, Asia/Almaty.');
        return;
      }
      await updateSettings({ timezone: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Часовой пояс: <code>${esc(value)}</code>`);
      await F.sendScheduleScreen({ adminChatId });
      return;
    }

    case 'await_work_time': {
      const parsed = parseWorkTime(text);
      if (!parsed) {
        await sendHint(adminChatId, '⚠️ Нужен формат <code>09:00-18:00</code>.');
        return;
      }
      await updateSettings({
        workStart: parsed.start,
        workEnd: parsed.end,
        workHoursEnabled: true,
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Рабочие часы: <b>${esc(parsed.start)}–${esc(parsed.end)}</b>`);
      await F.sendScheduleScreen({ adminChatId });
      return;
    }

    case 'await_chat_instructions': {
      const chatId = Number(data.chatId || 0);
      const chat = await D.getChatById(chatId);
      if (!chat) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Чат не найден.');
        return;
      }
      const value = clip(text, APP.maxChatInstructionsChars);
      await D.updateChat(chat.id, { instructions: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Инструкция для чата сохранена.' : '✅ Инструкция для чата очищена.');
      await F.sendChatScreen({ adminChatId, chatId: chat.id });
      return;
    }

    case 'await_manual_reply': {
      const chatId = Number(data.chatId || 0);
      await clearAdminState(userId);
      await manualReply({ adminChatId, chatRef: chatId, text, settings });
      return;
    }

    default:
      await clearAdminState(userId);
      await sendHint(adminChatId, 'Состояние сброшено. Откройте /start.');
  }
}

export default async function (message) {
  if (!message?.chat || message.chat.type !== 'private') return;
  if (!message.from || message.from.is_bot) return;

  const adminChatId = message.chat.id;
  const userId = message.from.id;
  const text = String(message.text || message.caption || '').trim();

  if (isStartCommand(text)) {
    // A fresh bot needs Secretary Mode before Telegram will deliver business
    // updates. setMySettings is idempotent.
    await ensureBusinessMode();
  }

  const admin = await claimAdmin(userId);
  if (!admin) {
    const current = await getSettings();
    const text = current?.adminUserId
      ? `Это личный бот-секретарь. У вас нет доступа к настройкам.\n\nВаш Telegram ID: <code>${userId}</code>`
      : `Бот пока не привязан к аккаунту.\n\n1. В Telegram откройте <b>Настройки → Аккаунт → Автоматизация чатов</b>.\n2. Добавьте бота и разрешите ответы на сообщения.\n3. Вернитесь сюда и отправьте /start.\n\nВаш Telegram ID: <code>${userId}</code>`;
    await api.sendMessage({
      chat_id: adminChatId,
      text,
      parse_mode: 'HTML',
    });
    return;
  }

  const settings = await getSettings();
  const state = await getAdminState(userId);
  const { cmd, args } = parseCommand(text);

  // A command always exits a pending text-input flow.
  if (cmd) await clearAdminState(userId);

  if (cmd === '/cron') {
    // Internal trigger for GitHub Actions / external schedulers. Silent.
    return catchUpExpiredPauses({ limit: 5 });
  }

  if (cmd === '/cancel') {
    await clearAdminState(userId);
    await F.sendMainScreen({ adminChatId });
    return;
  }

  if (cmd === '/start') {
    await clearAdminState(userId);
    const deep = args.match(/^bizChat(-?\d+)$/i);
    if (deep) {
      const chat = await D.findChatByTgChatId(Number(deep[1]));
      if (chat) {
        await F.sendChatScreen({ adminChatId, chatId: chat.id });
        return;
      }
    }

    await F.sendMainScreen({ adminChatId });
    await catchUpExpiredPauses({ limit: 2 }).catch(() => {});

    if (
      !deep &&
      settings.autoDigestEnabled &&
      settings.opencodeApiKey &&
      nowSec() - Number(settings.lastDigestAt || 0) > 86400
    ) {
      const count = await D.countMessagesSince(nowSec() - 86400);
      if (count > 0) {
        await updateSettings({ lastDigestAt: nowSec() });
        await F.runSummary({ adminChatId, scope: 'global', period: '24h' });
      }
    }
    return;
  }

  if (cmd === '/help') {
    await F.sendHelpScreen({ adminChatId });
    return;
  }

  if (cmd === '/menu' || cmd === '/settings') {
    await clearAdminState(userId);
    await F.sendMainScreen({ adminChatId });
    await catchUpExpiredPauses({ limit: 2 }).catch(() => {});
    return;
  }

  if (cmd === '/stats') {
    await clearAdminState(userId);
    const period = normalizePeriod(args, '24h');
    await F.sendStatsScreen({ adminChatId, period });
    return;
  }

  if (cmd === '/summary' || cmd === '/digest') {
    await clearAdminState(userId);
    if (cmd === '/digest') {
      await F.runSummary({ adminChatId, scope: 'global', period: '24h' });
    } else if (!args) {
      await F.sendSummaryMenu({ adminChatId });
    } else {
      await F.runSummary({ adminChatId, scope: 'global', period: normalizePeriod(args, '24h') });
    }
    return;
  }

  if (cmd === '/chats') {
    await clearAdminState(userId);
    await F.sendChatsScreen({ adminChatId, page: 0 });
    await catchUpExpiredPauses({ limit: 2 }).catch(() => {});
    return;
  }

  if (cmd === '/chat') {
    await clearAdminState(userId);
    const chatId = Number(args.split(/\s+/)[0]);
    if (!chatId) {
      await sendHint(adminChatId, 'Использование: <code>/chat &lt;id&gt;</code>. ID виден в списке чатов.');
      return;
    }
    await F.sendChatScreen({ adminChatId, chatId });
    return;
  }

  if (cmd === '/ask') {
    await clearAdminState(userId);
    if (!args) {
      await sendHint(adminChatId, 'Использование: <code>/ask кто ждёт ответа?</code>');
      return;
    }
    await F.runAsk({ adminChatId, question: args });
    return;
  }

  if (cmd === '/test') {
    await F.runTest({ adminChatId });
    return;
  }

  if (cmd === '/model') {
    await clearAdminState(userId);
    if (args) {
      const id = args.split(/\s+/)[0];
      if (!/^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await sendHint(adminChatId, '⚠️ Неверный ID модели.');
        return;
      }
      await updateSettings({ opencodeModel: id });
      await sendHint(adminChatId, `✅ Модель: <code>${esc(id)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId });
    } else {
      await F.sendModelsScreen({ adminChatId, page: 0 });
    }
    return;
  }

  if (cmd === '/oc' || cmd === '/opencode') {
    await clearAdminState(userId);
    await F.sendOpenCodeScreen({ adminChatId });
    return;
  }

  if (cmd === '/ai') {
    await clearAdminState(userId);
    const value = String(args || '').toLowerCase();
    const next = value === 'on' ? true : value === 'off' ? false : !settings.aiEnabled;
    await updateSettings({ aiEnabled: next });
    await F.sendMainScreen({ adminChatId });
    return;
  }

  if (cmd === '/reply') {
    await clearAdminState(userId);
    const m = args.match(/^(-?\d+)\s+([\s\S]+)$/);
    if (!m) {
      await sendHint(adminChatId, 'Использование: <code>/reply &lt;id&gt; &lt;текст&gt;</code>');
      return;
    }
    await manualReply({ adminChatId, chatRef: m[1], text: m[2], settings });
    return;
  }

  if (cmd === '/pause' || cmd === '/resume') {
    await clearAdminState(userId);
    const m = args.match(/^(-?\d+)(?:\s+(\d+))?$/);
    if (!m) {
      await sendHint(adminChatId, 'Использование: <code>/pause &lt;id&gt; [минуты]</code>');
      return;
    }
    let chat = await D.getChatById(Number(m[1]));
    if (!chat) chat = await D.findChatByTgChatId(Number(m[1]));
    if (!chat) {
      await sendHint(adminChatId, '⚠️ Чат не найден.');
      return;
    }
    if (cmd === '/resume') {
      await D.updateChat(chat.id, { pausedUntil: 0 });
      if (chat.isEnabled) {
        const pending = await D.getUnansweredIncoming(chat.id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, chatId: chat.id, force: false });
        }
      }
    } else {
      const minutes = Math.max(1, Math.min(10080, Number(m[2] || 60)));
      await D.updateChat(chat.id, { pausedUntil: nowSec() + minutes * 60 });
    }
    await F.sendChatScreen({ adminChatId, chatId: chat.id });
    return;
  }

  if (cmd === '/id') {
    await api.sendMessage({
      chat_id: adminChatId,
      text: `Ваш Telegram ID: <code>${userId}</code>\nID этого чата: <code>${adminChatId}</code>\nID администратора в настройках: <code>${esc(String(settings.adminUserId || '—'))}</code>`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (cmd) {
    await sendHint(adminChatId, `Не знаю такую команду.\n\n${cmdList()}`);
    return;
  }

  if (state) {
    await handleState({
      state,
      text,
      message,
      settings,
      adminChatId,
      userId,
    });
    return;
  }

  await api.sendMessage({
    chat_id: adminChatId,
    text: `Выберите действие в меню или отправьте команду.\n\n${cmdList()}`,
    parse_mode: 'HTML',
    reply_markup: {
      inline_keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
    },
  });
}
