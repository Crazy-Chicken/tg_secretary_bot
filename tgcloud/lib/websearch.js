import { fetch } from 'sdk';
import { mcpWebSearch } from './mcp-search.js';
import { clip } from './util.js';

const TAVILY_URL = 'https://api.tavily.com/search';
const BRAVE_URL = 'https://api.search.brave.com/res/v1/web/search';
const SERPER_URL = 'https://google.serper.dev/search';

export function webSearchReady(settings) {
  return Boolean(settings?.webSearchEnabled);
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

function isWeatherQuery(text) {
  return /(погод|температур|дожд|снег|ветер|weather|forecast)/i.test(String(text || ''));
}

function isCurrencyQuery(text) {
  return /(курс\s+(доллар|евро|юан|валют|usd|eur|cny)|доллар|евро|юань|валют|usd|eur|cny|exchange rate)/i.test(
    String(text || ''),
  );
}

function weatherLocation(query) {
  const text = String(query || '').replace(/\s+/g, ' ').trim();
  const patterns = [
    /(?:погода|погоду|weather)[^,.?!]*?\s+(?:в|во|in)\s+([^,.?!]+)/i,
    /(?:погода|погоду|weather)\s+(?:в|во|in)\s+([^,.?!]+)/i,
    /(?:в|во|in)\s+([^,.?!]+?)\s+(?:какая|какой|что)\s+(?:погода|погоду|weather)/i,
    /(?:погода|погоду|weather)\s+([^,.?!]+)/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (!match) continue;
    const location = match[1]
      .replace(/(^|\s)на\s+(завтра|сегодня|неделю)(?=\s|$)/gi, ' ')
      .replace(/(сейчас|сегодня|завтра|щас|now|today|мне|лень|смотреть|скажи|пожалуйста|пж|плиз)/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[-\s]+|[-\s]+$/g, '')
      .trim();
    if (location) return clip(location, 100);
  }
  return '';
}

function weatherLabel(code) {
  const c = Number(code);
  if (c === 0) return 'ясно';
  if ([1, 2].includes(c)) return 'малооблачно';
  if (c === 3) return 'облачно';
  if ([45, 48].includes(c)) return 'туман';
  if ([51, 53, 55, 56, 57].includes(c)) return 'морось';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(c)) return 'дождь';
  if ([71, 73, 75, 77, 85, 86].includes(c)) return 'снег';
  if ([95, 96, 99].includes(c)) return 'гроза';
  return 'осадки';
}

function roundTemp(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${Math.round(n)}°C`;
}

async function weatherSearch(query) {
  const location = weatherLocation(query);
  if (!location) return null;
  const tomorrow = /завтра|tomorrow/i.test(String(query || ''));
  try {
    const geoUrl =
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}` +
      `&count=1&language=${isCyrillic(location) ? 'ru' : 'en'}&format=json`;
    const geoRes = await fetch(geoUrl);
    const geo = await parseJson(geoRes);
    if (!geoRes.ok) return null;
    const place = geo.data?.results?.[0];
    if (!place) return null;

    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(place.latitude)}` +
      `&longitude=${encodeURIComponent(place.longitude)}` +
      `&current=${encodeURIComponent('temperature_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m')}` +
      `&daily=${encodeURIComponent('temperature_2m_max,temperature_2m_min,precipitation_probability_max')}` +
      `&timezone=auto&forecast_days=${tomorrow ? 2 : 1}`;
    const res = await fetch(forecastUrl);
    const parsed = await parseJson(res);
    if (!res.ok) return null;
    const data = parsed.data || {};
    const current = data.current || {};
    const daily = data.daily || {};
    const placeName = [place.name, place.admin1].filter(Boolean).join(', ');
    const dayIndex = tomorrow ? 1 : 0;
    const answer = tomorrow
      ? `Завтра в ${placeName}: от ${roundTemp(daily.temperature_2m_min?.[dayIndex])} до ${roundTemp(daily.temperature_2m_max?.[dayIndex])}, вероятность осадков ${Math.round(Number(daily.precipitation_probability_max?.[dayIndex]) || 0)}%.`
      : [
          `Сейчас в ${placeName}: ${roundTemp(current.temperature_2m)}, ощущается ${roundTemp(current.apparent_temperature)}, ${weatherLabel(current.weather_code)}, ветер ${Math.round(Number(current.wind_speed_10m) || 0)} км/ч.`,
          `Сегодня: от ${roundTemp(daily.temperature_2m_min?.[0])} до ${roundTemp(daily.temperature_2m_max?.[0])}, вероятность осадков ${Math.round(Number(daily.precipitation_probability_max?.[0]) || 0)}%.`,
        ].join(' ');
    return {
      ok: true,
      answer,
      results: [
        {
          title: `Погода: ${placeName}`,
          url: 'https://open-meteo.com/',
          content: answer,
          published: current.time ? String(current.time).replace('T', ' ') : '',
        },
      ],
    };
  } catch {
    return null;
  }
}

async function currencySearch(query) {
  try {
    const res = await fetch('https://www.cbr-xml-daily.ru/daily_json.js');
    const parsed = await parseJson(res);
    if (!res.ok || !parsed.data?.Valute) return null;
    const valute = parsed.data.Valute;
    const text = String(query || '').toLowerCase();
    const codes = [];
    if (/доллар|usd/.test(text)) codes.push('USD');
    if (/евро|eur/.test(text)) codes.push('EUR');
    if (/юан|cny/.test(text)) codes.push('CNY');
    if (!codes.length) codes.push('USD', 'EUR', 'CNY');

    const lines = codes
      .filter((code) => valute[code])
      .map((code) => {
        const v = valute[code];
        const prev = Number(v.Previous);
        const value = Number(v.Value);
        const delta = Number.isFinite(prev) && Number.isFinite(value) ? value - prev : 0;
        const arrow = delta > 0 ? '↑' : delta < 0 ? '↓' : '→';
        return `${v.Name}: ${value.toFixed(4)} ₽ (${arrow} ${Math.abs(delta).toFixed(4)})`;
      });
    if (!lines.length) return null;
    const date = parsed.data.Date
      ? new Date(parsed.data.Date).toLocaleDateString('ru-RU')
      : '';
    return {
      ok: true,
      answer: `Курс ЦБ РФ${date ? ` на ${date}` : ''}: ${lines.join('; ')}.`,
      results: [
        {
          title: 'Курсы валют ЦБ РФ',
          url: 'https://www.cbr-xml-daily.ru/',
          content: lines.join('; '),
          published: date,
        },
      ],
    };
  } catch {
    return null;
  }
}

async function specialSearch(query) {
  if (isWeatherQuery(query)) {
    const weather = await weatherSearch(query);
    if (weather) return weather;
  }
  if (isCurrencyQuery(query)) {
    const currency = await currencySearch(query);
    if (currency) return currency;
  }
  return null;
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
  const params = [`q=${encodeURIComponent(q)}`, 'count=8'];
  if (isCyrillic(q)) params.push('country=RU', 'search_lang=ru');
  if (isLiveQuery(q) || isNewsQuery(q)) params.push('freshness=pw');

  const res = await fetch(`${BRAVE_URL}?${params.join('&')}`, {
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

  // Weather and CBR currency rates can use dedicated free APIs instead of the
  // selected search provider. The admin controls this globally.
  const useSpecial =
    settings.webSearchSpecialSources === undefined
      ? true
      : Boolean(settings.webSearchSpecialSources);
  if (useSpecial) {
    const special = await specialSearch(q);
    if (special) return special;
  }

  // Built-in keyless MCP search (Exa / Parallel / You.com), then the
  // configured Tavily/Brave/Serper provider as a fallback. The admin can turn
  // the built-in MCP search off independently of the weather/currency toggle.
  const useMcpSearch = settings.webSearchMcpEnabled !== false;
  if (useMcpSearch) {
    const mcpResult = await mcpWebSearch(q);
    if (mcpResult) return mcpResult;
  }
  if (settings.webSearchProviderEnabled === false) {
    return { ok: false, reason: 'provider_off' };
  }
  if (!settings.webSearchApiKey) return { ok: false, reason: 'no_key' };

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
  if (search.answer) {
    const label = String(search.provider || '').includes('mcp')
      ? 'Результаты веб-поиска'
      : 'Краткий ответ поиска';
    lines.push(`${label}: ${search.answer}`);
  }
  for (const r of search.results) {
    const date = r.published ? `[${r.published}] ` : '';
    lines.push(`- ${date}${r.title || 'Источник'}${r.url ? ` (${r.url})` : ''}: ${r.content}`);
  }
  return clip(lines.join('\n'), 6500);
}
