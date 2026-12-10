import { db } from 'sdk';
import { and, desc, eq, sql } from 'sdk/db';
import { toolArtifacts } from '../schema.js';
import { clip } from './util.js';

const MAX_CONTENT = 200000;
const KEEP_PER_USER = 100;

async function prune(appUserId) {
  try {
    const row = await db.get(
      sql`SELECT COUNT(*) AS c FROM tool_artifacts WHERE app_user_id = ${appUserId}`,
    );
    if (Number(row?.c || 0) <= KEEP_PER_USER) return;
    await db.run(sql`
      DELETE FROM tool_artifacts
      WHERE app_user_id = ${appUserId}
        AND id NOT IN (
          SELECT id FROM tool_artifacts
          WHERE app_user_id = ${appUserId}
          ORDER BY id DESC
          LIMIT ${KEEP_PER_USER}
        )
    `);
  } catch {
    // Artifact pruning is best-effort.
  }
}

export async function storeArtifact({ appUserId, toolName = '', content = '' }) {
  const uid = Number(appUserId || 0);
  const body = clip(String(content || ''), MAX_CONTENT);
  if (!uid || !body) return null;
  try {
    const rows = await db
      .insert(toolArtifacts)
      .values({
        appUserId: uid,
        toolName: clip(String(toolName || ''), 120),
        content: body,
        createdAt: Math.floor(Date.now() / 1000),
      })
      .returning({ id: toolArtifacts.id })
      .run();
    const id = rows?.[0]?.id || null;
    prune(uid);
    return id;
  } catch {
    return null;
  }
}

export async function readArtifact(id, appUserId) {
  const uid = Number(appUserId || 0);
  const artifactId = Number(id || 0);
  if (!uid || !artifactId) return null;
  return db
    .select()
    .from(toolArtifacts)
    .where(
      and(
        eq(toolArtifacts.id, artifactId),
        eq(toolArtifacts.appUserId, uid),
      ),
    )
    .get();
}

export async function listArtifacts(appUserId, limit = 20) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  return db
    .select()
    .from(toolArtifacts)
    .where(eq(toolArtifacts.appUserId, uid))
    .orderBy(desc(toolArtifacts.id))
    .limit(Math.max(1, Math.min(100, Number(limit) || 20)))
    .all();
}

export async function clearArtifacts(appUserId) {
  const uid = Number(appUserId || 0);
  if (!uid) return 0;
  const result = await db
    .delete(toolArtifacts)
    .where(eq(toolArtifacts.appUserId, uid))
    .run();
  return Number(result?.rowsAffected || 0);
}
