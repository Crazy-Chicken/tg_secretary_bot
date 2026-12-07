import { db } from 'sdk';
import { eq } from 'sdk/db';
import {
  settings as settingsTable,
  userSettings as userSettingsTable,
} from '../schema.js';
import { APP } from './config.js';
import { nowSec } from './util.js';

const SETTINGS_ID = 1;

export async function getGlobalSettings() {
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

export async function updateGlobalSettings(patch) {
  await db
    .update(settingsTable)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(settingsTable.id, SETTINGS_ID))
    .run();
  return getGlobalSettings();
}

// Backwards-compatible names for global-only code (OpenCode, cron settings).
export const getSettings = getGlobalSettings;
export const updateSettings = updateGlobalSettings;

function personalDefaults(global) {
  return {
    aiEnabled: true,
    tone: global.tone || 'friendly',
    language: global.language || 'auto',
    replyLength: global.replyLength || 'medium',
    emoji: global.emoji || 'light',
    addressForm: global.addressForm || 'auto',
    signature: global.signature || '',
    instructions: global.instructions || '',
    knowledge: global.knowledge || '',
    pauseMinutes: Number(global.pauseMinutes ?? 60),
    typingIndicator: Boolean(global.typingIndicator ?? true),
    workHoursEnabled: Boolean(global.workHoursEnabled ?? false),
    workStart: global.workStart || '09:00',
    workEnd: global.workEnd || '18:00',
    workDays: global.workDays || '1,2,3,4,5',
    timezone: global.timezone || 'Europe/Moscow',
    offHoursMode: global.offHoursMode || 'skip',
    awayText: global.awayText || 'Сейчас нерабочее время. Отвечу в рабочие часы.',
    escalationEnabled: Boolean(global.escalationEnabled ?? true),
    notifyOnAiReply: Boolean(global.notifyOnAiReply ?? false),
    notifyOnError: Boolean(global.notifyOnError ?? true),
    autoDigestEnabled: Boolean(global.autoDigestEnabled ?? false),
    lastDigestAt: 0,
    retentionDays: Number(global.retentionDays ?? 90),
    maxContextMessages: Number(global.maxContextMessages ?? 24),
    maxAiRepliesPerChatPerDay: Number(global.maxAiRepliesPerChatPerDay ?? 60),
    lastCleanupAt: 0,
  };
}

export async function getUserSettings(userId) {
  const id = Number(userId);
  if (!id) return null;

  let row = await db
    .select()
    .from(userSettingsTable)
    .where(eq(userSettingsTable.userId, id))
    .get();
  if (row) return row;

  const global = await getGlobalSettings();
  await db
    .insert(userSettingsTable)
    .values({ userId: id, ...personalDefaults(global) })
    .onConflictDoNothing({ target: userSettingsTable.userId })
    .run();
  row = await db
    .select()
    .from(userSettingsTable)
    .where(eq(userSettingsTable.userId, id))
    .get();
  return row;
}

export async function updateUserSettings(userId, patch) {
  const id = Number(userId);
  if (!id) return null;
  await getUserSettings(id);
  await db
    .update(userSettingsTable)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(userSettingsTable.userId, id))
    .run();
  return getUserSettings(id);
}

export async function effectiveSettings(userId) {
  const [global, personal] = await Promise.all([
    getGlobalSettings(),
    getUserSettings(userId),
  ]);
  if (!personal) return null;
  return {
    ...personal,
    opencodeApiKey: global.opencodeApiKey,
    opencodeBaseUrl: global.opencodeBaseUrl,
    opencodeModel: global.opencodeModel,
    replyReasoningEffort: global.replyReasoningEffort || '',
    replyTemperature: Number(global.replyTemperature ?? 0.35),
    webSearchEnabled: Boolean(global.webSearchEnabled),
    webSearchApiKey: global.webSearchApiKey || '',
    aiEnabled: Boolean(global.aiEnabled && personal.aiEnabled),
    globalAiEnabled: Boolean(global.aiEnabled),
    // Context depth is an admin-wide setting. The per-user column is kept for
    // backwards compatibility, but the global value wins.
    maxContextMessages: Number(
      global.maxContextMessages ?? personal.maxContextMessages ?? APP.maxContextMessages,
    ),
  };
}
