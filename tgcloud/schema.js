import {
  table,
  integer,
  real,
  text,
  boolean,
  json,
  index,
  sql,
} from 'sdk/db';

// Global bot settings. The table is a singleton: id = 1.
export const settings = table('settings', {
  id: integer('id').primaryKey(),
  adminUserId: integer('admin_user_id'),

  opencodeApiKey: text('opencode_api_key').default(''),
  opencodeBaseUrl: text('opencode_base_url').default('https://opencode.ai/inference/go'),
  opencodeModel: text('opencode_model').default('deepseek-v4.1-flash'),
  voiceModel: text('voice_model').default('mimo-v2.6-flash'),
  visionModel: text('vision_model').default('deepseek-v4.1-flash'),
  replyReasoningEffort: text('reply_reasoning_effort').default(''),
  replyTemperature: real('reply_temperature').default(0.35),
  contextMessagePresets: text('context_message_presets').default('12,24,48,96'),
  pauseMinuteOptions: text('pause_minute_options').default('0,30,60,120'),
  webSearchEnabled: boolean('web_search_enabled').default(false),
  webSearchDefaultEnabled: boolean('web_search_default_enabled').default(false),
  webSearchSpecialSources: boolean('web_search_special_sources').default(true),
  webSearchMcpEnabled: boolean('web_search_mcp_enabled').default(true),
  webSearchProviderEnabled: boolean('web_search_provider_enabled').default(true),
  webSearchProvider: text('web_search_provider').default('tavily'),
  webSearchApiKey: text('web_search_api_key').default(''),
  tavilyApiKey: text('tavily_api_key').default(''),
  braveApiKey: text('brave_api_key').default(''),
  serperApiKey: text('serper_api_key').default(''),

  aiEnabled: boolean('ai_enabled').default(true),
  mcpEnabled: boolean('mcp_enabled').default(false),

  // Built-in assistant capabilities. These are not MCP: they use the bot's
  // own database (chats, messages, memories, reminders, calendar).
  assistantToolsEnabled: boolean('assistant_tools_enabled').default(true),
  assistantMemoryEnabled: boolean('assistant_memory_enabled').default(true),
  assistantRemindersEnabled: boolean('assistant_reminders_enabled').default(true),
  defaultReplyMode: text('default_reply_mode').default('assistant'),
  defaultConfidenceThreshold: integer('default_confidence_threshold').default(55),
  defaultEscalateCategories: text('default_escalate_categories').default(
    'personal,emotional,flirt,money,legal,complaint,unknown',
  ),

  tone: text('tone').default('friendly'),
  language: text('language').default('auto'),
  replyLength: text('reply_length').default('medium'),
  emoji: text('emoji').default('light'),
  addressForm: text('address_form').default('auto'),
  signature: text('signature').default(''),
  instructions: text('instructions').default(''),
  knowledge: text('knowledge').default(''),

  pauseMinutes: integer('pause_minutes').default(60),
  typingIndicator: boolean('typing_indicator').default(true),

  workHoursEnabled: boolean('work_hours_enabled').default(false),
  workStart: text('work_start').default('09:00'),
  workEnd: text('work_end').default('18:00'),
  workDays: text('work_days').default('1,2,3,4,5'),
  timezone: text('timezone').default('Europe/Moscow'),
  offHoursMode: text('off_hours_mode').default('skip'),
  awayText: text('away_text').default('Сейчас нерабочее время. Отвечу в рабочие часы.'),

  escalationEnabled: boolean('escalation_enabled').default(true),
  escalationHistoryCount: integer('escalation_history_count').default(5),
  escalationIncludeDraft: boolean('escalation_include_draft').default(true),
  notifyOnAiReply: boolean('notify_on_ai_reply').default(false),
  notifyOnError: boolean('notify_on_error').default(true),
  autoDigestEnabled: boolean('auto_digest_enabled').default(false),
  autoRetryExpired: boolean('auto_retry_expired').default(true),
  lastDigestAt: integer('last_digest_at').default(0),

  retentionDays: integer('retention_days').default(90),
  maxContextMessages: integer('max_context_messages').default(24),
  maxAiRepliesPerChatPerDay: integer('max_ai_replies_per_chat_per_day').default(60),
  maxAiCallsPerDay: integer('max_ai_calls_per_day').default(300),
  lastCleanupAt: integer('last_cleanup_at').default(0),
  lastLimitNoticeAt: integer('last_limit_notice_at').default(0),

  lastError: text('last_error').default(''),
  lastErrorAt: integer('last_error_at').default(0),

  // Global default limits for new "limited" users. A user can override them.
  defaultDailyRequestLimit: integer('default_daily_request_limit').default(100),
  defaultMonthlyRequestLimit: integer('default_monthly_request_limit').default(2000),
  defaultDailyCostLimit: real('default_daily_cost_limit').default(2),
  defaultMonthlyCostLimit: real('default_monthly_cost_limit').default(20),

  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
});

// Bot users and roles. role: limited | unlimited | admin.
export const users = table('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').notNull().unique(),
  firstName: text('first_name').default(''),
  lastName: text('last_name').default(''),
  username: text('username').default(''),
  role: text('role').default('limited'),
  isBlocked: boolean('is_blocked').default(false),

  // NULL = inherit global default, -1 = unlimited, >= 0 = custom.
  dailyRequestLimit: integer('daily_request_limit'),
  monthlyRequestLimit: integer('monthly_request_limit'),
  dailyCostLimit: real('daily_cost_limit'),
  monthlyCostLimit: real('monthly_cost_limit'),
  usageResetAt: integer('usage_reset_at').default(0),
  lastLimitNoticeAt: integer('last_limit_notice_at').default(0),
  lastError: text('last_error').default(''),
  lastErrorAt: integer('last_error_at').default(0),

  lastSeenAt: integer('last_seen_at').default(sql`(unixepoch())`),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  roleIdx: index('idx_users_role').on(t.role),
  seenIdx: index('idx_users_seen').on(t.lastSeenAt),
}));

// Personal settings. Global OpenCode/limits live in `settings`.
export const userSettings = table('user_settings', {
  userId: integer('user_id').primaryKey(),
  aiEnabled: boolean('ai_enabled').default(true),

  assistantName: text('assistant_name').default('AI-секретарь'),
  replyMode: text('reply_mode').default('assistant'),
  escalateCategories: text('escalate_categories').default(
    'personal,emotional,flirt,money,legal,complaint,unknown',
  ),
  confidenceThreshold: integer('confidence_threshold').default(55),
  memoryEnabled: boolean('memory_enabled').default(true),
  remindersEnabled: boolean('reminders_enabled').default(true),
  telegramToolsEnabled: boolean('telegram_tools_enabled').default(true),
  calendarIcsUrl: text('calendar_ics_url').default(''),
  calendarDaysAhead: integer('calendar_days_ahead').default(14),
  assistantWorkMode: text('assistant_work_mode').default('status'),
  // Owner tools and memory can leak other chats if exposed to customers.
  // They stay off in business replies unless the owner explicitly opts in.
  businessMcpEnabled: boolean('business_mcp_enabled').default(false),
  businessMemoryEnabled: boolean('business_memory_enabled').default(false),

  tone: text('tone').default('friendly'),
  language: text('language').default('auto'),
  replyLength: text('reply_length').default('medium'),
  emoji: text('emoji').default('light'),
  addressForm: text('address_form').default('auto'),
  markdownEnabled: boolean('markdown_enabled').default(true),
  signature: text('signature').default(''),
  instructions: text('instructions').default(''),
  knowledge: text('knowledge').default(''),

  pauseMinutes: integer('pause_minutes').default(60),
  typingIndicator: boolean('typing_indicator').default(true),

  workHoursEnabled: boolean('work_hours_enabled').default(false),
  workStart: text('work_start').default('09:00'),
  workEnd: text('work_end').default('18:00'),
  workDays: text('work_days').default('1,2,3,4,5'),
  timezone: text('timezone').default('Europe/Moscow'),
  offHoursMode: text('off_hours_mode').default('skip'),
  awayText: text('away_text').default('Сейчас нерабочее время. Отвечу в рабочие часы.'),

  escalationEnabled: boolean('escalation_enabled').default(true),
  escalationHistoryCount: integer('escalation_history_count').default(5),
  escalationIncludeDraft: boolean('escalation_include_draft').default(true),
  notifyOnAiReply: boolean('notify_on_ai_reply').default(false),
  notifyOnCatchup: boolean('notify_on_catchup').default(false),
  notifyOnError: boolean('notify_on_error').default(true),
  autoDigestEnabled: boolean('auto_digest_enabled').default(false),
  lastDigestAt: integer('last_digest_at').default(0),

  retentionDays: integer('retention_days').default(90),
  maxContextMessages: integer('max_context_messages').default(24),
  maxAiRepliesPerChatPerDay: integer('max_ai_replies_per_chat_per_day').default(60),
  webSearchEnabled: boolean('web_search_enabled').default(false),
  replyReasoningEffort: text('reply_reasoning_effort'),
  replyTemperature: real('reply_temperature'),
  lastCleanupAt: integer('last_cleanup_at').default(0),

  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
});

// Business connections: one row per business_connection_id.
export const connections = table('connections', {
  id: text('id').primaryKey(),
  appUserId: integer('app_user_id').default(0),
  userId: integer('user_id').notNull(),
  userChatId: integer('user_chat_id').default(0),
  ownerName: text('owner_name').default(''),
  ownerUsername: text('owner_username').default(''),
  isEnabled: boolean('is_enabled').default(false),
  rights: json('rights'),
  connectedAt: integer('connected_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('idx_connections_user').on(t.userId),
}));

// Chats the bot has seen through a business connection.
export const chats = table('chats', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  chatKey: text('chat_key').notNull().unique(),
  connectionId: text('connection_id').notNull(),
  tgChatId: integer('tg_chat_id').notNull(),
  title: text('title').default(''),
  username: text('username').default(''),
  firstName: text('first_name').default(''),
  lastName: text('last_name').default(''),
  chatType: text('chat_type').default('private'),

  isEnabled: boolean('is_enabled').default(true),
  pausedUntil: integer('paused_until').default(0),
  aiProcessingAt: integer('ai_processing_at').default(0),

  lastIncomingAt: integer('last_incoming_at').default(0),
  lastOutgoingAt: integer('last_outgoing_at').default(0),
  lastOwnerAt: integer('last_owner_at').default(0),
  lastAiAt: integer('last_ai_at').default(0),
  lastAwayAt: integer('last_away_at').default(0),
  lastMessageAt: integer('last_message_at').default(0),
  lastMessageText: text('last_message_text').default(''),

  incomingCount: integer('incoming_count').default(0),
  outgoingCount: integer('outgoing_count').default(0),
  aiCount: integer('ai_count').default(0),
  unreadCount: integer('unread_count').default(0),

  instructions: text('instructions').default(''),
  replyMode: text('reply_mode').default(''),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  lastIdx: index('idx_chats_last').on(t.lastMessageAt),
  connIdx: index('idx_chats_connection').on(t.connectionId),
  userLastIdx: index('idx_chats_user_last').on(t.appUserId, t.lastMessageAt),
}));

// Messages observed by the bot. direction: in | ai | owner.
export const messages = table('messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  msgKey: text('msg_key').notNull().unique(),
  connectionId: text('connection_id').notNull(),
  chatId: integer('chat_id').notNull(),
  tgChatId: integer('tg_chat_id').notNull(),
  tgMessageId: integer('tg_message_id').notNull(),
  direction: text('direction').notNull(),

  text: text('text').default(''),
  mediaType: text('media_type').default(''),
  mediaFileId: text('media_file_id').default(''),
  mediaName: text('media_name').default(''),
  mediaMime: text('media_mime').default(''),
  mediaSize: integer('media_size').default(0),
  replyContext: text('reply_context').default(''),
  forwardContext: text('forward_context').default(''),
  fromUserId: integer('from_user_id').default(0),
  fromName: text('from_name').default(''),

  aiAction: text('ai_action').default(''),
  topic: text('topic').default(''),
  aiCategory: text('ai_category').default(''),
  aiConfidence: integer('ai_confidence').default(0),
  sentiment: text('sentiment').default(''),
  urgency: text('urgency').default(''),
  aiSummary: text('ai_summary').default(''),
  needsHuman: boolean('needs_human').default(false),

  tokensIn: integer('tokens_in').default(0),
  tokensOut: integer('tokens_out').default(0),
  latencyMs: integer('latency_ms').default(0),
  responseSec: integer('response_sec').default(0),

  isDeleted: boolean('is_deleted').default(false),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  chatTimeIdx: index('idx_messages_chat_time').on(t.chatId, t.createdAt),
  dirTimeIdx: index('idx_messages_direction_time').on(t.direction, t.createdAt),
  createdIdx: index('idx_messages_created').on(t.createdAt),
  userTimeIdx: index('idx_messages_user_time').on(t.appUserId, t.createdAt),
}));

// One row per AI request: replies, summaries, tests.
export const aiRuns = table('ai_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  connectionId: text('connection_id').default(''),
  chatId: integer('chat_id').default(0),
  kind: text('kind').notNull(),
  model: text('model').default(''),
  tokensIn: integer('tokens_in').default(0),
  tokensOut: integer('tokens_out').default(0),
  costUsd: real('cost_usd').default(0),
  latencyMs: integer('latency_ms').default(0),
  ok: boolean('ok').default(true),
  error: text('error').default(''),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('idx_ai_runs_created').on(t.createdAt),
  kindIdx: index('idx_ai_runs_kind').on(t.kind),
  userTimeIdx: index('idx_ai_runs_user_time').on(t.appUserId, t.createdAt),
}));

// Text-input state for the admin chat.
export const adminStates = table('admin_states', {
  userId: integer('user_id').primaryKey(),
  action: text('action').notNull(),
  data: json('data'),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
});

// User-configured MCP servers (Streamable HTTP transport).
export const mcpServers = table('mcp_servers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  name: text('name').default(''),
  url: text('url').notNull(),
  headers: json('headers'),
  enabled: boolean('enabled').default(true),
  tools: json('tools'),
  toolsAt: integer('tools_at').default(0),
  sessionId: text('session_id').default(''),
  sessionAt: integer('session_at').default(0),
  protocolVersion: text('protocol_version').default('2025-06-18'),
  lastError: text('last_error').default(''),
  lastErrorAt: integer('last_error_at').default(0),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('idx_mcp_user').on(t.appUserId),
}));

// Long-term facts the assistant is allowed to remember about the owner,
// contacts or recurring preferences. Scoped by app_user_id.
export const userMemories = table('user_memories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  kind: text('kind').default('fact'),
  content: text('content').notNull(),
  sourceChatId: integer('source_chat_id').default(0),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('idx_memories_user').on(t.appUserId),
}));

// Owner <-> personal assistant chat in the bot's private chat. Separate from
// business replies so owner-only tools never leak into customer conversations.
export const assistantMessages = table('assistant_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  role: text('role').notNull(), // user | assistant
  content: text('content').notNull(),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  userIdx: index('idx_assistant_messages_user').on(t.appUserId, t.id),
}));

// Lightweight owner task list. A task with dueAt also creates a reminder.
export const tasks = table('tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  chatId: integer('chat_id').default(0),
  text: text('text').notNull(),
  dueAt: integer('due_at').default(0),
  priority: text('priority').default('normal'), // low | normal | high
  status: text('status').default('open'), // open | done | cancelled
  reminderId: integer('reminder_id').default(0),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  completedAt: integer('completed_at').default(0),
}, (t) => ({
  userStatusIdx: index('idx_tasks_user_status').on(t.appUserId, t.status),
}));

// Audit journal for built-in and MCP tool calls. Arguments/results are
// intentionally summarized and clipped; secrets and large document bodies are
// never stored.
export const toolCalls = table('tool_calls', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  chatId: integer('chat_id').default(0),
  context: text('context').default('owner'), // owner | business
  toolName: text('tool_name').notNull(),
  argsSummary: text('args_summary').default(''),
  resultPreview: text('result_preview').default(''),
  ok: boolean('ok').default(true),
  error: text('error').default(''),
  latencyMs: integer('latency_ms').default(0),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  userTimeIdx: index('idx_tool_calls_user_time').on(t.appUserId, t.createdAt),
  contextIdx: index('idx_tool_calls_context').on(t.context),
}));

// Large tool results are stored here instead of being silently truncated.
// Owner tools can page through them with `artifact_read`; business replies do
// not expose that tool.
export const toolArtifacts = table('tool_artifacts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  toolName: text('tool_name').default(''),
  content: text('content').notNull(),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  userTimeIdx: index('idx_tool_artifacts_user_time').on(t.appUserId, t.createdAt),
}));

// Reminders and follow-ups. The external /cron processes due rows.
export const reminders = table('reminders', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  chatId: integer('chat_id').default(0),
  text: text('text').notNull(),
  dueAt: integer('due_at').notNull(),
  status: text('status').default('pending'), // pending | sent | cancelled
  createdAt: integer('created_at').default(sql`(unixepoch())`),
  sentAt: integer('sent_at').default(0),
}, (t) => ({
  userDueIdx: index('idx_reminders_user_due').on(t.appUserId, t.dueAt),
  statusDueIdx: index('idx_reminders_status_due').on(t.status, t.dueAt),
}));

// Saved summaries, so the admin can return to the latest one.
export const summaries = table('summaries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appUserId: integer('app_user_id').default(0),
  scope: text('scope').notNull(), // global | chat
  chatId: integer('chat_id').default(0),
  periodFrom: integer('period_from').default(0),
  periodTo: integer('period_to').default(0),
  periodLabel: text('period_label').default(''),
  text: text('text').notNull(),
  model: text('model').default(''),
  messagesCount: integer('messages_count').default(0),
  chatsCount: integer('chats_count').default(0),
  createdAt: integer('created_at').default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('idx_summaries_created').on(t.createdAt),
  chatIdx: index('idx_summaries_chat').on(t.chatId),
}));
