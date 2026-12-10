import { db } from 'sdk';
import { and, desc, eq, sql } from 'sdk/db';
import { toolCalls } from '../schema.js';
import { clip } from './util.js';

const MAX_ROWS_PER_USER = 1000;
const KEEP_ROWS = 800;
const SENSITIVE_KEYS = /^(authorization|token|key|api[_-]?key|password|secret|headers|cookie)$/i;

function summarizeValue(key, value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (SENSITIVE_KEYS.test(key) || /^content$/i.test(key)) {
      return `[redacted ${value.length} chars]`;
    }
    return clip(value, 220);
  }
  try {
    const text = JSON.stringify(value);
    return clip(text, 300);
  } catch {
    return '[object]';
  }
}

export function summarizeToolArgs(args) {
  if (!args || typeof args !== 'object') return '';
  const out = {};
  for (const [key, value] of Object.entries(args)) {
    out[key] = summarizeValue(key, value);
  }
  try {
    return clip(JSON.stringify(out), 1200);
  } catch {
    return '';
  }
}

async function prune(appUserId) {
  try {
    const row = await db.get(
      sql`SELECT COUNT(*) AS c FROM tool_calls WHERE app_user_id = ${appUserId}`,
    );
    if (Number(row?.c || 0) <= MAX_ROWS_PER_USER) return;
    await db.run(sql`
      DELETE FROM tool_calls
      WHERE app_user_id = ${appUserId}
        AND id NOT IN (
          SELECT id FROM tool_calls
          WHERE app_user_id = ${appUserId}
          ORDER BY id DESC
          LIMIT ${KEEP_ROWS}
        )
    `);
  } catch {
    // Logging must never break a tool call.
  }
}

export async function recordToolCall({
  appUserId,
  chatId = 0,
  context = 'owner',
  toolName,
  args = null,
  result = '',
  ok = true,
  error = '',
  latencyMs = 0,
}) {
  const uid = Number(appUserId || 0);
  const name = String(toolName || '').trim();
  if (!uid || !name) return null;
  try {
    const rows = await db
      .insert(toolCalls)
      .values({
        appUserId: uid,
        chatId: Number(chatId || 0),
        context: context === 'business' ? 'business' : 'owner',
        toolName: clip(name, 120),
        argsSummary: summarizeToolArgs(args),
        resultPreview: clip(String(result || '').replace(/\s+/g, ' ').trim(), 700),
        ok: Boolean(ok),
        error: clip(String(error || ''), 500),
        latencyMs: Math.max(0, Number(latencyMs || 0)),
        createdAt: Math.floor(Date.now() / 1000),
      })
      .returning({ id: toolCalls.id })
      .run();
    prune(uid);
    return rows?.[0]?.id || null;
  } catch (e) {
    console.warn('failed to record tool call', e?.message || e);
    return null;
  }
}

function filterWhere(appUserId, filter = 'all') {
  const uid = Number(appUserId || 0);
  if (filter === 'errors') {
    return and(eq(toolCalls.appUserId, uid), eq(toolCalls.ok, false));
  }
  if (filter === 'owner' || filter === 'business') {
    return and(eq(toolCalls.appUserId, uid), eq(toolCalls.context, filter));
  }
  return eq(toolCalls.appUserId, uid);
}

export async function countToolCalls(appUserId, filter = 'all') {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  return db.$count(toolCalls, filterWhere(uid, filter));
}

export async function listToolCalls(appUserId, { page = 0, pageSize = 8, filter = 'all' } = {}) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  const size = Math.max(1, Math.min(20, Number(pageSize) || 8));
  const offset = Math.max(0, Number(page) || 0) * size;
  return db
    .select()
    .from(toolCalls)
    .where(filterWhere(uid, filter))
    .orderBy(desc(toolCalls.id))
    .limit(size)
    .offset(offset)
    .all();
}

export async function getToolCall(id, appUserId) {
  const uid = Number(appUserId || 0);
  const callId = Number(id || 0);
  if (!uid || !callId) return null;
  return db
    .select()
    .from(toolCalls)
    .where(and(eq(toolCalls.id, callId), eq(toolCalls.appUserId, uid)))
    .get();
}

export async function clearToolCalls(appUserId) {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  const result = await db.delete(toolCalls).where(eq(toolCalls.appUserId, uid)).run();
  return Number(result?.rowsAffected || 0);
}
