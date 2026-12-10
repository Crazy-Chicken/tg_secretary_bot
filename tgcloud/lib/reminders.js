import { db } from 'sdk';
import { and, desc, eq, inArray, lte } from 'sdk/db';
import { chats, reminders, users } from '../schema.js';
import { notifyUser } from './notify.js';
import { clip, esc, fmtDateTime, nowSec } from './util.js';

const MAX_TEXT = 1000;

function zonedToEpoch(y, mo, d, h, mi, timezone) {
  const desired = Date.UTC(y, mo - 1, d, h, mi, 0);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'Europe/Moscow',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(desired));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
    const actual = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      0,
    );
    return Math.floor((desired + (desired - actual)) / 1000);
  } catch {
    return Math.floor(desired / 1000);
  }
}

export function parseReminderInput(text, timezone = 'Europe/Moscow') {
  const raw = String(text || '').trim();
  if (!raw) return null;

  const relative = raw.match(
    /^через\s+(\d+)\s*(мин(?:ут[а-я]*)?|м|час(?:а|ов)?|ч|день|дня|дней|дн)\s+(.+)$/i,
  );
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const multiplier = unit.startsWith('мин') || unit === 'м'
      ? 60
      : unit.startsWith('час') || unit === 'ч'
        ? 3600
        : 86400;
    return {
      dueAt: nowSec() + amount * multiplier,
      text: relative[3].trim(),
    };
  }
  if (/^через\s+полчаса\s+/i.test(raw)) {
    return {
      dueAt: nowSec() + 1800,
      text: raw.replace(/^через\s+полчаса\s+/i, '').trim(),
    };
  }

  const absolute = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})\s+(.+)$/,
  );
  if (absolute) {
    return {
      dueAt: zonedToEpoch(
        Number(absolute[1]),
        Number(absolute[2]),
        Number(absolute[3]),
        Number(absolute[4]),
        Number(absolute[5]),
        timezone,
      ),
      text: absolute[6].trim(),
    };
  }

  // Date at the end: "позвонить маме 2026-12-11 18:00".
  const absoluteEnd = raw.match(
    /^(.+?)\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/,
  );
  if (absoluteEnd) {
    return {
      dueAt: zonedToEpoch(
        Number(absoluteEnd[2]),
        Number(absoluteEnd[3]),
        Number(absoluteEnd[4]),
        Number(absoluteEnd[5]),
        Number(absoluteEnd[6]),
        timezone,
      ),
      text: absoluteEnd[1].trim(),
    };
  }

  // Relative at the end: "проверить почту через 2 часа".
  const relativeEnd = raw.match(
    /^(.+?)\s+через\s+(\d+)\s*(мин(?:ут[а-я]*)?|м|час(?:а|ов)?|ч|день|дня|дней|дн)$/i,
  );
  if (relativeEnd) {
    const amount = Number(relativeEnd[2]);
    const unit = relativeEnd[3].toLowerCase();
    const multiplier = unit.startsWith('мин') || unit === 'м'
      ? 60
      : unit.startsWith('час') || unit === 'ч'
        ? 3600
        : 86400;
    return {
      dueAt: nowSec() + amount * multiplier,
      text: relativeEnd[1].trim(),
    };
  }

  return null;
}

export async function createReminder(appUserId, { text, dueAt, chatId = 0 } = {}) {
  const uid = Number(appUserId || 0);
  const when = Number(dueAt || 0);
  const body = clip(String(text || '').replace(/\s+/g, ' ').trim(), MAX_TEXT);
  if (!uid || !body || !when) return null;
  const rows = await db
    .insert(reminders)
    .values({
      appUserId: uid,
      chatId: Number(chatId || 0),
      text: body,
      dueAt: when,
      status: 'pending',
      createdAt: nowSec(),
      sentAt: 0,
    })
    .returning()
    .run();
  return Array.isArray(rows) ? rows[0] : rows?.rows?.[0] || null;
}

export async function listReminders(appUserId, { includeDone = false, limit = 30 } = {}) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  const where = includeDone
    ? eq(reminders.appUserId, uid)
    : and(
        eq(reminders.appUserId, uid),
        inArray(reminders.status, ['pending', 'sent']),
      );
  return db
    .select()
    .from(reminders)
    .where(where)
    .orderBy(desc(reminders.dueAt))
    .limit(Math.max(1, Math.min(100, Number(limit) || 30)))
    .all();
}

export async function pendingReminders(appUserId, limit = 20) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  return db
    .select()
    .from(reminders)
    .where(and(eq(reminders.appUserId, uid), eq(reminders.status, 'pending')))
    .orderBy(reminders.dueAt)
    .limit(Math.max(1, Math.min(100, Number(limit) || 20)))
    .all();
}

export async function cancelReminder(id, appUserId) {
  const uid = Number(appUserId || 0);
  const reminderId = Number(id || 0);
  if (!uid || !reminderId) return false;
  const result = await db
    .update(reminders)
    .set({ status: 'cancelled' })
    .where(and(eq(reminders.id, reminderId), eq(reminders.appUserId, uid)))
    .run();
  return Number(result?.rowsAffected || 0) > 0;
}

export async function clearReminders(appUserId) {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  const result = await db.delete(reminders).where(eq(reminders.appUserId, uid)).run();
  return Number(result?.rowsAffected || 0) > 0;
}

export async function dueReminders(now = nowSec(), limit = 20) {
  return db
    .select()
    .from(reminders)
    .where(and(eq(reminders.status, 'pending'), lte(reminders.dueAt, Number(now))))
    .orderBy(reminders.dueAt)
    .limit(Math.max(1, Math.min(100, Number(limit) || 20)))
    .all();
}

export async function markReminderSent(id) {
  await db
    .update(reminders)
    .set({ status: 'sent', sentAt: nowSec() })
    .where(eq(reminders.id, Number(id)))
    .run();
}

export function formatReminder(reminder, timezone = 'Europe/Moscow') {
  const status =
    reminder.status === 'pending'
      ? '⏳'
      : reminder.status === 'sent'
        ? '✅'
        : '⛔';
  const chat = reminder.chatId ? ` · чат #${reminder.chatId}` : '';
  return `${status} #${reminder.id} · ${fmtDateTime(reminder.dueAt, timezone)}${chat}\n${clip(reminder.text, 400)}`;
}

export async function processDueReminders({ limit = 20 } = {}) {
  const rows = await dueReminders(nowSec(), limit);
  const results = [];
  for (const reminder of rows) {
    const user = await db
      .select()
      .from(users)
      .where(eq(users.id, reminder.appUserId))
      .get();
    if (!user || user.isBlocked) {
      await markReminderSent(reminder.id);
      results.push({ id: reminder.id, ok: false, reason: 'no_user' });
      continue;
    }
    let chat = null;
    if (reminder.chatId) {
      chat = await db.select().from(chats).where(eq(chats.id, reminder.chatId)).get();
    }
    const chatLine = chat
      ? `\n<b>Чат:</b> ${esc(chat.title || 'без названия')}`
      : '';
    const delivered = await notifyUser(
      user,
      `⏰ <b>Напоминание</b>${chatLine}\n\n${esc(clip(reminder.text, 1500))}`,
      [[{ text: '🏠 Меню', callback_data: 'main' }]],
    );
    if (delivered) {
      await markReminderSent(reminder.id);
      results.push({ id: reminder.id, ok: true });
    } else {
      results.push({ id: reminder.id, ok: false, reason: 'send_failed' });
    }
  }
  return { processed: results.length, results };
}
