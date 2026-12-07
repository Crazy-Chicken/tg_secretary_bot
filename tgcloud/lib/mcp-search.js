import { callMcpTool } from './mcp.js';
import { clip, hashStr } from './util.js';

const EXA_URL = 'https://mcp.exa.ai/mcp';
const PARALLEL_URL = 'https://search.parallel.ai/mcp';
const YOU_URL = 'https://api.you.com/mcp/free';

function isTimeSensitive(text) {
  return /(курс|цена|стоимост|погод|температур|сейчас|сегодня|новост|последн|today|latest|news|price|weather|rate)/i.test(
    String(text || ''),
  );
}

function exaServer() {
  return {
    id: 0,
    url: EXA_URL,
    headers: {},
    protocolVersion: '2025-06-18',
  };
}

function parallelServer() {
  return {
    id: 0,
    url: PARALLEL_URL,
    headers: {},
    protocolVersion: '2025-06-18',
  };
}

function youServer() {
  return {
    id: 0,
    url: YOU_URL,
    headers: {},
    protocolVersion: '2025-06-18',
  };
}

async function exaSearch(q) {
  const text = await callMcpTool(
    { server: exaServer(), toolName: 'web_search_exa' },
    {
      query: q,
      objective: `Найти актуальную информацию для ответа на запрос: ${q}`,
      numResults: 6,
    },
    { maxChars: 12000 },
  );
  if (!text || /^Ошибка инструмента/.test(text)) throw new Error(text || 'Exa вернул пустой результат.');
  return {
    ok: true,
    provider: 'exa-mcp',
    answer: clip(text, 6500),
    results: [],
  };
}

async function parallelSearch(q) {
  const text = await callMcpTool(
    { server: parallelServer(), toolName: 'web_search' },
    {
      objective: `Найти актуальную информацию для ответа на запрос: ${q}`,
      search_queries: [q],
      session_id: `tgsec-${hashStr(`mcp-search:${q}`)}`,
    },
    { maxChars: 20000 },
  );
  if (!text || /^Ошибка инструмента/.test(text)) throw new Error(text || 'Parallel вернул пустой результат.');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: true, provider: 'parallel-mcp', answer: clip(text, 6500), results: [] };
  }
  return {
    ok: true,
    provider: 'parallel-mcp',
    answer: '',
    results: (Array.isArray(data?.results) ? data.results : []).map((r) => ({
      title: clip(String(r?.title || ''), 200),
      url: clip(String(r?.url || ''), 500),
      content: clip(
        [
          ...(Array.isArray(r?.excerpts) ? r.excerpts : []),
          r?.excerpt || '',
        ].filter(Boolean).join('\n'),
        1200,
      ),
      published: clip(String(r?.publish_date || r?.published_date || ''), 80),
    })),
  };
}

async function youSearch(q) {
  const text = await callMcpTool(
    { server: youServer(), toolName: 'you-search' },
    {
      query: q,
      count: 6,
      ...(isTimeSensitive(q) ? { freshness: 'week' } : {}),
      extraction: 'highlights',
      knowledge: { mode: 'standard' },
    },
    { maxChars: 12000 },
  );
  if (!text || /^Ошибка инструмента/.test(text)) throw new Error(text || 'You.com вернул пустой результат.');
  return {
    ok: true,
    provider: 'you-mcp',
    answer: clip(text, 6500),
    results: [],
  };
}

/**
 * Built-in, keyless MCP search servers. They are tried before the configured
 * Tavily/Brave/Serper fallback. Exa and Parallel are hosted remote MCP servers.
 */
export async function mcpWebSearch(query) {
  const q = clip(String(query || '').replace(/\s+/g, ' ').trim(), 400);
  if (!q) return null;

  const attempts = [exaSearch, parallelSearch, youSearch];
  for (const attempt of attempts) {
    try {
      const result = await attempt(q);
      if (result?.ok && (result.answer || result.results.length)) return result;
    } catch (e) {
      console.warn('built-in MCP search failed', e?.message || e);
    }
  }
  return null;
}
