import { api } from 'sdk';
import { APP, PERIODS } from './config.js';
import * as D from './dialogs.js';
import {
  contextPresets,
  effectiveSettings,
  getGlobalSettings,
  getUserSettings,
  pauseMinutePresets,
} from './settings.js';
import { getUsage, listModels } from './opencode.js';
import { askAboutDialogs, runConnectionTest, summarize } from './ai.js';
import { retryUnread } from './retry.js';
import { getMcpServer, listMcpServers } from './mcp.js';
import { countAssistantData } from './assistant-tools.js';
import { countAssistantHistory } from './owner-assistant.js';
import { markdownForTelegram } from './markdown.js';
import { formatCalendarEvents, upcomingEvents } from './calendar.js';
import { listMemories } from './memory.js';
import { listReminders } from './reminders.js';
import { listTasks } from './tasks.js';
import {
  countToolCalls,
  getToolCall,
  listToolCalls,
} from './tool-log.js';
import { MCP_TEMPLATES } from './mcp-presets.js';
import { showScreen } from './screens.js';
import * as ui from './ui.js';
import {
  adminUsersSummary,
  checkUserBudget,
  countUsers,
  effectiveLimits,
  getUserById,
  getUserUsage,
  isAdmin,
  limitReasonText,
  listUsersForAdmin,
} from './users.js';
import { maybeLimitNotice } from './notify.js';
import {
  clip,
  errorText,
  esc,
  fmtDuration,
  isWithinWorkHours,
} from './util.js';

async function homeData(user) {
  const [global, s, connections, chatsCount, waiting, me, usage] = await Promise.all([
    getGlobalSettings(),
    effectiveSettings(user.id),
    D.listConnections(user.id),
    D.countChats(user.id),
    D.countWaitingChats(user.id),
    api.getMe().catch(() => null),
    getUserUsage(user),
  ]);
  return {
    global,
    s,
    connections,
    chatsCount,
    waiting,
    businessReady: me ? Boolean(me.can_connect_to_business) : undefined,
    usage,
    limits: effectiveLimits(user, global),
  };
}

export async function sendHomeScreen({ adminChatId, messageId, edit = false, user }) {
  const data = await homeData(user);
  const screen = isAdmin(user)
    ? ui.adminHomeScreen({ user, ...data })
    : ui.mainScreen({ user, ...data, admin: false });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

export async function sendMainScreen({ adminChatId, messageId, edit = false, user }) {
  const data = await homeData(user);
  const screen = ui.mainScreen({
    user,
    ...data,
    admin: isAdmin(user),
  });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

async function modeContext(user, chatId = 0) {
  const chat = chatId ? await D.getChatById(Number(chatId)) : null;
  if (chat && !isAdmin(user) && Number(chat.appUserId) !== Number(user.id)) {
    return { chat: null, s: await effectiveSettings(user.id) };
  }
  const s = await effectiveSettings(chat?.appUserId || user.id);
  return { chat, s };
}

export async function sendAssistantModeScreen({ adminChatId, messageId, edit = false, user, chatId = 0 }) {
  const { chat, s } = await modeContext(user, chatId);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.assistantModeScreen({ s, chat }),
    edit,
  });
}

export async function sendReplyCategoriesScreen({ adminChatId, messageId, edit = false, user, chatId = 0 }) {
  const { chat, s } = await modeContext(user, chatId);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.replyCategoriesScreen({ s, chat }),
    edit,
  });
}

export async function sendConfidenceScreen({ adminChatId, messageId, edit = false, user, chatId = 0 }) {
  const { chat, s } = await modeContext(user, chatId);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.confidenceScreen({ s, chat }),
    edit,
  });
}

export async function sendBehaviorSettingsScreen({ adminChatId, messageId, edit = false, user }) {
  const s = await effectiveSettings(user.id);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.behaviorSettingsScreen({ s }),
    edit,
  });
}

export async function sendWebSearchScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, global] = await Promise.all([
    effectiveSettings(user.id),
    getGlobalSettings(),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.webSearchScreen({ s, global }),
    edit,
  });
}

export async function sendAssistantMenu({ adminChatId, messageId, edit = false, user }) {
  const [s, historyCount] = await Promise.all([
    effectiveSettings(user.id),
    countAssistantHistory(user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.assistantMenuScreen({ s, historyCount }),
    edit,
  });
}

export async function sendAssistantWorkScreen({
  adminChatId,
  messageId,
  edit = false,
  user,
  origin = 'menu',
}) {
  const s = await effectiveSettings(user.id);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.assistantWorkScreen({ s, origin }),
    edit,
  });
}

export async function sendAssistantToolsScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, counts, global] = await Promise.all([
    effectiveSettings(user.id),
    countAssistantData(user.id),
    getGlobalSettings(),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.assistantToolsScreen({
      s,
      counts,
      calendarSet: Boolean(s.calendarIcsUrl),
      global,
    }),
    edit,
  });
}

export async function sendCalendarScreen({
  adminChatId,
  messageId,
  edit = false,
  user,
  test = false,
}) {
  const s = await effectiveSettings(user.id);
  let upcomingText = '';
  let error = '';
  if (test && s.calendarIcsUrl) {
    try {
      const result = await upcomingEvents({
        url: s.calendarIcsUrl,
        days: s.calendarDaysAhead || 14,
        timezone: s.timezone,
      });
      upcomingText = clip(formatCalendarEvents(result), 2500);
    } catch (e) {
      error = errorText(e);
    }
  }
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.calendarScreen({ s, upcomingText, error }),
    edit,
  });
}

export async function sendMemoryScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, memories] = await Promise.all([
    effectiveSettings(user.id),
    listMemories(user.id, 30),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.memoryScreen({ s, memories }),
    edit,
  });
}

export async function sendRemindersScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, rows] = await Promise.all([
    effectiveSettings(user.id),
    listReminders(user.id, { includeDone: true, limit: 25 }),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.remindersScreen({ s, rows, timezone: s.timezone }),
    edit,
  });
}

export async function sendTasksScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, rows] = await Promise.all([
    effectiveSettings(user.id),
    listTasks(user.id, { includeDone: true, limit: 50 }),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.tasksScreen({ s, rows, timezone: s.timezone }),
    edit,
  });
}

export async function sendToolJournalScreen({
  adminChatId,
  messageId,
  edit = false,
  user,
  page = 0,
  filter = 'all',
}) {
  const safeFilter = ['all', 'errors', 'owner', 'business'].includes(filter)
    ? filter
    : 'all';
  const pageSize = 8;
  const [s, total, all, errors, owner, business, rows] = await Promise.all([
    effectiveSettings(user.id),
    countToolCalls(user.id, safeFilter),
    countToolCalls(user.id, 'all'),
    countToolCalls(user.id, 'errors'),
    countToolCalls(user.id, 'owner'),
    countToolCalls(user.id, 'business'),
    listToolCalls(user.id, {
      page: Math.max(0, Number(page) || 0),
      pageSize,
      filter: safeFilter,
    }),
  ]);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.toolJournalScreen({
      rows,
      page: Math.max(0, Math.min(totalPages - 1, Number(page) || 0)),
      totalPages,
      filter: safeFilter,
      counts: { all, errors, owner, business },
      timezone: s.timezone,
    }),
    edit,
  });
}

export async function sendToolJournalEntry({
  adminChatId,
  messageId,
  edit = false,
  user,
  callId,
}) {
  const [s, call] = await Promise.all([
    effectiveSettings(user.id),
    getToolCall(callId, user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.toolJournalEntry({ call, timezone: s.timezone }),
    edit,
  });
}

export async function sendConfirmClearJournal({ adminChatId, messageId, edit = false }) {
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.confirmClearJournal(),
    edit,
  });
}

export async function sendMcpTemplatesScreen({ adminChatId, messageId, edit = false, user }) {
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.mcpTemplatesScreen({ templates: MCP_TEMPLATES }),
    edit,
  });
}

export async function sendAdminGlobalScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const [global, summary] = await Promise.all([getGlobalSettings(), adminUsersSummary()]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminGlobalScreen({ global, summary }),
    edit,
  });
}

export async function sendAdminAiMenu({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminAiScreen({ global }),
    edit,
  });
}

export async function sendAdminIntegrationsMenu({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminIntegrationsScreen({ global }),
    edit,
  });
}

export async function sendAdminAssistantScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminAssistantScreen({ global }),
    edit,
  });
}

export async function sendAdminContextScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminContextScreen({ global, presets: contextPresets(global) }),
    edit,
  });
}

export async function sendContextScreen({ adminChatId, messageId, edit = false, user }) {
  const [global, s] = await Promise.all([
    getGlobalSettings(),
    effectiveSettings(user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.contextScreen({ s, presets: contextPresets(global) }),
    edit,
  });
}

export async function sendUserAiParamsScreen({ adminChatId, messageId, edit = false, user }) {
  const [personal, s] = await Promise.all([
    getUserSettings(user.id),
    effectiveSettings(user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.userAiParamsScreen({ s, personal }),
    edit,
  });
}

export async function sendAdminPauseScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminPauseScreen({ global, presets: pauseMinutePresets(global) }),
    edit,
  });
}

export async function sendAdminAiParamsScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminAiParamsScreen({ global }),
    edit,
  });
}

export async function sendAdminWebSearchScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminWebSearchScreen({ global }),
    edit,
  });
}

export async function sendMcpScreen({ adminChatId, messageId, edit = false, user }) {
  const [global, servers] = await Promise.all([
    getGlobalSettings(),
    listMcpServers(user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.mcpScreen({ servers, enabled: Boolean(global.mcpEnabled) }),
    edit,
  });
}

export async function sendMcpServerScreen({ adminChatId, messageId, serverId, edit = false, user }) {
  const [global, server] = await Promise.all([
    getGlobalSettings(),
    getMcpServer(serverId, user.id),
  ]);
  if (!server) return sendMcpScreen({ adminChatId, messageId, edit, user });
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.mcpServerScreen({ server, enabled: Boolean(global.mcpEnabled) }),
    edit,
  });
}

export async function sendAdminMcpScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'admin:home' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.adminMcpScreen({ global }),
    edit,
  });
}

export async function sendStyleScreen({ adminChatId, messageId, edit = false, user }) {
  const s = await getUserSettings(user.id);
  return showScreen({ chatId: adminChatId, messageId, screen: ui.styleScreen(s), edit });
}

export async function sendChatsScreen({ adminChatId, messageId, page = 0, edit = false, user }) {
  const pageSize = 6;
  const safePage = Math.max(0, Number(page) || 0);
  const [chats, total, waiting] = await Promise.all([
    D.listChats(user.id, pageSize, safePage * pageSize),
    D.countChats(user.id),
    D.countWaitingChats(user.id),
  ]);
  const screen = ui.chatsScreen({ chats, page: safePage, total, waiting });
  return showScreen({ chatId: adminChatId, messageId, screen, edit });
}

export async function sendChatScreen({ adminChatId, messageId, chatId, edit = false, user }) {
  const chat = await D.getChatById(chatId);
  if (!chat || (!isAdmin(user) && Number(chat.appUserId) !== Number(user.id))) {
    return sendMainScreen({ adminChatId, messageId, edit, user });
  }
  const [s, stats, recent, pending] = await Promise.all([
    effectiveSettings(chat.appUserId || user.id),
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

export async function sendStatsScreen({
  adminChatId,
  messageId,
  period = '24h',
  edit = false,
  user,
  targetUser = null,
}) {
  const key = PERIODS[period] ? period : '24h';
  const scopeUser = targetUser || user;
  const stats = await D.statsGlobal(key, scopeUser.id);
  const title = targetUser
    ? `пользователя ${esc(targetUser.firstName || targetUser.username || targetUser.tgId)}`
    : undefined;
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.statsScreen({
      stats,
      period: key,
      title,
      backTo: targetUser ? `user:${targetUser.id}` : 'main',
      periodPrefix: targetUser ? `ustats:${targetUser.id}` : 'stats',
    }),
    edit,
  });
}

export async function sendSummaryMenu({ adminChatId, messageId, edit = false, user }) {
  const last = await D.latestSummary(user.id, 'global', 0);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.summaryMenu({ last }),
    edit,
  });
}

export async function sendOpenCodeScreen({
  adminChatId,
  messageId,
  edit = false,
  withUsage = false,
  user,
}) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const s = await getGlobalSettings();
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

export async function sendModelsScreen({
  adminChatId,
  messageId,
  page = 0,
  edit = false,
  user,
  mode = 'reply',
}) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const s = await getGlobalSettings();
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
      audio: ['mimo-v2.6-flash', 'mimo-v2.6-pro'].includes(m.id),
      image: true,
      chatCompletions: ['mimo-v2.6-flash', 'mimo-v2.6-pro'].includes(m.id),
    }));
  }

  let safeModels = models.filter((m) => !m.training);
  if (safeModels.length) models = safeModels;
  if (mode === 'voice') {
    models = models.filter((m) => m.audio && m.chatCompletions);
    if (!models.length) {
      models = [{
        id: APP.defaultVoiceModel,
        name: 'MiMo V2.6 Flash',
        input: 0.15,
        output: 0.6,
        audio: true,
        image: true,
        training: false,
        limitedRegions: false,
      }];
    }
  }
  if (mode === 'vision') {
    models = models.filter((m) => m.image && m.chatCompletions);
    if (!models.length) {
      models = [{
        id: APP.defaultVisionModel,
        name: 'DeepSeek V4.1 Flash',
        input: 0.15,
        output: 0.6,
        image: true,
        training: false,
        limitedRegions: false,
      }];
    }
  }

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
      current:
        mode === 'voice'
          ? s.voiceModel || APP.defaultVoiceModel
          : mode === 'vision'
            ? s.visionModel || APP.defaultVisionModel
            : s.opencodeModel,
      recommended:
        mode === 'voice'
          ? APP.defaultVoiceModel
          : mode === 'vision'
            ? APP.defaultVisionModel
            : APP.recommendedModel,
      error,
      mode,
    }),
    edit,
  });
}

export async function sendNotificationsScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, global] = await Promise.all([
    getUserSettings(user.id),
    getGlobalSettings(),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.notificationsScreen(s, pauseMinutePresets(global)),
    edit,
  });
}

export async function sendMyLimitsScreen({ adminChatId, messageId, edit = false, user }) {
  const [global, usage] = await Promise.all([getGlobalSettings(), getUserUsage(user)]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.myLimitsScreen({
      user,
      usage,
      limits: effectiveLimits(user, global),
    }),
    edit,
  });
}

export async function sendGlobalLimitsScreen({ adminChatId, messageId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const global = await getGlobalSettings();
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.globalLimitsScreen(global),
    edit,
  });
}

export async function sendUsersScreen({ adminChatId, messageId, page = 0, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const pageSize = 6;
  const safePage = Math.max(0, Number(page) || 0);
  const [users, total, summary] = await Promise.all([
    listUsersForAdmin(pageSize, safePage * pageSize),
    countUsers(),
    adminUsersSummary(),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.usersScreen({ users, page: safePage, total, summary }),
    edit,
  });
}

export async function sendUserScreen({ adminChatId, messageId, targetId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const [target, global] = await Promise.all([getUserById(targetId), getGlobalSettings()]);
  if (!target) {
    return sendUsersScreen({ adminChatId, messageId, page: 0, edit, user });
  }
  const usage = await getUserUsage(target);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.userScreen({
      target,
      usage,
      limits: effectiveLimits(target, global),
      isSelf: Number(target.id) === Number(user.id),
    }),
    edit,
  });
}

export async function sendUserLimitsScreen({ adminChatId, messageId, targetId, edit = false, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      messageId,
      screen: {
        text: '⚠️ Недостаточно прав.',
        keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
      edit,
    });
  }
  const [target, global] = await Promise.all([getUserById(targetId), getGlobalSettings()]);
  if (!target) {
    return sendUsersScreen({ adminChatId, messageId, page: 0, edit, user });
  }
  const usage = await getUserUsage(target);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.userLimitsScreen({
      target,
      usage,
      limits: effectiveLimits(target, global),
    }),
    edit,
  });
}

export async function sendScheduleScreen({ adminChatId, messageId, edit = false, user }) {
  const s = await getUserSettings(user.id);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.scheduleScreen({ s, workingNow: isWithinWorkHours(s) }),
    edit,
  });
}

export async function sendDataScreen({ adminChatId, messageId, edit = false, user }) {
  const [s, counts, assistant] = await Promise.all([
    getUserSettings(user.id),
    D.countsOverview(user.id),
    countAssistantData(user.id),
  ]);
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.dataScreen({ s, counts: { ...counts, ...assistant } }),
    edit,
  });
}

export async function sendHelpScreen({ adminChatId, messageId, edit = false, user }) {
  return showScreen({
    chatId: adminChatId,
    messageId,
    screen: ui.helpScreen({
      admin: isAdmin(user),
      backTo: isAdmin(user) ? 'admin:home' : 'main',
    }),
    edit,
  });
}

function noAccessScreen(text) {
  return {
    text: `⚠️ <b>${esc(text)}</b>`,
    keyboard: [[{ text: '🏠 Меню', callback_data: 'main' }]],
  };
}

export async function runSummary({ adminChatId, user, scope = 'global', chatId = 0, period = '24h' }) {
  const global = await getGlobalSettings();
  if (!global.opencodeApiKey) {
    return showScreen({
      chatId: adminChatId,
      screen: {
        text: isAdmin(user)
          ? '⚠️ <b>Сначала настройте OpenCode</b>\n\nБез API-ключа AI не сможет собрать сводку.'
          : '⚠️ <b>OpenCode не настроен администратором</b>\n\nСводка пока недоступна.',
        keyboard: [
          isAdmin(user)
            ? [
                { text: '⚙️ Настроить', callback_data: 'oc:key' },
                { text: '🏠 Меню', callback_data: 'main' },
              ]
            : [{ text: '🏠 Меню', callback_data: 'main' }],
        ],
      },
    });
  }

  let chatRow = null;
  let summaryUser = user;
  if (scope === 'chat') {
    chatRow = await D.getChatById(chatId);
    if (
      !chatRow ||
      (!isAdmin(user) && Number(chatRow.appUserId) !== Number(user.id))
    ) {
      return showScreen({
        chatId: adminChatId,
        screen: noAccessScreen('Чат не найден.'),
      });
    }
    summaryUser = (await getUserById(chatRow.appUserId)) || user;
  }

  const budget = await checkUserBudget(summaryUser, global);
  if (!budget.ok && !isAdmin(user)) {
    await maybeLimitNotice(summaryUser, budget.reason);
    return showScreen({
      chatId: adminChatId,
      screen: noAccessScreen(limitReasonText(budget.reason)),
    });
  }

  const s = await effectiveSettings(summaryUser.id);
  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '📝 Собираю сводку…',
    parse_mode: 'HTML',
  });

  try {
    const res = await summarize({
      appUserId: summaryUser.id,
      settings: s,
      scope,
      chat: chatRow,
      period,
    });
    const header =
      scope === 'chat'
        ? `📝 <b>Сводка по чату</b>\n<i>${esc(chatRow.title || 'Без имени')} · ${esc(res.periodLabel)}</i>`
        : `📝 <b>Сводка по диалогам</b>\n<i>${esc(res.periodLabel)}</i>`;
    const rendered = res.empty ? null : markdownForTelegram(res.text, 3200);
    const summaryBody = res.empty
      ? ''
      : rendered.parse_mode
        ? rendered.text
        : esc(res.text);
    const body = res.empty
      ? `За ${esc(res.periodLabel)} сообщений нет.`
      : `${header}\n<i>${res.chatsCount} чатов · ${res.messagesCount} сообщений</i>\n\n${summaryBody}`;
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
        inline_keyboard: isAdmin(user)
          ? [
              [
                { text: '⚙️ OpenCode', callback_data: 'oc:menu' },
                { text: '🏠 Меню', callback_data: 'main' },
              ],
            ]
          : [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
    });
    return null;
  }
}

export async function runUnreadReply({
  adminChatId,
  user,
  chatId,
  force = true,
  includeEscalated = false,
  forceReply = false,
}) {
  const chat = await D.getChatById(chatId);
  if (!chat || (!isAdmin(user) && Number(chat.appUserId) !== Number(user.id))) {
    return showScreen({
      chatId: adminChatId,
      screen: noAccessScreen('Чат не найден.'),
    });
  }

  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '🤖 Отвечаю на непрочитанное сообщение…',
    parse_mode: 'HTML',
  });

  let res;
  try {
    res = await retryUnread({
      chatId: chat.id,
      force,
      includeEscalated,
      forceReply,
    });
  } catch (e) {
    res = { ok: false, reason: 'error', error: e };
  }

  const reasons = {
    chat_not_found: 'Чат не найден.',
    no_user: 'Пользователь не найден.',
    blocked: 'Пользователь заблокирован администратором.',
    connection_off: 'Подключение к аккаунту отключено. Переподключите бота в настройках автоматизации чатов.',
    no_rights: 'Нет права отвечать. Включите «Ответы на сообщения» в настройках автоматизации чатов.',
    ai_off: 'AI выключен в настройках. Включите его в главном меню.',
    no_key: 'OpenCode не настроен администратором.',
    chat_off: 'AI выключен в этом чате. Включите его и попробуйте снова.',
    paused: 'Чат на паузе. Снимите паузу и попробуйте снова.',
    off_hours: 'Сейчас нерабочее время. Нажмите «Ответить сейчас», чтобы проигнорировать расписание.',
    busy: 'Бот уже обрабатывает сообщения в этом чате. Попробуйте через несколько секунд.',
    limit: res.limitText || 'Достигнут лимит AI-ответов.',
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

export async function runAsk({ adminChatId, user, question }) {
  const [global, s] = await Promise.all([getGlobalSettings(), effectiveSettings(user.id)]);
  if (!global.opencodeApiKey) {
    return showScreen({
      chatId: adminChatId,
      screen: noAccessScreen('OpenCode не настроен администратором.'),
    });
  }
  const budget = await checkUserBudget(user, global);
  if (!budget.ok && !isAdmin(user)) {
    await maybeLimitNotice(user, budget.reason);
    return showScreen({
      chatId: adminChatId,
      screen: noAccessScreen(limitReasonText(budget.reason)),
    });
  }
  const placeholder = await api.sendMessage({
    chat_id: adminChatId,
    text: '💭 Ищу ответ по переписке…',
    parse_mode: 'HTML',
  });
  try {
    const res = await askAboutDialogs({ appUserId: user.id, settings: s, question });
    const rendered = markdownForTelegram(res.text, 3000);
    const answer = rendered.parse_mode ? rendered.text : esc(clip(res.text, 3000));
    await api.editMessageText({
      chat_id: adminChatId,
      message_id: placeholder.message_id,
      text: `❓ <b>Ответ по переписке</b>\n\n${answer}`,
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
        inline_keyboard: isAdmin(user)
          ? [
              [{ text: '⚙️ OpenCode', callback_data: 'oc:menu' }, { text: '🏠 Меню', callback_data: 'main' }],
            ]
          : [[{ text: '🏠 Меню', callback_data: 'main' }]],
      },
    });
  }
}

export async function runTest({ adminChatId, user }) {
  if (!isAdmin(user)) {
    return showScreen({
      chatId: adminChatId,
      screen: noAccessScreen('Недостаточно прав.'),
    });
  }
  const s = await getGlobalSettings();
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
    const res = await runConnectionTest(s, user.id);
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
