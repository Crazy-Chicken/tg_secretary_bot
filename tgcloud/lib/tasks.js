import { db } from 'sdk';
import { and, desc, eq } from 'sdk/db';
import { tasks } from '../schema.js';
import { cancelReminder, createReminder } from './reminders.js';
import { clip, fmtDateTime, nowSec } from './util.js';

export async function createTask(appUserId, {
  text,
  dueAt = 0,
  priority = 'normal',
  chatId = 0,
  createReminderForDue = true,
} = {}) {
  const uid = Number(appUserId || 0);
  const body = clip(String(text || '').replace(/\s+/g, ' ').trim(), 1000);
  if (!uid || !body) return null;
  const when = Number(dueAt || 0);
  let reminderId = 0;
  if (when && createReminderForDue) {
    const reminder = await createReminder(uid, {
      text: `Задача: ${body}`,
      dueAt: when,
      chatId,
    });
    reminderId = Number(reminder?.id || 0);
  }
  const rows = await db
    .insert(tasks)
    .values({
      appUserId: uid,
      chatId: Number(chatId || 0),
      text: body,
      dueAt: when,
      priority: ['low', 'normal', 'high'].includes(String(priority)) ? priority : 'normal',
      status: 'open',
      reminderId,
      createdAt: nowSec(),
      completedAt: 0,
    })
    .returning()
    .run();
  return Array.isArray(rows) ? rows[0] : rows?.rows?.[0] || null;
}

export async function listTasks(appUserId, { includeDone = false, limit = 50 } = {}) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  const where = includeDone
    ? eq(tasks.appUserId, uid)
    : and(eq(tasks.appUserId, uid), eq(tasks.status, 'open'));
  return db
    .select()
    .from(tasks)
    .where(where)
    .orderBy(desc(tasks.id))
    .limit(Math.max(1, Math.min(100, Number(limit) || 50)))
    .all();
}

export async function completeTask(id, appUserId) {
  const uid = Number(appUserId || 0);
  const taskId = Number(id || 0);
  if (!uid || !taskId) return false;
  const task = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.appUserId, uid)))
    .get();
  if (!task) return false;
  await db
    .update(tasks)
    .set({ status: 'done', completedAt: nowSec() })
    .where(eq(tasks.id, taskId))
    .run();
  if (task.reminderId) {
    await cancelReminder(task.reminderId, uid);
  }
  return true;
}

export async function cancelTask(id, appUserId) {
  const uid = Number(appUserId || 0);
  const taskId = Number(id || 0);
  if (!uid || !taskId) return false;
  const task = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.appUserId, uid)))
    .get();
  if (!task) return false;
  await db
    .update(tasks)
    .set({ status: 'cancelled', completedAt: nowSec() })
    .where(eq(tasks.id, taskId))
    .run();
  if (task.reminderId) {
    await cancelReminder(task.reminderId, uid);
  }
  return true;
}

export async function clearTasks(appUserId) {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  const result = await db.delete(tasks).where(eq(tasks.appUserId, uid)).run();
  return Number(result?.rowsAffected || 0);
}

export function formatTask(task, timezone = 'Europe/Moscow') {
  const icon =
    task.status === 'done' ? '✅' : task.status === 'cancelled' ? '⛔' : '☐';
  const priority =
    task.priority === 'high' ? ' 🔥' : task.priority === 'low' ? ' · низкий' : '';
  const due = task.dueAt ? ` · ${fmtDateTime(task.dueAt, timezone)}` : '';
  return `${icon} #${task.id}${priority}${due}\n${clip(task.text, 500)}`;
}
