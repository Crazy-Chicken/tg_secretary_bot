import { fetch } from 'sdk';
import { clip } from './util.js';

const TAVILY_URL = 'https://api.tavily.com/search';

export function webSearchReady(settings) {
  return Boolean(settings?.webSearchEnabled && settings?.webSearchApiKey);
}

export async function searchWeb(settings, query, { maxResults = 5 } = {}) {
  if (!webSearchReady(settings)) return { ok: false, reason: 'disabled' };
  const q = clip(String(query || '').replace(/\s+/g, ' ').trim(), 400);
  if (!q) return { ok: false, reason: 'empty' };

  const res = await fetch(TAVILY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: settings.webSearchApiKey,
      query: q,
      search_depth: 'basic',
      include_answer: true,
      include_raw_content: false,
      max_results: Math.max(1, Math.min(10, Number(maxResults) || 5)),
    }),
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail =
      typeof data?.detail === 'string'
        ? data.detail
        : data?.detail
          ? JSON.stringify(data.detail)
          : data?.error || text.slice(0, 300) || `HTTP ${res.status}`;
    const error = new Error(String(detail));
    error.status = res.status;
    throw error;
  }

  const results = (Array.isArray(data?.results) ? data.results : [])
    .map((r) => ({
      title: clip(String(r?.title || ''), 200),
      url: clip(String(r?.url || ''), 500),
      content: clip(String(r?.content || ''), 900),
    }))
    .filter((r) => r.url || r.content);

  return {
    ok: true,
    answer: clip(String(data?.answer || ''), 1500),
    results,
  };
}

export function formatWebContext(search) {
  if (!search?.ok) return '';
  const lines = [];
  if (search.answer) lines.push(`Краткий ответ поиска: ${search.answer}`);
  for (const r of search.results) {
    lines.push(`- ${r.title || 'Источник'}${r.url ? ` (${r.url})` : ''}: ${r.content}`);
  }
  return clip(lines.join('\n'), 5000);
}
