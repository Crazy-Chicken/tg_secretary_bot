import { db } from 'sdk';
import { eq } from 'sdk/db';
import { adminStates } from '../schema.js';
import { nowSec } from './util.js';

export async function getAdminState(userId) {
  return db.select().from(adminStates).where(eq(adminStates.userId, Number(userId))).get();
}

export async function setAdminState(userId, action, data = {}) {
  await db
    .insert(adminStates)
    .values({ userId: Number(userId), action, data, updatedAt: nowSec() })
    .onConflictDoUpdate({
      target: adminStates.userId,
      set: { action, data, updatedAt: nowSec() },
    })
    .run();
}

export async function clearAdminState(userId) {
  await db.delete(adminStates).where(eq(adminStates.userId, Number(userId))).run();
}
