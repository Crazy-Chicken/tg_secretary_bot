import { api, db, InputFile } from 'sdk';
import { and, desc, eq, like, or } from 'sdk/db';
import { chats, messages, reminders, tasks, toolCalls, userMemories } from '../schema.js';
import { getMcpToolset } from './mcp.js';
import { listChats, statsChat, statsGlobal, updateChat } from './dialogs.js';
import { formatCalendarEvents, upcomingEvents } from './calendar.js';
import { buildDocument, readDocument } from './documents.js';
import { readArtifact } from './tool-artifacts.js';
import {
  addMemory,
  deleteMemory,
  formatMemoriesForPrompt,
  listMemories,
  searchMemories,
} from './memory.js';
import {
  cancelReminder,
  createReminder,
  formatReminder,
  listReminders,
} from './reminders.js';
import {
  cancelTask,
  completeTask,
  createTask,
  formatTask,
  listTasks,
} from './tasks.js';
import { clip, esc, fmtDateTime, fmtRelative, nowSec } from './util.js';

const MAX_TOOLS = 32;

function fn(name, description, properties = {}) {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: {
        type: 'object',
        properties,
        additionalProperties: false,
      },
    },
  };
}

function textResult(value) {
  return clip(String(value ?? ''), 6000);
}

function flag(value) {
  return value ? 'да' : 'нет';
}

function pauseLabel(chat) {
  return Number(chat.pausedUntil || 0) > nowSec()
    ? `пауза до ${fmtDateTime(chat.pausedUntil)}`
    : 'без паузы';
}

function chatLine(chat) {
  const unread = Number(chat.unreadCount || 0);
  return `#${chat.id} · ${chat.title || 'без названия'}${chat.username ? ` (@${chat.username})` : ''}${unread ? ` · 🔴 ${unread}` : ''}${chat.isEnabled ? '' : ' · AI выкл'} · ${pauseLabel(chat)} · ${fmtRelative(chat.lastMessageAt)}`;
}

function directionLabel(direction) {
  return direction === 'in' ? 'Клиент' : direction === 'ai' ? 'AI' : 'Владелец';
}

function messageLine(message, chatTitle = '') {
  const who = directionLabel(message.direction);
  const prefix = chatTitle ? `[${chatTitle}] ` : '';
  return `${prefix}${who} · ${fmtDateTime(message.createdAt)} · #${message.id}\n${clip(message.text || `[${message.mediaType || 'сообщение'}]`, 500)}`;
}

async function userChat(userId, chatId) {
  const id = Number(chatId || 0);
  if (!id) return null;
  const chat = await db.select().from(chats).where(eq(chats.id, id)).get();
  if (!chat || Number(chat.appUserId) !== Number(userId)) return null;
  return chat;
}

async function findChat(userId, { chatId = 0, query = '' } = {}) {
  if (chatId) return userChat(userId, chatId);
  const q = String(query || '').trim();
  if (!q) return null;
  const rows = await db
    .select()
    .from(chats)
    .where(
      and(
        eq(chats.appUserId, Number(userId)),
        or(
          like(chats.title, `%${q}%`),
          like(chats.username, `%${q}%`),
          like(chats.firstName, `%${q}%`),
          like(chats.lastName, `%${q}%`),
        ),
      ),
    )
    .orderBy(desc(chats.lastMessageAt))
    .limit(8)
    .all();
  if (!rows.length) return null;
  const exact = rows.find(
    (c) =>
      String(c.title || '').toLowerCase() === q.toLowerCase() ||
      String(c.username || '').toLowerCase() === q.replace(/^@/, '').toLowerCase(),
  );
  return exact || rows[0];
}

function dueAtFromArgs(args) {
  const now = nowSec();
  const minutes = Number(args?.in_minutes || 0);
  if (minutes > 0) return now + Math.max(1, Math.min(525600, minutes)) * 60;
  const raw = String(args?.due_at || '').trim();
  if (!raw) return 0;
  if (/^\d{10,13}$/.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? Math.floor(n / 1000) : n;
  }
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return 0;
  return Math.floor(parsed / 1000);
}

function buildBuiltins({ user, chat, settings }) {
  const uid = Number(user.id);
  const currentChatId = Number(chat?.id || 0);
  const timezone = settings.timezone || 'Europe/Moscow';
  const tools = [];
  const byName = {};

  const add = (tool, run) => {
    if (tools.length >= MAX_TOOLS) return;
    tools.push(tool);
    byName[tool.function.name] = { kind: 'builtin', run };
  };

  add(
    fn(
      'telegram_chat_list',
      'Список чатов пользователя с непрочитанными, паузой и последней активностью. Можно искать по названию или username.',
      {
        query: { type: 'string', description: 'Поиск по названию, имени или username.' },
        unread_only: { type: 'boolean', description: 'Только чаты с непрочитанными.' },
        limit: { type: 'integer', description: 'Сколько чатов вернуть, 1–30.' },
      },
    ),
    async (args) => {
      const q = String(args?.query || '').trim();
      const limit = Math.max(1, Math.min(30, Number(args?.limit) || 12));
      const fetchLimit = args?.unread_only ? 200 : limit;
      let rows = q
        ? await db
            .select()
            .from(chats)
            .where(
              and(
                eq(chats.appUserId, uid),
                or(
                  like(chats.title, `%${q}%`),
                  like(chats.username, `%${q}%`),
                  like(chats.firstName, `%${q}%`),
                  like(chats.lastName, `%${q}%`),
                ),
              ),
            )
            .orderBy(desc(chats.lastMessageAt))
            .limit(fetchLimit)
            .all()
        : await listChats(uid, fetchLimit, 0);
      if (args?.unread_only) {
        rows = rows.filter((c) => Number(c.unreadCount || 0) > 0).slice(0, limit);
      }
      if (!rows.length) return 'Чаты не найдены.';
      return textResult(rows.map(chatLine).join('\n'));
    },
  );

  add(
    fn(
      'telegram_chat_info',
      'Подробности чата: ID, username, режим, пауза, непрочитанные, статистика за 7 дней и последние сообщения.',
      {
        chat_id: { type: 'integer', description: 'Внутренний ID чата.' },
        query: { type: 'string', description: 'Название, имя или username чата.' },
      },
    ),
    async (args) => {
      const target = await findChat(uid, args || {});
      if (!target) return 'Чат не найден.';
      const [stats, recent] = await Promise.all([
        statsChat(target.id, '7d'),
        db
          .select()
          .from(messages)
          .where(and(eq(messages.chatId, target.id), eq(messages.isDeleted, false)))
          .orderBy(desc(messages.createdAt), desc(messages.id))
          .limit(10)
          .all(),
      ]);
      const lines = recent
        .reverse()
        .map((m) => messageLine(m))
        .join('\n');
      return textResult(
        `${chatLine(target)}\nРежим: ${target.replyMode || 'наследуется'}\nЗа 7 дней: входящих ${stats.incoming}, AI ${stats.ai}, владелец ${stats.owner}\n\n${lines || 'Сообщений нет.'}`,
      );
    },
  );

  add(
    fn(
      'telegram_messages_recent',
      'Последние сообщения в чате. Если chat_id не указан, используется текущий чат.',
      {
        chat_id: { type: 'integer', description: 'ID чата; по умолчанию текущий.' },
        limit: { type: 'integer', description: '1–30 сообщений.' },
      },
    ),
    async (args) => {
      const target = args?.chat_id
        ? await userChat(uid, args.chat_id)
        : currentChatId
          ? await userChat(uid, currentChatId)
          : null;
      if (!target) return 'Чат не найден.';
      const limit = Math.max(1, Math.min(30, Number(args?.limit) || 12));
      const rows = await db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, target.id), eq(messages.isDeleted, false)))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(limit)
        .all();
      if (!rows.length) return 'Сообщений нет.';
      return textResult(
        `Чат: ${target.title || 'без названия'}\n\n${rows
          .reverse()
          .map((m) => messageLine(m))
          .join('\n')}`,
      );
    },
  );

  add(
    fn(
      'telegram_messages_search',
      'Поиск по сохранённым сообщениям пользователя. Можно ограничить одним чатом.',
      {
        query: { type: 'string', description: 'Текст для поиска.' },
        chat_id: { type: 'integer', description: 'Необязательный ID чата.' },
        limit: { type: 'integer', description: '1–30 результатов.' },
      },
    ),
    async (args) => {
      const q = String(args?.query || '').trim();
      if (!q) return 'Нужен поисковый запрос.';
      const limit = Math.max(1, Math.min(30, Number(args?.limit) || 12));
      const conditions = [
        eq(messages.appUserId, uid),
        eq(messages.isDeleted, false),
        like(messages.text, `%${q}%`),
      ];
      if (args?.chat_id) conditions.push(eq(messages.chatId, Number(args.chat_id)));
      const rows = await db
        .select()
        .from(messages)
        .where(and(...conditions))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(limit)
        .all();
      if (!rows.length) return 'Ничего не найдено.';
      const chatIds = [...new Set(rows.map((m) => m.chatId))];
      const titles = {};
      for (const id of chatIds) {
        const c = await db.select().from(chats).where(eq(chats.id, id)).get();
        if (c) titles[id] = c.title;
      }
      return textResult(rows.map((m) => messageLine(m, titles[m.chatId])).join('\n\n'));
    },
  );

  add(
    fn(
      'telegram_unread_digest',
      'Сводка непрочитанных чатов: кто ждёт ответа, последнее сообщение и давность.',
      {
        limit: { type: 'integer', description: '1–30 чатов.' },
      },
    ),
    async (args) => {
      const limit = Math.max(1, Math.min(30, Number(args?.limit) || 15));
      const rows = await db
        .select()
        .from(chats)
        .where(eq(chats.appUserId, uid))
        .orderBy(desc(chats.lastMessageAt))
        .limit(200)
        .all();
      const unread = rows.filter((c) => Number(c.unreadCount || 0) > 0).slice(0, limit);
      if (!unread.length) return 'Непрочитанных чатов нет.';
      const parts = [];
      for (const c of unread) {
        const last = await db
          .select()
          .from(messages)
          .where(and(eq(messages.chatId, c.id), eq(messages.direction, 'in'), eq(messages.isDeleted, false)))
          .orderBy(desc(messages.id))
          .get();
        parts.push(
          `${chatLine(c)}${last ? `\nПоследнее: ${clip(last.text || `[${last.mediaType || 'сообщение'}]`, 400)}` : ''}`,
        );
      }
      return textResult(parts.join('\n\n'));
    },
  );

  add(
    fn(
      'telegram_stats',
      'Статистика сообщений, AI-ответов, эскалаций и ожидающих чатов за период.',
      {
        period: {
          type: 'string',
          enum: ['24h', '7d', '30d', 'all'],
          description: 'Период статистики.',
        },
      },
    ),
    async (args) => {
      const period = ['24h', '7d', '30d', 'all'].includes(String(args?.period))
        ? String(args.period)
        : '24h';
      const s = await statsGlobal(period, uid);
      return textResult(
        `Период: ${period}\nСообщений: ${s.total} (входящих ${s.incoming}, AI ${s.ai}, владелец ${s.owner})\nЧатов: ${s.chats}\nЖдут ответа: ${s.waiting}\nЭскалаций: ${s.escalations}\nПропущено: ${s.skipped}\nСредний ответ: ${s.avgResponse} сек.`,
      );
    },
  );

  add(
    fn(
      'telegram_pause_chat',
      'Поставить чат на паузу, чтобы AI временно не отвечал. Можно указать chat_id или название; по умолчанию текущий чат.',
      {
        chat_id: { type: 'integer', description: 'ID чата.' },
        query: { type: 'string', description: 'Название или username чата.' },
        minutes: { type: 'integer', description: 'Минуты паузы, 1–10080.' },
      },
    ),
    async (args) => {
      const target =
        (args?.chat_id && (await userChat(uid, args.chat_id))) ||
        (args?.query && (await findChat(uid, args))) ||
        (currentChatId && (await userChat(uid, currentChatId)));
      if (!target) return 'Чат не найден.';
      const minutes = Math.max(1, Math.min(10080, Number(args?.minutes) || 60));
      await updateChat(target.id, { pausedUntil: nowSec() + minutes * 60 });
      return `Чат «${target.title || target.id}» на паузе ${minutes} мин.`;
    },
  );

  add(
    fn(
      'telegram_resume_chat',
      'Снять паузу с чата. По умолчанию текущий чат.',
      {
        chat_id: { type: 'integer', description: 'ID чата.' },
        query: { type: 'string', description: 'Название или username чата.' },
      },
    ),
    async (args) => {
      const target =
        (args?.chat_id && (await userChat(uid, args.chat_id))) ||
        (args?.query && (await findChat(uid, args))) ||
        (currentChatId && (await userChat(uid, currentChatId)));
      if (!target) return 'Чат не найден.';
      await updateChat(target.id, { pausedUntil: 0 });
      return `Пауза с чата «${target.title || target.id}» снята.`;
    },
  );

  if (settings.assistantMemoryEnabled) {
    add(
      fn(
        'telegram_remember',
        'Запомнить важный факт о владельце, контакте или договорённости. Используй, когда владелец просит запомнить.',
        {
          content: { type: 'string', description: 'Короткий факт.' },
          kind: {
            type: 'string',
            enum: ['fact', 'preference', 'contact', 'agreement', 'task'],
            description: 'Тип записи.',
          },
        },
      ),
      async (args) => {
        const content = String(args?.content || '').trim();
        if (!content) return 'Нужен текст факта.';
        const memory = await addMemory(uid, content, {
          kind: args?.kind || 'fact',
          chatId: currentChatId,
        });
        return memory
          ? `Запомнил #${memory.id}: ${memory.content}`
          : 'Не удалось сохранить.';
      },
    );

    add(
      fn(
        'telegram_recall',
        'Найти сохранённые факты и предпочтения по запросу.',
        {
          query: { type: 'string', description: 'Что вспомнить.' },
          limit: { type: 'integer', description: '1–30 записей.' },
        },
      ),
      async (args) => {
        const rows = await searchMemories(uid, args?.query || '', args?.limit || 12);
        if (!rows.length) return 'Ничего не найдено в памяти.';
        return textResult(
          rows.map((m) => `#${m.id} · ${m.kind} · ${m.content}`).join('\n'),
        );
      },
    );

    add(
      fn(
        'telegram_forget',
        'Удалить запись из памяти по ID.',
        {
          id: { type: 'integer', description: 'ID записи памяти.' },
        },
      ),
      async (args) => {
        const ok = await deleteMemory(args?.id, uid);
        return ok ? `Запись #${args.id} удалена.` : 'Запись не найдена.';
      },
    );
  }

  if (settings.assistantRemindersEnabled) {
    add(
      fn(
        'telegram_set_reminder',
        'Создать напоминание. due_at — ISO-дата со смещением или in_minutes — через сколько минут. Для времени используй часовой пояс пользователя.',
        {
          text: { type: 'string', description: 'Что напомнить.' },
          due_at: { type: 'string', description: 'ISO 8601, например 2026-12-11T18:00:00+03:00.' },
          in_minutes: { type: 'integer', description: 'Через сколько минут, если дата не указана.' },
          chat_id: { type: 'integer', description: 'Необязательный ID чата.' },
        },
      ),
      async (args) => {
        const dueAt = dueAtFromArgs(args);
        if (!dueAt) return 'Не понял время. Укажи due_at или in_minutes.';
        const reminder = await createReminder(uid, {
          text: args?.text,
          dueAt,
          chatId: args?.chat_id || currentChatId,
        });
        return reminder
          ? `Напоминание #${reminder.id} создано на ${fmtDateTime(dueAt, timezone)}: ${reminder.text}`
          : 'Не удалось создать напоминание.';
      },
    );

    add(
      fn(
        'telegram_list_reminders',
        'Показать напоминания пользователя.',
        {
          include_done: { type: 'boolean', description: 'Показать отправленные и отменённые.' },
        },
      ),
      async (args) => {
        const rows = await listReminders(uid, {
          includeDone: Boolean(args?.include_done),
          limit: 30,
        });
        if (!rows.length) return 'Напоминаний нет.';
        return textResult(rows.map((r) => formatReminder(r, timezone)).join('\n\n'));
      },
    );

    add(
      fn(
        'telegram_cancel_reminder',
        'Отменить напоминание по ID.',
        {
          id: { type: 'integer', description: 'ID напоминания.' },
        },
      ),
      async (args) => {
        const ok = await cancelReminder(args?.id, uid);
        return ok ? `Напоминание #${args.id} отменено.` : 'Напоминание не найдено.';
      },
    );
  }

  add(
    fn(
      'telegram_task_add',
      'Создать задачу владельцу. Если указать срок, дополнительно создаётся напоминание.',
      {
        text: { type: 'string', description: 'Что нужно сделать.' },
        due_at: { type: 'string', description: 'Необязательный срок в ISO 8601.' },
        in_minutes: { type: 'integer', description: 'Необязательный срок через N минут.' },
        priority: {
          type: 'string',
          enum: ['low', 'normal', 'high'],
          description: 'Приоритет задачи.',
        },
        chat_id: { type: 'integer', description: 'Необязательный ID связанного чата.' },
      },
    ),
    async (args) => {
      const dueAt = dueAtFromArgs(args);
      const task = await createTask(uid, {
        text: args?.text,
        dueAt,
        priority: args?.priority || 'normal',
        chatId: args?.chat_id || currentChatId,
      });
      return task
        ? `Задача #${task.id} создана${dueAt ? ` на ${fmtDateTime(dueAt, timezone)}` : ''}: ${task.text}`
        : 'Не удалось создать задачу.';
    },
  );

  add(
    fn(
      'telegram_task_list',
      'Показать задачи владельца.',
      {
        include_done: { type: 'boolean', description: 'Показать выполненные и отменённые.' },
      },
    ),
    async (args) => {
      const rows = await listTasks(uid, {
        includeDone: Boolean(args?.include_done),
        limit: 50,
      });
      if (!rows.length) return 'Задач нет.';
      return textResult(rows.map((t) => formatTask(t, timezone)).join('\n\n'));
    },
  );

  add(
    fn(
      'telegram_task_complete',
      'Отметить задачу выполненной по ID.',
      {
        id: { type: 'integer', description: 'ID задачи.' },
      },
    ),
    async (args) => {
      const ok = await completeTask(args?.id, uid);
      return ok ? `Задача #${args.id} выполнена.` : 'Задача не найдена.';
    },
  );

  add(
    fn(
      'telegram_task_cancel',
      'Отменить задачу по ID.',
      {
        id: { type: 'integer', description: 'ID задачи.' },
      },
    ),
    async (args) => {
      const ok = await cancelTask(args?.id, uid);
      return ok ? `Задача #${args.id} отменена.` : 'Задача не найдена.';
    },
  );

  add(
    fn(
      'artifact_read',
      'Прочитать полный результат инструмента, сохранённый как artifact. Используй после сообщения о artifact #id.',
      {
        id: { type: 'integer', description: 'ID artifact из результата инструмента.' },
        offset: { type: 'integer', description: 'Необязательное смещение в символах.' },
        limit: { type: 'integer', description: 'Сколько символов вернуть, до 12000.' },
      },
    ),
    async (args) => {
      const artifact = await readArtifact(args?.id, uid);
      if (!artifact) return 'Artifact не найден.';
      const content = String(artifact.content || '');
      const offset = Math.max(0, Number(args?.offset) || 0);
      const limit = Math.max(1, Math.min(12000, Number(args?.limit) || 5000));
      const part = content.slice(offset, offset + limit);
      const more =
        offset + limit < content.length
          ? `\n\n[Продолжение: offset=${offset + limit}, всего ${content.length} символов]`
          : '';
      return `Artifact #${artifact.id} · ${artifact.toolName || 'tool'}\n\n${part}${more}`;
    },
  );

  add(
    fn(
      'telegram_read_document',
      'Прочитать документ из чата: PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP, RTF, HTML, TXT, CSV, JSON и другие текстовые форматы.',
      {
        chat_id: { type: 'integer', description: 'ID чата.' },
        query: { type: 'string', description: 'Название или username чата.' },
        message_id: { type: 'integer', description: 'ID сообщения с документом; по умолчанию последний документ.' },
      },
    ),
    async (args) => {
      const target =
        (args?.chat_id && (await userChat(uid, args.chat_id))) ||
        (args?.query && (await findChat(uid, args))) ||
        (currentChatId && (await userChat(uid, currentChatId)));
      if (!target) return 'Чат не найден. Укажите chat_id или название.';
      let message = null;
      if (args?.message_id) {
        message = await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.id, Number(args.message_id)),
              eq(messages.chatId, target.id),
              eq(messages.appUserId, uid),
            ),
          )
          .get();
      } else {
        message = await db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.chatId, target.id),
              eq(messages.appUserId, uid),
              eq(messages.mediaType, 'document'),
              eq(messages.isDeleted, false),
            ),
          )
          .orderBy(desc(messages.id))
          .get();
      }
      if (!message?.mediaFileId) return 'Документ не найден.';
      try {
        const bytes = await api.getFileContent(message.mediaFileId);
        const result = await readDocument({
          bytes,
          name: message.mediaName,
          mime: message.mediaMime,
          maxChars: 20000,
        });
        return textResult(
          `Документ «${message.mediaName || 'файл'}» (${result.kind}):\n${result.text}`,
        );
      } catch (e) {
        return `Не удалось прочитать документ: ${e?.message || e}`;
      }
    },
  );

  add(
    fn(
      'telegram_create_document',
      'Создать документ из текста и отправить его владельцу в чат с ботом. Поддерживаются TXT, MD, CSV, JSON, HTML, RTF, DOCX, XLSX и PDF (PDF — латиница).',
      {
        name: { type: 'string', description: 'Имя файла с расширением, например report.docx.' },
        content: { type: 'string', description: 'Текст документа.' },
      },
    ),
    async (args) => {
      const rawName = String(args?.name || '').trim() || 'document.txt';
      const name = /\.[a-z0-9]{2,6}$/i.test(rawName) ? rawName : `${rawName}.txt`;
      try {
        const built = buildDocument({
          name,
          content: String(args?.content || ''),
        });
        await api.sendDocument({
          chat_id: Number(user.tgId),
          document: new InputFile(built.bytes, name, { type: built.mime }),
          caption: `Документ от ассистента: ${name}`,
        });
        return `Документ «${name}» отправлен в чат с ботом.`;
      } catch (e) {
        return `Не удалось создать документ: ${e?.message || e}`;
      }
    },
  );

  if (settings.calendarIcsUrl) {
    add(
      fn(
        'calendar_upcoming',
        'Показать ближайшие события из Google Calendar (ICS) пользователя.',
        {
          days: { type: 'integer', description: 'На сколько дней вперёд, 1–90.' },
          query: { type: 'string', description: 'Необязательный поиск по названию, месту или описанию.' },
        },
      ),
      async (args) => {
        try {
          const result = await upcomingEvents({
            url: settings.calendarIcsUrl,
            days: args?.days || settings.calendarDaysAhead || 14,
            query: args?.query || '',
            timezone,
          });
          return textResult(formatCalendarEvents(result));
        } catch (e) {
          return `Календарь недоступен: ${e?.message || e}`;
        }
      },
    );

    add(
      fn(
        'calendar_search',
        'Найти события в Google Calendar (ICS) по тексту.',
        {
          query: { type: 'string', description: 'Что искать.' },
          days: { type: 'integer', description: 'На сколько дней вперёд, 1–90.' },
        },
      ),
      async (args) => {
        try {
          const result = await upcomingEvents({
            url: settings.calendarIcsUrl,
            days: args?.days || settings.calendarDaysAhead || 30,
            query: args?.query || '',
            timezone,
          });
          return textResult(formatCalendarEvents(result));
        } catch (e) {
          return `Календарь недоступен: ${e?.message || e}`;
        }
      },
    );
  }

  return { tools, byName };
}

export async function getAssistantToolset({
  user,
  chat,
  settings,
  context = 'owner',
}) {
  // Owner-only tools can read every chat, memory and calendar event. Never
  // expose them in a business reply to an arbitrary customer. Business replies
  // get MCP only when the owner explicitly opts in.
  const business = context === 'business';
  const builtins =
    !business && settings?.assistantToolsEnabled
      ? buildBuiltins({ user, chat, settings })
      : { tools: [], byName: {} };

  let mcp = { tools: [], byName: {} };
  const mcpAllowed = business ? settings?.businessMcpEnabled : settings?.mcpEnabled;
  if (mcpAllowed) {
    try {
      mcp = await getMcpToolset(user.id);
    } catch {
      mcp = { tools: [], byName: {} };
    }
  }

  const tools = [];
  const byName = {};
  for (const tool of [...builtins.tools, ...mcp.tools]) {
    if (tools.length >= MAX_TOOLS) break;
    const name = tool?.function?.name;
    if (!name || byName[name]) continue;
    tools.push(tool);
    if (builtins.byName[name]) byName[name] = builtins.byName[name];
    else if (mcp.byName[name]) byName[name] = { kind: 'mcp', ...mcp.byName[name] };
  }
  return { tools, byName };
}

export async function getMemoryContext(userId, settings) {
  if (!settings?.assistantMemoryEnabled) return '';
  try {
    const rows = await listMemories(userId, 25);
    return formatMemoriesForPrompt(rows);
  } catch {
    return '';
  }
}

export async function countAssistantData(userId) {
  const uid = Number(userId || 0);
  const [memoryCount, reminderCount, taskCount, toolCallCount] = await Promise.all([
    db.$count(userMemories, uid ? eq(userMemories.appUserId, uid) : undefined),
    db.$count(reminders, uid ? eq(reminders.appUserId, uid) : undefined),
    db.$count(tasks, uid ? and(eq(tasks.appUserId, uid), eq(tasks.status, 'open')) : undefined),
    db.$count(toolCalls, uid ? eq(toolCalls.appUserId, uid) : undefined),
  ]);
  return {
    memories: memoryCount,
    reminders: reminderCount,
    tasks: taskCount,
    toolCalls: toolCallCount,
  };
}
