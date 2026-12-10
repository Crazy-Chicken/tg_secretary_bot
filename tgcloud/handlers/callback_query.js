import { api } from 'sdk';
import {
  ADDRESS_FORMS,
  APP,
  EMOJIS,
  LANGUAGES,
  LENGTHS,
  PERIODS,
  ROLES,
  TONES,
} from '../lib/config.js';
import {
  categoriesForMode,
  contextPresets,
  getGlobalSettings,
  getUserSettings,
  parseCategoryList,
  pauseMinutePresets,
  providerApiKey,
  REPLY_CATEGORIES,
  REPLY_MODES,
  updateGlobalSettings,
  updateUserSettings,
} from '../lib/settings.js';
import { clearAdminState, setAdminState } from '../lib/adminstate.js';
import { catchUpExpiredPauses } from '../lib/catchup.js';
import * as D from '../lib/dialogs.js';
import * as F from '../lib/flows.js';
import * as ui from '../lib/ui.js';
import { showScreen } from '../lib/screens.js';
import {
  clearUserLimits,
  ensureUser,
  getUserById,
  isAdmin,
  resetUserUsage,
  setUserBlocked,
  setUserLimits,
  setUserRole,
} from '../lib/users.js';
import { clip, errorText, esc, nowSec } from '../lib/util.js';
import { searchWeb } from '../lib/websearch.js';
import {
  createMcpServer,
  deleteMcpServer,
  getMcpServer,
  refreshMcpTools,
  updateMcpServer,
  validateMcpUrl,
} from '../lib/mcp.js';
import { clearMemories } from '../lib/memory.js';
import { cancelReminder } from '../lib/reminders.js';
import { cancelTask, completeTask } from '../lib/tasks.js';
import { clearAssistantHistory } from '../lib/owner-assistant.js';
import { clearToolCalls } from '../lib/tool-log.js';
import { getMcpTemplate } from '../lib/mcp-presets.js';

async function answer(queryId, text = '', showAlert = false) {
  try {
    await api.answerCallbackQuery({
      callback_query_id: queryId,
      ...(text ? { text, show_alert: showAlert } : {}),
    });
  } catch {
    // The callback may already be too old; nothing to do.
  }
}

async function promptText(adminChatId, text, back = 'main', backLabel = 'Отмена') {
  await api.sendMessage({
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [[{ text: backLabel, callback_data: back }]],
    },
  });
}

async function sendHint(adminChatId, text) {
  await api.sendMessage({
    chat_id: adminChatId,
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
}

async function showError(adminChatId, error) {
  await api.sendMessage({
    chat_id: adminChatId,
    text: `⚠️ <b>Ошибка</b>\n\n${esc(errorText(error))}`,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]] },
  });
}

async function canAccessChat(user, id) {
  const chat = await D.getChatById(Number(id));
  if (!chat) return null;
  if (!isAdmin(user) && Number(chat.appUserId) !== Number(user.id)) return null;
  return chat;
}

export default async function (query) {
  const data = String(query.data || '');
  const adminChatId = query.message?.chat?.id;
  const messageId = query.message?.message_id;
  const userId = query.from?.id;

  if (!adminChatId || !userId) {
    await answer(query.id, 'Нет доступа', true);
    return;
  }

  const user = await ensureUser(query.from);
  if (!user) {
    await answer(query.id, 'Нет доступа', true);
    return;
  }
  if (user.isBlocked && !isAdmin(user)) {
    await answer(query.id, 'Доступ заблокирован администратором', true);
    return;
  }

  // Any button press cancels a pending text-input flow. A flow that needs input
  // sets a new state below.
  await clearAdminState(userId);
  await answer(query.id);

  try {
    await route({ data, adminChatId, messageId, userId, user });
  } catch (e) {
    console.error('callback route failed', e);
    try {
      await showError(adminChatId, e);
    } catch {
      // ignore
    }
  }
}

async function route({ data, adminChatId, messageId, userId, user }) {
  const parts = data.split(':');
  const root = parts[0];
  const edit = true;
  const admin = isAdmin(user);

  if (root === 'noop') return;

  if (root === 'main') {
    await F.sendMainScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'settings' && parts[1] === 'behavior') {
    await F.sendBehaviorSettingsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'settings' && parts[1] === 'tools') {
    await F.sendAssistantToolsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'web') {
    if (parts[1] === 'toggle') {
      const [s, g] = await Promise.all([
        getUserSettings(user.id),
        getGlobalSettings(),
      ]);
      const current = s.webSearchEnabled ?? g.webSearchDefaultEnabled;
      const enabled = !current;
      if (enabled && !g.webSearchEnabled) {
        await sendHint(adminChatId, '⚠️ Веб-поиск отключён администратором для всех.');
        await F.sendWebSearchScreen({ adminChatId, messageId, edit, user });
        return;
      }
      await updateUserSettings(user.id, { webSearchEnabled: enabled });
      if (enabled && !g.webSearchApiKey) {
        await sendHint(adminChatId, '⚠️ Веб-поиск включён, но администратор ещё не задал ключ.');
      }
    }
    await F.sendWebSearchScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'mode') {
    const action = parts[1] || 'menu';
    if (action === 'set') {
      const value = String(parts[2] || '');
      if (REPLY_MODES[value]) {
        await updateUserSettings(user.id, {
          replyMode: value,
          ...(value !== 'custom'
            ? { escalateCategories: categoriesForMode(value) }
            : {}),
        });
      }
      await F.sendAssistantModeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'categories') {
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'cat') {
      const category = String(parts[2] || '');
      if (REPLY_CATEGORIES[category]) {
        const personal = await getUserSettings(user.id);
        const list = parseCategoryList(personal.escalateCategories);
        const next = list.includes(category)
          ? list.filter((x) => x !== category)
          : [...list, category];
        await updateUserSettings(user.id, { escalateCategories: next.join(',') });
      }
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'catpreset') {
      const preset = String(parts[2] || '');
      const value =
        preset === 'important'
          ? 'personal,emotional,flirt,money,legal,complaint,unknown'
          : categoriesForMode('assistant');
      await updateUserSettings(user.id, { escalateCategories: value });
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'confidence') {
      await F.sendConfidenceScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'conf') {
      const value = Number(parts[2]);
      if ([30, 50, 60, 70, 85, 95].includes(value)) {
        await updateUserSettings(user.id, { confidenceThreshold: value });
      }
      await F.sendConfidenceScreen({ adminChatId, messageId, edit, user });
      return;
    }
    await F.sendAssistantModeScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'chatmode') {
    const action = parts[1] || 'menu';
    const chatId = Number(parts[2] || 0);
    const chat = await canAccessChat(user, chatId);
    if (!chat) {
      await F.sendMainScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'set') {
      const value = String(parts[3] || '');
      await D.updateChat(chat.id, {
        replyMode: REPLY_MODES[value] ? value : '',
      });
    }
    if (action === 'inherit') {
      await D.updateChat(chat.id, { replyMode: '' });
    }
    if (action === 'categories') {
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
      return;
    }
    if (action === 'cat') {
      const category = String(parts[3] || '');
      if (REPLY_CATEGORIES[category]) {
        const personal = await getUserSettings(chat.appUserId || user.id);
        const list = parseCategoryList(personal.escalateCategories);
        const next = list.includes(category)
          ? list.filter((x) => x !== category)
          : [...list, category];
        await updateUserSettings(chat.appUserId || user.id, {
          escalateCategories: next.join(','),
        });
      }
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
      return;
    }
    if (action === 'catpreset') {
      const preset = String(parts[3] || '');
      const value =
        preset === 'important'
          ? 'personal,emotional,flirt,money,legal,complaint,unknown'
          : categoriesForMode('assistant');
      await updateUserSettings(chat.appUserId || user.id, {
        escalateCategories: value,
      });
      await F.sendReplyCategoriesScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
      return;
    }
    if (action === 'confidence') {
      await F.sendConfidenceScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
      return;
    }
    if (action === 'conf') {
      const value = Number(parts[3]);
      if ([30, 50, 60, 70, 85, 95].includes(value)) {
        await updateUserSettings(chat.appUserId || user.id, {
          confidenceThreshold: value,
        });
      }
      await F.sendConfidenceScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
      return;
    }
    await F.sendAssistantModeScreen({ adminChatId, messageId, edit, user, chatId: chat.id });
    return;
  }

  if (root === 'tools') {
    const action = parts[1] || 'menu';
    if (action === 'toggle') {
      const global = await getGlobalSettings();
      if (!(global.assistantToolsEnabled ?? true)) {
        await sendHint(adminChatId, '⚠️ Встроенные инструменты выключены администратором.');
        return;
      }
      const personal = await getUserSettings(user.id);
      await updateUserSettings(user.id, {
        telegramToolsEnabled: !personal.telegramToolsEnabled,
      });
    }
    if (action === 'bizmcp') {
      const personal = await getUserSettings(user.id);
      await updateUserSettings(user.id, {
        businessMcpEnabled: !personal.businessMcpEnabled,
      });
      await sendHint(
        adminChatId,
        personal.businessMcpEnabled
          ? 'MCP в ответах клиентам выключен.'
          : '⚠️ MCP в ответах клиентам включён. Собеседник может попросить AI вызвать инструмент — используйте только доверенные серверы.',
      );
    }
    if (action === 'bizmemory') {
      const personal = await getUserSettings(user.id);
      await updateUserSettings(user.id, {
        businessMemoryEnabled: !personal.businessMemoryEnabled,
      });
      await sendHint(
        adminChatId,
        personal.businessMemoryEnabled
          ? 'Память в ответах клиентам выключена.'
          : '⚠️ Память в ответах клиентам включена. AI сможет использовать сохранённые факты в переписке с клиентами.',
      );
    }
    await F.sendAssistantToolsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'journal') {
    const action = parts[1] || 'menu';
    if (action === 'filter') {
      await F.sendToolJournalScreen({
        adminChatId,
        messageId,
        edit,
        user,
        page: 0,
        filter: String(parts[2] || 'all'),
      });
      return;
    }
    if (action === 'page') {
      await F.sendToolJournalScreen({
        adminChatId,
        messageId,
        edit,
        user,
        page: Number(parts[2] || 0),
        filter: String(parts[3] || 'all'),
      });
      return;
    }
    if (action === 'view') {
      await F.sendToolJournalEntry({
        adminChatId,
        messageId,
        edit,
        user,
        callId: Number(parts[2] || 0),
      });
      return;
    }
    if (action === 'clear') {
      await F.sendConfirmClearJournal({ adminChatId, messageId, edit });
      return;
    }
    if (action === 'clear2') {
      await clearToolCalls(user.id);
      await F.sendToolJournalScreen({ adminChatId, messageId, edit, user });
      return;
    }
    await F.sendToolJournalScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'assistant') {
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await setAdminState(userId, 'assistant_menu', {});
      await F.sendAssistantMenu({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'work') {
      const sub = String(parts[2] || '');
      let origin = sub === 'behavior' ? 'behavior' : 'menu';
      if (sub === 'set') {
        const value = String(parts[3] || '');
        origin = String(parts[4] || 'menu') === 'behavior' ? 'behavior' : 'menu';
        if (['off', 'status', 'tools'].includes(value)) {
          await updateUserSettings(user.id, { assistantWorkMode: value });
        }
      }
      await F.sendAssistantWorkScreen({ adminChatId, messageId, edit, user, origin });
      return;
    }
    if (action === 'chat') {
      await setAdminState(userId, 'owner_assistant', {});
      await api.sendMessage({
        chat_id: adminChatId,
        text: '🤖 Ассистент на связи. Напишите запрос обычным сообщением.\n\nНапример: «что у меня в непрочитанном?», «напомни через час позвонить маме», «найди в переписке адрес офиса».\n\n/menu — выйти в панель\n/assistant menu — настройки ассистента и показ работы',
        link_preview_options: { is_disabled: true },
      });
      return;
    }
    if (action === 'exit') {
      await clearAdminState(userId);
      await F.sendMainScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'clear') {
      await clearAssistantHistory(user.id);
      await setAdminState(userId, 'assistant_menu', {});
      await F.sendAssistantMenu({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'help') {
      await sendHint(
        adminChatId,
        '🤖 <b>Что умеет ассистент</b>\n\nМожет искать по чатам и сообщениям, показывать непрочитанное и статистику, ставить паузы, запоминать факты, создавать напоминания и задачи, читать Google Calendar, документы и фото, вызывать MCP.\n\nОткрыть чат: /assistant\nВыйти: /menu',
      );
      await setAdminState(userId, 'assistant_menu', {});
      await F.sendAssistantMenu({ adminChatId, messageId, edit, user });
      return;
    }
    await F.sendAssistantMenu({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'tasks') {
    const action = parts[1] || 'menu';
    if (action === 'add') {
      await setAdminState(userId, 'await_task_text', {});
      await promptText(
        adminChatId,
        '<b>☑️ Новая задача</b>\n\nОтправьте задачу. Можно с сроком: <code>позвонить маме 2026-12-11 18:00</code> или <code>через 2 часа проверить почту</code>.\n\n/cancel — отмена.',
        'tasks:menu',
      );
      return;
    }
    if (action === 'done') {
      await completeTask(Number(parts[2] || 0), user.id);
    }
    if (action === 'del') {
      await cancelTask(Number(parts[2] || 0), user.id);
    }
    await F.sendTasksScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'memory') {
    const action = parts[1] || 'menu';
    if (action === 'toggle') {
      const global = await getGlobalSettings();
      if (!(global.assistantMemoryEnabled ?? true)) {
        await sendHint(adminChatId, '⚠️ Память выключена администратором.');
        return;
      }
      const personal = await getUserSettings(user.id);
      await updateUserSettings(user.id, { memoryEnabled: !personal.memoryEnabled });
    }
    if (action === 'add') {
      await setAdminState(userId, 'await_memory_fact', {});
      await promptText(
        adminChatId,
        '<b>🧠 Новый факт</b>\n\nОтправьте факт, который AI должен помнить. Например: «Мама — Ирина, день рождения 12 мая».\n\n/cancel — отмена.',
        'memory:menu',
      );
      return;
    }
    if (action === 'clear') {
      await clearMemories(user.id);
    }
    await F.sendMemoryScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'reminders') {
    const action = parts[1] || 'menu';
    if (action === 'toggle') {
      const global = await getGlobalSettings();
      if (!(global.assistantRemindersEnabled ?? true)) {
        await sendHint(adminChatId, '⚠️ Напоминания выключены администратором.');
        return;
      }
      const personal = await getUserSettings(user.id);
      await updateUserSettings(user.id, {
        remindersEnabled: !personal.remindersEnabled,
      });
    }
    if (action === 'add') {
      await setAdminState(userId, 'await_reminder_text', {});
      await promptText(
        adminChatId,
        '<b>⏰ Новое напоминание</b>\n\nОтправьте в формате: <code>через 30 минут позвонить маме</code> или <code>2026-12-11 18:00 встреча</code>.\n\n/cancel — отмена.',
        'reminders:menu',
      );
      return;
    }
    if (action === 'del') {
      await cancelReminder(Number(parts[2] || 0), user.id);
    }
    await F.sendRemindersScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'calendar') {
    const action = parts[1] || 'menu';
    if (action === 'set') {
      await setAdminState(userId, 'await_calendar_url', {});
      await promptText(
        adminChatId,
        '<b>📅 Секретный ICS-адрес Google Calendar</b>\n\nВ Google Calendar: настройки календаря → «Интегрировать календарь» → скопируйте адрес <code>.ics</code>.\n\nОтправьте ссылку одним сообщением. Она хранится в ваших настройках.\n\n/cancel — отмена.',
        'calendar:menu',
      );
      return;
    }
    if (action === 'clear') {
      await updateUserSettings(user.id, { calendarIcsUrl: '' });
      await F.sendCalendarScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'days') {
      await setAdminState(userId, 'await_calendar_days', {});
      await promptText(
        adminChatId,
        '<b>📆 На сколько дней вперёд</b>\n\nОтправьте число от 1 до 90.\n\n/cancel — отмена.',
        'calendar:menu',
      );
      return;
    }
    await F.sendCalendarScreen({
      adminChatId,
      messageId,
      edit,
      user,
      test: action === 'test',
    });
    return;
  }

  if (root === 'mcppreset') {
    const action = parts[1] || 'menu';
    if (action === 'add') {
      const template = getMcpTemplate(String(parts[2] || ''));
      if (!template) {
        await sendHint(adminChatId, '⚠️ Шаблон не найден.');
        return;
      }
      const checkUrl = validateMcpUrl(template.url);
      if (!checkUrl.ok) {
        await sendHint(adminChatId, `⚠️ ${esc(checkUrl.error)}`);
        return;
      }
      await createMcpServer(user.id, {
        name: template.name,
        url: template.url,
      });
      await sendHint(
        adminChatId,
        `✅ Добавлен <b>${esc(template.name)}</b>.\n\n${esc(template.description)}\n\nЗаголовок: <code>${esc(template.headerHint || '—')}</code>\n\nОткройте сервер в списке MCP и задайте заголовки.`,
      );
      await F.sendMcpScreen({ adminChatId, messageId, edit, user });
      return;
    }
    await F.sendMcpTemplatesScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'admin' && parts[1] === 'home') {
    await F.sendHomeScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'admin' && parts[1] === 'global') {
    await F.sendAdminGlobalScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'admin' && parts[1] === 'ai' && admin) {
    await F.sendAdminAiMenu({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'admin' && parts[1] === 'integrations' && admin) {
    await F.sendAdminIntegrationsMenu({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminassist' && admin) {
    const action = parts[1] || 'menu';
    if (action === 'mode') {
      const value = String(parts[2] || '');
      if (REPLY_MODES[value]) {
        await updateGlobalSettings({
          defaultReplyMode: value,
          ...(value !== 'custom'
            ? { defaultEscalateCategories: categoriesForMode(value) }
            : {}),
        });
      }
    }
    if (action === 'conf') {
      const value = Number(parts[2]);
      if ([30, 50, 60, 70, 85, 95].includes(value)) {
        await updateGlobalSettings({ defaultConfidenceThreshold: value });
      }
    }
    if (action === 'tools') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({
        assistantToolsEnabled: !(g.assistantToolsEnabled ?? true),
      });
    }
    if (action === 'memory') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({
        assistantMemoryEnabled: !(g.assistantMemoryEnabled ?? true),
      });
    }
    if (action === 'reminders') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({
        assistantRemindersEnabled: !(g.assistantRemindersEnabled ?? true),
      });
    }
    await F.sendAdminAssistantScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminctx' && admin) {
    if (parts[1] === 'presets') {
      await setAdminState(userId, 'await_context_presets', {});
      await promptText(
        adminChatId,
        '<b>🧠 Пресеты контекста</b>\n\nОтправьте доступные значения через запятую: <code>12,24,48,96</code>. От 2 до 8 чисел, каждое от 1 до 200.\n\n/cancel — отмена.',
        'adminctx:menu',
      );
      return;
    }
    await F.sendAdminContextScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminpause' && admin) {
    if (parts[1] === 'presets') {
      await setAdminState(userId, 'await_pause_presets', {});
      await promptText(
        adminChatId,
        '<b>⏸ Пресеты паузы</b>\n\nОтправьте варианты в минутах через запятую: <code>0,30,60,120</code>. От 2 до 8 чисел, каждое от 0 до 1440. 0 — выключено.\n\n/cancel — отмена.',
        'adminpause:menu',
      );
      return;
    }
    await F.sendAdminPauseScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminai' && admin) {
    if (parts[1] === 'effort') {
      const value = String(parts[2] || 'auto');
      if ((APP.reasoningEffortOptions || []).includes(value)) {
        await updateGlobalSettings({ replyReasoningEffort: value === 'auto' ? '' : value });
      }
    }
    if (parts[1] === 'temp') {
      const value = Number(parts[2]);
      if ((APP.replyTemperatureOptions || []).includes(value)) {
        await updateGlobalSettings({ replyTemperature: value });
      }
    }
    await F.sendAdminAiParamsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'ctx') {
    const action = parts[1] || 'menu';
    if (action === 'set') {
      const value = Number(parts[2]);
      const global = await getGlobalSettings();
      if (contextPresets(global).includes(value)) {
        await updateUserSettings(user.id, { maxContextMessages: value });
      }
    }
    await F.sendContextScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'uaip') {
    const action = parts[1] || 'menu';
    if (action === 'effort') {
      const value = String(parts[2] || 'auto');
      if ((APP.reasoningEffortOptions || []).includes(value)) {
        await updateUserSettings(user.id, {
          replyReasoningEffort: value === 'auto' ? '' : value,
        });
      }
    }
    if (action === 'temp') {
      const value = Number(parts[2]);
      if ((APP.replyTemperatureOptions || []).includes(value)) {
        await updateUserSettings(user.id, { replyTemperature: value });
      }
    }
    if (action === 'reset') {
      await updateUserSettings(user.id, {
        replyReasoningEffort: null,
        replyTemperature: null,
      });
    }
    await F.sendUserAiParamsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminmcp' && admin) {
    if (parts[1] === 'toggle') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({ mcpEnabled: !g.mcpEnabled });
    }
    await F.sendAdminMcpScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'mcp') {
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendMcpScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'add') {
      await setAdminState(userId, 'await_mcp_url', {});
      await promptText(
        adminChatId,
        '<b>🧰 Новый MCP-сервер</b>\n\nОтправьте HTTPS URL MCP-сервера (Streamable HTTP), например <code>https://example.com/mcp</code>.\n\n/cancel — отмена.',
        'mcp:menu',
      );
      return;
    }
    const serverId = Number(parts[2] || 0);
    const server = serverId ? await getMcpServer(serverId, user.id) : null;
    if (!server) {
      await F.sendMcpScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'server') {
      await F.sendMcpServerScreen({ adminChatId, messageId, serverId, edit, user });
      return;
    }
    if (action === 'toggle') {
      await updateMcpServer(server.id, user.id, { enabled: !server.enabled });
      await F.sendMcpServerScreen({ adminChatId, messageId, serverId, edit, user });
      return;
    }
    if (action === 'del') {
      await deleteMcpServer(server.id, user.id);
      await F.sendMcpScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'test') {
      try {
        const result = await refreshMcpTools(server);
        await sendHint(adminChatId, `✅ MCP отвечает. Инструментов: <b>${result.tools.length}</b>`);
      } catch (e) {
        await sendHint(adminChatId, `⚠️ MCP не отвечает: ${esc(errorText(e))}`);
      }
      await F.sendMcpServerScreen({ adminChatId, messageId, serverId, edit, user });
      return;
    }
    if (action === 'headers') {
      await setAdminState(userId, 'await_mcp_headers', { serverId: server.id });
      await promptText(
        adminChatId,
        `<b>🔑 Заголовки MCP</b>\n\nОтправьте заголовки по одному в строке, например:\n<code>Authorization: Bearer ...</code>\n\nСейчас: ${server.headers && Object.keys(server.headers).length ? esc(Object.keys(server.headers).join(', ')) : '<i>нет</i>'}\n\nОтправьте <code>-</code>, чтобы очистить.\n\n/cancel — отмена.`,
        'mcp:menu',
      );
      return;
    }
    await F.sendMcpScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminweb' && admin) {
    const action = parts[1] || 'menu';
    if (action === 'toggle') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({ webSearchEnabled: !g.webSearchEnabled });
    }
    if (action === 'default') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({ webSearchDefaultEnabled: !g.webSearchDefaultEnabled });
    }
    if (action === 'special') {
      const g = await getGlobalSettings();
      const current = g.webSearchSpecialSources === undefined
        ? true
        : Boolean(g.webSearchSpecialSources);
      await updateGlobalSettings({ webSearchSpecialSources: !current });
    }
    if (action === 'mcp') {
      const g = await getGlobalSettings();
      const current = g.webSearchMcpEnabled === undefined
        ? true
        : Boolean(g.webSearchMcpEnabled);
      await updateGlobalSettings({ webSearchMcpEnabled: !current });
    }
    if (action === 'provider-toggle') {
      const g = await getGlobalSettings();
      const current = g.webSearchProviderEnabled === undefined
        ? true
        : Boolean(g.webSearchProviderEnabled);
      await updateGlobalSettings({ webSearchProviderEnabled: !current });
    }
    if (action === 'provider') {
      const value = String(parts[2] || '');
      if (value === 'tavily' || value === 'brave' || value === 'serper') {
        await updateGlobalSettings({ webSearchProvider: value });
      }
    }
    if (action === 'delete') {
      const g = await getGlobalSettings();
      const provider = String(parts[2] || g.webSearchProvider || 'tavily');
      const field = { tavily: 'tavilyApiKey', brave: 'braveApiKey', serper: 'serperApiKey' }[provider];
      if (field) await updateGlobalSettings({ [field]: '', webSearchApiKey: '' });
    }
    if (action === 'test') {
      const g = await getGlobalSettings();
      const provider = String(g.webSearchProvider || 'tavily');
      const key = providerApiKey(g, provider);
      if (!key) {
        await sendHint(adminChatId, `⚠️ Для ${esc(provider)} не задан ключ. Добавьте его внизу экрана.`);
        return;
      }
      try {
        const result = await searchWeb(
          {
            ...g,
            webSearchEnabled: true,
            webSearchSpecialSources: false,
            webSearchMcpEnabled: false,
            webSearchProviderEnabled: true,
            webSearchApiKey: key,
          },
          'последние новости',
        );
        const sample = result.answer || result.results?.[0]?.content || 'результатов нет';
        await sendHint(
          adminChatId,
          `🧪 <b>Веб-поиск</b>\n\nПровайдер: <b>${esc(provider)}</b>\nРезультатов: <b>${result.results?.length || 0}</b>\n\n${esc(clip(sample, 700))}`,
        );
      } catch (e) {
        await sendHint(adminChatId, `⚠️ Поиск не сработал: ${esc(errorText(e))}`);
      }
    }
    if (action === 'key') {
      const g = await getGlobalSettings();
      const provider = String(parts[2] || g.webSearchProvider || 'tavily');
      if (!['tavily', 'brave', 'serper'].includes(provider)) {
        await sendHint(adminChatId, '⚠️ Неизвестный провайдер.');
        return;
      }
      await setAdminState(userId, 'await_websearch_key', { provider });
      await promptText(
        adminChatId,
        `<b>🔑 API-ключ ${esc(provider)}</b>\n\nОтправьте ключ одним сообщением. Он сохранится в базе бота, а сообщение с ключом я удалю.\n\nКлюч должен быть от провайдера: <b>${esc(provider)}</b>.\n\n/cancel — отмена.`,
        'adminweb:menu',
      );
      return;
    }
    await F.sendAdminWebSearchScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'admin' && parts[1] === 'cron') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    const res = await catchUpExpiredPauses({ limit: 5 });
    const lines = (res.results || [])
      .map((r) => `• ${esc(r.title || 'чат')} — ${r.ok ? 'ответ отправлен' : esc(r.reason || 'пропущено')}`)
      .join('\n');
    await sendHint(
      adminChatId,
      `▶️ <b>Догон пауз</b>\n\nОбработано: <b>${res.processed || 0}</b>${lines ? `\n\n${lines}` : ''}`,
    );
    await F.sendAdminGlobalScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'help') {
    await F.sendHelpScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'ai' && parts[1] === 'toggle') {
    const s = await getUserSettings(user.id);
    await updateUserSettings(user.id, { aiEnabled: !s.aiEnabled });
    await F.sendMainScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'style') {
    const s = await getUserSettings(user.id);
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendStyleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'tone') {
      const screen = ui.choiceScreen({
        title: 'Тон ответов',
        subtitle: 'Как AI должен общаться с собеседниками.',
        current: s.tone,
        options: TONES,
        prefix: 'tone',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'lang') {
      const screen = ui.choiceScreen({
        title: 'Язык ответов',
        subtitle: '«Язык собеседника» — отвечать на языке последнего сообщения.',
        current: s.language,
        options: LANGUAGES,
        prefix: 'lang',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'len') {
      const screen = ui.choiceScreen({
        title: 'Длина ответа',
        current: s.replyLength,
        options: LENGTHS,
        prefix: 'len',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'emoji') {
      const screen = ui.choiceScreen({
        title: 'Эмодзи',
        current: s.emoji,
        options: EMOJIS,
        prefix: 'emoji',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'addr') {
      const screen = ui.choiceScreen({
        title: 'Обращение',
        current: s.addressForm,
        options: ADDRESS_FORMS,
        prefix: 'addr',
        backTo: 'style:menu',
      });
      await showScreen({ chatId: adminChatId, messageId, screen, edit });
      return;
    }
    if (action === 'markdown') {
      await updateUserSettings(user.id, {
        markdownEnabled: s.markdownEnabled === false,
      });
      await F.sendStyleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'name') {
      await setAdminState(userId, 'await_assistant_name', {});
      await promptText(
        adminChatId,
        `<b>🧑‍💼 Имя ассистента</b>\n\nКак AI должен себя называть? Например: «Джарвис», «Секретарь», «Помощник».\n\nСейчас: <b>${esc(s.assistantName || 'AI-секретарь')}</b>\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'sign') {
      await setAdminState(userId, 'await_signature', {});
      await promptText(
        adminChatId,
        `<b>✍️ Подпись</b>\n\nОтправьте текст подписи, которая будет добавляться в конце ответов. Текущая: ${s.signature ? esc(clip(s.signature, 200)) : '<i>нет</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'instr') {
      await setAdminState(userId, 'await_instructions', {});
      await promptText(
        adminChatId,
        `<b>📌 Инструкции для AI</b>\n\nОтправьте правила: что можно и нельзя обещать, как вести себя, какие темы передавать владельцу. До ${APP.maxInstructionsChars} символов.\n\nТекущие: ${s.instructions ? esc(clip(s.instructions, 500)) : '<i>нет</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'know') {
      await setAdminState(userId, 'await_knowledge', {});
      await promptText(
        adminChatId,
        `<b>📚 База знаний</b>\n\nОтправьте факты, цены, условия, ссылки и ответы на частые вопросы. До ${APP.maxKnowledgeChars} символов.\n\nТекущая: ${s.knowledge ? esc(clip(s.knowledge, 500)) : '<i>пустая</i>'}\n\n/cancel — отмена.`,
        'style:menu',
      );
      return;
    }
    if (action === 'reset') {
      await updateUserSettings(user.id, {
        tone: 'friendly',
        language: 'auto',
        replyLength: 'medium',
        emoji: 'light',
        addressForm: 'auto',
        markdownEnabled: true,
        signature: '',
        instructions: '',
        knowledge: '',
      });
      await F.sendStyleScreen({ adminChatId, messageId, edit, user });
      return;
    }
  }

  if (
    root === 'tone' ||
    root === 'lang' ||
    root === 'len' ||
    root === 'emoji' ||
    root === 'addr'
  ) {
    const value = parts.slice(1).join(':');
    if (root === 'tone' && TONES[value]) await updateUserSettings(user.id, { tone: value });
    if (root === 'lang' && LANGUAGES[value]) await updateUserSettings(user.id, { language: value });
    if (root === 'len' && LENGTHS[value]) await updateUserSettings(user.id, { replyLength: value });
    if (root === 'emoji' && EMOJIS[value]) await updateUserSettings(user.id, { emoji: value });
    if (root === 'addr' && ADDRESS_FORMS[value]) await updateUserSettings(user.id, { addressForm: value });
    await F.sendStyleScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'work') {
    const s = await getUserSettings(user.id);
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendScheduleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'toggle') {
      await updateUserSettings(user.id, { workHoursEnabled: !s.workHoursEnabled });
      await F.sendScheduleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'preset') {
      const preset = parts[2];
      if (preset === '9-18') {
        await updateUserSettings(user.id, {
          workHoursEnabled: true,
          workStart: '09:00',
          workEnd: '18:00',
          workDays: '1,2,3,4,5',
        });
      } else if (preset === '10-20') {
        await updateUserSettings(user.id, {
          workHoursEnabled: true,
          workStart: '10:00',
          workEnd: '20:00',
          workDays: '1,2,3,4,5,6',
        });
      } else if (preset === '24-7') {
        await updateUserSettings(user.id, { workHoursEnabled: false });
      }
      await F.sendScheduleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'time') {
      await setAdminState(userId, 'await_work_time', {});
      await promptText(
        adminChatId,
        `<b>🕐 Рабочие часы</b>\n\nОтправьте интервал в формате <code>09:00-18:00</code>. Дни недели меняются пресетами.\n\nСейчас: <b>${esc(s.workStart)}–${esc(s.workEnd)}</b>\n\n/cancel — отмена.`,
        'work:menu',
      );
      return;
    }
    if (action === 'days') {
      await setAdminState(userId, 'await_work_days', {});
      await promptText(
        adminChatId,
        `<b>📅 Дни недели</b>\n\nОтправьте номера дней через запятую: <code>1,2,3,4,5</code> (1 — Пн, 7 — Вс).\n\nСейчас: <code>${esc(s.workDays)}</code>`,
        'work:menu',
      );
      return;
    }
    if (action === 'tz') {
      await setAdminState(userId, 'await_timezone', {});
      await promptText(
        adminChatId,
        `<b>🌍 Часовой пояс</b>\n\nОтправьте название, например <code>Europe/Moscow</code>.\n\nСейчас: <code>${esc(s.timezone)}</code>`,
        'work:menu',
      );
      return;
    }
    if (action === 'mode') {
      await updateUserSettings(user.id, {
        offHoursMode: s.offHoursMode === 'away' ? 'skip' : 'away',
      });
      await F.sendScheduleScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'away') {
      await setAdminState(userId, 'await_away_text', {});
      await promptText(
        adminChatId,
        `<b>💬 Автоответ в нерабочее время</b>\n\nОтправьте текст, который бот отправит один раз в ${APP.awayCooldownHours} ч на чат.\n\nСейчас: ${esc(clip(s.awayText || '—', 500))}`,
        'work:menu',
      );
      return;
    }
  }

  if (root === 'notif') {
    const s = await getUserSettings(user.id);
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendNotificationsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'limits') {
      await F.sendMyLimitsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'eshist') {
      const values = [0, 3, 5, 10];
      const index = values.indexOf(Number(s.escalationHistoryCount));
      const next = values[(index + 1) % values.length];
      await updateUserSettings(user.id, { escalationHistoryCount: next });
      await F.sendNotificationsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'esdraft') {
      await updateUserSettings(user.id, {
        escalationIncludeDraft: !s.escalationIncludeDraft,
      });
      await F.sendNotificationsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'pause') {
      const g = await getGlobalSettings();
      const values = pauseMinutePresets(g);
      const index = values.indexOf(Number(s.pauseMinutes));
      const next = values[(index + 1) % values.length];
      await updateUserSettings(user.id, { pauseMinutes: next });
      await F.sendNotificationsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'esc') await updateUserSettings(user.id, { escalationEnabled: !s.escalationEnabled });
    if (action === 'reply') await updateUserSettings(user.id, { notifyOnAiReply: !s.notifyOnAiReply });
    if (action === 'catchup') await updateUserSettings(user.id, { notifyOnCatchup: !s.notifyOnCatchup });
    if (action === 'error') await updateUserSettings(user.id, { notifyOnError: !s.notifyOnError });
    if (action === 'digest') await updateUserSettings(user.id, { autoDigestEnabled: !s.autoDigestEnabled });
    await F.sendNotificationsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'limits' && parts[1] === 'me') {
    await F.sendMyLimitsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'data') {
    const s = await getUserSettings(user.id);
    const action = parts[1] || 'menu';
    if (action === 'menu') {
      await F.sendDataScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'ret') {
      const days = Math.max(0, Number(parts[2] || 0));
      await updateUserSettings(user.id, { retentionDays: days });
      await F.sendDataScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'clear') {
      const counts = await D.countsOverview(user.id);
      await showScreen({
        chatId: adminChatId,
        messageId,
        screen: ui.confirmClearAll(counts),
        edit,
      });
      return;
    }
    if (action === 'clear2') {
      await D.clearAllDialogData(user.id);
      await F.sendDataScreen({ adminChatId, messageId, edit, user });
      return;
    }
  }

  if (root === 'chats') {
    await F.sendChatsScreen({
      adminChatId,
      messageId,
      page: Number(parts[1] || 0),
      edit,
      user,
    });
    return;
  }

  if (root === 'chat') {
    const action = parts[1] || '';
    const id = Number(parts[2] || parts[1] || 0);
    if (!action || action === 'view' || /^\d+$/.test(action)) {
      await F.sendChatScreen({ adminChatId, messageId, chatId: id, edit, user });
      return;
    }
    const chat = await canAccessChat(user, id);
    if (!chat) return;
    if (action === 'mode') {
      await F.sendAssistantModeScreen({
        adminChatId,
        messageId,
        edit,
        user,
        chatId: chat.id,
      });
      return;
    }
    if (action === 'ai') {
      const enabledNow = !chat.isEnabled;
      await D.updateChat(chat.id, { isEnabled: enabledNow });
      if (enabledNow && Number(chat.pausedUntil || 0) <= nowSec()) {
        const pending = await D.getUnansweredIncoming(chat.id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, user, chatId: chat.id, force: false });
        }
      }
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
    if (action === 'pause') {
      const minutes = Math.max(1, Math.min(10080, Number(parts[3] || 60)));
      await D.updateChat(chat.id, { pausedUntil: nowSec() + minutes * 60 });
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
    if (action === 'resume') {
      await D.updateChat(chat.id, { pausedUntil: 0 });
      if (chat.isEnabled) {
        const pending = await D.getUnansweredIncoming(chat.id);
        if (pending) {
          await F.runUnreadReply({ adminChatId, user, chatId: chat.id, force: false });
        }
      }
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
    if (action === 'replyunread') {
      // "Ответить сейчас" is an explicit override: unpause the chat and then
      // process the pending message. Without this the chat stayed paused after
      // the forced reply.
      await D.updateChat(chat.id, { pausedUntil: 0 });
      await F.runUnreadReply({ adminChatId, user, chatId: chat.id, force: true });
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
    if (action === 'sum') {
      await F.runSummary({ adminChatId, user, scope: 'chat', chatId: chat.id, period: '7d' });
      return;
    }
    if (action === 'instr') {
      await setAdminState(userId, 'await_chat_instructions', { chatId: chat.id });
      await promptText(
        adminChatId,
        `<b>✏️ Инструкция для чата</b>\n\n${esc(chat.title || 'Без имени')}\n\nОтправьте особые правила для этого чата. До ${APP.maxChatInstructionsChars} символов.\n\nСейчас: ${chat.instructions ? esc(clip(chat.instructions, 400)) : '<i>нет</i>'}`,
        `chat:${chat.id}`,
        'Отмена',
      );
      return;
    }
    if (action === 'clear') {
      await showScreen({
        chatId: adminChatId,
        messageId,
        screen: ui.confirmClearChat(chat),
        edit,
      });
      return;
    }
    if (action === 'clear2') {
      await D.clearChatHistory(chat.id);
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
  }

  if (root === 'stats') {
    await F.sendStatsScreen({
      adminChatId,
      messageId,
      period: PERIODS[parts[1]] ? parts[1] : '24h',
      edit,
      user,
    });
    return;
  }

  if (root === 'ustats' && admin) {
    const target = await getUserById(Number(parts[1] || 0));
    if (!target) return;
    await F.sendStatsScreen({
      adminChatId,
      messageId,
      period: PERIODS[parts[2]] ? parts[2] : '24h',
      edit,
      user,
      targetUser: target,
    });
    return;
  }

  if (root === 'sum') {
    const action = parts[1] || '';
    if (action === 'menu') {
      await F.sendSummaryMenu({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'run') {
      await F.runSummary({
        adminChatId,
        user,
        scope: 'global',
        period: PERIODS[parts[2]] ? parts[2] : '24h',
      });
      return;
    }
    if (action === 'chat') {
      await F.runSummary({
        adminChatId,
        user,
        scope: 'chat',
        chatId: Number(parts[2] || 0),
        period: '7d',
      });
      return;
    }
    if (action === 'chat24') {
      await F.runSummary({
        adminChatId,
        user,
        scope: 'chat',
        chatId: Number(parts[2] || 0),
        period: '24h',
      });
      return;
    }
  }

  if (root === 'oc') {
    if (!admin) {
      await sendHint(adminChatId, '⚠️ Недостаточно прав.');
      return;
    }
    const action = parts[1] || 'menu';
    const s = await getGlobalSettings();
    if (action === 'menu') {
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'key') {
      await setAdminState(userId, 'await_opencode_key', {});
      await promptText(
        adminChatId,
        `<b>🔑 API-ключ OpenCode</b>\n\nОтправьте ключ одним сообщением. Он сохранится в базе бота, а сообщение с ключом я удалю.\n\nКлюч можно создать в <a href="https://opencode.ai/console">OpenCode Console</a> → Account → Personal API keys.\n\n/cancel — отмена.`,
        'oc:menu',
      );
      return;
    }
    if (action === 'base') {
      await setAdminState(userId, 'await_opencode_base', {});
      await promptText(
        adminChatId,
        `<b>🌐 Base URL OpenCode</b>\n\nДля подписки Go: <code>https://opencode.ai/inference/go</code>\nДля pay-as-you-go: <code>https://opencode.ai/inference</code>\n\nСейчас: <code>${esc(s.opencodeBaseUrl)}</code>`,
        'oc:menu',
      );
      return;
    }
    if (action === 'models' || action === 'refresh') {
      await F.sendModelsScreen({
        adminChatId,
        messageId,
        page: Number(parts[2] || 0),
        edit,
        user,
      });
      return;
    }
    if (action === 'voicemodels' || action === 'voicerefresh') {
      await F.sendModelsScreen({
        adminChatId,
        messageId,
        page: Number(parts[2] || 0),
        edit,
        user,
        mode: 'voice',
      });
      return;
    }
    if (action === 'setvoice') {
      const id = parts.slice(2).join(':');
      if (id && /^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await updateGlobalSettings({ voiceModel: id, lastError: '', lastErrorAt: 0 });
      }
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'visionmodels' || action === 'visionrefresh') {
      await F.sendModelsScreen({
        adminChatId,
        messageId,
        page: Number(parts[2] || 0),
        edit,
        user,
        mode: 'vision',
      });
      return;
    }
    if (action === 'setvision') {
      const id = parts.slice(2).join(':');
      if (id && /^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await updateGlobalSettings({ visionModel: id, lastError: '', lastErrorAt: 0 });
      }
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'set') {
      const id = parts.slice(2).join(':');
      if (id && /^[A-Za-z0-9._:/-]{2,80}$/.test(id)) {
        await updateGlobalSettings({ opencodeModel: id, lastError: '', lastErrorAt: 0 });
      }
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'recommend') {
      await updateGlobalSettings({ opencodeModel: APP.recommendedModel, lastError: '', lastErrorAt: 0 });
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'manual') {
      await setAdminState(userId, 'await_model_id', {});
      await promptText(
        adminChatId,
        `<b>✍️ ID модели</b>\n\nОтправьте ID модели OpenCode, например <code>deepseek-v4.1-flash</code>.\n\nСейчас: <code>${esc(s.opencodeModel)}</code>`,
        'oc:menu',
      );
      return;
    }
    if (action === 'delete') {
      await updateGlobalSettings({ opencodeApiKey: '', lastError: '', lastErrorAt: 0 });
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (action === 'test') {
      await F.runTest({ adminChatId, user });
      return;
    }
    if (action === 'usage') {
      await F.sendOpenCodeScreen({ adminChatId, messageId, edit, user, withUsage: true });
      return;
    }
  }

  if (root === 'adm') {
    const action = parts[1] || '';
    const id = Number(parts[2] || 0);
    const chat = await canAccessChat(user, id);
    if (!chat) return;
    if (action === 'ai') {
      await F.runUnreadReply({
        adminChatId,
        user,
        chatId: chat.id,
        force: true,
        includeEscalated: true,
        forceReply: true,
      });
      return;
    }
    if (action === 'reply') {
      await setAdminState(userId, 'await_manual_reply', { chatId: chat.id });
      await promptText(
        adminChatId,
        `<b>✍️ Ответ в чат</b>\n\nОтправьте текст ответа одним сообщением. Он уйдёт от вашего имени, а AI поставит чат на паузу.`,
        `chat:${chat.id}`,
        'Отмена',
      );
      return;
    }
    if (action === 'sum') {
      await F.runSummary({ adminChatId, user, scope: 'chat', chatId: chat.id, period: '7d' });
      return;
    }
    if (action === 'off') {
      await D.updateChat(chat.id, { isEnabled: false });
      await F.sendChatScreen({ adminChatId, messageId, chatId: chat.id, edit, user });
      return;
    }
  }

  if (root === 'users' && admin) {
    await F.sendUsersScreen({
      adminChatId,
      messageId,
      page: Number(parts[1] || 0),
      edit,
      user,
    });
    return;
  }

  if (root === 'user' && admin) {
    const action = parts[1] || '';
    const isPlainId = /^\d+$/.test(action);
    const targetId = Number(isPlainId ? action : parts[2] || 0);
    const target = targetId ? await getUserById(targetId) : null;
    if (!target) return;
    if (isPlainId) {
      await F.sendUserScreen({ adminChatId, messageId, targetId: target.id, edit, user });
      return;
    }
    if (action === 'role') {
      const role = parts[3];
      if (!ROLES[role]) return;
      if (Number(target.id) === Number(user.id)) {
        await sendHint(adminChatId, '⚠️ Нельзя изменить собственную роль.');
        return;
      }
      await setUserRole(target.id, role);
      await F.sendUserScreen({ adminChatId, messageId, targetId: target.id, edit, user });
      return;
    }
    if (action === 'block') {
      if (Number(target.id) === Number(user.id)) {
        await sendHint(adminChatId, '⚠️ Нельзя заблокировать самого себя.');
        return;
      }
      await setUserBlocked(target.id, !target.isBlocked);
      await F.sendUserScreen({ adminChatId, messageId, targetId: target.id, edit, user });
      return;
    }
    if (action === 'resetusage') {
      await resetUserUsage(target.id);
      await F.sendUserScreen({ adminChatId, messageId, targetId: target.id, edit, user });
      return;
    }
    if (action === 'resetlimits') {
      await clearUserLimits(target.id);
      await F.sendUserScreen({ adminChatId, messageId, targetId: target.id, edit, user });
      return;
    }
    if (action === 'stats') {
      await F.sendStatsScreen({
        adminChatId,
        messageId,
        period: '24h',
        edit,
        user,
        targetUser: target,
      });
      return;
    }
    if (action === 'limits') {
      await F.sendUserLimitsScreen({
        adminChatId,
        messageId,
        targetId: target.id,
        edit,
        user,
      });
      return;
    }
  }

  if (root === 'ulim' && admin) {
    const targetId = Number(parts[1] || 0);
    const field = parts[2] || '';
    const raw = parts[3] || '';
    const target = await getUserById(targetId);
    if (!target) return;
    const map = {
      dailyRequests: 'dailyRequestLimit',
      monthlyRequests: 'monthlyRequestLimit',
      dailyCost: 'dailyCostLimit',
      monthlyCost: 'monthlyCostLimit',
    };
    const column = map[field];
    if (!column) return;
    const value = raw === 'inherit' ? null : Number(raw);
    if (value !== null && !Number.isFinite(value)) return;
    await setUserLimits(target.id, { [column]: value });
    await F.sendUserLimitsScreen({ adminChatId, messageId, targetId: target.id, edit, user });
    return;
  }

  if (root === 'adminlimits' && admin) {
    await F.sendGlobalLimitsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  if (root === 'adminlim' && admin) {
    const field = parts[1] || '';
    const raw = parts[2] || '';
    if (field === 'retry') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({ autoRetryExpired: !g.autoRetryExpired });
      await F.sendGlobalLimitsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    if (field === 'ai') {
      const g = await getGlobalSettings();
      await updateGlobalSettings({ aiEnabled: !g.aiEnabled });
      await F.sendGlobalLimitsScreen({ adminChatId, messageId, edit, user });
      return;
    }
    const map = {
      dreq: 'defaultDailyRequestLimit',
      mreq: 'defaultMonthlyRequestLimit',
      dcost: 'defaultDailyCostLimit',
      mcost: 'defaultMonthlyCostLimit',
    };
    const column = map[field];
    const value = Number(raw);
    if (!column || !Number.isFinite(value)) return;
    await updateGlobalSettings({ [column]: value });
    await F.sendGlobalLimitsScreen({ adminChatId, messageId, edit, user });
    return;
  }

  // Unknown callback: fall back to the top-level section for this role.
  await F.sendHomeScreen({ adminChatId, messageId, edit, user });
}
