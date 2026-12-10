import { db } from 'sdk';
import { and, desc, eq, like, or, sql } from 'sdk/db';
import { userMemories } from '../schema.js';
import { clip, nowSec } from './util.js';

const MAX_CONTENT = 1200;
const MAX_MEMORIES = 200;

export async function listMemories(appUserId, limit = 30) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  return db
    .select()
    .from(userMemories)
    .where(eq(userMemories.appUserId, uid))
    .orderBy(desc(userMemories.id))
    .limit(Math.max(1, Math.min(100, Number(limit) || 30)))
    .all();
}

export async function searchMemories(appUserId, query, limit = 12) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  const q = String(query || '').trim();
  const base = db.select().from(userMemories);
  const where = q
    ? and(
        eq(userMemories.appUserId, uid),
        or(
          like(userMemories.content, `%${q}%`),
          like(userMemories.kind, `%${q}%`),
        ),
      )
    : eq(userMemories.appUserId, uid);
  return base
    .where(where)
    .orderBy(desc(userMemories.id))
    .limit(Math.max(1, Math.min(50, Number(limit) || 12)))
    .all();
}

export async function addMemory(appUserId, content, { kind = 'fact', chatId = 0 } = {}) {
  const uid = Number(appUserId || 0);
  const text = clip(String(content || '').replace(/\s+/g, ' ').trim(), MAX_CONTENT);
  if (!uid || !text) return null;
  const existing = await db
    .select()
    .from(userMemories)
    .where(and(eq(userMemories.appUserId, uid), eq(userMemories.content, text)))
    .get();
  if (existing) return existing;
  // Keep the table bounded per user. The oldest rows are pruned first.
  const countRow = await db.get(
    sql`SELECT COUNT(*) AS c FROM user_memories WHERE app_user_id = ${uid}`,
  );
  if (Number(countRow?.c || 0) >= MAX_MEMORIES) {
    const old = await db
      .select()
      .from(userMemories)
      .where(eq(userMemories.appUserId, uid))
      .orderBy(userMemories.id)
      .limit(1)
      .get();
    if (old) await db.delete(userMemories).where(eq(userMemories.id, old.id)).run();
  }
  const now = nowSec();
  const rows = await db
    .insert(userMemories)
    .values({
      appUserId: uid,
      kind: clip(String(kind || 'fact'), 30),
      content: text,
      sourceChatId: Number(chatId || 0),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .run();
  return Array.isArray(rows) ? rows[0] : rows?.rows?.[0] || null;
}

export async function deleteMemory(id, appUserId) {
  const uid = Number(appUserId || 0);
  const memoryId = Number(id || 0);
  if (!uid || !memoryId) return false;
  const result = await db
    .delete(userMemories)
    .where(and(eq(userMemories.id, memoryId), eq(userMemories.appUserId, uid)))
    .run();
  return Number(result?.rowsAffected || 0) > 0;
}

export async function clearMemories(appUserId) {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  const result = await db.delete(userMemories).where(eq(userMemories.appUserId, uid)).run();
  return Number(result?.rowsAffected || 0);
}

export function formatMemoriesForPrompt(memories) {
  const rows = (memories || []).filter((m) => String(m.content || '').trim());
  if (!rows.length) return '';
  return rows
    .slice(0, 25)
    .map((m) => `- [${m.kind || 'факт'}] ${clip(m.content, 300)}`)
    .join('\n');
}
