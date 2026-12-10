import { fetch } from 'sdk';
import { db } from 'sdk/db';
import { and, desc, eq } from 'sdk/db';
import { mcpServers } from '../schema.js';
import { clip, nowSec } from './util.js';

const PROTOCOL_VERSION = '2025-06-18';
let nextRequestId = 1;

export class McpError extends Error {
  constructor(message, { status = 0, code = 0 } = {}) {
    super(message);
    this.name = 'McpError';
    this.status = status;
    this.code = code;
  }
}

export function validateMcpUrl(input) {
  const url = String(input || '').trim();
  if (!/^https:\/\//i.test(url)) {
    return { ok: false, error: 'Нужен HTTPS-адрес MCP-сервера.' };
  }
  if (/^https:\/\/[^/]*@/i.test(url)) {
    return { ok: false, error: 'Логин и пароль в URL запрещены. Используйте заголовки.' };
  }
  const hostMatch = url.match(/^https:\/\/([^/:?#]+)/i);
  const host = String(hostMatch?.[1] || '').toLowerCase();
  if (!host) return { ok: false, error: 'Не удалось определить хост.' };
  const blocked =
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    /^0\./.test(host) ||
    host === '[::1]' ||
    /^\[f[cd]/i.test(host) ||
    /^\[fe80:/i.test(host);
  if (blocked) {
    return { ok: false, error: 'Локальные и служебные адреса запрещены.' };
  }
  return { ok: true, url };
}

export function parseMcpHeaders(text) {
  const headers = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const index = line.indexOf(':');
    if (index <= 0) throw new Error(`Неверная строка заголовка: ${line}`);
    const name = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!/^[A-Za-z0-9-]+$/.test(name)) throw new Error(`Неверное имя заголовка: ${name}`);
    headers[name] = value;
  }
  return headers;
}

export async function listMcpServers(appUserId, { enabledOnly = false } = {}) {
  const uid = Number(appUserId || 0);
  if (!uid) return [];
  const rows = await db
    .select()
    .from(mcpServers)
    .where(
      enabledOnly
        ? and(eq(mcpServers.appUserId, uid), eq(mcpServers.enabled, true))
        : eq(mcpServers.appUserId, uid),
    )
    .orderBy(desc(mcpServers.id))
    .all();
  return rows;
}

export async function getMcpServer(id, appUserId) {
  const row = await db.select().from(mcpServers).where(eq(mcpServers.id, Number(id))).get();
  if (!row || Number(row.appUserId) !== Number(appUserId)) return null;
  return row;
}

export async function createMcpServer(appUserId, { name, url, headers = {} }) {
  const now = nowSec();
  const rows = await db
    .insert(mcpServers)
    .values({
      appUserId: Number(appUserId || 0),
      name: clip(String(name || ''), 80),
      url: String(url),
      headers: headers || {},
      enabled: true,
      tools: [],
      toolsAt: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: mcpServers.id })
    .run();
  return rows?.[0]?.id || null;
}

export async function updateMcpServer(id, appUserId, patch) {
  const server = await getMcpServer(id, appUserId);
  if (!server) return null;
  await db
    .update(mcpServers)
    .set({ ...patch, updatedAt: nowSec() })
    .where(eq(mcpServers.id, server.id))
    .run();
  return getMcpServer(server.id, appUserId);
}

export async function deleteMcpServer(id, appUserId) {
  const server = await getMcpServer(id, appUserId);
  if (!server) return false;
  await db.delete(mcpServers).where(eq(mcpServers.id, server.id)).run();
  return true;
}

function parseSse(text) {
  const messages = [];
  let data = [];
  const flush = () => {
    if (!data.length) return;
    const raw = data.join('\n');
    data = [];
    try {
      messages.push(JSON.parse(raw));
    } catch {
      // Ignore non-JSON events.
    }
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    else if (line === '') flush();
  }
  flush();
  return messages;
}

function findResponse(messages, id) {
  const list = Array.isArray(messages) ? messages : [messages];
  return list.find((m) => m && Number(m.id) === Number(id) && (m.result !== undefined || m.error));
}

async function persistSession(server) {
  if (!server?.id) return;
  try {
    await db
      .update(mcpServers)
      .set({
        sessionId: server.sessionId || '',
        sessionAt: server.sessionAt || 0,
        protocolVersion: server.protocolVersion || PROTOCOL_VERSION,
        updatedAt: nowSec(),
      })
      .where(eq(mcpServers.id, server.id))
      .run();
  } catch {
    // Session caching is best-effort.
  }
}

async function mcpRequest(server, method, params = {}, options = {}) {
  const { notification = false, noSession = false, retry = true } = options;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': server.protocolVersion || PROTOCOL_VERSION,
    ...(server.headers && typeof server.headers === 'object' ? server.headers : {}),
  };
  if (!noSession && server.sessionId) headers['Mcp-Session-Id'] = server.sessionId;

  const id = notification ? undefined : nextRequestId++;
  const body = {
    jsonrpc: '2.0',
    method,
    ...(params && Object.keys(params).length ? { params } : {}),
    ...(notification ? {} : { id }),
  };

  let res;
  try {
    res = await fetch(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new McpError(`MCP недоступен: ${String(e?.message || e)}`);
  }

  const session = res.headers.get('mcp-session-id');
  if (session) {
    server.sessionId = session;
    server.sessionAt = nowSec();
    await persistSession(server);
  }

  if (res.status === 202 || notification) {
    if (!res.ok && res.status !== 202) {
      throw new McpError(`MCP вернул HTTP ${res.status}`, { status: res.status });
    }
    return null;
  }

  const text = await res.text();
  if (res.status === 404 && server.sessionId && retry) {
    server.sessionId = '';
    server._initialized = false;
    await persistSession(server);
    await initializeMcp(server);
    return mcpRequest(server, method, params, { ...options, retry: false });
  }

  // Google Workspace MCP sometimes returns HTTP 403 together with a valid
  // JSON-RPC response (its own approval/quirk). Treat a valid JSON-RPC payload
  // as a response instead of a transport error.
  let jsonBody = null;
  try {
    jsonBody = JSON.parse(text);
  } catch {
    jsonBody = null;
  }
  const googleQuirk =
    res.status === 403 &&
    jsonBody &&
    (jsonBody.result !== undefined || jsonBody.error);
  if (!res.ok && !googleQuirk) {
    throw new McpError(text.slice(0, 300) || `MCP вернул HTTP ${res.status}`, {
      status: res.status,
    });
  }

  let messages;
  const contentType = String(res.headers.get('content-type') || '');
  if (googleQuirk || !contentType.includes('text/event-stream')) {
    messages = jsonBody;
  } else {
    messages = parseSse(text);
  }
  const response = findResponse(messages, id);
  if (!response) {
    throw new McpError('MCP не вернул ответ на запрос.');
  }
  if (response.error) {
    throw new McpError(String(response.error.message || 'Ошибка MCP'), {
      code: Number(response.error.code) || 0,
    });
  }
  return response.result;
}

async function initializeMcp(server) {
  if (server._initialized) return;
  const result = await mcpRequest(
    server,
    'initialize',
    {
      protocolVersion: server.protocolVersion || PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'telegram-secretary-bot', version: '1.0.0' },
    },
    { noSession: true, retry: false },
  );
  if (result?.protocolVersion) {
    server.protocolVersion = result.protocolVersion;
    await persistSession(server);
  }
  await mcpRequest(server, 'notifications/initialized', {}, { notification: true });
  server._initialized = true;
}

async function ensureInitialized(server) {
  if (server._initialized || server.sessionId) return;
  await initializeMcp(server);
}

export async function listMcpTools(server) {
  await ensureInitialized(server);
  const tools = [];
  let cursor = '';
  for (let page = 0; page < 3; page += 1) {
    const result = await mcpRequest(server, 'tools/list', cursor ? { cursor } : {});
    if (Array.isArray(result?.tools)) tools.push(...result.tools);
    cursor = String(result?.nextCursor || '');
    if (!cursor) break;
  }
  return tools;
}

export async function refreshMcpTools(server) {
  try {
    const tools = await listMcpTools(server);
    await db
      .update(mcpServers)
      .set({
        tools: tools.slice(0, 50),
        toolsAt: nowSec(),
        lastError: '',
        lastErrorAt: 0,
        updatedAt: nowSec(),
      })
      .where(eq(mcpServers.id, server.id))
      .run();
    return { ok: true, tools };
  } catch (e) {
    const message = String(e?.message || e);
    await db
      .update(mcpServers)
      .set({
        lastError: message.slice(0, 500),
        lastErrorAt: nowSec(),
        updatedAt: nowSec(),
      })
      .where(eq(mcpServers.id, server.id))
      .run();
    throw e;
  }
}

function toolFunctionName(serverId, name) {
  const safe = String(name || 'tool')
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 50);
  return `mcp${serverId}_${safe}`;
}

export async function getMcpToolset(appUserId) {
  const servers = await listMcpServers(appUserId, { enabledOnly: true });
  const tools = [];
  const byName = {};
  const now = nowSec();

  for (const server of servers) {
    let serverTools = Array.isArray(server.tools) ? server.tools : [];
    const stale = !server.toolsAt || now - Number(server.toolsAt) > 3600;
    if (!serverTools.length || stale) {
      try {
        const refreshed = await refreshMcpTools(server);
        serverTools = refreshed.tools;
      } catch {
        // Keep cached tools when refresh fails.
      }
    }
    for (const tool of serverTools.slice(0, 20)) {
      if (!tool?.name) continue;
      const name = toolFunctionName(server.id, tool.name);
      if (byName[name]) continue;
      const schema = tool.inputSchema && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {} };
      tools.push({
        type: 'function',
        function: {
          name,
          description: clip(String(tool.description || tool.title || tool.name), 300),
          parameters: schema,
        },
      });
      byName[name] = { server, toolName: tool.name };
      if (tools.length >= 24) break;
    }
    if (tools.length >= 24) break;
  }
  return { tools, byName };
}

function formatToolResult(result, maxChars = 4000) {
  const parts = [];
  for (const item of Array.isArray(result?.content) ? result.content : []) {
    if (item?.type === 'text' && item.text) parts.push(String(item.text));
    else if (item?.type === 'resource' && item.resource) {
      parts.push(String(item.resource.text || item.resource.uri || '[resource]'));
    } else if (item?.type === 'resource_link') {
      parts.push(`[${item.name || 'resource'}] ${item.uri || ''}`);
    } else if (item?.type === 'image') {
      parts.push(`[image ${item.mimeType || ''}]`);
    } else if (item?.type === 'audio') {
      parts.push(`[audio ${item.mimeType || ''}]`);
    }
  }
  if (result?.structuredContent) {
    try {
      parts.push(JSON.stringify(result.structuredContent));
    } catch {
      // Ignore.
    }
  }
  const text = clip(parts.join('\n'), maxChars);
  if (result?.isError) return `Ошибка инструмента: ${text || 'нет описания'}`;
  return text || 'Инструмент вернул пустой результат.';
}

export async function callMcpTool(binding, args, { maxChars = 4000 } = {}) {
  const { server, toolName } = binding || {};
  if (!server || !toolName) throw new McpError('Инструмент MCP не найден.');
  await ensureInitialized(server);
  const result = await mcpRequest(server, 'tools/call', {
    name: toolName,
    arguments: args && typeof args === 'object' ? args : {},
  });
  return formatToolResult(result, maxChars);
}
