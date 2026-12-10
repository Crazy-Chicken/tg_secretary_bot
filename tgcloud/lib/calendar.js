import { fetch } from 'sdk';
import { validateMcpUrl } from './mcp.js';
import { clip, fmtDateTime, nowSec } from './util.js';

const MAX_EVENTS = 40;
const MAX_BODY = 800000;

export function validateCalendarUrl(input) {
  return validateMcpUrl(input);
}

function unfold(text) {
  return String(text || '').replace(/\r?\n[ \t]/g, '');
}

function parseProperty(line) {
  const index = line.indexOf(':');
  if (index < 0) return null;
  const left = line.slice(0, index);
  const value = line.slice(index + 1);
  const [name, ...paramParts] = left.split(';');
  const params = {};
  for (const part of paramParts) {
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
  }
  return { name: name.toUpperCase(), params, value };
}

function zonedToEpoch(y, mo, d, h, mi, timezone) {
  const desired = Date.UTC(y, mo - 1, d, h, mi, 0);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(desired));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value || 0);
    const actual = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      0,
    );
    return Math.floor((desired + (desired - actual)) / 1000);
  } catch {
    return Math.floor(desired / 1000);
  }
}

function parseIcsDate(value, params = {}) {
  const raw = String(value || '').trim();
  if (!raw) return 0;
  const dateOnly = params.VALUE === 'DATE' || /^\d{8}$/.test(raw);
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : 0;
  }
  const [, y, mo, d, h = '0', mi = '0', s = '0', z] = m;
  if (dateOnly) {
    return Math.floor(Date.UTC(Number(y), Number(mo) - 1, Number(d), 0, 0, 0) / 1000);
  }
  if (params.TZID && !z) {
    return zonedToEpoch(
      Number(y),
      Number(mo),
      Number(d),
      Number(h),
      Number(mi),
      params.TZID,
    ) + Number(s);
  }
  return Math.floor(
    Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) /
      1000,
  );
}

function parseDuration(value) {
  const m = String(value || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i);
  if (!m) return 0;
  return (
    Number(m[1] || 0) * 86400 +
    Number(m[2] || 0) * 3600 +
    Number(m[3] || 0) * 60
  );
}

export function parseIcsEvents(text) {
  const source = unfold(text);
  const events = [];
  const blocks = source.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g) || [];
  for (const block of blocks) {
    const event = { summary: '', start: 0, end: 0, location: '', description: '', uid: '', rrule: '' };
    let dtStartParams = {};
    let dtEndParams = {};
    let duration = '';
    for (const rawLine of block.split(/\r?\n/)) {
      const prop = parseProperty(rawLine.trim());
      if (!prop) continue;
      if (prop.name === 'SUMMARY') event.summary = prop.value;
      if (prop.name === 'LOCATION') event.location = prop.value;
      if (prop.name === 'DESCRIPTION') event.description = prop.value;
      if (prop.name === 'UID') event.uid = prop.value;
      if (prop.name === 'RRULE') event.rrule = prop.value;
      if (prop.name === 'DTSTART') {
        dtStartParams = prop.params;
        event.start = parseIcsDate(prop.value, prop.params);
      }
      if (prop.name === 'DTEND') {
        dtEndParams = prop.params;
        event.end = parseIcsDate(prop.value, prop.params);
      }
      if (prop.name === 'DURATION') duration = prop.value;
    }
    if (!event.start) continue;
    if (!event.end) {
      event.end = event.start + (parseDuration(duration) || 3600);
    }
    events.push(event);
  }
  return events;
}

function parseRrule(value) {
  const out = {};
  for (const part of String(value || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
  }
  return out;
}

function expandEvent(event, from, to) {
  const results = [];
  const duration = Math.max(0, Number(event.end) - Number(event.start));
  const push = (start) => {
    if (start >= from && start <= to) {
      results.push({ ...event, start, end: start + duration });
    }
  };
  if (!event.rrule) {
    push(event.start);
    return results;
  }
  const rule = parseRrule(event.rrule);
  const freq = String(rule.FREQ || '').toUpperCase();
  const interval = Math.max(1, Number(rule.INTERVAL || 1));
  const count = Number(rule.COUNT || 0);
  const until = rule.UNTIL ? parseIcsDate(rule.UNTIL, {}) : 0;
  let current = event.start;
  let produced = 0;
  for (let i = 0; i < 400 && current <= to; i += 1) {
    if (until && current > until) break;
    if (count && produced >= count) break;
    push(current);
    produced += 1;
    const d = new Date(current * 1000);
    if (freq === 'DAILY') d.setUTCDate(d.getUTCDate() + interval);
    else if (freq === 'WEEKLY') d.setUTCDate(d.getUTCDate() + 7 * interval);
    else if (freq === 'MONTHLY') d.setUTCMonth(d.getUTCMonth() + interval);
    else if (freq === 'YEARLY') d.setUTCFullYear(d.getUTCFullYear() + interval);
    else break;
    current = Math.floor(d.getTime() / 1000);
  }
  return results;
}

export async function fetchCalendar(url) {
  const check = validateCalendarUrl(url);
  if (!check.ok) throw new Error(check.error);
  const res = await fetch(check.url, {
    method: 'GET',
    headers: {
      Accept: 'text/calendar, text/plain, */*',
      'User-Agent': 'tg-personal-secretary/1.0',
    },
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`Календарь вернул HTTP ${res.status}.`);
  }
  if (body.length > MAX_BODY) throw new Error('Календарь слишком большой.');
  return body;
}

export async function upcomingEvents({
  url,
  days = 14,
  query = '',
  timezone = 'Europe/Moscow',
  limit = MAX_EVENTS,
} = {}) {
  const body = await fetchCalendar(url);
  const now = nowSec();
  const from = now - 3600;
  const to = now + Math.max(1, Math.min(365, Number(days) || 14)) * 86400;
  const q = String(query || '').trim().toLowerCase();
  const all = [];
  for (const event of parseIcsEvents(body)) {
    for (const occurrence of expandEvent(event, from, to)) {
      if (
        q &&
        !`${occurrence.summary} ${occurrence.location} ${occurrence.description}`
          .toLowerCase()
          .includes(q)
      ) {
        continue;
      }
      all.push(occurrence);
    }
  }
  all.sort((a, b) => a.start - b.start);
  return {
    events: all.slice(0, Math.max(1, Math.min(100, Number(limit) || MAX_EVENTS))),
    timezone,
    days,
    total: all.length,
  };
}

export function formatCalendarEvents(result) {
  const rows = result?.events || [];
  if (!rows.length) return 'В календаре нет подходящих событий.';
  return rows
    .map((event) => {
      const when = fmtDateTime(event.start, result.timezone);
      const end = event.end && event.end !== event.start ? `–${fmtDateTime(event.end, result.timezone)}` : '';
      const location = event.location ? ` · ${clip(event.location, 120)}` : '';
      const description = event.description ? `\n${clip(event.description.replace(/\\n/g, ' '), 240)}` : '';
      return `${when}${end} · ${clip(event.summary || 'Без названия', 160)}${location}${description}`;
    })
    .join('\n\n');
}
