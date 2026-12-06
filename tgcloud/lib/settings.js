import { db } from 'sdk';
import { and, eq, isNull } from 'sdk/db';
import { settings as settingsTable } from '../schema.js';
import { APP } from './config.js';
import { nowSec } from './util.js';

const SETTINGS_ID = 1;

export async function getSettings() {
  let row = await db.select().from(settingsTable).where(eq(settingsTable.id, SETTINGS_ID)).get();
  if (!row) {
    await db
      .insert(settingsTable)
      .values({ id: SETTINGS_ID })
      .onConflictDoNothing({ target: settingsTable.id })
      .run();
    row = await db.select().from(settingsTable).where(eq(settingsTable.id, SETTINGS_ID)).get();
  }
  return row;
}

export async function updateSettings(patch) {
  await db
    .update(settingsTable)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(settingsTable.id, SETTINGS_ID))
    .run();
  return getSettings();
}

export async function claimAdmin(userId, { force = false } = {}) {
  const id = Number(userId);
  if (!id) return false;

  const current = await getSettings();

  // A pinned admin in config always wins and can recover an accidentally
  // claimed account by redeploying with the right Telegram ID.
  if (APP.adminTelegramId) {
    if (Number(APP.adminTelegramId) !== id) return false;
    if (Number(current?.adminUserId) !== id) {
      await db
        .update(settingsTable)
        .set({ adminUserId: id, updatedAt: nowSec() })
        .where(eq(settingsTable.id, SETTINGS_ID))
        .run();
    }
    return true;
  }

  if (!force && !APP.allowFirstUserClaim) {
    return Number(current?.adminUserId) === id;
  }

  if (current?.adminUserId) return Number(current.adminUserId) === id;

  await db
    .update(settingsTable)
    .set({ adminUserId: id, updatedAt: nowSec() })
    .where(and(eq(settingsTable.id, SETTINGS_ID), isNull(settingsTable.adminUserId)))
    .run();

  const after = await getSettings();
  return Number(after?.adminUserId) === id;
}

export async function isAdmin(userId) {
  const s = await getSettings();
  return Number(s?.adminUserId) === Number(userId);
}

export async function getAdminChatId() {
  const s = await getSettings();
  if (s?.adminUserId) return Number(s.adminUserId);
  return 0;
}
