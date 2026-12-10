import {
  ADDRESS_FORMS,
  APP,
  EMOJIS,
  LANGUAGES,
  LENGTHS,
  PERIODS,
  ROLES,
  TONES,
} from './config.js';
import {
  parseCategoryList,
  providerApiKey,
  REPLY_CATEGORIES,
  REPLY_MODES,
} from './settings.js';
import {
  clip,
  esc,
  fmtDateTime,
  fmtDuration,
  fmtRelative,
  formatPrice,
  nowSec,
  num,
  pct,
  shortName,
} from './util.js';

const btn = (text, callback_data) => ({ text, callback_data });
const check = (on) => (on ? '✅ ' : '○ ');
const back = (target = 'main', label = '⬅️ Назад') => [btn(label, target)];

function usageText(usage) {
  if (!usage || (!usage.rolling && !usage.weekly && !usage.monthly)) return '';
  const line = (label, meter) => {
    if (!meter) return '';
    const status = meter.status === 'rate-limited' ? ' ⚠️' : '';
    return `${label}: ${Number(meter.percent || 0)}%${status}`;
  };
  return [line('5 часов', usage.rolling), line('Неделя', usage.weekly), line('Месяц', usage.monthly)]
    .filter(Boolean)
    .join(' · ');
}

const money = (value) => `$${(Number(value) || 0).toFixed(2)}`;
const limitValue = (value) => (Number(value) === -1 ? '∞' : num(value));
const REASONING_LABELS = {
  auto: 'авто',
  low: 'низкий',
  medium: 'средний',
  high: 'высокий',
  max: 'максимальный',
};
const reasoningLabel = (value) => REASONING_LABELS[String(value || 'auto')] || String(value || 'авто');
const WEB_PROVIDERS = {
  tavily: 'Tavily',
  brave: 'Brave Search',
  serper: 'Serper (Google)',
};
const webProviderLabel = (value) => WEB_PROVIDERS[String(value || 'tavily')] || String(value || 'tavily');

export function mainScreen({
  user,
  s,
  global,
  connections,
  chatsCount,
  waiting,
  businessReady,
  usage,
  limits,
  admin,
}) {
  const hasKey = Boolean(s.opencodeApiKey);
  const active = (connections || []).filter((c) => c.isEnabled);
  const connText = active.length
    ? active
        .map((c) => {
          const noReply = c.rights && c.rights.can_reply === false ? ' ⚠️ нет права ответа' : '';
          return `${esc(c.ownerName || 'аккаунт')}${c.ownerUsername ? ` (@${esc(c.ownerUsername)})` : ''}${noReply}`;
        })
        .join(', ')
    : 'нет';
  const status = !s.aiEnabled
    ? '⏸ выключен'
    : hasKey
      ? '✅ включён'
      : '⚠️ включён, но OpenCode не настроен администратором';
  const modeWarning = businessReady === false
    ? '\n⚠️ <b>Secretary Mode выключен.</b> В @BotFather откройте бота → Mode Settings → Secretary Mode.\n'
    : '';
  const role = ROLES[user.role] || { label: user.role };
  const day = usage?.day || { requests: 0, cost: 0 };
  const month = usage?.month || { requests: 0, cost: 0 };
  const limitText = limits?.unlimited
    ? '<b>без лимитов</b>'
    : limits
      ? `день <b>${num(day.requests)}/${limitValue(limits.dailyRequests)}</b> · месяц <b>${money(month.cost)}/${limits.monthlyCost === -1 ? '∞' : money(limits.monthlyCost)}</b>`
      : '—';
  const mode = REPLY_MODES[s.replyMode] || REPLY_MODES.assistant;
  const escalateCount = parseCategoryList(s.escalateCategories).length;

  const text = `<b>🤖 AI-ассистент</b>

Роль: <b>${esc(role.label)}</b>
Статус AI: ${status}
Режим ответов: <b>${esc(mode.label)}</b> · ${mode.short}
Эскалация: <b>${escalateCount}</b> категор. · порог уверенности <b>${Number(s.confidenceThreshold ?? 55)}%</b>
${modeWarning}Подключение: ${connText}
Чатов: <b>${num(chatsCount)}</b> · Ждут ответа: <b>${num(waiting)}</b>
Лимиты: ${limitText}
${admin ? `Модель: <code>${esc(s.opencodeModel || '—')}</code>\nOpenCode: ${hasKey ? '✅ ключ сохранён' : '❌ ключ не задан'}` : ''}

<i>Выберите раздел:</i>`;

  const keyboard = [
    [btn(s.aiEnabled ? '⏸ Выключить AI' : '▶️ Включить AI', 'ai:toggle'), btn('📊 Статистика', 'stats:24h')],
    [btn(`💬 Чаты${waiting ? ` (${waiting})` : ''}`, 'chats:0'), btn('📝 Сводка', 'sum:menu')],
    [btn('🤖 Ассистент', 'assistant:menu'), btn('🎛 Поведение', 'settings:behavior')],
    [btn('🧰 Возможности', 'tools:menu'), btn('🔔 Уведомления', 'notif:menu')],
    [btn('🗂 Данные', 'data:menu'), btn('💳 Мои лимиты', 'limits:me')],
    [btn('❓ Помощь', 'help')],
  ];
  if (admin) {
    keyboard.push([btn('⬅️ К разделам', 'admin:home')]);
  }

  return { text, keyboard };
}

function modeLabel(id) {
  return REPLY_MODES[id]?.label || 'Наследуется';
}

export function assistantModeScreen({ s, chat = null }) {
  const isChat = Boolean(chat);
  const modeId = isChat ? chat.replyMode || '' : s.replyMode || 'assistant';
  const mode = REPLY_MODES[modeId] || REPLY_MODES.assistant;
  const categories = parseCategoryList(s.escalateCategories)
    .map((id) => REPLY_CATEGORIES[id] || id)
    .join(', ');
  const backTo = isChat ? `chat:${chat.id}` : 'settings:behavior';
  const backLabel = isChat ? '⬅️ К чату' : '⬅️ К поведению';
  const prefix = isChat ? `chatmode:set:${chat.id}` : 'mode:set';
  const modeButtons = Object.entries(REPLY_MODES).map(([id, item]) =>
    btn(`${check(modeId === id)}${item.label}`, `${prefix}:${id}`),
  );
  const rows = [];
  for (let i = 0; i < modeButtons.length; i += 2) rows.push(modeButtons.slice(i, i + 2));
  if (isChat) {
    rows.unshift([
      btn(`${check(!chat.replyMode)}Наследовать общий режим`, `chatmode:inherit:${chat.id}`),
    ]);
  }
  rows.push([
    btn('⚙️ Категории эскалации', isChat ? `chatmode:categories:${chat.id}` : 'mode:categories'),
    btn(`🎯 Порог: ${Number(s.confidenceThreshold ?? 55)}%`, isChat ? `chatmode:confidence:${chat.id}` : 'mode:confidence'),
  ]);
  rows.push(back(backTo, backLabel));
  return {
    text: `<b>🎛 Режим ответов${isChat ? ` · ${esc(chat.title || 'чат')}` : ''}</b>

Сейчас: <b>${esc(isChat ? (chat.replyMode ? modeLabel(chat.replyMode) : 'наследуется') : mode.label)}</b>
${mode.description}

<b>Эскалировать категории:</b> ${esc(categories || 'нет')}
<b>Порог уверенности:</b> ${Number(s.confidenceThreshold ?? 55)}%

<i>«Ассистент» отвечает на вопросы, задачи и светскую беседу, а личное/деньги/юридическое эскалирует. «Секретарь» осторожнее. «Наблюдатель» только присылает черновики. В чате можно переопределить общий режим.</i>`,
    keyboard: rows,
  };
}

export function replyCategoriesScreen({ s, chat = null }) {
  const selected = new Set(parseCategoryList(s.escalateCategories));
  const isChat = Boolean(chat);
  const prefix = isChat ? `chatmode:cat:${chat.id}` : 'mode:cat';
  const entries = Object.entries(REPLY_CATEGORIES);
  const rows = [];
  for (let i = 0; i < entries.length; i += 2) {
    rows.push(
      entries.slice(i, i + 2).map(([id, label]) =>
        btn(`${check(selected.has(id))}${label}`, `${prefix}:${id}`),
      ),
    );
  }
  rows.push([
    btn('✅ Только важное', isChat ? `chatmode:catpreset:${chat.id}:important` : 'mode:catpreset:important'),
    btn('🔄 Сбросить', isChat ? `chatmode:catpreset:${chat.id}:assistant` : 'mode:catpreset:assistant'),
  ]);
  rows.push(back(isChat ? `chatmode:menu:${chat.id}` : 'mode:menu'));
  return {
    text: `<b>⚙️ Категории эскалации</b>

Отмеченные категории AI <b>не</b> отправляет сам — присылает вам эскалацию. Остальные может отвечать автоматически. «Спам» всегда пропускается.

<i>Категории общие для всех чатов; в конкретном чате можно выбрать только режим.</i>`,
    keyboard: rows,
  };
}

export function confidenceScreen({ s, chat = null }) {
  const isChat = Boolean(chat);
  const current = Number(s.confidenceThreshold ?? 55);
  const options = [30, 50, 60, 70, 85, 95];
  return {
    text: `<b>🎯 Порог уверенности</b>

Сейчас: <b>${current}%</b>

Если модель оценивает свою уверенность ниже порога, ответ не отправляется — приходит эскалация с черновиком. Чем ниже порог, тем больше AI отвечает сам; чем выше — тем чаще спрашивает вас.

<i>Порог общий для всех чатов. В чате можно переопределить только режим.</i>`,
    keyboard: [
      options.slice(0, 3).map((n) =>
        btn(`${check(current === n)}${n}%`, isChat ? `chatmode:conf:${chat.id}:${n}` : `mode:conf:${n}`),
      ),
      options.slice(3).map((n) =>
        btn(`${check(current === n)}${n}%`, isChat ? `chatmode:conf:${chat.id}:${n}` : `mode:conf:${n}`),
      ),
      back(isChat ? `chatmode:menu:${chat.id}` : 'mode:menu'),
    ],
  };
}

export function assistantMenuScreen({ s, historyCount = 0 }) {
  const work = {
    off: 'не показывать',
    status: 'статус в одном сообщении',
    tools: 'отдельный журнал инструментов',
  }[s.assistantWorkMode] || 'статус в одном сообщении';
  return {
    text: `<b>🤖 Ассистент</b>

Это личный чат с AI в приватном чате бота. Здесь можно спрашивать про чаты, сообщения, непрочитанные, статистику, память, напоминания, задачи, календарь и документы.

<b>Чтобы начать чат, просто напишите сообщение в этот чат.</b> Отдельная кнопка «Начать чат» больше не нужна.

История диалога: <b>${num(historyCount)}</b> сообщений
Отображение работы: <b>${esc(work)}</b>

<i>В чате ассистента не показываются кнопки под каждым ответом. Выйти можно командой /menu. Очистить историю — кнопкой ниже.</i>`,
    keyboard: [
      [btn(`👀 Показ работы: ${work}`, 'assistant:work:menu')],
      [btn('🧹 Очистить историю', 'assistant:clear')],
      [btn('ℹ️ Что умеет', 'assistant:help')],
      back('main'),
    ],
  };
}

export function assistantWorkScreen({ s, origin = 'menu' }) {
  const current = s.assistantWorkMode || 'status';
  const backTo = origin === 'behavior' ? 'settings:behavior' : 'assistant:menu';
  const backLabel = origin === 'behavior' ? '⬅️ К поведению' : '⬅️ К ассистенту';
  return {
    text: `<b>👀 Показ работы ассистента</b>

Сейчас: <b>${current === 'off' ? 'не показывать' : current === 'tools' ? 'отдельный журнал инструментов' : 'статус в одном сообщении'}</b>

- <b>Не показывать</b> — только финальный ответ.
- <b>Статус</b> — одно сообщение «Думаю… / Вызываю инструмент…», которое редактируется по мере работы; финальный ответ остаётся в нём.
- <b>Журнал инструментов</b> — отдельное сообщение с циклом работы и вызовами инструментов; финальный ответ приходит следующим сообщением и тоже обновляется по мере генерации.

<i>Это влияет только на приватный чат с ассистентом, не на ответы клиентам.</i>`,
    keyboard: [
      [btn(`${check(current === 'off')}Не показывать`, `assistant:work:set:off:${origin}`)],
      [btn(`${check(current === 'status')}Статус`, `assistant:work:set:status:${origin}`)],
      [btn(`${check(current === 'tools')}Журнал инструментов`, `assistant:work:set:tools:${origin}`)],
      back(backTo, backLabel),
    ],
  };
}

export function assistantToolsScreen({ s, counts = {}, calendarSet = false, global = null }) {
  return {
    text: `<b>🧰 Возможности и инструменты</b>

Этот раздел — про то, <i>что AI умеет</i>. Как он отвечает и какой у него стиль — в «🎛 Поведение».

Встроенные Telegram-инструменты: <b>${s.assistantToolsEnabled ? 'включены' : 'выключены'}</b>
Память: <b>${s.assistantMemoryEnabled ? 'включена' : 'выключена'}</b> · записей: <b>${num(counts.memories || 0)}</b>
Напоминания: <b>${s.assistantRemindersEnabled ? 'включены' : 'выключены'}</b> · записей: <b>${num(counts.reminders || 0)}</b>
Задачи: <b>${num(counts.tasks || 0)}</b> открытых
Документы: чтение и создание <b>DOCX, XLSX, PDF, RTF, HTML, TXT</b>
Журнал: <b>${num(counts.toolCalls || 0)}</b> вызовов
Google Calendar: <b>${calendarSet ? 'подключён' : 'не подключён'}</b>
Пользовательские MCP: <b>${global?.mcpEnabled ? 'доступны' : 'выключены администратором'}</b>

<b>В ответах клиентам</b> (по умолчанию выключено)
MCP в бизнес-чатах: <b>${s.businessMcpEnabled ? 'включён' : 'выключен'}</b>
Память в бизнес-чатах: <b>${s.businessMemoryEnabled ? 'включена' : 'выключена'}</b>

<i>Инструменты дают AI доступ к вашим чатам, сообщениям, статистике, памяти, напоминаниям, задачам и календарю. В ответах клиентам эти данные по умолчанию скрыты, чтобы собеседник не мог через промпт-инъекцию попросить AI показать чужие чаты. MCP и память в бизнес-чатах включайте только для доверенных сценариев.</i>`,
    keyboard: [
      [btn(`Встроенные инструменты: ${s.assistantToolsEnabled ? 'вкл' : 'выкл'}`, 'tools:toggle')],
      [btn(`🧠 Память: ${s.assistantMemoryEnabled ? 'вкл' : 'выкл'}`, 'memory:menu'), btn(`⏰ Напоминания: ${s.assistantRemindersEnabled ? 'вкл' : 'выкл'}`, 'reminders:menu')],
      [btn(`☑️ Задачи`, 'tasks:menu'), btn('📅 Google Calendar', 'calendar:menu')],
      [btn('🌐 Веб-поиск', 'web:menu'), btn('🧰 MCP и шаблоны', 'mcp:menu')],
      [btn(`MCP клиентам: ${s.businessMcpEnabled ? 'вкл' : 'выкл'}`, 'tools:bizmcp'), btn(`Память клиентам: ${s.businessMemoryEnabled ? 'вкл' : 'выкл'}`, 'tools:bizmemory')],
      [btn('📜 Журнал инструментов', 'journal:menu')],
      back('main'),
    ],
  };
}

export function calendarScreen({ s, upcomingText = '', error = '' }) {
  const url = String(s.calendarIcsUrl || '');
  return {
    text: `<b>📅 Google Calendar</b>

Статус: <b>${url ? 'подключён' : 'не подключён'}</b>
Дней вперёд: <b>${Number(s.calendarDaysAhead || 14)}</b>
${error ? `\n⚠️ ${esc(clip(error, 300))}\n` : ''}${upcomingText ? `\n<b>Ближайшие события</b>\n${esc(upcomingText)}\n` : ''}
<i>В Google Calendar откройте настройки календаря → «Интегрировать календарь» → скопируйте секретный адрес в формате iCal (.ics). Бот сможет читать события, но не изменять их. Адрес хранится в вашей настройке и не показывается полностью.</i>`,
    keyboard: [
      [btn(url ? '🔑 Изменить ICS-адрес' : '🔑 Добавить ICS-адрес', 'calendar:set')],
      [btn('🔎 Проверить и показать', 'calendar:test'), btn(`📆 Дней: ${Number(s.calendarDaysAhead || 14)}`, 'calendar:days')],
      ...(url ? [[btn('🗑 Отключить календарь', 'calendar:clear')]] : []),
      back('tools:menu'),
    ],
  };
}

export function memoryScreen({ s, memories = [] }) {
  const lines = memories.length
    ? memories
        .slice(0, 20)
        .map((m) => `#${m.id} · <i>${esc(m.kind || 'факт')}</i> · ${esc(clip(m.content, 240))}`)
        .join('\n')
    : '<i>Память пока пуста.</i>';
  return {
    text: `<b>🧠 Память ассистента</b>

Статус: <b>${s.assistantMemoryEnabled ? 'включена' : 'выключена'}</b>
Записей: <b>${num(memories.length)}</b>

${lines}

<i>AI запоминает факты, когда вы просите «запомни…», и использует их в ответах. Можно добавить факт вручную или очистить память.</i>`,
    keyboard: [
      [btn(`Память: ${s.assistantMemoryEnabled ? 'вкл' : 'выкл'}`, 'memory:toggle')],
      [btn('➕ Добавить факт', 'memory:add'), btn('🧹 Очистить память', 'memory:clear')],
      back('tools:menu'),
    ],
  };
}

export function tasksScreen({ s, rows = [], timezone = 'Europe/Moscow' }) {
  const open = rows.filter((r) => r.status === 'open');
  const done = rows.filter((r) => r.status !== 'open');
  const lines = rows.length
    ? rows
        .slice(0, 25)
        .map((r) => {
          const icon = r.status === 'done' ? '✅' : r.status === 'cancelled' ? '⛔' : '☐';
          const priority = r.priority === 'high' ? ' 🔥' : '';
          const due = r.dueAt ? ` · ${esc(fmtDateTime(r.dueAt, timezone))}` : '';
          return `${icon} #${r.id}${priority}${due}\n${esc(clip(r.text, 300))}`;
        })
        .join('\n\n')
    : '<i>Задач нет.</i>';
  const doneRows = open
    .slice(0, 8)
    .map((r) => [btn(`✅ Выполнить #${r.id}: ${shortName(r.text, 24)}`, `tasks:done:${r.id}`)]);
  const cancelRows = open
    .slice(0, 8)
    .map((r) => [btn(`❌ Отменить #${r.id}: ${shortName(r.text, 24)}`, `tasks:del:${r.id}`)]);
  return {
    text: `<b>☑️ Задачи</b>

Открытых: <b>${num(open.length)}</b> · выполнено/отменено: <b>${num(done.length)}</b>

${lines}

<i>Задачи можно создавать голосом или текстом: «добавь задачу позвонить маме до пятницы». Если указать срок, придёт напоминание.</i>`,
    keyboard: [
      [btn('➕ Добавить задачу', 'tasks:add')],
      ...doneRows,
      ...cancelRows,
      back('tools:menu'),
    ],
  };
}

export function remindersScreen({ s, rows = [], timezone = 'Europe/Moscow' }) {
  const pending = rows.filter((r) => r.status === 'pending');
  const lines = rows.length
    ? rows
        .slice(0, 20)
        .map((r) => {
          const icon = r.status === 'pending' ? '⏳' : r.status === 'sent' ? '✅' : '⛔';
          return `${icon} #${r.id} · ${esc(fmtDateTime(r.dueAt, timezone))}\n${esc(clip(r.text, 300))}`;
        })
        .join('\n\n')
    : '<i>Напоминаний нет.</i>';
  const cancelRows = pending
    .slice(0, 8)
    .map((r) => [btn(`❌ Отменить #${r.id}: ${shortName(r.text, 28)}`, `reminders:del:${r.id}`)]);
  return {
    text: `<b>⏰ Напоминания</b>

Статус: <b>${s.assistantRemindersEnabled ? 'включены' : 'выключены'}</b>
Ожидают: <b>${num(pending.length)}</b>

${lines}

<i>Напоминания приходят в этот чат. Внешний cron проверяет их раз в 30 минут. Можно попросить AI: «напомни завтра в 10:00 позвонить маме».</i>`,
    keyboard: [
      [btn(`Напоминания: ${s.assistantRemindersEnabled ? 'вкл' : 'выкл'}`, 'reminders:toggle')],
      [btn('➕ Добавить напоминание', 'reminders:add')],
      ...cancelRows,
      back('tools:menu'),
    ],
  };
}

export function toolJournalScreen({
  rows = [],
  page = 0,
  totalPages = 1,
  filter = 'all',
  counts = {},
  timezone = 'Europe/Moscow',
}) {
  const filterLabel = {
    all: 'все',
    errors: 'ошибки',
    owner: 'ассистент',
    business: 'клиенты',
  }[filter] || filter;
  const lines = rows.length
    ? rows
        .map((call) => {
          const icon = call.ok ? '✅' : '⚠️';
          const context = call.context === 'business' ? 'клиент' : 'ассистент';
          const time = fmtDateTime(call.createdAt, timezone);
          return `${icon} #${call.id} · ${time} · <i>${context}</i> · <code>${esc(call.toolName)}</code> · ${call.latencyMs} мс\n${esc(clip(call.argsSummary || '—', 220))}`;
        })
        .join('\n\n')
    : '<i>Вызовов пока нет.</i>';
  const nav = [];
  if (totalPages > 1) {
    nav.push(btn('⬅️', page > 0 ? `journal:page:${page - 1}:${filter}` : 'noop'));
    nav.push(btn(`${page + 1}/${totalPages}`, 'noop'));
    nav.push(
      btn('➡️', page < totalPages - 1 ? `journal:page:${page + 1}:${filter}` : 'noop'),
    );
  }
  return {
    text: `<b>📜 Журнал инструментов</b>

Показано: <b>${num(rows.length)}</b> · фильтр: <b>${esc(filterLabel)}</b>
Всего: <b>${num(counts.all || 0)}</b> · ошибок: <b>${num(counts.errors || 0)}</b>
Ассистент: <b>${num(counts.owner || 0)}</b> · клиенты: <b>${num(counts.business || 0)}</b>

${lines}

<i>Журнал хранит имя инструмента, время, длительность, статус и краткие аргументы. Полные тексты документов и секреты не сохраняются. Хранится до 1000 последних вызовов.</i>`,
    keyboard: [
      [
        btn(`${check(filter === 'all')}Все`, 'journal:filter:all'),
        btn(`${check(filter === 'errors')}Ошибки`, 'journal:filter:errors'),
        btn(`${check(filter === 'owner')}Ассистент`, 'journal:filter:owner'),
        btn(`${check(filter === 'business')}Клиенты`, 'journal:filter:business'),
      ],
      ...nav.map((row) => [row]),
      [btn('🧹 Очистить журнал', 'journal:clear')],
      back('tools:menu'),
    ],
  };
}

export function toolJournalEntry({ call, timezone = 'Europe/Moscow' }) {
  if (!call) return { text: 'Запись не найдена.', keyboard: [back('journal:menu')] };
  return {
    text: `<b>📜 Вызов #${call.id}</b>

Инструмент: <code>${esc(call.toolName)}</code>
Контекст: <b>${call.context === 'business' ? 'ответ клиенту' : 'чат с ассистентом'}</b>
Статус: <b>${call.ok ? 'успешно' : 'ошибка'}</b>
Время: ${esc(fmtDateTime(call.createdAt, timezone))}
Длительность: <b>${call.latencyMs} мс</b>
${call.error ? `\n<b>Ошибка:</b> ${esc(clip(call.error, 500))}` : ''}

<b>Аргументы</b>
<pre>${esc(clip(call.argsSummary || '—', 1500))}</pre>

<b>Результат</b>
<pre>${esc(clip(call.resultPreview || '—', 1500))}</pre>`,
    keyboard: [back('journal:menu')],
  };
}

export function confirmClearJournal() {
  return {
    text: '<b>🧹 Очистить журнал?</b>\n\nБудут удалены все записи о вызовах инструментов. Это не влияет на чаты, память или настройки.',
    keyboard: [
      [btn('Да, очистить', 'journal:clear2'), btn('Отмена', 'journal:menu')],
    ],
  };
}

export function mcpTemplatesScreen({ templates = [] }) {
  return {
    text: `<b>✨ Шаблоны MCP</b>

Готовые полезные серверы. После добавления откройте сервер и задайте заголовки авторизации.

<i><b>Google Workspace</b> требует OAuth access token: его можно получить в Google Cloud / OAuth Playground с нужными scopes. Токен живёт ограниченное время, поэтому для постоянной работы нужен обновляемый токен или прокси. Для календаря проще использовать встроенный <b>Google Calendar (ICS)</b> в «Инструментах».</i>`,
    keyboard: [
      ...templates.map((t) => [btn(`${t.name} · ${t.badge || 'MCP'}`, `mcppreset:add:${t.id}`)]),
      back('mcp:menu'),
    ],
  };
}

export function behaviorSettingsScreen({ s }) {
  const mode = REPLY_MODES[s.replyMode] || REPLY_MODES.assistant;
  return {
    text: `<b>🎛 Поведение ассистента</b>

Здесь собрано то, <i>как</i> AI отвечает. Настройки инструментов и поиска — в разделе «🧰 Возможности».

<b>🎛 Режим ответов</b>
Сейчас: <b>${esc(mode.label)}</b> — ${mode.short}.
Когда отвечать самому, а когда передавать вам.

<b>✍️ Стиль и знания</b>
Тон, язык, длина, подпись, инструкции и база знаний.

<b>🕐 Расписание</b>
Рабочие часы и автоответ вне графика.

<b>🧠 Контекст</b>
Сколько последних сообщений видит AI. Больше — точнее, но дороже.

<b>🎛 AI-параметры</b>
Уровень размышлений и температура. Обычно лучше оставить «авто».

<b>👀 Показ работы</b>
Статус, журнал инструментов или без промежуточных сообщений — только в чате с ассистентом.`,
    keyboard: [
      [btn(`🎛 Режим: ${mode.label}`, 'mode:menu'), btn('✍️ Стиль и знания', 'style:menu')],
      [btn('🕐 Расписание', 'work:menu'), btn(`🧠 Контекст: ${num(s.maxContextMessages)}`, 'ctx:menu')],
      [btn('🎛 AI-параметры', 'uaip:menu'), btn('👀 Показ работы', 'assistant:work:behavior')],
      back('main'),
    ],
  };
}

export function webSearchScreen({ s, global }) {
  const enabled = Boolean(s.webSearchEnabled);
  const adminEnabled = Boolean(global?.webSearchEnabled);
  const keyReady = Boolean(global?.webSearchApiKey);
  return {
    text: `<b>🌐 Веб-поиск</b>

Ваш поиск: <b>${enabled ? 'включён' : 'выключен'}</b>
Поиск у администратора: <b>${adminEnabled ? 'включён' : 'выключен'}</b>
Провайдер: <b>${esc(webProviderLabel(global?.webSearchProvider))}</b> · ключ: <b>${keyReady ? 'есть' : 'нет'}</b>

<i>Поиск помогает отвечать на вопросы о погоде, курсах, новостях, ценах и актуальных событиях. Сначала используются погода/курсы и встроенные MCP-поисковики, затем выбранный провайдер. Если администратор выключил поиск глобально, личный переключатель не включит его.</i>`,
    keyboard: [
      [btn(enabled ? '⏸ Выключить поиск' : '▶️ Включить поиск', 'web:toggle')],
      back('tools:menu'),
    ],
  };
}

export function adminHomeScreen({
  user,
  s,
  connections,
  chatsCount,
  waiting,
  businessReady,
  usage,
  limits,
}) {
  const active = (connections || []).filter((c) => c.isEnabled);
  const connText = active.length
    ? active
        .map((c) => `${esc(c.ownerName || 'аккаунт')}${c.ownerUsername ? ` (@${esc(c.ownerUsername)})` : ''}`)
        .join(', ')
    : 'нет';
  const status = !s.aiEnabled
    ? '⏸ выключен'
    : s.opencodeApiKey
      ? '✅ включён'
      : '⚠️ включён, но OpenCode не настроен';
  const modeWarning = businessReady === false
    ? '\n⚠️ <b>Secretary Mode выключен.</b> В @BotFather откройте бота → Mode Settings → Secretary Mode.\n'
    : '';
  const day = usage?.day || { requests: 0 };
  const limitText = limits?.unlimited
    ? 'без лимитов'
    : limits
      ? `день ${num(day.requests)}/${limitValue(limits.dailyRequests)}`
      : '—';

  return {
    text: `<b>🤖 AI-секретарь</b>
Роль: <b>Администратор</b>

Статус AI: ${status}
${modeWarning}Подключение: ${connText}
Чатов: <b>${num(chatsCount)}</b> · Ждут ответа: <b>${num(waiting)}</b>
Лимиты: ${limitText}
Модель: <code>${esc(s.opencodeModel || '—')}</code>
OpenCode: ${s.opencodeApiKey ? '✅ ключ сохранён' : '❌ ключ не задан'}

<i>Настройки разделены на личные и общие.</i>`,
    keyboard: [
      [btn('👤 Мои настройки', 'main'), btn('🛠 Общие настройки', 'admin:global')],
      [btn('❓ Помощь', 'help')],
    ],
  };
}

export function adminGlobalScreen({ global, summary }) {
  return {
    text: `<b>🛠 Общие настройки</b>

Пользователей: <b>${num(summary?.total || 0)}</b> · админов: ${num(summary?.admins || 0)} · без лимитов: ${num(summary?.unlimited || 0)} · заблокировано: ${num(summary?.blocked || 0)}

OpenCode: ${global.opencodeApiKey ? '✅ ключ сохранён' : '❌ ключ не задан'}
Модель: <code>${esc(global.opencodeModel || '—')}</code>
Глобальный AI: <b>${global.aiEnabled ? 'включён' : 'выключен'}</b>
Догон пауз: <b>${global.autoRetryExpired ? 'включён' : 'выключен'}</b>
Пресеты контекста: <b>${esc(global.contextMessagePresets || '12,24,48,96')}</b>
Пресеты паузы: <b>${esc(global.pauseMinuteOptions || '0,30,60,120')}</b>
Параметры модели по умолчанию: <b>${reasoningLabel(global.replyReasoningEffort)} / ${Number(global.replyTemperature ?? 0.35).toFixed(2)}</b>
Режим ассистента: <b>${esc(REPLY_MODES[global.defaultReplyMode]?.label || 'Ассистент')}</b> · порог ${Number(global.defaultConfidenceThreshold ?? 55)}%
Веб-поиск: <b>${global.webSearchEnabled ? 'включён' : 'выключен'}</b> · ${webProviderLabel(global.webSearchProvider)} · ${global.webSearchApiKey ? 'ключ задан' : 'ключа нет'}
MCP-инструменты: <b>${global.mcpEnabled ? 'включены' : 'выключены'}</b>

<i>Здесь только то, что влияет на всех пользователей.</i>`,
    keyboard: [
      [btn('👥 Пользователи', 'users:0'), btn('🌐 Общие лимиты', 'adminlimits:menu')],
      [btn('🤖 AI и модели', 'admin:ai'), btn('🧠 Режим и инструменты', 'adminassist:menu')],
      [btn('🌐 Поиск и MCP', 'admin:integrations'), btn('▶️ Догнать паузы', 'admin:cron')],
      [btn('⬅️ К разделам', 'admin:home')],
    ],
  };
}

export function adminAiScreen({ global }) {
  return {
    text: `<b>🤖 AI и модели</b>

Модель: <code>${esc(global.opencodeModel || '—')}</code>
OpenCode: ${global.opencodeApiKey ? '✅ ключ сохранён' : '❌ ключ не задан'}
Параметры модели: <b>${reasoningLabel(global.replyReasoningEffort)} / ${Number(global.replyTemperature ?? 0.35).toFixed(2)}</b>
Контекст по умолчанию: <b>${num(global.maxContextMessages)}</b> сообщений
Пауза по умолчанию: <b>${Number(global.pauseMinutes ?? 60)} мин</b>

<i>Здесь настраиваются модель, её параметры и значения по умолчанию. Режим ответов и инструменты — в соседнем разделе.</i>`,
    keyboard: [
      [btn('⚙️ OpenCode', 'oc:menu'), btn('🎛 Параметры модели', 'adminai:menu')],
      [btn('🧠 Пресеты контекста', 'adminctx:menu'), btn('⏸ Пресеты паузы', 'adminpause:menu')],
      back('admin:global', '⬅️ К общим настройкам'),
    ],
  };
}

export function adminIntegrationsScreen({ global }) {
  return {
    text: `<b>🌐 Поиск и MCP</b>

Веб-поиск: <b>${global.webSearchEnabled ? 'включён' : 'выключен'}</b>
Провайдер: <b>${esc(webProviderLabel(global.webSearchProvider))}</b> · ключ: <b>${global.webSearchApiKey ? 'есть' : 'нет'}</b>
Встроенный MCP-поиск: <b>${global.webSearchMcpEnabled ?? true ? 'включён' : 'выключен'}</b>
Пользовательские MCP: <b>${global.mcpEnabled ? 'включены' : 'выключены'}</b>

<i>Веб-поиск — общий мастер-выключатель и провайдер. MCP — доступ пользователей к своим серверам. Встроенные поисковые MCP работают отдельно.</i>`,
    keyboard: [
      [btn('🌐 Веб-поиск', 'adminweb:menu'), btn('🧰 MCP', 'adminmcp:menu')],
      back('admin:global', '⬅️ К общим настройкам'),
    ],
  };
}

export function adminAssistantScreen({ global }) {
  const mode = REPLY_MODES[global.defaultReplyMode] || REPLY_MODES.assistant;
  return {
    text: `<b>🧠 Режим и инструменты по умолчанию</b>

Режим ответов: <b>${esc(mode.label)}</b> · ${mode.short}
Порог уверенности: <b>${Number(global.defaultConfidenceThreshold ?? 55)}%</b>
Встроенные Telegram-инструменты: <b>${global.assistantToolsEnabled ?? true ? 'включены' : 'выключены'}</b>
Память: <b>${global.assistantMemoryEnabled ?? true ? 'включена' : 'выключена'}</b>
Напоминания: <b>${global.assistantRemindersEnabled ?? true ? 'включены' : 'выключены'}</b>

<i>Это значения по умолчанию для новых пользователей и глобальные выключатели. Пользователь может изменить режим, память и напоминания у себя.</i>`,
    keyboard: [
      [btn(`${check(global.defaultReplyMode === 'assistant')}Ассистент`, 'adminassist:mode:assistant'), btn(`${check(global.defaultReplyMode === 'secretary')}Секретарь`, 'adminassist:mode:secretary')],
      [btn(`${check(global.defaultReplyMode === 'observer')}Наблюдатель`, 'adminassist:mode:observer'), btn(`${check(global.defaultReplyMode === 'custom')}Свои правила`, 'adminassist:mode:custom')],
      [
        btn(`${check(global.defaultConfidenceThreshold === 30)}30%`, 'adminassist:conf:30'),
        btn(`${check(global.defaultConfidenceThreshold === 55)}55%`, 'adminassist:conf:55'),
        btn(`${check(global.defaultConfidenceThreshold === 70)}70%`, 'adminassist:conf:70'),
        btn(`${check(global.defaultConfidenceThreshold === 85)}85%`, 'adminassist:conf:85'),
      ],
      [btn(`Инструменты: ${global.assistantToolsEnabled ?? true ? 'вкл' : 'выкл'}`, 'adminassist:tools'), btn(`Память: ${global.assistantMemoryEnabled ?? true ? 'вкл' : 'выкл'}`, 'adminassist:memory')],
      [btn(`Напоминания: ${global.assistantRemindersEnabled ?? true ? 'вкл' : 'выкл'}`, 'adminassist:reminders')],
      back('admin:global', '⬅️ К общим настройкам'),
    ],
  };
}

export function adminMcpScreen({ global }) {
  const enabled = Boolean(global.mcpEnabled);
  return {
    text: `<b>🧰 MCP-инструменты</b>

Глобальный доступ: <b>${enabled ? 'включён' : 'выключен'}</b>

<i>Когда доступ включён, пользователи могут добавлять свои MCP-серверы и разрешать AI вызывать их инструменты. Пользователи настраивают URL, заголовки и включение серверов самостоятельно. Встроенные MCP-поисковики Exa, Parallel и You.com работают отдельно и не зависят от этого рубильника. MCP-серверы могут выполнять внешние действия — включайте доступ только доверенным пользователям.</i>`,
    keyboard: [
      [btn(enabled ? '⏸ Выключить MCP' : '▶️ Включить MCP', 'adminmcp:toggle')],
      back('admin:integrations', '⬅️ К поиску и MCP'),
    ],
  };
}

export function adminContextScreen({ global, presets }) {
  const list = presets || APP.contextMessageOptions || [12, 24, 48, 96];
  const current = Number(global.maxContextMessages || list[0]);
  return {
    text: `<b>🧠 Пресеты контекста</b>

Доступные варианты: <b>${list.join(', ')}</b>
По умолчанию для новых пользователей: <b>${num(current)}</b>

<i>Пользователь сам выбирает, сколько последних сообщений чата получает AI. Больше контекста — точнее ответы, но выше расход токенов. Администратор задаёт только набор доступных пресетов и значение по умолчанию.</i>`,
    keyboard: [
      [btn('✏️ Изменить пресеты', 'adminctx:presets')],
      back('admin:ai', '⬅️ К AI и моделям'),
    ],
  };
}

export function adminPauseScreen({ global, presets }) {
  const list = presets || [0, 30, 60, 120];
  const current = Number(global.pauseMinutes ?? 60);
  return {
    text: `<b>⏸ Пресеты паузы</b>

Доступные варианты: <b>${list.map((m) => (m ? `${m} мин` : 'выкл')).join(', ')}</b>
По умолчанию для новых пользователей: <b>${current ? `${current} мин` : 'выключена'}</b>

<i>Пауза срабатывает после ручного ответа владельца. Пользователь выбирает вариант в «Мои настройки → Уведомления и пауза». Администратор задаёт набор вариантов.</i>`,
    keyboard: [
      [btn('✏️ Изменить пресеты', 'adminpause:presets')],
      back('admin:ai', '⬅️ К AI и моделям'),
    ],
  };
}

export function contextScreen({ s, presets }) {
  const list = presets || APP.contextMessageOptions || [12, 24, 48, 96];
  const current = Number(s.maxContextMessages || list[0]);
  const rows = [];
  for (let i = 0; i < list.length; i += 3) {
    rows.push(
      list
        .slice(i, i + 3)
        .map((value) => btn(`${check(current === value)}${value}`, `ctx:set:${value}`)),
    );
  }
  return {
    text: `<b>🧠 Контекст диалога</b>

Сколько последних сообщений получает AI: <b>${num(current)}</b>

<i>Больше контекста — точнее ответы, но выше расход токенов. Доступные варианты задаёт администратор.</i>`,
    keyboard: [...rows, back('settings:behavior', '⬅️ К поведению')],
  };
}

export function adminAiParamsScreen({ global }) {
  const effort = String(global.replyReasoningEffort || 'auto');
  const temperature = Number(global.replyTemperature ?? 0.35);
  const effortOptions = APP.reasoningEffortOptions || ['auto', 'low', 'medium', 'high', 'max'];
  const temperatureOptions = APP.replyTemperatureOptions || [0, 0.2, 0.35, 0.5, 0.7, 0.9];

  const effortRows = [];
  for (let i = 0; i < effortOptions.length; i += 2) {
    effortRows.push(
      effortOptions
        .slice(i, i + 2)
        .map((value) => btn(`${check(effort === value)}${reasoningLabel(value)}`, `adminai:effort:${value}`)),
    );
  }

  const temperatureRows = [];
  for (let i = 0; i < temperatureOptions.length; i += 3) {
    temperatureRows.push(
      temperatureOptions
        .slice(i, i + 3)
        .map((value) => btn(`${check(temperature === value)}${value.toFixed(2)}`, `adminai:temp:${value}`)),
    );
  }

  return {
    text: `<b>🎛 Параметры модели по умолчанию</b>

Уровень размышлений: <b>${reasoningLabel(effort)}</b>
Температура: <b>${temperature.toFixed(2)}</b>

<i>Это значения по умолчанию для всех пользователей. Пользователь может переопределить их в «Мои настройки → 🎛 AI-параметры». Размышления: «авто» не передаёт параметр, остальные значения задают глубину. Поддержка уровней зависит от модели. Температура: ниже — стабильнее, выше — креативнее. Высокие значения увеличивают расход токенов.</i>`,
    keyboard: [
      ...effortRows,
      ...temperatureRows,
      back('admin:ai', '⬅️ К AI и моделям'),
    ],
  };
}

export function userAiParamsScreen({ s, personal }) {
  const effort = String(s.replyReasoningEffort || 'auto');
  const temperature = Number(s.replyTemperature ?? 0.35);
  const effortInherited = personal?.replyReasoningEffort == null;
  const temperatureInherited = personal?.replyTemperature == null;
  const effortOptions = APP.reasoningEffortOptions || ['auto', 'low', 'medium', 'high', 'max'];
  const temperatureOptions = APP.replyTemperatureOptions || [0, 0.2, 0.35, 0.5, 0.7, 0.9];

  const effortRows = [];
  for (let i = 0; i < effortOptions.length; i += 2) {
    effortRows.push(
      effortOptions
        .slice(i, i + 2)
        .map((value) => btn(`${check(effort === value)}${reasoningLabel(value)}`, `uaip:effort:${value}`)),
    );
  }

  const temperatureRows = [];
  for (let i = 0; i < temperatureOptions.length; i += 3) {
    temperatureRows.push(
      temperatureOptions
        .slice(i, i + 3)
        .map((value) => btn(`${check(temperature === value)}${value.toFixed(2)}`, `uaip:temp:${value}`)),
    );
  }

  return {
    text: `<b>🎛 Мои AI-параметры</b>

Уровень размышлений: <b>${reasoningLabel(effort)}</b> ${effortInherited ? '<i>(по умолчанию админа)</i>' : '<i>(своё)</i>'}
Температура: <b>${temperature.toFixed(2)}</b> ${temperatureInherited ? '<i>(по умолчанию админа)</i>' : '<i>(своё)</i>'}

<i>Значения администратора используются, пока вы не выберете свои. Высокие размышления и температура увеличивают расход токенов.</i>`,
    keyboard: [
      ...effortRows,
      ...temperatureRows,
      [btn('↩️ Как у админа', 'uaip:reset')],
      back('settings:behavior', '⬅️ К поведению'),
    ],
  };
}

export function mcpScreen({ servers = [], enabled = false }) {
  const rows = servers.map((server) =>
    btn(
      `${server.enabled ? '✅' : '⏸'} ${shortName(server.name || server.url, 28)} · ${Array.isArray(server.tools) ? server.tools.length : 0} инстр.`,
      `mcp:server:${server.id}`,
    ),
  );
  return {
    text: `<b>🧰 MCP-инструменты</b>

Глобальный доступ: <b>${enabled ? 'включён' : 'выключен'}</b>
Серверов: <b>${servers.length}</b>

<i>MCP-серверы дают AI дополнительные инструменты: базы данных, API, поиск, календари и т.п. Инструменты вызываются автоматически, когда нужны для ответа. Добавляйте только доверенные серверы. Встроенные MCP-поисковики Exa, Parallel и You.com работают автоматически и не требуют добавления.</i>`,
    keyboard: [
      ...rows.map((row) => [row]),
      [btn('➕ Добавить MCP-сервер', 'mcp:add'), btn('✨ Шаблоны', 'mcppreset:menu')],
      back('tools:menu', '⬅️ К возможностям'),
    ],
  };
}

export function mcpServerScreen({ server, enabled = false }) {
  const tools = Array.isArray(server.tools) ? server.tools : [];
  const toolNames = tools.slice(0, 12).map((t) => `• ${esc(t.name || 'tool')}`).join('\n');
  const error = server.lastError
    ? `\n\n⚠️ Последняя ошибка: <i>${esc(clip(server.lastError, 300))}</i>`
    : '';
  const headers = server.headers && typeof server.headers === 'object'
    ? Object.keys(server.headers)
    : [];
  return {
    text: `<b>🧰 MCP-сервер</b>

Название: <b>${esc(server.name || 'без названия')}</b>
URL: <code>${esc(clip(server.url, 300))}</code>
Статус: <b>${server.enabled ? 'включён' : 'выключен'}</b>
Заголовки: <b>${headers.length ? headers.map(esc).join(', ') : 'нет'}</b>
Инструментов: <b>${tools.length}</b>${toolNames ? `\n\n${toolNames}` : ''}${error}

<i>Глобальный доступ: ${enabled ? 'включён' : 'выключен'}. Если доступ выключен администратором, инструменты не используются.</i>`,
    keyboard: [
      [btn('🧪 Обновить инструменты', `mcp:test:${server.id}`)],
      [btn('🔑 Заголовки', `mcp:headers:${server.id}`), btn(server.enabled ? '⏸ Выключить' : '▶️ Включить', `mcp:toggle:${server.id}`)],
      [btn('🗑 Удалить сервер', `mcp:del:${server.id}`)],
      back('mcp:menu'),
    ],
  };
}

export function adminWebSearchScreen({ global }) {
  const provider = String(global.webSearchProvider || 'tavily');
  const master = Boolean(global.webSearchEnabled);
  const defaultUser = Boolean(global.webSearchDefaultEnabled);
  const separateLive =
    global.webSearchSpecialSources === undefined
      ? true
      : Boolean(global.webSearchSpecialSources);
  const useMcpSearch =
    global.webSearchMcpEnabled === undefined
      ? true
      : Boolean(global.webSearchMcpEnabled);
  const providerSearch =
    global.webSearchProviderEnabled === undefined
      ? true
      : Boolean(global.webSearchProviderEnabled);
  const keys = Object.fromEntries(
    Object.keys(WEB_PROVIDERS).map((id) => [id, providerApiKey(global, id)]),
  );
  const keyLines = Object.entries(WEB_PROVIDERS)
    .map(([id, label]) => `${label}: ${keys[id] ? '✅' : '❌'}`)
    .join(' · ');
  const providerButtons = Object.entries(WEB_PROVIDERS).map(([id, label]) =>
    btn(`${check(provider === id)}${label}`, `adminweb:provider:${id}`),
  );
  const keyButtons = Object.entries(WEB_PROVIDERS).map(([id, label]) =>
    btn(`${keys[id] ? '🔑' : '➕'} ${label}`, `adminweb:key:${id}`),
  );
  return {
    text: `<b>🌐 Веб-поиск</b>

Общий поиск: <b>${master ? 'включён' : 'выключен'}</b>
Погода/курсы: <b>${separateLive ? 'включены' : 'выключены'}</b>
Встроенный MCP-поиск: <b>${useMcpSearch ? 'включён' : 'выключен'}</b>
Поиск через провайдера: <b>${providerSearch ? 'включён' : 'выключен'}</b>
По умолчанию у пользователей: <b>${defaultUser ? 'включён' : 'выключен'}</b>

Провайдер: <b>${esc(webProviderLabel(provider))}</b>
Ключи: ${keyLines}

<i>Если поиск включён, используются только включённые способы в порядке: погода/курсы → встроенные MCP → провайдер. Ключи хранятся отдельно для Tavily, Brave и Serper. Если у выбранного провайдера нет ключа, поиск через провайдера не работает.</i>`,
    keyboard: [
      [btn(master ? '⏸ Выключить общий поиск' : '▶️ Включить общий поиск', 'adminweb:toggle')],
      [btn(`Погода/курсы: ${separateLive ? 'вкл' : 'выкл'}`, 'adminweb:special')],
      [btn(`Встроенный MCP-поиск: ${useMcpSearch ? 'вкл' : 'выкл'}`, 'adminweb:mcp')],
      [btn(`Поиск через провайдера: ${providerSearch ? 'вкл' : 'выкл'}`, 'adminweb:provider-toggle')],
      [btn(`По умолчанию у пользователей: ${defaultUser ? 'вкл' : 'выкл'}`, 'adminweb:default')],
      providerButtons.slice(0, 2),
      providerButtons.slice(2),
      ...keyButtons.map((row) => [row]),
      [btn('🧪 Проверить провайдера', 'adminweb:test')],
      back('admin:integrations', '⬅️ К поиску и MCP'),
    ],
  };
}

export function styleScreen(s) {
  const text = `<b>✍️ Стиль ответов</b>

Тон: <b>${esc(TONES[s.tone]?.label || s.tone)}</b>
Язык: <b>${esc(LANGUAGES[s.language]?.label || s.language)}</b>
Длина: <b>${esc(LENGTHS[s.replyLength]?.label || s.replyLength)}</b>
Эмодзи: <b>${esc(EMOJIS[s.emoji]?.label || s.emoji)}</b>
Обращение: <b>${esc(ADDRESS_FORMS[s.addressForm]?.label || s.addressForm)}</b>

Имя ассистента: <b>${esc(s.assistantName || 'AI-секретарь')}</b>
Markdown в ответах клиентам: <b>${s.markdownEnabled !== false ? 'включён' : 'выключен'}</b>
Подпись: ${s.signature ? esc(clip(s.signature, 120)) : '<i>не задана</i>'}
Инструкции: ${s.instructions ? esc(clip(s.instructions, 140)) : '<i>не заданы</i>'}
База знаний: ${s.knowledge ? esc(clip(s.knowledge, 140)) : '<i>пустая</i>'}

<i>Эти настройки применяются ко всем чатам, если для чата не заданы особые инструкции.</i>`;

  return {
    text,
    keyboard: [
      [btn(`Тон: ${TONES[s.tone]?.label || '—'}`, 'style:tone'), btn(`Язык: ${LANGUAGES[s.language]?.label || '—'}`, 'style:lang')],
      [btn(`Длина: ${LENGTHS[s.replyLength]?.label || '—'}`, 'style:len'), btn(`Эмодзи: ${EMOJIS[s.emoji]?.label || '—'}`, 'style:emoji')],
      [btn(`Обращение: ${ADDRESS_FORMS[s.addressForm]?.label || '—'}`, 'style:addr'), btn('✍️ Подпись', 'style:sign')],
      [btn(`🧑‍💼 Имя: ${shortName(s.assistantName || 'AI-секретарь', 18)}`, 'style:name'), btn(`Markdown: ${s.markdownEnabled !== false ? 'вкл' : 'выкл'}`, 'style:markdown')],
      [btn('📌 Инструкции', 'style:instr'), btn('📚 База знаний', 'style:know')],
      [btn('↩️ Сбросить стиль', 'style:reset')],
      back('settings:behavior', '⬅️ К поведению'),
    ],
  };
}

export function choiceScreen({ title, subtitle, current, options, prefix, backTo, columns = 2 }) {
  const entries = Object.entries(options);
  const rows = [];
  for (let i = 0; i < entries.length; i += columns) {
    const slice = entries.slice(i, i + columns);
    rows.push(
      slice.map(([value, option]) =>
        btn(`${check(value === current)}${option.label}`, `${prefix}:${value}`),
      ),
    );
  }
  rows.push(back(backTo));
  return {
    text: `<b>${esc(title)}</b>${subtitle ? `\n\n${subtitle}` : ''}`,
    keyboard: rows,
  };
}

export function chatsScreen({ chats, page, total, waiting }) {
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const lines = [];
  const rows = [];

  chats.forEach((chat, i) => {
    const paused = chat.pausedUntil > nowSec();
    const flags = [
      chat.unreadCount > 0 ? `🔴 ${chat.unreadCount}` : '',
      !chat.isEnabled ? 'AI выкл' : '',
      paused ? 'пауза' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(
      `${safePage * pageSize + i + 1}. <b>${esc(shortName(chat.title, 32))}</b>${flags ? ` — ${flags}` : ''}\n   <i>${esc(fmtRelative(chat.lastMessageAt))}</i>`,
    );
    rows.push([
      btn(
        `${safePage * pageSize + i + 1}. ${shortName(chat.title, 24)}${chat.unreadCount ? ` (${chat.unreadCount})` : ''}${!chat.isEnabled ? ' ⏸' : ''}`,
        `chat:${chat.id}`,
      ),
    ]);
  });

  if (!chats.length) {
    lines.push(
      'Пока нет диалогов. Бот увидит чаты после того, как вы подключите его в настройках Telegram: <b>Настройки → Аккаунт → Автоматизация чатов</b>, и в них появятся сообщения.',
    );
  } else if (waiting) {
    lines.push(`\n<i>Ждут ответа: ${waiting}. Чаты с непрочитанными сообщениями отмечены 🔴.</i>`);
  }

  const nav = [];
  if (totalPages > 1) {
    nav.push(btn('⬅️', safePage > 0 ? `chats:${safePage - 1}` : 'noop'));
    nav.push(btn(`${safePage + 1}/${totalPages}`, 'noop'));
    nav.push(btn('➡️', safePage < totalPages - 1 ? `chats:${safePage + 1}` : 'noop'));
  }
  if (nav.length) rows.push(nav);
  rows.push(back('main'));

  return {
    text: `<b>💬 Диалоги</b>\n\nВсего: <b>${num(total)}</b> · Ждут ответа: <b>${num(waiting)}</b>\n\n${lines.join('\n\n')}`,
    keyboard: rows,
  };
}

export function chatScreen({ s, chat, stats, recent, hasUnanswered }) {
  const pausedUntil = Number(chat.pausedUntil || 0);
  const paused = pausedUntil > nowSec();
  const aiStatus = !chat.isEnabled
    ? 'выключен'
    : paused
      ? `пауза до ${fmtDateTime(pausedUntil, s.timezone)}`
      : 'включён';
  const modeLabelText = chat.replyMode
    ? REPLY_MODES[chat.replyMode]?.label || chat.replyMode
    : 'наследуется';

  const recentLines = (recent || [])
    .slice(-5)
    .map((m) => {
      const who = m.direction === 'in' ? 'Клиент' : m.direction === 'ai' ? 'AI' : 'Вы';
      return `<b>${who}:</b> ${esc(clip(m.text || '[сообщение]', 180))}`;
    })
    .join('\n');

  const text = `<b>💬 ${esc(chat.title || 'Без имени')}</b>
${chat.username ? `@${esc(chat.username)} · ` : ''}ID <code>${chat.tgChatId}</code>

AI: <b>${aiStatus}</b> · Режим: <b>${esc(modeLabelText)}</b>
Непрочитанных: <b>${chat.unreadCount || 0}</b>
Последняя активность: ${esc(fmtRelative(chat.lastMessageAt))}
${hasUnanswered ? '\n⚠️ <b>Есть сообщение без ответа AI.</b> Можно обработать его сейчас.' : ''}

<b>За 7 дней</b>
Входящих: ${num(stats.incoming)} · AI: ${num(stats.ai)} · Вы: ${num(stats.owner)}
Средний ответ: ${fmtDuration(stats.avgResponse)}

${recentLines ? `<b>Последние сообщения</b>\n${recentLines}` : '<i>Сообщений пока нет.</i>'}`;

  const keyboard = [];
  if (hasUnanswered) {
    keyboard.push([
      btn(
        chat.isEnabled && !paused ? '🤖 Ответить на непрочитанное' : '🤖 Ответить сейчас',
        `chat:replyunread:${chat.id}`,
      ),
    ]);
  }
  keyboard.push(
    [btn(chat.isEnabled ? '⏸ Выключить AI' : '▶️ Включить AI', `chat:ai:${chat.id}`), btn('⏸ Пауза 1 ч', `chat:pause:${chat.id}:60`)],
    [btn('⏸ Пауза 8 ч', `chat:pause:${chat.id}:480`), btn('▶️ Снять паузу', `chat:resume:${chat.id}`)],
    [btn('📝 Сводка за 7 дней', `chat:sum:${chat.id}`), btn('✏️ Инструкция', `chat:instr:${chat.id}`)],
    [btn(`🎛 Режим: ${modeLabelText}`, `chat:mode:${chat.id}`)],
    [btn('🧹 Очистить историю', `chat:clear:${chat.id}`)],
    back('chats:0', '⬅️ К чатам'),
  );

  return { text, keyboard };
}

export function confirmClearChat(chat) {
  return {
    text: `<b>🧹 Очистить историю?</b>\n\nЧат: <b>${esc(chat.title || 'Без имени')}</b>\nБудут удалены сохранённые сообщения и сводки этого чата. Настройки чата останутся.`,
    keyboard: [
      [btn('Да, очистить', `chat:clear2:${chat.id}`), btn('Отмена', `chat:${chat.id}`)],
    ],
  };
}

export function statsScreen({ stats, period, title, backTo = 'main', periodPrefix = 'stats' }) {
  const label = PERIODS[period]?.label || stats.period;
  const outgoing = (stats.ai || 0) + (stats.owner || 0);
  const topics = stats.topics?.length
    ? stats.topics.map((t) => `• ${esc(t.name)} — <b>${num(t.count)}</b>`).join('\n')
    : '<i>нет данных</i>';
  const sentiments = {
    positive: '🙂 позитив',
    neutral: '😐 нейтрально',
    negative: '🙁 негатив',
  };
  const sentimentText = stats.sentiments?.length
    ? stats.sentiments.map((x) => `${sentiments[x.name] || esc(x.name)} — <b>${num(x.count)}</b>`).join(' · ')
    : '<i>нет данных</i>';
  const maxBar = Math.max(1, ...(stats.timeline || []).map((x) => x.count));
  const timeline = (stats.timeline || [])
    .slice(-12)
    .map((x) => {
      const blocks = x.count ? Math.max(1, Math.round((x.count / maxBar) * 10)) : 0;
      return `${String(x.label).padStart(5, ' ')} ${'█'.repeat(blocks)} ${x.count}`;
    })
    .join('\n');

  const text = `<b>📊 Статистика ${title || label}</b>

Сообщений: <b>${num(stats.total)}</b> (входящих ${num(stats.incoming)}, исходящих ${num(outgoing)})
AI-ответов: <b>${num(stats.ai)}</b>${outgoing ? ` · ${pct(stats.ai, outgoing)} исходящих` : ''}
Ответов владельца: <b>${num(stats.owner)}</b>
Средний ответ: <b>${fmtDuration(stats.avgResponse)}</b>
Активных чатов: <b>${num(stats.chats)}</b> · Ждут ответа: <b>${num(stats.waiting)}</b>
Эскалаций: <b>${num(stats.escalations)}</b> · Пропущено: <b>${num(stats.skipped)}</b>

<b>Темы</b>
${topics}

<b>Тональность</b>
${sentimentText}

${timeline ? `<b>Входящие по времени (UTC)</b>\n<pre>${esc(timeline)}</pre>` : ''}`;

  return {
    text,
    keyboard: [
      [
        btn(`${check(period === '24h')}24 часа`, `${periodPrefix}:24h`),
        btn(`${check(period === '7d')}7 дней`, `${periodPrefix}:7d`),
      ],
      [
        btn(`${check(period === '30d')}30 дней`, `${periodPrefix}:30d`),
        btn(`${check(period === 'all')}Всё время`, `${periodPrefix}:all`),
      ],
      back(backTo),
    ],
  };
}

export function summaryMenu({ last }) {
  const lastLine = last
    ? `\n\nПоследняя сводка: ${esc(last.periodLabel || '')} · ${esc(fmtRelative(last.createdAt))}`
    : '';
  return {
    text: `<b>📝 Сводки</b>

AI соберёт главное по переписке: вопросы, ожидающие ответа, важное и рекомендации. Сводка строится по сообщениям, которые бот видел после подключения.${lastLine}`,
    keyboard: [
      [btn('За 24 часа', 'sum:run:24h'), btn('За 7 дней', 'sum:run:7d')],
      [btn('За 30 дней', 'sum:run:30d'), btn('По чату', 'chats:0')],
      back('main'),
    ],
  };
}

export function opencodeScreen({ s, usage, usageError }) {
  const hasKey = Boolean(s.opencodeApiKey);
  const usageLine = usageText(usage);
  const errorLine = s.lastError
    ? `\n\n⚠️ Последняя ошибка: <i>${esc(clip(s.lastError, 300))}</i> (${esc(fmtRelative(s.lastErrorAt))})`
    : '';
  const text = `<b>⚙️ OpenCode</b>

Ключ: ${hasKey ? `✅ <code>${esc(s.opencodeApiKey.slice(0, 6))}…${esc(s.opencodeApiKey.slice(-4))}</code>` : '❌ не задан'}
Модель: <code>${esc(s.opencodeModel || '—')}</code>
Модель для голосовых: <code>${esc(s.voiceModel || APP.defaultVoiceModel)}</code>
Модель для фото: <code>${esc(s.visionModel || APP.defaultVisionModel)}</code>
Base URL: <code>${esc(s.opencodeBaseUrl || '—')}</code>
${usageLine ? `Лимиты: ${usageLine}` : ''}${usageError ? `\n\n⚠️ Не удалось получить лимиты: ${esc(clip(usageError, 240))}` : ''}${errorLine}

<i>Ключ хранится в базе бота и не показывается полностью. Для OpenCode Go используется base URL <code>https://opencode.ai/inference/go</code>.</i>`;

  const keyboard = hasKey
    ? [
        [btn('🔑 Изменить ключ', 'oc:key'), btn('🤖 Выбрать модель', 'oc:models:0')],
        [btn('🧪 Проверить связь', 'oc:test'), btn('📈 Лимиты', 'oc:usage')],
        [btn('🌐 Base URL', 'oc:base'), btn('🎙 Модель голоса', 'oc:voicemodels:0')],
        [btn('🖼 Модель фото', 'oc:visionmodels:0')],
        [btn('🗑 Удалить ключ', 'oc:delete')],
        back('admin:ai', '⬅️ К AI и моделям'),
      ]
    : [
        [btn('🔑 Добавить ключ', 'oc:key')],
        [btn('🌐 Изменить Base URL', 'oc:base')],
        back('admin:ai', '⬅️ К AI и моделям'),
      ];

  return { text, keyboard };
}

export function modelsScreen({ models, page, current, recommended, error, mode = 'reply' }) {
  const pageSize = 7;
  const totalPages = Math.max(1, Math.ceil(models.length / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = models.slice(safePage * pageSize, safePage * pageSize + pageSize);
  const isVoice = mode === 'voice';
  const isVision = mode === 'vision';
  const prefix = isVoice ? 'oc:setvoice' : isVision ? 'oc:setvision' : 'oc:set';
  const navPrefix = isVoice ? 'oc:voicemodels' : isVision ? 'oc:visionmodels' : 'oc:models';
  const rows = slice.map((m) => {
    const price =
      m.input === null || m.output === null
        ? 'цена н/д'
        : `$${formatPrice(m.input)}/$${formatPrice(m.output)}`;
    const flags = `${m.audio ? ' 🎙' : ''}${m.image ? ' 🖼' : ''}${m.training ? ' ⚠️' : ''}${m.limitedRegions ? ' 🌍' : ''}`;
    return [
      btn(
        `${m.id === current ? '✅ ' : m.id === recommended ? '⭐ ' : ''}${clip(m.name, 28)} · ${price}${flags}`,
        `${prefix}:${m.id}`,
      ),
    ];
  });

  const nav = [];
  if (totalPages > 1) {
    nav.push(btn('⬅️', safePage > 0 ? `${navPrefix}:${safePage - 1}` : 'noop'));
    nav.push(btn(`${safePage + 1}/${totalPages}`, 'noop'));
    nav.push(btn('➡️', safePage < totalPages - 1 ? `${navPrefix}:${safePage + 1}` : 'noop'));
  }
  if (nav.length) rows.push(nav);
  if (!isVoice && !isVision) {
    rows.push([btn('⭐ Рекомендуемая', 'oc:recommend'), btn('✍️ Ввести ID', 'oc:manual')]);
  }
  rows.push([btn('🔄 Обновить', `${navPrefix}:${safePage}`), btn('⬅️ Назад', 'oc:menu')]);

  const title = isVoice
    ? '🎙 Модель для голосовых'
    : isVision
      ? '🖼 Модель для фото'
      : '🤖 Модель OpenCode';
  const hint = isVoice
    ? 'Показаны только модели с поддержкой аудиовхода. Голосовые Telegram — OGG/Opus.'
    : isVision
      ? 'Показаны только модели с поддержкой изображений и Chat Completions. Фото Telegram — JPEG.'
      : 'дешёвая и удобная для секретаря. Цены указаны за 1M токенов (вход/выход).';
  const text = `<b>${title}</b>

Текущая: <code>${esc(current || '—')}</code>
${isVoice || isVision ? `${hint}\n` : `Рекомендуемая: <code>${esc(recommended)}</code> — ${hint}\n`}
${error ? `⚠️ ${esc(clip(error, 300))}\n\n` : ''}<i>Модели, которые обучаются на ваших данных, скрыты. 🎙 — аудио, 🖼 — изображения, ⚠️ — может обучаться, 🌍 — ограничения по регионам.</i>`;

  return { text, keyboard: rows };
}

export function notificationsScreen(s, pausePresets = []) {
  const options = (pausePresets.length ? pausePresets : [0, 30, 60, 120])
    .map((m) => (m ? `${m} мин` : 'выкл'))
    .join(', ');
  return {
    text: `<b>🔔 Уведомления и пауза</b>

Эскалации: <b>${s.escalationEnabled ? 'включены' : 'выключены'}</b>
Уведомлять о каждом AI-ответе: <b>${s.notifyOnAiReply ? 'да' : 'нет'}</b>
Уведомлять о фоновом догоне cron: <b>${s.notifyOnCatchup ? 'да' : 'нет'}</b>
Уведомлять об ошибках: <b>${s.notifyOnError ? 'да' : 'нет'}</b>
Автосводка при заходе раз в 24 часа: <b>${s.autoDigestEnabled ? 'включена' : 'выключена'}</b>
История в эскалации: <b>${Number(s.escalationHistoryCount || 0)} сообщений</b>
Черновик AI в эскалации: <b>${s.escalationIncludeDraft ? 'включён' : 'выключен'}</b>

Пауза после вашего ответа: <b>${s.pauseMinutes ? `${s.pauseMinutes} мин` : 'выключена'}</b>
Доступные варианты: ${esc(options)}

<i>Когда вы отвечаете в чате вручную, AI замолкает на это время. После окончания паузы зависшее сообщение обработает внешний cron (GitHub Actions) или кнопка «Ответить на непрочитанное». Эскалации приходят, когда AI не уверен, вопрос требует владельца или клиент прислал вложение без текста.</i>`,
    keyboard: [
      [btn(`Эскалации: ${s.escalationEnabled ? 'вкл' : 'выкл'}`, 'notif:esc'), btn(`AI-ответы: ${s.notifyOnAiReply ? 'вкл' : 'выкл'}`, 'notif:reply')],
      [btn(`Фоновый cron: ${s.notifyOnCatchup ? 'вкл' : 'выкл'}`, 'notif:catchup'), btn(`Ошибки: ${s.notifyOnError ? 'вкл' : 'выкл'}`, 'notif:error')],
      [btn(`Автосводка: ${s.autoDigestEnabled ? 'вкл' : 'выкл'}`, 'notif:digest'), btn(`Пауза: ${s.pauseMinutes ? `${s.pauseMinutes} мин` : 'выкл'}`, 'notif:pause')],
      [btn(`📜 История: ${Number(s.escalationHistoryCount || 0)}`, 'notif:eshist'), btn(`🤖 Черновик: ${s.escalationIncludeDraft ? 'вкл' : 'выкл'}`, 'notif:esdraft')],
      back('main'),
    ],
  };
}

function usageAndLimitsText(usage, limits) {
  const day = usage?.day || { requests: 0, tokensIn: 0, tokensOut: 0, cost: 0 };
  const month = usage?.month || { requests: 0, tokensIn: 0, tokensOut: 0, cost: 0 };
  const limitLine = !limits || limits.unlimited
    ? '<b>без лимитов</b>'
    : `Запросы: день <b>${num(day.requests)}/${limitValue(limits.dailyRequests)}</b>, месяц <b>${num(month.requests)}/${limitValue(limits.monthlyRequests)}</b>
Расход: день <b>${money(day.cost)}/${limits.dailyCost === -1 ? '∞' : money(limits.dailyCost)}</b>, месяц <b>${money(month.cost)}/${limits.monthlyCost === -1 ? '∞' : money(limits.monthlyCost)}</b>`;
  return `<b>За 24 часа</b>
Запросов: ${num(day.requests)} · токенов: ${num(day.tokensIn + day.tokensOut)} · расход: ${money(day.cost)}

<b>За 30 дней</b>
Запросов: ${num(month.requests)} · токенов: ${num(month.tokensIn + month.tokensOut)} · расход: ${money(month.cost)}

<b>Лимиты</b>
${limitLine}`;
}

export function myLimitsScreen({ user, usage, limits }) {
  const role = ROLES[user.role] || { label: user.role };
  return {
    text: `<b>💳 Мои лимиты</b>

Роль: <b>${esc(role.label)}</b>
${user.isBlocked ? '⛔ Доступ заблокирован администратором.\n\n' : ''}${usageAndLimitsText(usage, limits)}

<i>Лимиты задаёт администратор. При исчерпании AI перестаёт отвечать до сброса или нового периода.</i>`,
    keyboard: [
      [btn('📊 Статистика', 'stats:24h'), btn('🏠 Меню', 'main')],
    ],
  };
}

export function globalLimitsScreen(g) {
  return {
    text: `<b>🌐 Общие лимиты</b>

Значения по умолчанию для пользователей с ролью «С лимитами». Персональные лимиты пользователя имеют приоритет.

Дневной лимит запросов: <b>${limitValue(g.defaultDailyRequestLimit)}</b>
Месячный лимит запросов: <b>${limitValue(g.defaultMonthlyRequestLimit)}</b>
Дневной лимит расходов: <b>${g.defaultDailyCostLimit === -1 ? '∞' : money(g.defaultDailyCostLimit)}</b>
Месячный лимит расходов: <b>${g.defaultMonthlyCostLimit === -1 ? '∞' : money(g.defaultMonthlyCostLimit)}</b>

Глобальный AI: <b>${g.aiEnabled ? 'включён' : 'выключен'}</b>
Догон просроченных пауз: <b>${g.autoRetryExpired ? 'включён' : 'выключен'}</b>
<i>Догон выполняется внешним cron (GitHub Actions) раз в 30 минут. Глобальное выключение AI останавливает ответы у всех пользователей.</i>`,
    keyboard: [
      [btn(`${check(g.defaultDailyRequestLimit === 50)}50`, 'adminlim:dreq:50'), btn(`${check(g.defaultDailyRequestLimit === 100)}100`, 'adminlim:dreq:100'), btn(`${check(g.defaultDailyRequestLimit === 500)}500`, 'adminlim:dreq:500'), btn(`${check(g.defaultDailyRequestLimit === -1)}∞`, 'adminlim:dreq:-1')],
      [btn(`${check(g.defaultMonthlyRequestLimit === 500)}500`, 'adminlim:mreq:500'), btn(`${check(g.defaultMonthlyRequestLimit === 2000)}2000`, 'adminlim:mreq:2000'), btn(`${check(g.defaultMonthlyRequestLimit === 10000)}10000`, 'adminlim:mreq:10000'), btn(`${check(g.defaultMonthlyRequestLimit === -1)}∞`, 'adminlim:mreq:-1')],
      [btn(`${check(g.defaultDailyCostLimit === 1)}$1`, 'adminlim:dcost:1'), btn(`${check(g.defaultDailyCostLimit === 2)}$2`, 'adminlim:dcost:2'), btn(`${check(g.defaultDailyCostLimit === 5)}$5`, 'adminlim:dcost:5'), btn(`${check(g.defaultDailyCostLimit === -1)}∞`, 'adminlim:dcost:-1')],
      [btn(`${check(g.defaultMonthlyCostLimit === 10)}$10`, 'adminlim:mcost:10'), btn(`${check(g.defaultMonthlyCostLimit === 20)}$20`, 'adminlim:mcost:20'), btn(`${check(g.defaultMonthlyCostLimit === 50)}$50`, 'adminlim:mcost:50'), btn(`${check(g.defaultMonthlyCostLimit === -1)}∞`, 'adminlim:mcost:-1')],
      [btn(`Глобальный AI: ${g.aiEnabled ? 'вкл' : 'выкл'}`, 'adminlim:ai'), btn(`Догон пауз: ${g.autoRetryExpired ? 'вкл' : 'выкл'}`, 'adminlim:retry')],
      back('admin:global', '⬅️ К общим настройкам'),
    ],
  };
}

export function usersScreen({ users, page, total, summary }) {
  const pageSize = 6;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const rows = [];
  const lines = users.map((u, index) => {
    const role = ROLES[u.role]?.short || u.role;
    const day = u.usage?.day || { requests: 0, cost: 0 };
    const month = u.usage?.month || { requests: 0, cost: 0 };
    rows.push([
      btn(
        `${safePage * pageSize + index + 1}. ${shortName(u.firstName || u.username || String(u.tgId), 22)} · ${role}${u.isBlocked ? ' ⛔' : ''}`,
        `user:${u.id}`,
      ),
    ]);
    return `${safePage * pageSize + index + 1}. <b>${esc(shortName(u.firstName || u.username || String(u.tgId), 30))}</b>${u.username ? ` @${esc(u.username)}` : ''}
   ${esc(role)} · 24ч: ${num(day.requests)} запр. / ${money(day.cost)} · 30д: ${money(month.cost)}${u.isBlocked ? ' · ⛔' : ''}`;
  });

  const nav = [];
  if (totalPages > 1) {
    nav.push(btn('⬅️', safePage > 0 ? `users:${safePage - 1}` : 'noop'));
    nav.push(btn(`${safePage + 1}/${totalPages}`, 'noop'));
    nav.push(btn('➡️', safePage < totalPages - 1 ? `users:${safePage + 1}` : 'noop'));
  }
  if (nav.length) rows.push(nav);
  rows.push(back('admin:global', '⬅️ К общим настройкам'));

  return {
    text: `<b>👥 Пользователи</b>

Всего: <b>${num(summary.total)}</b> · админов: ${num(summary.admins)} · без лимитов: ${num(summary.unlimited)} · заблокировано: ${num(summary.blocked)}

${lines.length ? lines.join('\n\n') : '<i>Пользователей пока нет.</i>'}

<i>Нажмите на пользователя, чтобы изменить роль, лимиты или блокировку.</i>`,
    keyboard: rows,
  };
}

export function userScreen({ target, usage, limits, isSelf }) {
  const role = ROLES[target.role] || { label: target.role };
  const created = fmtDateTime(target.createdAt);
  const lastSeen = fmtRelative(target.lastSeenAt);
  const roleButtons = [];
  if (!isSelf) {
    roleButtons.push([
      btn(`${check(target.role === 'admin')}👑 Админ`, `user:role:${target.id}:admin`),
      btn(`${check(target.role === 'unlimited')}♾ Без лимитов`, `user:role:${target.id}:unlimited`),
      btn(`${check(target.role === 'limited')}📊 С лимитами`, `user:role:${target.id}:limited`),
    ]);
  }
  const keyboard = [
    ...roleButtons,
    [
      btn('📈 Статистика', `user:stats:${target.id}`),
      btn('💳 Лимиты', `user:limits:${target.id}`),
    ],
  ];
  if (!isSelf) {
    keyboard.push([
      btn(target.isBlocked ? '✅ Разблокировать' : '⛔ Заблокировать', `user:block:${target.id}`),
    ]);
    keyboard.push([
      btn('♻️ Сбросить расход', `user:resetusage:${target.id}`),
      btn('↩️ Сбросить лимиты', `user:resetlimits:${target.id}`),
    ]);
  }
  keyboard.push(back('users:0', '⬅️ К пользователям'));

  return {
    text: `<b>👤 ${esc([target.firstName, target.lastName].filter(Boolean).join(' ') || target.username || target.tgId)}</b>
${target.username ? `@${esc(target.username)} · ` : ''}TG ID <code>${target.tgId}</code> · внутр. <code>${target.id}</code>

Роль: <b>${esc(role.label)}</b>
Статус: <b>${target.isBlocked ? '⛔ заблокирован' : 'активен'}</b>
Создан: ${esc(created)} · был: ${esc(lastSeen)}
${isSelf ? '\n<i>Это вы. Свою роль и блокировку изменить нельзя.</i>\n' : ''}
${target.lastError ? `\n⚠️ Последняя ошибка: <i>${esc(clip(target.lastError, 250))}</i>\n` : ''}
${usageAndLimitsText(usage, limits)}`,
    keyboard,
  };
}

export function userLimitsScreen({ target, usage, limits }) {
  const rawField = {
    dailyRequests: 'dailyRequestLimit',
    monthlyRequests: 'monthlyRequestLimit',
    dailyCost: 'dailyCostLimit',
    monthlyCost: 'monthlyCostLimit',
  };
  const currentOf = (field) => target[rawField[field]];
  const preset = (field, value, label) =>
    btn(`${check(Number(currentOf(field)) === value)}${label}`, `ulim:${target.id}:${field}:${value}`);
  const inheritBtn = (field) =>
    btn(`${check(currentOf(field) === null || currentOf(field) === undefined)}Наследовать`, `ulim:${target.id}:${field}:inherit`);
  const role = ROLES[target.role] || { label: target.role };
  return {
    text: `<b>💳 Лимиты пользователя</b>

${esc(target.firstName || target.username || target.tgId)} · роль: <b>${esc(role.label)}</b>
${target.role === 'admin' || target.role === 'unlimited' ? '<i>Для этой роли лимиты не применяются.</i>\n\n' : ''}${usageAndLimitsText(usage, limits)}

<i>«Наследовать» сбрасывает персональный лимит и использует общие значения. ∞ — без ограничения.</i>`,
    keyboard: [
      [btn('Дневные запросы', 'noop')],
      [preset('dailyRequests', 20, '20'), preset('dailyRequests', 50, '50'), preset('dailyRequests', 100, '100'), preset('dailyRequests', 500, '500')],
      [preset('dailyRequests', -1, '∞'), inheritBtn('dailyRequests')],
      [btn('Месячные запросы', 'noop')],
      [preset('monthlyRequests', 500, '500'), preset('monthlyRequests', 2000, '2000'), preset('monthlyRequests', 10000, '10000'), preset('monthlyRequests', -1, '∞')],
      [inheritBtn('monthlyRequests')],
      [btn('Дневной расход', 'noop')],
      [preset('dailyCost', 1, '$1'), preset('dailyCost', 2, '$2'), preset('dailyCost', 5, '$5'), preset('dailyCost', 20, '$20')],
      [preset('dailyCost', -1, '∞'), inheritBtn('dailyCost')],
      [btn('Месячный расход', 'noop')],
      [preset('monthlyCost', 10, '$10'), preset('monthlyCost', 20, '$20'), preset('monthlyCost', 50, '$50'), preset('monthlyCost', 200, '$200')],
      [preset('monthlyCost', -1, '∞'), inheritBtn('monthlyCost')],
      back(`user:${target.id}`, '⬅️ К пользователю'),
    ],
  };
}

export function scheduleScreen({ s, workingNow }) {
  const days = String(s.workDays || '')
    .split(',')
    .filter(Boolean)
    .map((d) => ({ 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 7: 'Вс' })[d] || d)
    .join(', ');
  return {
    text: `<b>🕐 Расписание</b>

Сейчас: <b>${workingNow ? 'рабочее время' : 'нерабочее время'}</b>
Режим работы: <b>${s.workHoursEnabled ? 'включён' : 'выключен (24/7)'}</b>
Часы: <b>${esc(s.workStart)}–${esc(s.workEnd)}</b> · ${esc(days)}
Часовой пояс: <code>${esc(s.timezone)}</code>
В нерабочее время: <b>${s.offHoursMode === 'away' ? 'автоответ' : 'не отвечать'}</b>
Автоответ: ${esc(clip(s.awayText || '—', 200))}

<i>В нерабочее время AI не тратит токены. Автоответ отправляется не чаще одного раза в ${APP.awayCooldownHours} ч на чат.</i>`,
    keyboard: [
      [btn(s.workHoursEnabled ? 'Выключить режим' : 'Включить режим', 'work:toggle'), btn('09–18 Пн–Пт', 'work:preset:9-18')],
      [btn('10–20 Пн–Сб', 'work:preset:10-20'), btn('Круглосуточно', 'work:preset:24-7')],
      [btn('Изменить часы', 'work:time'), btn('Дни недели', 'work:days')],
      [btn('Часовой пояс', 'work:tz'), btn(s.offHoursMode === 'away' ? 'Режим: автоответ' : 'Режим: не отвечать', 'work:mode')],
      [btn('Текст автоответа', 'work:away')],
      back('settings:behavior', '⬅️ К поведению'),
    ],
  };
}

export function dataScreen({ s, counts }) {
  const retention = Number(s.retentionDays || 0);
  const retentionLabel = retention > 0 ? `${retention} дней` : 'хранить бессрочно';
  return {
    text: `<b>🗂 Данные и приватность</b>

Хранить историю сообщений: <b>${retentionLabel}</b>
Чатов: <b>${num(counts.chatsCount)}</b> · Сообщений: <b>${num(counts.messagesCount)}</b>
Сохранённых сводок: <b>${num(counts.summariesCount)}</b>
Память: <b>${num(counts.memories)}</b> · Напоминания: <b>${num(counts.reminders)}</b> · Задачи: <b>${num(counts.tasks)}</b>
Вызовов инструментов: <b>${num(counts.toolCalls)}</b>
AI-вызовов за 24 часа: <b>${num(counts.aiCalls24h)}</b>

<i>Бот хранит только те сообщения, которые получил после подключения. Старые диалоги Telegram не отдаёт. Настройка хранения применяется автоматически.</i>`,
    keyboard: [
      [btn(`${check(retention === 30)}30 дней`, 'data:ret:30'), btn(`${check(retention === 90)}90 дней`, 'data:ret:90')],
      [btn(`${check(retention === 365)}365 дней`, 'data:ret:365'), btn(`${check(retention === 0)}Бессрочно`, 'data:ret:0')],
      [btn('🧹 Очистить все сообщения', 'data:clear')],
      back('main'),
    ],
  };
}

export function confirmClearAll(counts) {
  return {
    text: `<b>🧹 Очистить все сообщения?</b>\n\nБудут удалены <b>${num(counts.messagesCount)}</b> сообщений и <b>${num(counts.summariesCount)}</b> сводок. Подключения, чаты и настройки останутся. Действие необратимо.`,
    keyboard: [
      [btn('Да, удалить', 'data:clear2'), btn('Отмена', 'data:menu')],
    ],
  };
}

export function helpScreen({ admin = false, backTo = 'main' } = {}) {
  return {
    text: `<b>❓ Как это работает</b>

<b>Подключение</b>
1. В @BotFather включите <b>Serverless</b> и <b>Secretary Mode</b>.
2. В Telegram: <b>Настройки → Аккаунт → Автоматизация чатов</b>.
3. Добавьте бота и разрешите ему отвечать на сообщения.
4. ${admin ? 'Настройте OpenCode в разделе ⚙️.' : 'OpenCode и общие лимиты настраивает администратор.'}

<b>Роли</b>
• <b>С лимитами</b> — работают общие или персональные лимиты.
• <b>Без лимитов</b> — запросы и расходы не ограничены.
• <b>Администратор</b> — управляет пользователями, лимитами и OpenCode.

<b>Что умеет</b>
• Отвечать в личных чатах от вашего имени в выбранных чатах.
• Работать в режимах «Ассистент», «Секретарь» и «Наблюдатель», а также по своим категориям эскалации.
• В приватном чате бота: искать по чатам и сообщениям, показывать непрочитанное и статистику, ставить паузы, вести память, задачи и напоминания, читать Google Calendar и вызывать MCP.
• Помнить факты, создавать напоминания и задачи, читать Google Calendar.
• Отвечать с Markdown: **жирный**, *курсив*, \`код\`, списки, ссылки, цитаты и спойлеры.
• Показывать журнал вызовов инструментов: что вызвано, когда, с каким результатом и сколько заняло.
• Держать стиль, язык, длину и подпись.
• Учитывать инструкции и базу знаний.
• Замолкать, когда вы отвечаете вручную.
• Присылать эскалации с причиной, категорией, уверенностью и черновиком.
• Делать сводки и статистику по диалогам.

<b>Команды</b>
/start — меню
/stats — статистика
/summary — сводка
/chats — диалоги
/ask &lt;вопрос&gt; — вопрос по переписке
/assistant — чат с личным ассистентом
/assistant menu — показ работы, история, настройки ассистента
/mode — режим ответов и эскалация
/tools — инструменты, память, календарь
/memory — память ассистента
/remind &lt;когда&gt; &lt;текст&gt; — напоминание
/reminders — список напоминаний
/tasks — задачи
/task &lt;текст&gt; — добавить задачу
/ai on|off — включить/выключить AI
/limits — ${admin ? 'общие лимиты' : 'мои лимиты'}
/reply &lt;id&gt; &lt;текст&gt; — ответить в чат
${admin ? '/users — пользователи\n/user &lt;tg_id&gt; — карточка пользователя\n/test — проверить OpenCode\n/model — модель OpenCode\n' : ''}
<b>Ограничения</b>
• Бот видит только чаты, выбранные в «Автоматизации чатов», и только сообщения после подключения. Историю задним числом Telegram не отдаёт.
• Ответить можно в течение 24 часов после сообщения клиента.
• Один бизнес-бот на аккаунт. Группы и каналы не поддерживаются.
• AI может ошибаться. Важные вопросы лучше проверять вручную.

<b>Приватность</b>
Сообщения и настройки пользователей хранятся в базе Telegram Serverless. Каждый пользователь видит только свои диалоги и статистику. Ключ OpenCode хранится у администратора. Срок хранения можно ограничить в разделе «Данные».`,
    keyboard: [[btn('⬅️ Назад', backTo)]],
  };
}
