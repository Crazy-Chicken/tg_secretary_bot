import {
  ADDRESS_FORMS,
  APP,
  EMOJIS,
  LANGUAGES,
  LENGTHS,
  PERIODS,
  TONES,
} from './config.js';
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

export function mainScreen({ s, connections, chatsCount, waiting, businessReady }) {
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
      : '⚠️ включён, но OpenCode не настроен';

  const modeWarning = businessReady === false
    ? '\n⚠️ <b>Secretary Mode выключен.</b> В @BotFather откройте бота → Mode Settings → Secretary Mode.\n'
    : '';

  const text = `<b>🤖 AI-секретарь</b>

Статус: ${status}
${modeWarning}Подключение: ${connText}
Чатов: <b>${num(chatsCount)}</b> · Ждут ответа: <b>${num(waiting)}</b>
Модель: <code>${esc(s.opencodeModel || '—')}</code>
OpenCode: ${hasKey ? '✅ ключ сохранён' : '❌ ключ не задан'}

<i>Выберите раздел:</i>`;

  const keyboard = [];
  if (!hasKey) {
    keyboard.push([btn('⚙️ Настроить OpenCode', 'oc:key')]);
  }
  keyboard.push(
    [btn(s.aiEnabled ? '⏸ Выключить AI' : '▶️ Включить AI', 'ai:toggle'), btn('📊 Статистика', 'stats:24h')],
    [btn(`💬 Чаты${waiting ? ` (${waiting})` : ''}`, 'chats:0'), btn('📝 Сводка', 'sum:menu')],
    [btn('✍️ Стиль ответов', 'style:menu'), btn('🕐 Расписание', 'work:menu')],
    [btn('⚙️ OpenCode', 'oc:menu'), btn('🔔 Уведомления', 'notif:menu')],
    [btn('🗂 Данные', 'data:menu'), btn('❓ Помощь', 'help')],
  );

  return { text, keyboard };
}

export function styleScreen(s) {
  const text = `<b>✍️ Стиль ответов</b>

Тон: <b>${esc(TONES[s.tone]?.label || s.tone)}</b>
Язык: <b>${esc(LANGUAGES[s.language]?.label || s.language)}</b>
Длина: <b>${esc(LENGTHS[s.replyLength]?.label || s.replyLength)}</b>
Эмодзи: <b>${esc(EMOJIS[s.emoji]?.label || s.emoji)}</b>
Обращение: <b>${esc(ADDRESS_FORMS[s.addressForm]?.label || s.addressForm)}</b>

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
      [btn('📌 Инструкции', 'style:instr'), btn('📚 База знаний', 'style:know')],
      [btn('↩️ Сбросить стиль', 'style:reset')],
      back('main'),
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

  const recentLines = (recent || [])
    .slice(-5)
    .map((m) => {
      const who = m.direction === 'in' ? 'Клиент' : m.direction === 'ai' ? 'AI' : 'Вы';
      return `<b>${who}:</b> ${esc(clip(m.text || '[сообщение]', 180))}`;
    })
    .join('\n');

  const text = `<b>💬 ${esc(chat.title || 'Без имени')}</b>
${chat.username ? `@${esc(chat.username)} · ` : ''}ID <code>${chat.tgChatId}</code>

AI: <b>${aiStatus}</b>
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

export function statsScreen({ stats, period, title }) {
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
        btn(`${check(period === '24h')}24 часа`, 'stats:24h'),
        btn(`${check(period === '7d')}7 дней`, 'stats:7d'),
      ],
      [
        btn(`${check(period === '30d')}30 дней`, 'stats:30d'),
        btn(`${check(period === 'all')}Всё время`, 'stats:all'),
      ],
      back('main'),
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
Base URL: <code>${esc(s.opencodeBaseUrl || '—')}</code>
${usageLine ? `Лимиты: ${usageLine}` : ''}${usageError ? `\n\n⚠️ Не удалось получить лимиты: ${esc(clip(usageError, 240))}` : ''}${errorLine}

<i>Ключ хранится в базе бота и не показывается полностью. Для OpenCode Go используется base URL <code>https://opencode.ai/inference/go</code>.</i>`;

  const keyboard = hasKey
    ? [
        [btn('🔑 Изменить ключ', 'oc:key'), btn('🤖 Выбрать модель', 'oc:models:0')],
        [btn('🧪 Проверить связь', 'oc:test'), btn('📈 Лимиты', 'oc:usage')],
        [btn('🌐 Base URL', 'oc:base'), btn('🗑 Удалить ключ', 'oc:delete')],
        back('main'),
      ]
    : [
        [btn('🔑 Добавить ключ', 'oc:key')],
        [btn('🌐 Изменить Base URL', 'oc:base')],
        back('main'),
      ];

  return { text, keyboard };
}

export function modelsScreen({ models, page, current, recommended, error }) {
  const pageSize = 7;
  const totalPages = Math.max(1, Math.ceil(models.length / pageSize));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = models.slice(safePage * pageSize, safePage * pageSize + pageSize);
  const rows = slice.map((m) => {
    const price =
      m.input === null || m.output === null
        ? 'цена н/д'
        : `$${formatPrice(m.input)}/$${formatPrice(m.output)}`;
    const flags = `${m.training ? ' ⚠️' : ''}${m.limitedRegions ? ' 🌍' : ''}`;
    return [
      btn(
        `${m.id === current ? '✅ ' : m.id === recommended ? '⭐ ' : ''}${clip(m.name, 28)} · ${price}${flags}`,
        `oc:set:${m.id}`,
      ),
    ];
  });

  const nav = [];
  if (totalPages > 1) {
    nav.push(btn('⬅️', safePage > 0 ? `oc:models:${safePage - 1}` : 'noop'));
    nav.push(btn(`${safePage + 1}/${totalPages}`, 'noop'));
    nav.push(btn('➡️', safePage < totalPages - 1 ? `oc:models:${safePage + 1}` : 'noop'));
  }
  if (nav.length) rows.push(nav);
  rows.push([btn('⭐ Рекомендуемая', 'oc:recommend'), btn('✍️ Ввести ID', 'oc:manual')]);
  rows.push([btn('🔄 Обновить', `oc:models:${safePage}`), btn('⬅️ Назад', 'oc:menu')]);

  const text = `<b>🤖 Модель OpenCode</b>

Текущая: <code>${esc(current || '—')}</code>
Рекомендуемая: <code>${esc(recommended)}</code> — дешёвая и удобная для секретаря. Цены указаны за 1M токенов (вход/выход). Модели отсортированы по цене входа.

${error ? `⚠️ ${esc(clip(error, 300))}\n\n` : ''}<i>Модели, которые обучаются на ваших данных, скрыты. ⚠️ — модель может обучаться, 🌍 — ограничения по регионам. Выбирайте осторожно.</i>`;

  return { text, keyboard: rows };
}

export function notificationsScreen(s) {
  return {
    text: `<b>🔔 Уведомления и пауза</b>

Эскалации: <b>${s.escalationEnabled ? 'включены' : 'выключены'}</b>
Уведомлять о каждом AI-ответе: <b>${s.notifyOnAiReply ? 'да' : 'нет'}</b>
Уведомлять об ошибках: <b>${s.notifyOnError ? 'да' : 'нет'}</b>
Автосводка при заходе раз в 24 часа: <b>${s.autoDigestEnabled ? 'включена' : 'выключена'}</b>
Догонять просроченные паузы: <b>${s.autoRetryExpired ? 'включено' : 'выключено'}</b>

Пауза после вашего ответа: <b>${s.pauseMinutes ? `${s.pauseMinutes} мин` : 'выключена'}</b>

<i>Когда вы отвечаете в чате вручную, AI замолкает на это время. После окончания паузы зависшее сообщение обработает cron из GitHub Actions (раз в 30 минут) или кнопка «Ответить на непрочитанное». Эскалации приходят, когда AI не уверен, вопрос требует владельца или клиент прислал вложение без текста.</i>`,
    keyboard: [
      [btn(`Эскалации: ${s.escalationEnabled ? 'вкл' : 'выкл'}`, 'notif:esc'), btn(`AI-ответы: ${s.notifyOnAiReply ? 'вкл' : 'выкл'}`, 'notif:reply')],
      [btn(`Ошибки: ${s.notifyOnError ? 'вкл' : 'выкл'}`, 'notif:error'), btn(`Автосводка: ${s.autoDigestEnabled ? 'вкл' : 'выкл'}`, 'notif:digest')],
      [btn(`Догонять паузы: ${s.autoRetryExpired ? 'вкл' : 'выкл'}`, 'notif:retry')],
      [btn(`Пауза: ${s.pauseMinutes ? `${s.pauseMinutes} мин` : 'выкл'}`, 'notif:pause'), btn('📉 Лимиты AI', 'notif:limits')],
      back('main'),
    ],
  };
}

export function limitsScreen(s) {
  return {
    text: `<b>📉 Лимиты AI</b>

Вызовов AI в сутки: <b>${num(s.maxAiCallsPerDay)}</b>
Ответов AI в сутки на один чат: <b>${num(s.maxAiRepliesPerChatPerDay)}</b>
Пауза после ответа владельца: <b>${s.pauseMinutes ? `${s.pauseMinutes} мин` : 'выключена'}</b>
Сообщений контекста: <b>${num(s.maxContextMessages)}</b>

<i>Лимиты защищают от неожиданного расхода. При достижении лимита бот пришлёт уведомление и перестанет отвечать до следующего дня.</i>`,
    keyboard: [
      [btn(`${check(s.maxAiCallsPerDay === 100)}100/сутки`, 'lim:global:100'), btn(`${check(s.maxAiCallsPerDay === 300)}300/сутки`, 'lim:global:300'), btn(`${check(s.maxAiCallsPerDay === 1000)}1000/сутки`, 'lim:global:1000')],
      [btn(`${check(s.maxAiRepliesPerChatPerDay === 20)}20/чат`, 'lim:chat:20'), btn(`${check(s.maxAiRepliesPerChatPerDay === 60)}60/чат`, 'lim:chat:60'), btn(`${check(s.maxAiRepliesPerChatPerDay === 200)}200/чат`, 'lim:chat:200')],
      [btn(`${check(s.pauseMinutes === 0)}Без паузы`, 'lim:pause:0'), btn(`${check(s.pauseMinutes === 30)}30 мин`, 'lim:pause:30'), btn(`${check(s.pauseMinutes === 60)}60 мин`, 'lim:pause:60'), btn(`${check(s.pauseMinutes === 120)}120 мин`, 'lim:pause:120')],
      back('notif:menu'),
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
      back('main'),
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

export function helpScreen() {
  return {
    text: `<b>❓ Как это работает</b>

<b>Подключение</b>
1. В @BotFather включите <b>Serverless</b> и <b>Secretary Mode</b>.
2. В Telegram: <b>Настройки → Аккаунт → Автоматизация чатов</b>.
3. Добавьте бота и разрешите ему отвечать на сообщения.
4. Настройте OpenCode в разделе ⚙️.

<b>Что умеет</b>
• Отвечать в личных чатах от вашего имени в выбранных чатах.
• Держать стиль, язык, длину и подпись.
• Учитывать инструкции и базу знаний.
• Замолкать, когда вы отвечаете вручную.
• Присылать эскалации и позволять ответить из бота.
• Делать сводки и статистику по диалогам.

<b>Команды</b>
/start — меню
/stats — статистика
/summary — сводка
/chats — диалоги
/ask &lt;вопрос&gt; — вопрос по переписке
/ai on|off — включить/выключить AI
/reply &lt;id&gt; &lt;текст&gt; — ответить в чат
/test — проверить OpenCode

<b>Ограничения</b>
• Бот видит только чаты, выбранные в «Автоматизации чатов», и только сообщения после подключения. Историю задним числом Telegram не отдаёт.
• Ответить можно в течение 24 часов после сообщения клиента.
• Один бизнес-бот на аккаунт. Группы и каналы не поддерживаются.
• AI может ошибаться. Важные вопросы лучше проверять вручную.

<b>Приватность</b>
Сообщения и ключ OpenCode хранятся в базе Telegram Serverless. Срок хранения можно ограничить в разделе «Данные».`,
    keyboard: [[btn('🏠 В меню', 'main')]],
  };
}
