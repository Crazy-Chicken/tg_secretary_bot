import { db } from 'sdk';
import { and, asc, eq, gt, gte, lte, lt, desc, inArray, ne, sql } from 'sdk/db';
import {
  connections,
  chats,
  messages,
  aiRuns,
  summaries,
  settings as settingsTable,
} from '../schema.js';
import { APP } from './config.js';
import {
  clip,
  nowSec,
  periodRange,
  displayText,
  fmtDateTime,
  mediaType,
} from './util.js';

export async function upsertConnection(bc) {
  if (!bc?.id) return;
  const owner = bc.user || {};
  const now = nowSec();
  const values = {
    id: String(bc.id),
    userId: Number(owner.id || 0),
    userChatId: Number(bc.user_chat_id || 0),
    ownerName: [owner.first_name, owner.last_name].filter(Boolean).join(' '),
    ownerUsername: owner.username || '',
    isEnabled: Boolean(bc.is_enabled),
    updatedAt: now,
  };
  const update = { ...values };
  if (bc.rights !== undefined) update.rights = bc.rights;
  await db
    .insert(connections)
    .values({ ...values, rights: bc.rights || {}, connectedAt: Number(bc.date || now) })
    .onConflictDoUpdate({ target: connections.id, set: update })
    .run();
}

export async function getConnection(id) {
  if (!id) return null;
  return db.select().from(connections).where(eq(connections.id, String(id))).get();
}

export async function listConnections() {
  return db.select().from(connections).orderBy(desc(connections.updatedAt)).all();
}

export async function getChatById(id) {
  const n = Number(id);
  if (!n) return null;
  return db.select().from(chats).where(eq(chats.id, n)).get();
}

export async function getChatByTg(connectionId, tgChatId) {
  const key = `${connectionId}:${Number(tgChatId)}`;
  return db.select().from(chats).where(eq(chats.chatKey, key)).get();
}

export async function findChatByTgChatId(tgChatId) {
  return db
    .select()
    .from(chats)
    .where(eq(chats.tgChatId, Number(tgChatId)))
    .orderBy(desc(chats.lastMessageAt))
    .get();
}

export async function listChats(limit = 8, offset = 0) {
  return db
    .select()
    .from(chats)
    .orderBy(desc(chats.lastMessageAt), desc(chats.id))
    .limit(limit)
    .offset(offset)
    .all();
}

export async function countChats() {
  return db.$count(chats);
}

export async function countWaitingChats() {
  const row = await db.get(sql`SELECT COUNT(*) AS c FROM chats WHERE unread_count > 0`);
  return Number(row?.c || 0);
}

export async function upsertChatFromMessage(connection, message, direction, settings) {
  const c = message?.chat || {};
  const tgChatId = Number(c.id);
  if (!connection?.id || !tgChatId) return null;

  const now = nowSec();
  const chatKey = `${connection.id}:${tgChatId}`;
  const title =
    [c.first_name, c.last_name].filter(Boolean).join(' ') ||
    c.title ||
    c.username ||
    String(tgChatId);
  const lastText = clip(displayText(message), 500);
  const base = {
    chatKey,
    connectionId: connection.id,
    tgChatId,
    title,
    username: c.username || '',
    firstName: c.first_name || '',
    lastName: c.last_name || '',
    chatType: c.type || 'private',
    updatedAt: now,
  };

  if (direction === 'in') {
    await db
      .insert(chats)
      .values({
        ...base,
        incomingCount: 1,
        unreadCount: 1,
        lastIncomingAt: now,
        lastMessageAt: now,
        lastMessageText: lastText,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: chats.chatKey,
        set: {
          title,
          username: c.username || '',
          firstName: c.first_name || '',
          lastName: c.last_name || '',
          chatType: c.type || 'private',
          updatedAt: now,
          incomingCount: sql`${chats.incomingCount} + 1`,
          unreadCount: sql`${chats.unreadCount} + 1`,
          lastIncomingAt: now,
          lastMessageAt: now,
          lastMessageText: lastText,
        },
      })
      .run();
  } else if (direction === 'owner') {
    const pauseSec = Math.max(0, Number(settings?.pauseMinutes || 0) * 60);
    await db
      .insert(chats)
      .values({
        ...base,
        outgoingCount: 1,
        lastOwnerAt: now,
        lastOutgoingAt: now,
        lastMessageAt: now,
        lastMessageText: lastText,
        pausedUntil: pauseSec ? now + pauseSec : 0,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: chats.chatKey,
        set: {
          title,
          username: c.username || '',
          firstName: c.first_name || '',
          lastName: c.last_name || '',
          chatType: c.type || 'private',
          updatedAt: now,
          outgoingCount: sql`${chats.outgoingCount} + 1`,
          unreadCount: 0,
          lastOwnerAt: now,
          lastOutgoingAt: now,
          lastMessageAt: now,
          lastMessageText: lastText,
          pausedUntil: pauseSec ? now + pauseSec : 0,
        },
      })
      .run();
  }

  return getChatByTg(connection.id, tgChatId);
}

export async function touchChatOutgoing(chatId, kind, text, settings) {
  const now = nowSec();
  const set = {
    lastOutgoingAt: now,
    lastMessageAt: now,
    lastMessageText: clip(text, 500),
    outgoingCount: sql`${chats.outgoingCount} + 1`,
    updatedAt: now,
  };
  if (kind !== 'away') set.unreadCount = 0;
  if (kind === 'ai') {
    set.lastAiAt = now;
    set.aiCount = sql`${chats.aiCount} + 1`;
  }
  if (kind === 'away') {
    set.lastAwayAt = now;
  }
  if (kind === 'owner') {
    set.lastOwnerAt = now;
    const pauseSec = Math.max(0, Number(settings?.pauseMinutes || 0) * 60);
    if (pauseSec) set.pausedUntil = now + pauseSec;
  }
  await db.update(chats).set(set).where(eq(chats.id, Number(chatId))).run();
}

export async function updateChat(chatId, patch) {
  await db
    .update(chats)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(chats.id, Number(chatId)))
    .run();
}

export async function insertMessage({
  connectionId,
  chatId,
  tgChatId,
  tgMessageId,
  direction,
  text,
  media = '',
  fromUserId = 0,
  fromName = '',
  aiAction = '',
  topic = '',
  sentiment = '',
  urgency = '',
  aiSummary = '',
  needsHuman = false,
  tokensIn = 0,
  tokensOut = 0,
  latencyMs = 0,
  responseSec = 0,
  createdAt,
}) {
  const msgKey = `${connectionId}:${Number(tgChatId)}:${Number(tgMessageId)}`;
  const rows = await db
    .insert(messages)
    .values({
      msgKey,
      connectionId,
      chatId: Number(chatId),
      tgChatId: Number(tgChatId),
      tgMessageId: Number(tgMessageId),
      direction,
      text: clip(text, 4000),
      mediaType: media || '',
      fromUserId: Number(fromUserId || 0),
      fromName: clip(fromName, 200),
      aiAction,
      topic: clip(topic, 80),
      sentiment,
      urgency,
      aiSummary: clip(aiSummary, 500),
      needsHuman: Boolean(needsHuman),
      tokensIn: Number(tokensIn || 0),
      tokensOut: Number(tokensOut || 0),
      latencyMs: Number(latencyMs || 0),
      responseSec: Number(responseSec || 0),
      createdAt: Number(createdAt || nowSec()),
    })
    .onConflictDoNothing({ target: messages.msgKey })
    .returning({ id: messages.id })
    .run();
  return rows?.[0]?.id || null;
}

export async function listExpiredPausedChats(limit = 3) {
  const now = nowSec();
  return db
    .select()
    .from(chats)
    .where(
      and(
        eq(chats.isEnabled, true),
        gt(chats.pausedUntil, 0),
        lte(chats.pausedUntil, now),
        gt(chats.unreadCount, 0),
      ),
    )
    .orderBy(asc(chats.pausedUntil), asc(chats.id))
    .limit(Math.max(1, Number(limit) || 3))
    .all();
}

export async function getUnansweredIncoming(chatId) {
  const id = Number(chatId);
  if (!id) return null;

  const incoming = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.chatId, id),
        eq(messages.direction, 'in'),
        eq(messages.isDeleted, false),
      ),
    )
    .orderBy(desc(messages.id))
    .get();
  if (!incoming) return null;

  // An escalated or intentionally skipped message is already handled by the
  // AI decision; "retry" should not duplicate the escalation. The owner can
  // still reply manually from the escalation card or with /reply.
  if (['escalate', 'skip'].includes(String(incoming.aiAction || ''))) return null;

  const outgoing = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.chatId, id),
        inArray(messages.direction, ['ai', 'owner']),
        ne(messages.aiAction, 'away'),
        eq(messages.isDeleted, false),
      ),
    )
    .orderBy(desc(messages.id))
    .get();

  if (outgoing && Number(outgoing.id) > Number(incoming.id)) return null;

  return { incoming, lastOutgoing: outgoing || null };
}

export async function countIncomingAfterId(chatId, messageId) {
  return db.$count(
    messages,
    and(
      eq(messages.chatId, Number(chatId)),
      eq(messages.direction, 'in'),
      gt(messages.id, Number(messageId) || 0),
    ),
  );
}

export async function hasMessage(connectionId, tgChatId, tgMessageId) {
  const msgKey = `${connectionId}:${Number(tgChatId)}:${Number(tgMessageId)}`;
  const row = await db.select({ id: messages.id }).from(messages).where(eq(messages.msgKey, msgKey)).get();
  return Boolean(row);
}

export async function updateIncomingClassification(id, patch) {
  if (!id) return;
  const allowed = {};
  for (const key of [
    'aiAction',
    'topic',
    'sentiment',
    'urgency',
    'aiSummary',
    'needsHuman',
    'tokensIn',
    'tokensOut',
    'latencyMs',
  ]) {
    if (patch[key] !== undefined) allowed[key] = patch[key];
  }
  if (!Object.keys(allowed).length) return;
  await db.update(messages).set(allowed).where(eq(messages.id, Number(id))).run();
}

export async function updateEditedMessage(connectionId, tgChatId, tgMessageId, message) {
  const msgKey = `${connectionId}:${Number(tgChatId)}:${Number(tgMessageId)}`;
  await db
    .update(messages)
    .set({
      text: clip(message?.text || message?.caption || '', 4000),
      mediaType: mediaType(message),
    })
    .where(eq(messages.msgKey, msgKey))
    .run();
}

export async function markDeleted(connectionId, tgChatId, ids) {
  const list = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
  if (!connectionId || !tgChatId || !list.length) return;
  await db
    .update(messages)
    .set({ isDeleted: true })
    .where(
      and(
        eq(messages.connectionId, connectionId),
        eq(messages.tgChatId, Number(tgChatId)),
        inArray(messages.tgMessageId, list),
      ),
    )
    .run();
}

export async function getHistory(chatId, limit = APP.maxContextMessages) {
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.chatId, Number(chatId)), eq(messages.isDeleted, false)))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(Math.max(1, Number(limit) || APP.maxContextMessages))
    .all();
  return rows.reverse();
}

export async function getMessagesForPeriod(chatId, from, to, limit = 30) {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.chatId, Number(chatId)),
        eq(messages.isDeleted, false),
        gte(messages.createdAt, Number(from) || 0),
        lte(messages.createdAt, Number(to) || nowSec()),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(Math.max(1, Number(limit) || 30))
    .all();
  return rows.reverse();
}

export async function clearChatHistory(chatId) {
  const id = Number(chatId);
  if (!id) return;
  await db.delete(messages).where(eq(messages.chatId, id)).run();
  await db.delete(summaries).where(eq(summaries.chatId, id)).run();
  await db
    .update(chats)
    .set({
      incomingCount: 0,
      outgoingCount: 0,
      aiCount: 0,
      unreadCount: 0,
      lastMessageText: '',
      lastIncomingAt: 0,
      lastOutgoingAt: 0,
      lastOwnerAt: 0,
      lastAiAt: 0,
      lastAwayAt: 0,
      lastMessageAt: 0,
      pausedUntil: 0,
      updatedAt: nowSec(),
    })
    .where(eq(chats.id, id))
    .run();
}

export async function clearAllDialogData() {
  await db.delete(messages).where(sql`1 = 1`).run();
  await db.delete(summaries).where(sql`1 = 1`).run();
  await db
    .update(chats)
    .set({
      incomingCount: 0,
      outgoingCount: 0,
      aiCount: 0,
      unreadCount: 0,
      lastMessageText: '',
      lastIncomingAt: 0,
      lastOutgoingAt: 0,
      lastOwnerAt: 0,
      lastAiAt: 0,
      lastAwayAt: 0,
      lastMessageAt: 0,
      pausedUntil: 0,
      updatedAt: nowSec(),
    })
    .where(sql`1 = 1`)
    .run();
}

function numberRow(row, key) {
  return Number(row?.[key] || 0);
}

async function fetchStats({ from, to, chatId = 0, period }) {
  const chatFilter = chatId ? sql` AND chat_id = ${Number(chatId)}` : sql``;
  const base = sql`is_deleted = 0 AND created_at >= ${Number(from)} AND created_at <= ${Number(to)}${chatFilter}`;

  const totals = await db.get(sql`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN direction = 'in' THEN 1 ELSE 0 END), 0) AS incoming,
      COALESCE(SUM(CASE WHEN direction = 'ai' THEN 1 ELSE 0 END), 0) AS outgoing_ai,
      COALESCE(SUM(CASE WHEN direction = 'owner' THEN 1 ELSE 0 END), 0) AS outgoing_owner,
      COUNT(DISTINCT chat_id) AS chats,
      COALESCE(AVG(CASE WHEN response_sec > 0 THEN response_sec END), 0) AS avg_response,
      COALESCE(SUM(CASE WHEN direction = 'in' AND ai_action = 'escalate' THEN 1 ELSE 0 END), 0) AS escalations,
      COALESCE(SUM(CASE WHEN direction = 'in' AND needs_human = 1 THEN 1 ELSE 0 END), 0) AS needs_human,
      COALESCE(SUM(CASE WHEN direction = 'in' AND ai_action = 'skip' THEN 1 ELSE 0 END), 0) AS skipped
    FROM messages
    WHERE ${base}
  `);

  const topics = await db.all(sql`
    SELECT topic, COUNT(*) AS c
    FROM messages
    WHERE ${base} AND direction = 'in' AND topic IS NOT NULL AND topic != ''
    GROUP BY topic
    ORDER BY c DESC
    LIMIT 6
  `);

  const sentiments = await db.all(sql`
    SELECT sentiment, COUNT(*) AS c
    FROM messages
    WHERE ${base} AND direction = 'in' AND sentiment IS NOT NULL AND sentiment != ''
    GROUP BY sentiment
  `);

  const timelineFmt = period === 'all' ? '%Y-%m' : period === '30d' || period === '7d' ? '%d.%m' : '%H:00';
  const timeline = await db.all(sql`
    SELECT strftime(${timelineFmt}, created_at, 'unixepoch') AS label, COUNT(*) AS c
    FROM messages
    WHERE ${base} AND direction = 'in'
    GROUP BY label
    ORDER BY MIN(created_at)
    LIMIT 31
  `);

  let waiting = 0;
  if (chatId) {
    const chat = await getChatById(chatId);
    waiting = chat?.unreadCount > 0 ? 1 : 0;
  } else {
    const row = await db.get(sql`SELECT COUNT(*) AS c FROM chats WHERE unread_count > 0`);
    waiting = numberRow(row, 'c');
  }

  return {
    period,
    from,
    to,
    total: numberRow(totals, 'total'),
    incoming: numberRow(totals, 'incoming'),
    ai: numberRow(totals, 'outgoing_ai'),
    owner: numberRow(totals, 'outgoing_owner'),
    chats: numberRow(totals, 'chats'),
    avgResponse: numberRow(totals, 'avg_response'),
    escalations: numberRow(totals, 'escalations'),
    needsHuman: numberRow(totals, 'needs_human'),
    skipped: numberRow(totals, 'skipped'),
    waiting,
    topics: topics.map((r) => ({ name: r.topic, count: numberRow(r, 'c') })),
    sentiments: sentiments.map((r) => ({ name: r.sentiment, count: numberRow(r, 'c') })),
    timeline: timeline.map((r) => ({ label: r.label, count: numberRow(r, 'c') })),
  };
}

export async function statsGlobal(period = '24h') {
  const range = periodRange(period);
  return fetchStats({ ...range, period: range.key });
}

export async function statsChat(chatId, period = '7d') {
  const range = periodRange(period);
  return fetchStats({ ...range, chatId: Number(chatId), period: range.key });
}

export async function countsOverview() {
  const since = nowSec() - 86400;
  const [chatsCount, messagesCount, summariesCount, connectionsCount, aiCalls24h] = await Promise.all([
    db.$count(chats),
    db.$count(messages),
    db.$count(summaries),
    db.$count(connections),
    db.$count(aiRuns, and(eq(aiRuns.kind, 'reply'), gte(aiRuns.createdAt, since))),
  ]);
  return { chatsCount, messagesCount, summariesCount, connectionsCount, aiCalls24h };
}

export async function countMessagesSince(ts) {
  return db.$count(messages, and(gte(messages.createdAt, Number(ts)), eq(messages.isDeleted, false)));
}

export async function buildSummaryContext({
  chatId = 0,
  from,
  to,
  limitChats = 15,
  perChat = 15,
  maxChars = 18000,
  timezone = 'Europe/Moscow',
}) {
  const targets = [];
  if (chatId) {
    const chat = await getChatById(chatId);
    if (chat) targets.push(chat);
  } else {
    const rows = await db.all(sql`
      SELECT chat_id, COUNT(*) AS c, MAX(created_at) AS last_at
      FROM messages
      WHERE is_deleted = 0 AND created_at >= ${Number(from)} AND created_at <= ${Number(to)}
      GROUP BY chat_id
      ORDER BY last_at DESC
      LIMIT ${Number(limitChats)}
    `);
    for (const row of rows) {
      const chat = await getChatById(Number(row.chat_id));
      if (chat) targets.push(chat);
    }
  }

  let text = '';
  let messagesCount = 0;
  let includedChats = 0;

  for (const chat of targets) {
    const rows = await getMessagesForPeriod(chat.id, from, to, perChat);
    if (!rows.length) continue;
    let block = `\n### ${chat.title}${chat.username ? ` (@${chat.username})` : ''} · непрочитанных: ${chat.unreadCount || 0}\n`;
    for (const m of rows) {
      const who =
        m.direction === 'in'
          ? `Клиент${m.fromName ? ` ${m.fromName}` : ''}`
          : m.direction === 'ai'
            ? 'Мы (AI)'
            : 'Мы';
      block += `${fmtDateTime(m.createdAt, timezone)} ${who}: ${clip(m.text, 400)}\n`;
    }
    if (text.length + block.length > maxChars) break;
    text += block;
    messagesCount += rows.length;
    includedChats += 1;
  }

  return {
    text: text.trim(),
    chatsCount: includedChats,
    messagesCount,
  };
}

export async function saveSummary({
  scope,
  chatId = 0,
  from,
  to,
  periodLabel,
  text,
  model,
  messagesCount,
  chatsCount,
}) {
  await db
    .insert(summaries)
    .values({
      scope,
      chatId: Number(chatId || 0),
      periodFrom: Number(from || 0),
      periodTo: Number(to || 0),
      periodLabel: periodLabel || '',
      text: clip(text, 3500),
      model: model || '',
      messagesCount: Number(messagesCount || 0),
      chatsCount: Number(chatsCount || 0),
      createdAt: nowSec(),
    })
    .run();
}

export async function latestSummary(scope, chatId = 0) {
  return db
    .select()
    .from(summaries)
    .where(and(eq(summaries.scope, scope), eq(summaries.chatId, Number(chatId || 0))))
    .orderBy(desc(summaries.createdAt))
    .get();
}

export async function recordAiRun({
  connectionId = '',
  chatId = 0,
  kind,
  model = '',
  tokensIn = 0,
  tokensOut = 0,
  latencyMs = 0,
  ok = true,
  error = '',
}) {
  try {
    await db
      .insert(aiRuns)
      .values({
        connectionId: connectionId || '',
        chatId: Number(chatId || 0),
        kind,
        model: model || '',
        tokensIn: Number(tokensIn || 0),
        tokensOut: Number(tokensOut || 0),
        latencyMs: Number(latencyMs || 0),
        ok: Boolean(ok),
        error: clip(error, 500),
        createdAt: nowSec(),
      })
      .run();
  } catch (e) {
    console.warn('failed to record ai run', e);
  }
}

export async function checkReplyBudget(settings, chat) {
  const since = nowSec() - 86400;
  const global = await db.$count(aiRuns, and(eq(aiRuns.kind, 'reply'), gte(aiRuns.createdAt, since)));
  if (global >= Number(settings.maxAiCallsPerDay || 300)) {
    return { ok: false, reason: 'global', used: global };
  }
  const chatCount = await db.$count(
    messages,
    and(
      eq(messages.chatId, Number(chat.id)),
      eq(messages.direction, 'ai'),
      gte(messages.createdAt, since),
    ),
  );
  if (chatCount >= Number(settings.maxAiRepliesPerChatPerDay || 60)) {
    return { ok: false, reason: 'chat', used: chatCount };
  }
  return { ok: true, global, chat: chatCount };
}

export async function maybeCleanup(settings) {
  const days = Number(settings?.retentionDays || 0);
  if (!days || days <= 0) return;
  const now = nowSec();
  if (settings.lastCleanupAt && now - Number(settings.lastCleanupAt) < 6 * 3600) return;
  const cutoff = now - days * 86400;
  try {
    await db.delete(messages).where(lt(messages.createdAt, cutoff)).run();
    await db.delete(summaries).where(lt(summaries.createdAt, cutoff)).run();
    await db.delete(aiRuns).where(lt(aiRuns.createdAt, cutoff)).run();
    await db
      .update(settingsTable)
      .set({ lastCleanupAt: now })
      .where(eq(settingsTable.id, 1))
      .run();
  } catch (e) {
    console.warn('cleanup failed', e);
  }
}
