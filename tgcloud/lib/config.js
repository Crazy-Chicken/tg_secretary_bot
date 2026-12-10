// Project-level configuration. Secrets are NOT stored here: the OpenCode key
// and model are configured from the admin panel and kept in the bot's database.
export const APP = {
  name: 'Секретарь',
  version: '1.0.0',

  // Optional: pin one Telegram account as the first administrator.
  // Otherwise the admin is the migrated settings.adminUserId, or the first
  // user if the bot has no configured admin.
  adminTelegramId: 0,

  defaultBaseUrl: 'https://opencode.ai/inference/go',
  defaultModel: 'deepseek-v4.1-flash',
  recommendedModel: 'deepseek-v4.1-flash',
  defaultVoiceModel: 'mimo-v2.6-flash',
  defaultVisionModel: 'deepseek-v4.1-flash',

  // Used if the /v1/models endpoint is unreachable.
  fallbackModels: [
    { id: 'hy4-flash', name: 'Hy4 flash', input: 0.07, output: 0.281 },
    { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017', input: 0.15, output: 0.6 },
    { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', input: 0.15, output: 0.47 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', input: 0.15, output: 0.5 },
    { id: 'minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', input: 0.15, output: 0.6 },
    { id: 'mimo-v2.6-flash', name: 'MiMo-V2.6-Flash', input: 0.14, output: 0.28 },
  ],

  userAgent: 'telegram-secretary-bot/1.0',
  sessionPrefix: 'ses_secretary_',

  maxContextMessages: 24,
  // Admin-selectable depth of the dialog history sent to the model.
  contextMessageOptions: [12, 24, 48, 96],
  // Admin-selectable reasoning effort and temperature for AI replies.
  reasoningEffortOptions: ['auto', 'low', 'medium', 'high', 'max'],
  replyTemperatureOptions: [0, 0.2, 0.35, 0.5, 0.7, 0.9],
  maxReplyChars: 3300,
  maxSummaryChars: 3200,
  maxKnowledgeChars: 3500,
  maxInstructionsChars: 3000,
  maxSignatureChars: 200,
  maxAwayChars: 1000,
  maxChatInstructionsChars: 1500,

  // Away auto-reply is sent at most once per this many hours per chat.
  awayCooldownHours: 6,
  // Do not notify the admin about recurring AI errors more often than this.
  errorNoticeCooldownSec: 1800,
  // Transient OpenCode failures are retried immediately (no timers on Serverless).
  opencodeMaxAttempts: 5,
};

export const TONES = {
  friendly: {
    label: 'Дружелюбный',
    prompt: 'дружелюбно, живо и естественно, без канцелярита',
  },
  formal: {
    label: 'Деловой',
    prompt: 'деловито, вежливо, чётко и по существу',
  },
  concise: {
    label: 'Краткий',
    prompt: 'максимально кратко, только суть, без вступлений',
  },
  warm: {
    label: 'Тёплый',
    prompt: 'тепло, заботливо и внимательно',
  },
  expert: {
    label: 'Экспертный',
    prompt: 'уверенно, как профильный эксперт, с точными формулировками',
  },
};

export const LANGUAGES = {
  auto: { label: 'Язык собеседника', prompt: 'отвечай на языке последнего сообщения собеседника' },
  ru: { label: 'Русский', prompt: 'всегда отвечай по-русски' },
  en: { label: 'English', prompt: 'always reply in English' },
};

export const LENGTHS = {
  short: { label: 'Коротко', prompt: '1–2 коротких предложения' },
  medium: { label: 'Средне', prompt: '2–5 предложений' },
  detailed: { label: 'Подробно', prompt: 'развёрнуто, но без воды и повторов' },
};

export const EMOJIS = {
  none: { label: 'Без эмодзи', prompt: 'не используй эмодзи' },
  light: { label: 'Немного', prompt: 'используй эмодзи редко, максимум один' },
  active: { label: 'Активно', prompt: 'добавляй 1–2 уместных эмодзи в большинство ответов; не используй их в соболезнованиях, конфликтах и официальных сообщениях' },
};

export const ADDRESS_FORMS = {
  auto: { label: 'Автоматически', prompt: 'выбирай обращение «ты» или «вы» по стилю собеседника' },
  ty: { label: 'На «ты»', prompt: 'обращайся на «ты», если это уместно' },
  vy: { label: 'На «вы»', prompt: 'обращайся на «вы»' },
};

export const PERIODS = {
  '24h': { label: 'за 24 часа', seconds: 24 * 60 * 60 },
  '7d': { label: 'за 7 дней', seconds: 7 * 24 * 60 * 60 },
  '30d': { label: 'за 30 дней', seconds: 30 * 24 * 60 * 60 },
  all: { label: 'за всё время', seconds: 0 },
};

export const ROLES = {
  limited: {
    label: 'С лимитами',
    short: 'лимиты',
    description: 'Обычный пользователь. Работают общие или персональные лимиты.',
  },
  unlimited: {
    label: 'Без лимитов',
    short: 'без лимитов',
    description: 'Пользователь без ограничений по запросам и расходам.',
  },
  admin: {
    label: 'Администратор',
    short: 'админ',
    description: 'Полный доступ: пользователи, лимиты, OpenCode и все диалоги.',
  },
};

// Prices are per 1M tokens. Used for approximate spend accounting.
export const MODEL_PRICES = {
  'hy4-flash': { input: 0.07, output: 0.281 },
  'mimo-v2.6-flash': { input: 0.14, output: 0.28 },
  'deepseek-v4.1-flash': { input: 0.15, output: 0.6 },
  'qwen3.8-flash': { input: 0.15, output: 0.47 },
  'glm-5.3-flash': { input: 0.15, output: 0.5 },
  'minimax-m3.1-flash': { input: 0.15, output: 0.6 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'longcat-2.5': { input: 0.3, output: 1.2 },
  'minimax-m3': { input: 0.3, output: 1.2 },
  'deepseek-v4-pro': { input: 0.66, output: 1.98 },
};

export function estimateCost(model, usage = {}) {
  const price = MODEL_PRICES[model] || MODEL_PRICES[APP.defaultModel] || { input: 0.15, output: 0.6 };
  const input = Number(usage.in || 0);
  const output = Number(usage.out || 0);
  return (input / 1_000_000) * price.input + (output / 1_000_000) * price.output;
}
