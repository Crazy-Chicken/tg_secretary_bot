import { fetch } from 'sdk';
import { clip } from './util.js';

const TAVILY_URL = 'https://api.tavily.com/search';
const BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search';
const SERPER_URL = 'https://google.serper.dev/search';

export function webSearchReady(settings) {
  return Boolean(settings?.webSearchEnabled && settings?.webSearchApiKey);
}

function isCyrillic(text) {
  return /[А-Яа-яЁё]/.test(String(text || ''));
}

function isLiveQuery(text) {
  return /(курс|цена|стоимост|погод|температур|сейчас|сегодня|today|price|weather|rate|now|current)/i.test(
    String(text || ''),
  );
}

function isNewsQuery(text) {
  return /(новост|событ|произош|релиз|выпуст|заявлен|news|latest|release|announce)/i.test(
    String(text || ''),
  );
}

function normalizeQuery(query) {
  return clip(String(query || '').replace(/\s+/g, ' ').trim(), 400);
}

async function parseJson(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { text, data };
}

function errorFrom(res, text, data) {
  const detail =
    typeof data?.detail === 'string'
      ? data.detail
      : data?.detail
        ? JSON.stringify(data.detail)
        : data?.error || data?.message || text.slice(0, 300) || `HTTP ${res.status}`;
  const error = new Error(String(detail));
  error.status = res.status;
  return error;
}

async function tavilySearch(settings, q, { fallback = false } = {}) {
  const news = !fallback && isNewsQuery(q);
  const live = !fallback && isLiveQuery(q);
  const body = {
    api_key: settings.webSearchApiKey,
    query: q,
    search_depth: 'advanced',
    chunks_per_source: 3,
    max_results: 8,
    include_answer: 'advanced',
    include_raw_content: false,
    include_published_date: true,
    auto_parameters: !fallback,
  };
  if (news) {
    body.topic = 'news';
    body.time_range = 'week';
  } else {
    body.topic = 'general';
    if (isCyrillic(q)) {
      body.country = 'russia';
      body.language = 'ru';
    }
    if (live) body.max_age_hours = 24;
  }

  let res = await fetch(TAVILY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let parsed = await parseJson(res);

  // Live fetch is best-effort on free plans; retry from cache instead of
  // failing the whole search.
  if (!res.ok && res.status === 434 && body.max_age_hours) {
    delete body.max_age_hours;
    res = await fetch(TAVILY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    parsed = await parseJson(res);
  }
  if (!res.ok) throw errorFrom(res, parsed.text, parsed.data);

  const data = parsed.data || {};
  return {
    ok: true,
    answer: clip(String(data.answer || ''), 1800),
    results: (Array.isArray(data.results) ? data.results : []).map((r) => ({
      title: clip(String(r?.title || ''), 200),
      url: clip(String(r?.url || ''), 500),
      content: clip(String(r?.content || ''), 1200),
      published: clip(String(r?.published_date || ''), 80),
    })),
  };
}

async function braveSearch(settings, q) {
  const url = new URL(BRAVE_URL);
  url.searchParams.set('q', q);
  url.searchParams.set('count', '8');
  if (isCyrillic(q)) {
    url.searchParams.set('country', 'RU');
    url.searchParams.set('search_lang', 'ru');
  }
  if (isLiveQuery(q) || isNewsQuery(q)) url.searchParams.set('freshness', 'pw');

  const res = await fetch(url.toString(), {
    headers: {
      Accept: 'application/json',
      'X-Subscription-Token': settings.webSearchApiKey,
    },
  });
  const parsed = await parseJson(res);
  if (!res.ok) throw errorFrom(res, parsed.text, parsed.data);

  const data = parsed.data || {};
  const infobox = data.infobox || {};
  return {
    ok: true,
    answer: clip(String(infobox.description || ''), 1500),
    results: (Array.isArray(data.web?.results) ? data.web.results : []).map((r) => ({
      title: clip(String(r?.title || ''), 200),
      url: clip(String(r?.url || ''), 500),
      content: clip(String(r?.description || ''), 1200),
      published: clip(String(r?.age || ''), 80),
    })),
  };
}

async function serperSearch(settings, q) {
  const body = {
    q,
    num: 8,
  };
  if (isCyrillic(q)) {
    body.gl = 'ru';
    body.hl = 'ru';
  }
  if (isNewsQuery(q)) body.tbs = 'qdr:w';
  else if (isLiveQuery(q)) body.tbs = 'qdr:d';

  const res = await fetch(SERPER_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': settings.webSearchApiKey,
    },
    body: JSON.stringify(body),
  });
  const parsed = await parseJson(res);
  if (!res.ok) throw errorFrom(res, parsed.text, parsed.data);

  const data = parsed.data || {};
  const answerBox = data.answerBox || {};
  return {
    ok: true,
    answer: clip(String(answerBox.answer || answerBox.snippet || data.knowledgeGraph?.description || ''), 1500),
    results: (Array.isArray(data.organic) ? data.organic : []).map((r) => ({
      title: clip(String(r?.title || ''), 200),
      url: clip(String(r?.link || ''), 500),
      content: clip(String(r?.snippet || ''), 1200),
      published: clip(String(r?.date || ''), 80),
    })),
  };
}

export async function searchWeb(settings, query, { maxResults = 8 } = {}) {
  if (!webSearchReady(settings)) return { ok: false, reason: 'disabled' };
  const q = normalizeQuery(query);
  if (!q) return { ok: false, reason: 'empty' };

  const provider = String(settings.webSearchProvider || 'tavily').toLowerCase();
  let result;
  if (provider === 'brave') result = await braveSearch(settings, q);
  else if (provider === 'serper') result = await serperSearch(settings, q);
  else {
    result = await tavilySearch(settings, q);
    if (!result.results.length && !result.answer) {
      result = await tavilySearch(settings, q, { fallback: true });
    }
  }

  if (maxResults && result.results.length > maxResults) {
    result.results = result.results.slice(0, Math.max(1, Number(maxResults) || 8));
  }
  return result;
}

export function formatWebContext(search) {
  if (!search?.ok) return '';
  const lines = [];
  if (search.answer) lines.push(`Краткий ответ поиска: ${search.answer}`);
  for (const r of search.results) {
    const date = r.published ? `[${r.published}] ` : '';
    lines.push(`- ${date}${r.title || 'Источник'}${r.url ? ` (${r.url})` : ''}: ${r.content}`);
  }
  return clip(lines.join('\n'), 6500);
}
