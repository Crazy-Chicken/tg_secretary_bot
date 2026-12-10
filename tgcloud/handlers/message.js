import { api } from 'sdk';
import { APP } from '../lib/config.js';
import {
  effectiveSettings,
  getGlobalSettings,
  getUserSettings,
  updateGlobalSettings,
  updateUserSettings,
} from '../lib/settings.js';
import { clearAdminState, getAdminState, setAdminState } from '../lib/adminstate.js';
import { catchUpExpiredPauses } from '../lib/catchup.js';
import { addMemory } from '../lib/memory.js';
import { createReminder, parseReminderInput } from '../lib/reminders.js';
import { createTask } from '../lib/tasks.js';
import {
  appendAssistantMessage,
  clearAssistantHistory,
  runOwnerAssistant,
} from '../lib/owner-assistant.js';
import { readDocument } from '../lib/documents.js';
import { describeImage } from '../lib/vision.js';
import { describeMessageContext } from '../lib/telegram-context.js';
import { markdownForTelegram } from '../lib/markdown.js';
import { validateCalendarUrl } from '../lib/calendar.js';
import * as D from '../lib/dialogs.js';
import * as F from '../lib/flows.js';
import { sendBusinessText } from '../lib/messaging.js';
import { getUsage, listModels, normalizeBaseUrl } from '../lib/opencode.js';
import {
  createMcpServer,
  getMcpServer,
  parseMcpHeaders,
  refreshMcpTools,
  updateMcpServer,
  validateMcpUrl,
} from '../lib/mcp.js';
import {
  ensureUser,
  getUserByTgId,
  isAdmin,
  roleLabel,
} from '../lib/users.js';
import {
  clip,
  errorText,
  esc,
  isValidTimezone,
  mediaFileId,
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

function cmdList(user) {
  const admin = isAdmin(user);
  return `Доступные команды:
/start — меню
/stats — статистика
/summary — сводка
/chats — диалоги
/ask &lt;вопрос&gt; — вопрос по переписке
/assistant — чат с личным ассистентом
/mode — режим ответов и эскалация
/tools — инструменты, память, календарь
/memory — память ассистента
/remind &lt;когда&gt; &lt;текст&gt; — напоминание
/reminders — список напоминаний
/tasks — задачи
/task &lt;текст&gt; — добавить задачу
/ai on|off — включить или выключить AI
/limits — ${admin ? 'общие лимиты' : 'мои лимиты'}
/reply &lt;id&gt; &lt;текст&gt; — ответить в чат
/id — ваши ID
/help — помощь${admin ? '\n/users — пользователи\n/user &lt;tg_id&gt; — карточка пользователя\n/model — модель OpenCode\n/test — проверить OpenCode' : ''}`;
}

async function sendHint(adminChatId, text) {
  await api.sendMessage({
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

async function manualReply({ adminChatId, chatRef, text, user }) {
  const admin = isAdmin(user);
  let chat = await D.getChatById(Number(chatRef));
  if (!chat) chat = await D.findChatByTgChatId(Number(chatRef), admin ? 0 : user.id);
  if (!chat || (!admin && Number(chat.appUserId) !== Number(user.id))) {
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
  const ownerSettings = await effectiveSettings(chat.appUserId || user.id);
  try {
    await sendBusinessText({
      connection,
      chat,
      settings: ownerSettings,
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

async function handleOwnerDocument({
  message,
  user,
  state,
  adminChatId,
  userId,
  globalSettings,
}) {
  const doc = message.document;
  if (!doc?.file_id) {
    await sendHint(adminChatId, '⚠️ Не удалось получить документ.');
    return;
  }
  if (state && state.action !== 'owner_assistant') {
    await sendHint(
      adminChatId,
      '⚠️ Сейчас бот ждёт текстовый ввод. Завершите его командой /cancel и отправьте документ снова.',
    );
    return;
  }
  const name = doc.file_name || 'документ';
  const size = Number(doc.file_size || 0);
  if (size > 15 * 1024 * 1024) {
    await sendHint(adminChatId, '⚠️ Документ больше 15 МБ — такой файл не обрабатывается.');
    return;
  }
  await api.sendChatAction({ chat_id: adminChatId, action: 'typing' }).catch(() => {});
  const started = Date.now();
  try {
    const bytes = await api.getFileContent(doc.file_id);
    const result = await readDocument({
      bytes,
      name,
      mime: doc.mime_type || '',
      maxChars: 60000,
    });
    await D.recordAiRun({
      appUserId: user.id,
      kind: 'document',
      model: 'local-document-reader',
      latencyMs: Date.now() - started,
      ok: true,
    });
    const clipped =
      result.text.length > 15000
        ? `${result.text.slice(0, 15000)}\n…[текст обрезан]`
        : result.text;
    const caption = String(message.caption || '').trim();
    const settings = await effectiveSettings(user.id);
    const context = describeMessageContext(message, settings.timezone);
    await appendAssistantMessage(
      user.id,
      'user',
      `${context ? `${context}\n\n` : ''}Документ «${name}» (${result.kind}, ${result.chars} символов)${caption ? `\nПодпись: ${caption}` : ''}:\n${clipped}`,
    );
    await setAdminState(userId, 'owner_assistant', {});
    const response = await runOwnerAssistant({
      user,
      settings,
      global: globalSettings,
      text: caption
        ? `Владелец прислал документ с подписью: «${caption}». Кратко опиши документ и ответь на подпись, если это вопрос.`
        : 'Кратко опиши, что это за документ, и предложи, что с ним можно сделать.',
    });
    if (response.ok) {
      const rendered = markdownForTelegram(response.text);
      const body = rendered.parse_mode ? rendered.text : esc(response.text);
      await api.sendMessage({
        chat_id: adminChatId,
        text: `📄 <b>${esc(name)}</b>\n\n${body}`,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    } else {
      await sendHint(
        adminChatId,
        `📄 Документ прочитан: <b>${esc(name)}</b>, ${result.chars} символов. Задайте вопрос в чате с ассистентом.`,
      );
    }
  } catch (e) {
    await D.recordAiRun({
      appUserId: user.id,
      kind: 'document',
      model: 'local-document-reader',
      latencyMs: Date.now() - started,
      ok: false,
      error: e?.message || String(e),
    });
    await sendHint(
      adminChatId,
      `⚠️ Не удалось прочитать документ: ${esc(errorText(e))}\n\nПоддерживаются TXT, MD, CSV, JSON, XML, HTML, RTF, DOCX, XLSX, PPTX, ODT/ODS/ODP и PDF.`,
    );
  }
}

async function handleOwnerPhoto({
  message,
  user,
  state,
  adminChatId,
  userId,
  globalSettings,
}) {
  if (state && state.action !== 'owner_assistant') {
    await sendHint(
      adminChatId,
      '⚠️ Сейчас бот ждёт текстовый ввод. Завершите его командой /cancel и отправьте фото снова.',
    );
    return;
  }
  const fileId = mediaFileId(message);
  if (!fileId) {
    await sendHint(adminChatId, '⚠️ Не удалось получить фото.');
    return;
  }
  await api.sendChatAction({ chat_id: adminChatId, action: 'typing' }).catch(() => {});
  try {
    const settings = await effectiveSettings(user.id);
    const description = await describeImage({
      settings,
      message: { id: message.message_id, mediaFileId: fileId },
      appUserId: user.id,
      chatId: 0,
    });
    const caption = String(message.caption || '').trim();
    const context = describeMessageContext(message, settings.timezone);
    await appendAssistantMessage(
      user.id,
      'user',
      `${context ? `${context}\n\n` : ''}Фото${caption ? `\nПодпись: ${caption}` : ''}:\n${description}`,
    );
    await setAdminState(userId, 'owner_assistant', {});
    const response = await runOwnerAssistant({
      user,
      settings,
      global: globalSettings,
      text: caption
        ? `Владелец прислал фото с подписью: «${caption}». Опиши фото и ответь на подпись.`
        : 'Опиши, что на фото, и предложи, что с ним можно сделать.',
    });
    if (response.ok) {
      const rendered = markdownForTelegram(response.text);
      await api.sendMessage({
        chat_id: adminChatId,
        text: rendered.text,
        ...(rendered.parse_mode ? { parse_mode: rendered.parse_mode } : {}),
        link_preview_options: { is_disabled: true },
      });
    } else {
      await sendHint(adminChatId, '📷 Фото распознано. Задайте вопрос в чате с ассистентом.');
    }
  } catch (e) {
    await sendHint(
      adminChatId,
      `⚠️ Не удалось распознать фото: ${esc(errorText(e))}\n\nАдминистратор может выбрать модель для фото в ⚙️ OpenCode → 🖼 Модель фото.`,
    );
  }
}

async function handleState({
  state,
  text,
  message,
  user,
  userSettings,
  globalSettings,
  adminChatId,
  userId,
}) {
  const action = state.action;
  const data = state.data || {};
  const admin = isAdmin(user);

  switch (action) {
    case 'await_opencode_key': {
      if (!admin) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Недостаточно прав.');
        return;
      }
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
      const updated = await updateGlobalSettings({ opencodeApiKey: key });
      await clearAdminState(userId);
      try {
        const models = await listModels(updated);
        if (!models.length) throw new Error('Список моделей пуст.');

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
        await F.sendModelsScreen({ adminChatId, user, page: 0 });
      } catch (e) {
        if (e?.status === 401) {
          await updateGlobalSettings({ opencodeApiKey: '' });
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

    case 'await_context_presets': {
      if (!admin) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Недостаточно прав.');
        return;
      }
      const values = String(text || '')
        .split(/[,\s]+/)
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 200);
      const unique = [...new Set(values)].sort((a, b) => a - b);
      if (unique.length < 2 || unique.length > 8) {
        await sendHint(adminChatId, '⚠️ Нужно от 2 до 8 чисел от 1 до 200. Пример: 12,24,48,96');
        return;
      }
      const global = await getGlobalSettings();
      const defaultContext = unique.includes(Number(global.maxContextMessages))
        ? Number(global.maxContextMessages)
        : unique[0];
      await updateGlobalSettings({
        contextMessagePresets: unique.join(','),
        maxContextMessages: defaultContext,
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Пресеты сохранены: ${unique.join(', ')}`);
      await F.sendAdminContextScreen({ adminChatId, user });
      return;
    }

    case 'await_mcp_url': {
      const check = validateMcpUrl(text);
      if (!check.ok) {
        await sendHint(adminChatId, `⚠️ ${esc(check.error)}\n\nОтправьте другой URL или /cancel.`);
        return;
      }
      const host = check.url.replace(/^https:\/\//i, '').split(/[/:?#]/)[0];
      const serverId = await createMcpServer(user.id, {
        name: host || 'MCP',
        url: check.url,
        headers: {},
      });
      if (!serverId) {
        await sendHint(adminChatId, '⚠️ Не удалось сохранить MCP-сервер.');
        return;
      }
      await clearAdminState(userId);
      let note = '';
      try {
        const server = await getMcpServer(serverId, user.id);
        const result = await refreshMcpTools(server);
        note = `\nИнструментов найдено: <b>${result.tools.length}</b>.`;
      } catch (e) {
        note = `\n⚠️ Сервер сохранён, но инструменты не загрузились: <i>${esc(errorText(e))}</i>`;
      }
      await sendHint(adminChatId, `✅ MCP-сервер добавлен.${note}`);
      await F.sendMcpServerScreen({ adminChatId, serverId, user });
      return;
    }

    case 'await_mcp_headers': {
      const serverId = Number(data.serverId || 0);
      const server = serverId ? await getMcpServer(serverId, user.id) : null;
      if (!server) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ MCP-сервер не найден.');
        return;
      }
      let headers = {};
      if (String(text || '').trim() !== '-') {
        try {
          headers = parseMcpHeaders(text);
        } catch (e) {
          await sendHint(adminChatId, `⚠️ ${esc(e.message || e)}\n\nОтправьте заголовки ещё раз или /cancel.`);
          return;
        }
      }
      await updateMcpServer(server.id, user.id, {
        headers,
        sessionId: '',
        sessionAt: 0,
      });
      await clearAdminState(userId);
      let note = '';
      try {
        const fresh = await getMcpServer(server.id, user.id);
        const result = await refreshMcpTools(fresh);
        note = `\nИнструментов найдено: <b>${result.tools.length}</b>.`;
      } catch (e) {
        note = `\n⚠️ Заголовки сохранены, но инструменты не загрузились: <i>${esc(errorText(e))}</i>`;
      }
      await sendHint(adminChatId, `✅ Заголовки MCP сохранены.${note}`);
      await F.sendMcpServerScreen({ adminChatId, serverId: server.id, user });
      return;
    }

    case 'await_pause_presets': {
      if (!admin) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Недостаточно прав.');
        return;
      }
      const values = String(text || '')
        .split(/[,\s]+/)
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 1440);
      const unique = [...new Set(values)].sort((a, b) => a - b);
      if (unique.length < 2 || unique.length > 8) {
        await sendHint(adminChatId, '⚠️ Нужно от 2 до 8 чисел от 0 до 1440. Пример: 0,30,60,120');
        return;
      }
      const global = await getGlobalSettings();
      const current = Number(global.pauseMinutes ?? 60);
      const defaultPause = unique.includes(current) ? current : unique[0];
      await updateGlobalSettings({
        pauseMinuteOptions: unique.join(','),
        pauseMinutes: defaultPause,
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Пресеты паузы сохранены: ${unique.map((m) => (m ? `${m} мин` : 'выкл')).join(', ')}`);
      await F.sendAdminPauseScreen({ adminChatId, user });
      return;
    }

    case 'await_websearch_key': {
      if (!admin) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Недостаточно прав.');
        return;
      }
      const provider = String(data.provider || 'tavily');
      const key = String(text || '').trim();
      if (key.length < 10) {
        await sendHint(adminChatId, `⚠️ Ключ выглядит слишком коротким. Отправьте ключ ${esc(provider)} ещё раз или /cancel.`);
        return;
      }
      try {
        await api.deleteMessage({ chat_id: adminChatId, message_id: message.message_id });
      } catch {
        // Deleting the secret message is best effort.
      }
      const keyField = {
        tavily: 'tavilyApiKey',
        brave: 'braveApiKey',
        serper: 'serperApiKey',
      }[provider] || 'webSearchApiKey';
      await updateGlobalSettings({ [keyField]: key });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Ключ ${esc(provider)} сохранён. Пользователи могут включать веб-поиск в своих настройках.`);
      await F.sendAdminWebSearchScreen({ adminChatId, user });
      return;
    }

    case 'owner_assistant': {
      const settings = await effectiveSettings(user.id);
      const messageContext = describeMessageContext(message, settings.timezone);
      const requestText = messageContext ? `${messageContext}\n\n${text}` : text;
      const workMode = ['off', 'status', 'tools'].includes(settings.assistantWorkMode)
        ? settings.assistantWorkMode
        : 'status';
      try {
        await api.sendChatAction({ chat_id: adminChatId, action: 'typing' });
      } catch {
        // Cosmetic.
      }

      let progressId = 0;
      let answerId = 0;
      let streamText = '';
      let streamStarted = false;
      let lastStreamEdit = 0;
      let logLines = [];
      const logHeader = '🧰 <b>Журнал работы</b>';

      const editMessage = async (messageId, value, parseMode = 'HTML') => {
        if (!messageId) return false;
        try {
          await api.editMessageText({
            chat_id: adminChatId,
            message_id: messageId,
            text: value,
            ...(parseMode ? { parse_mode: parseMode } : {}),
            link_preview_options: { is_disabled: true },
          });
          return true;
        } catch (e) {
          if (/message is not modified/i.test(String(e?.description || e?.message || e))) {
            return true;
          }
          return false;
        }
      };
      const editProgress = (value) => editMessage(progressId, value, 'HTML');
      const renderLog = () =>
        `${logHeader}\n\n${logLines.slice(-12).join('\n') || 'Подготовка…'}`;
      const ensureAnswerMessage = async (value, parseMode) => {
        if (answerId) {
          const edited = await editMessage(answerId, value, parseMode);
          if (edited) return;
        }
        try {
          const sent = await api.sendMessage({
            chat_id: adminChatId,
            text: value,
            ...(parseMode ? { parse_mode: parseMode } : {}),
            link_preview_options: { is_disabled: true },
          });
          answerId = sent.message_id;
        } catch {
          // The final fallback below will try once more.
        }
      };

      if (workMode !== 'off') {
        try {
          const progress = await api.sendMessage({
            chat_id: adminChatId,
            text:
              workMode === 'tools'
                ? `${logHeader}\n\nПодготовка…`
                : '🤔 Думаю…',
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          });
          progressId = progress.message_id;
        } catch {
          progressId = 0;
        }
      }

      const onProgress = async (event) => {
        if (!progressId) return;
        if (event.type === 'tool_start' && workMode === 'status') {
          // The model may stream a short preamble before a tool call. Switch
          // the status message back to the tool cycle; the final answer will
          // stream into it again afterwards.
          streamStarted = false;
          streamText = '';
        } else if (workMode === 'status' && streamStarted) {
          return;
        }
        if (event.type === 'thinking') {
          if (workMode === 'status') await editProgress('🤔 Думаю…');
          else await editProgress(renderLog());
          return;
        }
        if (event.type === 'tool_start') {
          if (workMode === 'status') {
            await editProgress(`🔎 Вызываю <code>${esc(event.name)}</code>…`);
          } else {
            logLines.push(`⏳ <code>${esc(event.name)}</code>…`);
            await editProgress(renderLog());
          }
          return;
        }
        if (event.type === 'tool_result') {
          const line = event.ok
            ? `✅ <code>${esc(event.name)}</code> · ${Number(event.latencyMs || 0)} мс`
            : `⚠️ <code>${esc(event.name)}</code> · ошибка`;
          if (workMode === 'status') {
            await editProgress(`${line}\n✍️ Формирую ответ…`);
          } else {
            const index = logLines.findIndex(
              (item) =>
                item.startsWith('⏳') &&
                item.includes(`<code>${esc(event.name)}</code>`),
            );
            if (index >= 0) logLines[index] = line;
            else logLines.push(line);
            await editProgress(`${renderLog()}\n\n✍️ Формирую ответ…`);
          }
          return;
        }
        if (event.type === 'error') {
          await editProgress(`⚠️ Ошибка: ${esc(event.error || 'неизвестно')}`);
        }
      };

      const onDelta = async (delta) => {
        streamText += delta;
        streamStarted = true;
        const now = Date.now();
        if (now - lastStreamEdit < 700) return;
        lastStreamEdit = now;
        const rendered = markdownForTelegram(streamText, 3800);
        if (workMode === 'status' && progressId) {
          await editMessage(progressId, rendered.text, rendered.parse_mode);
        } else {
          await ensureAnswerMessage(rendered.text, rendered.parse_mode);
        }
      };

      const result = await runOwnerAssistant({
        user,
        settings,
        global: globalSettings,
        text: requestText,
        onProgress,
        onDelta,
      });

      if (result.ok) {
        const rendered = markdownForTelegram(result.text);
        if (workMode === 'status' && progressId) {
          const edited = await editMessage(
            progressId,
            rendered.text,
            rendered.parse_mode,
          );
          if (!edited) {
            await ensureAnswerMessage(rendered.text, rendered.parse_mode);
          }
        } else {
          if (workMode === 'tools' && progressId) {
            if (!logLines.length) logLines.push('✍️ Ответ сформирован');
            await editProgress(renderLog());
          }
          await ensureAnswerMessage(rendered.text, rendered.parse_mode);
        }
      } else {
        if (progressId) {
          await editProgress(
            `⚠️ ${esc(
              result.reason === 'limit'
                ? result.text || 'Достигнут лимит AI-запросов.'
                : 'Не удалось получить ответ. Попробуйте ещё раз.',
            )}`,
          );
        }
        const why = {
          ai_off: 'AI выключен в настройках.',
          no_key: 'OpenCode не настроен администратором.',
          limit: result.text || 'Достигнут лимит AI-запросов.',
          ai_error: 'Не удалось получить ответ от OpenCode.',
          empty_response: 'Модель вернула пустой ответ. Попробуйте переформулировать.',
        }[result.reason] || 'Не удалось выполнить запрос.';
        await sendHint(adminChatId, `⚠️ ${esc(why)}`);
      }
      return;
    }

    case 'await_task_text': {
      const parsed = parseReminderInput(text, userSettings.timezone);
      const taskText = parsed?.text || String(text || '').trim();
      if (taskText.length < 2) {
        await sendHint(adminChatId, '⚠️ Слишком коротко. Отправьте задачу ещё раз или /cancel.');
        return;
      }
      await createTask(user.id, {
        text: taskText,
        dueAt: parsed?.dueAt || 0,
        priority: 'normal',
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Задача создана.');
      await F.sendTasksScreen({ adminChatId, user });
      return;
    }

    case 'await_memory_fact': {
      const content = String(text || '').trim();
      if (content.length < 2) {
        await sendHint(adminChatId, '⚠️ Слишком коротко. Отправьте факт ещё раз или /cancel.');
        return;
      }
      await addMemory(user.id, content, { kind: 'fact', chatId: data.chatId || 0 });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Запомнил.');
      await F.sendMemoryScreen({ adminChatId, user });
      return;
    }

    case 'await_reminder_text': {
      const parsed = parseReminderInput(text, userSettings.timezone);
      if (!parsed || !parsed.text) {
        await sendHint(
          adminChatId,
          '⚠️ Не понял время. Пример: <code>через 30 минут позвонить маме</code> или <code>2026-12-11 18:00 встреча</code>.',
        );
        return;
      }
      await createReminder(user.id, {
        text: parsed.text,
        dueAt: parsed.dueAt,
        chatId: 0,
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Напоминание создано.');
      await F.sendRemindersScreen({ adminChatId, user });
      return;
    }

    case 'await_calendar_url': {
      const check = validateCalendarUrl(text);
      if (!check.ok) {
        await sendHint(adminChatId, `⚠️ ${esc(check.error)}`);
        return;
      }
      await updateUserSettings(user.id, { calendarIcsUrl: check.url });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Календарь подключён. Проверьте события.');
      await F.sendCalendarScreen({ adminChatId, user, test: true });
      return;
    }

    case 'await_calendar_days': {
      const days = Number(String(text || '').trim());
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        await sendHint(adminChatId, '⚠️ Нужно целое число от 1 до 90.');
        return;
      }
      await updateUserSettings(user.id, { calendarDaysAhead: days });
      await clearAdminState(userId);
      await F.sendCalendarScreen({ adminChatId, user });
      return;
    }

    case 'await_opencode_base': {
      if (!admin) break;
      const base = normalizeBaseUrl(text);
      if (!/^https:\/\//i.test(base)) {
        await sendHint(adminChatId, '⚠️ Нужен HTTPS-адрес. Пример: https://opencode.ai/inference/go');
        return;
      }
      await updateGlobalSettings({ opencodeBaseUrl: base });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Base URL сохранён: <code>${esc(base)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId, user });
      return;
    }

    case 'await_model_id': {
      if (!admin) break;
      const id = String(text || '').trim().split(/\s+/)[0];
      if (!id || !/^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await sendHint(adminChatId, '⚠️ Похоже, это не ID модели. Пример: deepseek-v4.1-flash');
        return;
      }
      await updateGlobalSettings({ opencodeModel: id });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Модель сохранена: <code>${esc(id)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId, user });
      return;
    }

    case 'await_instructions': {
      const value = clip(text, APP.maxInstructionsChars);
      await updateUserSettings(user.id, { instructions: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Инструкции сохранены.' : '✅ Инструкции очищены.');
      await F.sendStyleScreen({ adminChatId, user });
      return;
    }

    case 'await_knowledge': {
      const value = clip(text, APP.maxKnowledgeChars);
      await updateUserSettings(user.id, { knowledge: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ База знаний сохранена.' : '✅ База знаний очищена.');
      await F.sendStyleScreen({ adminChatId, user });
      return;
    }

    case 'await_assistant_name': {
      const value = clip(String(text || '').trim(), 60);
      if (value.length < 2) {
        await sendHint(adminChatId, '⚠️ Слишком коротко. Отправьте имя ещё раз или /cancel.');
        return;
      }
      await updateUserSettings(user.id, { assistantName: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Имя ассистента: <b>${esc(value)}</b>`);
      await F.sendStyleScreen({ adminChatId, user });
      return;
    }

    case 'await_signature': {
      const value = clip(text, APP.maxSignatureChars);
      await updateUserSettings(user.id, { signature: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Подпись сохранена.' : '✅ Подпись очищена.');
      await F.sendStyleScreen({ adminChatId, user });
      return;
    }

    case 'await_away_text': {
      const value = clip(text, APP.maxAwayChars);
      await updateUserSettings(user.id, { awayText: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, '✅ Текст автоответа сохранён.');
      await F.sendScheduleScreen({ adminChatId, user });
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
      await updateUserSettings(user.id, { workDays: unique.join(',') });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Дни недели: <code>${unique.join(',')}</code>`);
      await F.sendScheduleScreen({ adminChatId, user });
      return;
    }

    case 'await_timezone': {
      const value = String(text || '').trim();
      if (!isValidTimezone(value)) {
        await sendHint(adminChatId, '⚠️ Не знаю такой часовой пояс. Пример: Europe/Moscow, Europe/Berlin, Asia/Almaty.');
        return;
      }
      await updateUserSettings(user.id, { timezone: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Часовой пояс: <code>${esc(value)}</code>`);
      await F.sendScheduleScreen({ adminChatId, user });
      return;
    }

    case 'await_work_time': {
      const parsed = parseWorkTime(text);
      if (!parsed) {
        await sendHint(adminChatId, '⚠️ Нужен формат <code>09:00-18:00</code>.');
        return;
      }
      await updateUserSettings(user.id, {
        workStart: parsed.start,
        workEnd: parsed.end,
        workHoursEnabled: true,
      });
      await clearAdminState(userId);
      await sendHint(adminChatId, `✅ Рабочие часы: <b>${esc(parsed.start)}–${esc(parsed.end)}</b>`);
      await F.sendScheduleScreen({ adminChatId, user });
      return;
    }

    case 'await_chat_instructions': {
      const chatId = Number(data.chatId || 0);
      const chat = await D.getChatById(chatId);
      if (!chat || (!admin && Number(chat.appUserId) !== Number(user.id))) {
        await clearAdminState(userId);
        await sendHint(adminChatId, '⚠️ Чат не найден.');
        return;
      }
      const value = clip(text, APP.maxChatInstructionsChars);
      await D.updateChat(chat.id, { instructions: value });
      await clearAdminState(userId);
      await sendHint(adminChatId, value ? '✅ Инструкция для чата сохранена.' : '✅ Инструкция для чата очищена.');
      await F.sendChatScreen({ adminChatId, user, chatId: chat.id });
      return;
    }

    case 'await_manual_reply': {
      const chatId = Number(data.chatId || 0);
      await clearAdminState(userId);
      await manualReply({ adminChatId, chatRef: chatId, text, user });
      return;
    }

    default:
      break;
  }

  await clearAdminState(userId);
  await sendHint(adminChatId, 'Состояние сброшено. Откройте /start.');
}

export default async function (message) {
  if (!message?.chat || message.chat.type !== 'private') return;
  if (!message.from || message.from.is_bot) return;

  const adminChatId = message.chat.id;
  const userId = message.from.id;
  const text = String(message.text || message.caption || '').trim();

  if (isStartCommand(text)) {
    await ensureBusinessMode();
  }

  const user = await ensureUser(message.from);
  if (!user) return;
  const admin = isAdmin(user);
  const userSettings = await getUserSettings(user.id);
  const globalSettings = await getGlobalSettings();

  if (user.isBlocked && !admin) {
    await sendHint(adminChatId, '⛔ Ваш доступ заблокирован администратором. Обратитесь к владельцу бота.');
    return;
  }

  const state = await getAdminState(userId);

  if (message.document) {
    await handleOwnerDocument({
      message,
      user,
      state,
      adminChatId,
      userId,
      globalSettings,
    });
    return;
  }

  if (message.photo) {
    await handleOwnerPhoto({
      message,
      user,
      state,
      adminChatId,
      userId,
      globalSettings,
    });
    return;
  }

  const { cmd, args } = parseCommand(text);

  // If the owner is on the Assistant menu and simply starts typing, treat it
  // as the start of a chat instead of showing the generic menu hint again.
  if (!cmd && state?.action === 'assistant_menu') {
    await setAdminState(userId, 'owner_assistant', {});
    await handleState({
      state: { action: 'owner_assistant', data: {} },
      text,
      message,
      user,
      userSettings,
      globalSettings,
      adminChatId,
      userId,
    });
    return;
  }

  if (cmd === '/cron') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    // Entry point for the external cron (GitHub Actions). The admin button
    // calls the same function for an emergency manual catch-up.
    return catchUpExpiredPauses({ limit: 5 });
  }

  if (cmd) await clearAdminState(userId);

  if (cmd === '/cancel') {
    await F.sendHomeScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/start') {
    const deep = args.match(/^bizChat(-?\d+)$/i);
    if (deep) {
      const chat = await D.findChatByTgChatId(Number(deep[1]), admin ? 0 : user.id);
      if (chat) {
        await F.sendChatScreen({ adminChatId, user, chatId: chat.id });
        return;
      }
    }

    await F.sendHomeScreen({ adminChatId, user });

    if (
      !deep &&
      userSettings?.autoDigestEnabled &&
      globalSettings?.opencodeApiKey &&
      nowSec() - Number(userSettings.lastDigestAt || 0) > 86400
    ) {
      const count = await D.countMessagesSince(nowSec() - 86400, user.id);
      if (count > 0) {
        await updateUserSettings(user.id, { lastDigestAt: nowSec() });
        await F.runSummary({ adminChatId, user, scope: 'global', period: '24h' });
      }
    }
    return;
  }

  if (cmd === '/help') {
    await F.sendHelpScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/menu' || cmd === '/settings') {
    await F.sendHomeScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/stats') {
    await F.sendStatsScreen({ adminChatId, user, period: normalizePeriod(args, '24h') });
    return;
  }

  if (cmd === '/summary' || cmd === '/digest') {
    if (cmd === '/digest') {
      await F.runSummary({ adminChatId, user, scope: 'global', period: '24h' });
    } else if (!args) {
      await F.sendSummaryMenu({ adminChatId, user });
    } else {
      await F.runSummary({ adminChatId, user, scope: 'global', period: normalizePeriod(args, '24h') });
    }
    return;
  }

  if (cmd === '/chats') {
    await F.sendChatsScreen({ adminChatId, user, page: 0 });
    return;
  }

  if (cmd === '/chat') {
    const chatId = Number(args.split(/\s+/)[0]);
    if (!chatId) {
      await sendHint(adminChatId, 'Использование: <code>/chat &lt;id&gt;</code>. ID виден в списке чатов.');
      return;
    }
    await F.sendChatScreen({ adminChatId, user, chatId });
    return;
  }

  if (cmd === '/ask') {
    if (!args) {
      await sendHint(adminChatId, 'Использование: <code>/ask кто ждёт ответа?</code>');
      return;
    }
    await F.runAsk({ adminChatId, user, question: args });
    return;
  }

  if (cmd === '/assistant') {
    const sub = String(args || '').toLowerCase();
    if (sub === 'menu' || sub === 'settings') {
      await setAdminState(userId, 'assistant_menu', {});
      await F.sendAssistantMenu({ adminChatId, user });
      return;
    }
    if (sub === 'work') {
      await F.sendAssistantWorkScreen({ adminChatId, user });
      return;
    }
    if (sub === 'clear') {
      await clearAssistantHistory(user.id);
      await sendHint(adminChatId, '🧹 История диалога с ассистентом очищена.');
      await F.sendAssistantMenu({ adminChatId, user });
      return;
    }
    await setAdminState(userId, 'owner_assistant', {});
    await sendHint(
      adminChatId,
      '🤖 <b>Ассистент на связи</b>\n\nНапишите запрос обычным сообщением. Я вижу чаты, сообщения, статистику, память, напоминания, задачи, календарь, документы и MCP.\n\n/menu — выйти в панель\n/assistant menu — настройки и показ работы',
    );
    return;
  }

  if (cmd === '/mode') {
    await F.sendAssistantModeScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/tools') {
    await F.sendAssistantToolsScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/memory') {
    await F.sendMemoryScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/reminders') {
    await F.sendRemindersScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/tasks') {
    await F.sendTasksScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/task') {
    if (!args) {
      await setAdminState(userId, 'await_task_text', {});
      await sendHint(
        adminChatId,
        '☑️ Отправьте задачу. Можно со сроком: <code>позвонить маме 2026-12-11 18:00</code> или <code>через 2 часа проверить почту</code>.',
      );
      return;
    }
    const parsed = parseReminderInput(args, userSettings.timezone);
    await createTask(user.id, {
      text: parsed?.text || args,
      dueAt: parsed?.dueAt || 0,
      priority: 'normal',
    });
    await sendHint(adminChatId, '✅ Задача создана.');
    await F.sendTasksScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/remind') {
    if (!args) {
      await setAdminState(userId, 'await_reminder_text', {});
      await sendHint(
        adminChatId,
        '⏰ Отправьте напоминание в формате <code>через 30 минут позвонить маме</code> или <code>2026-12-11 18:00 встреча</code>.',
      );
      return;
    }
    const parsed = parseReminderInput(args, userSettings.timezone);
    if (!parsed || !parsed.text) {
      await sendHint(
        adminChatId,
        '⚠️ Не понял время. Пример: <code>/remind через 30 минут позвонить маме</code>.',
      );
      return;
    }
    await createReminder(user.id, { text: parsed.text, dueAt: parsed.dueAt });
    await sendHint(adminChatId, '✅ Напоминание создано.');
    await F.sendRemindersScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/limits') {
    if (admin) await F.sendGlobalLimitsScreen({ adminChatId, user });
    else await F.sendMyLimitsScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/users') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    await F.sendUsersScreen({ adminChatId, user, page: 0 });
    return;
  }

  if (cmd === '/user') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    const target = await getUserByTgId(Number(args.split(/\s+/)[0]));
    if (!target) {
      await sendHint(adminChatId, '⚠️ Пользователь не найден. Использование: <code>/user &lt;tg_id&gt;</code>');
      return;
    }
    await F.sendUserScreen({ adminChatId, user, targetId: target.id });
    return;
  }

  if (cmd === '/test') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    await F.runTest({ adminChatId, user });
    return;
  }

  if (cmd === '/model') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    if (args) {
      const id = args.split(/\s+/)[0];
      if (!/^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await sendHint(adminChatId, '⚠️ Неверный ID модели.');
        return;
      }
      await updateGlobalSettings({ opencodeModel: id });
      await sendHint(adminChatId, `✅ Модель: <code>${esc(id)}</code>`);
      await F.sendOpenCodeScreen({ adminChatId, user });
    } else {
      await F.sendModelsScreen({ adminChatId, user, page: 0 });
    }
    return;
  }

  if (cmd === '/oc' || cmd === '/opencode') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    await F.sendOpenCodeScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/ai') {
    const value = String(args || '').toLowerCase();
    const next = value === 'on' ? true : value === 'off' ? false : !userSettings.aiEnabled;
    await updateUserSettings(user.id, { aiEnabled: next });
    await F.sendMainScreen({ adminChatId, user });
    return;
  }

  if (cmd === '/reply') {
    const m = args.match(/^(-?\d+)\s+([\s\S]+)$/);
    if (!m) {
      await sendHint(adminChatId, 'Использование: <code>/reply &lt;id&gt; &lt;текст&gt;</code>');
      return;
    }
    await manualReply({ adminChatId, chatRef: m[1], text: m[2], user });
    return;
  }

  if (cmd === '/pause' || cmd === '/resume') {
    const m = args.match(/^(-?\d+)(?:\s+(\d+))?$/);
    if (!m) {
      await sendHint(adminChatId, 'Использование: <code>/pause &lt;id&gt; [минуты]</code>');
      return;
    }
    let chat = await D.getChatById(Number(m[1]));
    if (!chat) chat = await D.findChatByTgChatId(Number(m[1]), admin ? 0 : user.id);
    if (!chat || (!admin && Number(chat.appUserId) !== Number(user.id))) {
      await sendHint(adminChatId, '⚠️ Чат не найден.');
      return;
    }
    if (cmd === '/resume') {
      await D.updateChat(chat.id, { pausedUntil: 0 });
      if (chat.isEnabled) {
        const pending = await D.getUnansweredIncoming(chat.id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, user, chatId: chat.id, force: false });
        }
      }
    } else {
      const minutes = Math.max(1, Math.min(10080, Number(m[2] || 60)));
      await D.updateChat(chat.id, { pausedUntil: nowSec() + minutes * 60 });
    }
    await F.sendChatScreen({ adminChatId, user, chatId: chat.id });
    return;
  }

  if (cmd === '/id') {
    await api.sendMessage({
      chat_id: adminChatId,
      text: `Ваш Telegram ID: <code>${userId}</code>\nВнутренний ID: <code>${user.id}</code>\nРоль: <b>${esc(roleLabel(user.role))}</b>\nID чата: <code>${adminChatId}</code>`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (cmd) {
    await sendHint(adminChatId, `Не знаю такую команду.\n\n${cmdList(user)}`);
    return;
  }

  if (state) {
    await handleState({
      state,
      text,
      message,
      user,
      userSettings,
      globalSettings,
      adminChatId,
      userId,
    });
    return;
  }

  // Any ordinary message in the private chat is a request to the personal
  // assistant. Commands and explicit text-input states are handled above.
  await setAdminState(userId, 'owner_assistant', {});
  await handleState({
    state: { action: 'owner_assistant', data: {} },
    text,
    message,
    user,
    userSettings,
    globalSettings,
    adminChatId,
    userId,
  });
}
