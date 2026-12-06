import { db } from 'sdk';
import { and, asc, desc, eq, gte, sql } from 'sdk/db';
import { users as usersTable, aiRuns } from '../schema.js';
import { APP, ROLES } from './config.js';
import { getGlobalSettings, getUserSettings } from './settings.js';
import { nowSec } from './util.js';

const DAY = 24 * 60 * 60;
const MONTH = 30 * 24 * 60 * 60;

export function roleLabel(role) {
  return ROLES[role]?.label || role || '—';
}

export function displayName(user) {
  if (!user) return 'Без имени';
  return (
    [user.firstName, user.lastName].filter(Boolean).join(' ') ||
    user.username ||
    String(user.tgId || user.id || '')
  );
}

export async function getUserById(id) {
  const n = Number(id);
  if (!n) return null;
  return db.select().from(usersTable).where(eq(usersTable.id, n)).get();
}

export async function getUserByTgId(tgId) {
  const n = Number(tgId);
  if (!n) return null;
  return db.select().from(usersTable).where(eq(usersTable.tgId, n)).get();
}

export async function ensureUser(from, { forceRole } = {}) {
  const tgId = Number(from?.id);
  if (!tgId) return null;

  let user = await getUserByTgId(tgId);
  if (user) {
    const patch = {
      firstName: from.first_name || user.firstName || '',
      lastName: from.last_name || user.lastName || '',
      username: from.username || user.username || '',
      lastSeenAt: nowSec(),
    };
    if (forceRole && forceRole !== user.role) patch.role = forceRole;
    await db.update(usersTable).set(patch).where(eq(usersTable.id, user.id)).run();
    user = await getUserById(user.id);
  } else {
    const global = await getGlobalSettings();
    let role = forceRole || 'limited';
    if (!forceRole) {
      if (APP.adminTelegramId && Number(APP.adminTelegramId) === tgId) {
        role = 'admin';
      } else if (global.adminUserId && Number(global.adminUserId) === tgId) {
        role = 'admin';
      } else if ((await db.$count(usersTable)) === 0) {
        // No configured admin and no users: avoid locking the bot out.
        role = 'admin';
      }
    }
    await db
      .insert(usersTable)
      .values({
        tgId,
        firstName: from.first_name || '',
        lastName: from.last_name || '',
        username: from.username || '',
        role,
        lastSeenAt: nowSec(),
        createdAt: nowSec(),
        updatedAt: nowSec(),
      })
      .onConflictDoNothing({ target: usersTable.tgId })
      .run();
    user = await getUserByTgId(tgId);
  }

  if (user) await getUserSettings(user.id);
  return user;
}

export function isAdmin(user) {
  return user?.role === 'admin';
}

export async function listUsers(limit = 8, offset = 0) {
  return db
    .select()
    .from(usersTable)
    .orderBy(desc(usersTable.lastSeenAt), asc(usersTable.id))
    .limit(limit)
    .offset(offset)
    .all();
}

export async function countUsers() {
  return db.$count(usersTable);
}

export async function updateUser(id, patch) {
  await db
    .update(usersTable)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(usersTable.id, Number(id)))
    .run();
  return getUserById(id);
}

export async function setUserRole(id, role) {
  if (!ROLES[role]) return getUserById(id);
  return updateUser(id, { role });
}

export async function setUserBlocked(id, blocked) {
  return updateUser(id, { isBlocked: Boolean(blocked) });
}

export async function clearUserLimits(id) {
  return updateUser(id, {
    dailyRequestLimit: null,
    monthlyRequestLimit: null,
    dailyCostLimit: null,
    monthlyCostLimit: null,
  });
}

export async function resetUserUsage(id) {
  return updateUser(id, { usageResetAt: nowSec(), lastLimitNoticeAt: 0 });
}

export async function setUserLimits(id, patch) {
  const allowed = {};
  for (const key of [
    'dailyRequestLimit',
    'monthlyRequestLimit',
    'dailyCostLimit',
    'monthlyCostLimit',
  ]) {
    if (patch[key] !== undefined) allowed[key] = patch[key];
  }
  return updateUser(id, allowed);
}

function pick(value, fallback) {
  return value === null || value === undefined ? fallback : Number(value);
}

export function effectiveLimits(user, global) {
  if (!user) return null;
  if (user.role === 'admin' || user.role === 'unlimited') {
    return {
      unlimited: true,
      dailyRequests: -1,
      monthlyRequests: -1,
      dailyCost: -1,
      monthlyCost: -1,
    };
  }
  return {
    unlimited: false,
    dailyRequests: pick(user.dailyRequestLimit, global.defaultDailyRequestLimit ?? 100),
    monthlyRequests: pick(user.monthlyRequestLimit, global.defaultMonthlyRequestLimit ?? 2000),
    dailyCost: pick(user.dailyCostLimit, global.defaultDailyCostLimit ?? 2),
    monthlyCost: pick(user.monthlyCostLimit, global.defaultMonthlyCostLimit ?? 20),
  };
}

async function usageForWindow(user, start) {
  const uid = Number(user?.id || 0);
  const from = Math.max(Number(start) || 0, Number(user?.usageResetAt || 0));
  const row = await db.get(sql`
    SELECT
      COUNT(*) AS requests,
      COALESCE(SUM(tokens_in), 0) AS tokens_in,
      COALESCE(SUM(tokens_out), 0) AS tokens_out,
      COALESCE(SUM(cost_usd), 0) AS cost
    FROM ai_runs
    WHERE app_user_id = ${uid} AND created_at > ${from}
  `);
  return {
    requests: Number(row?.requests || 0),
    tokensIn: Number(row?.tokens_in || 0),
    tokensOut: Number(row?.tokens_out || 0),
    cost: Number(row?.cost || 0),
  };
}

export async function getUserUsage(user) {
  if (!user) return null;
  const now = nowSec();
  const resetAt = Number(user.usageResetAt || 0);
  const dayStart = Math.max(now - DAY, resetAt);
  const monthStart = Math.max(now - MONTH, resetAt);
  const [day, month] = await Promise.all([
    usageForWindow(user, dayStart),
    usageForWindow(user, monthStart),
  ]);
  return { day, month, resetAt };
}

export async function checkUserBudget(user, global) {
  if (!user) return { ok: false, reason: 'no_user' };
  if (user.isBlocked) return { ok: false, reason: 'blocked', user };

  const usage = await getUserUsage(user);
  const limits = effectiveLimits(user, global);
  if (limits.unlimited) return { ok: true, unlimited: true, usage, limits };

  if (limits.dailyRequests >= 0 && usage.day.requests >= limits.dailyRequests) {
    return { ok: false, reason: 'daily_requests', usage, limits };
  }
  if (limits.monthlyRequests >= 0 && usage.month.requests >= limits.monthlyRequests) {
    return { ok: false, reason: 'monthly_requests', usage, limits };
  }
  if (limits.dailyCost >= 0 && usage.day.cost >= limits.dailyCost) {
    return { ok: false, reason: 'daily_cost', usage, limits };
  }
  if (limits.monthlyCost >= 0 && usage.month.cost >= limits.monthlyCost) {
    return { ok: false, reason: 'monthly_cost', usage, limits };
  }
  return { ok: true, usage, limits };
}

export function limitReasonText(reason) {
  return {
    blocked: 'Пользователь заблокирован администратором.',
    daily_requests: 'Исчерпан дневной лимит запросов.',
    monthly_requests: 'Исчерпан месячный лимит запросов.',
    daily_cost: 'Исчерпан дневной лимит расходов на API.',
    monthly_cost: 'Исчерпан месячный лимит расходов на API.',
  }[reason] || 'Лимит исчерпан.';
}

export async function listUsersForAdmin(limit = 8, offset = 0) {
  const rows = await listUsers(limit, offset);
  const out = [];
  for (const user of rows) {
    out.push({ ...user, usage: await getUserUsage(user) });
  }
  return out;
}

export async function searchUserByTgId(tgId) {
  return getUserByTgId(tgId);
}

export async function markLimitNotified(userId) {
  await updateUser(userId, { lastLimitNoticeAt: nowSec() });
}

export async function adminUsersSummary() {
  const total = await countUsers();
  const admins = await db.get(sql`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`);
  const unlimited = await db.get(sql`SELECT COUNT(*) AS c FROM users WHERE role = 'unlimited'`);
  const blocked = await db.get(sql`SELECT COUNT(*) AS c FROM users WHERE is_blocked = 1`);
  return {
    total,
    admins: Number(admins?.c || 0),
    unlimited: Number(unlimited?.c || 0),
    blocked: Number(blocked?.c || 0),
  };
}

export { DAY, MONTH };
