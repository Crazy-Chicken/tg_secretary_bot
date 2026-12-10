import { APP, PERIODS } from './config.js';

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function clip(value, max) {
  const s = String(value ?? '');
  if (!max || s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function splitText(value, max = 3900) {
  let rest = String(value ?? '').trim();
  const chunks = [];
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < Math.floor(max * 0.5)) cut = rest.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.length ? chunks : [''];
}

export function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) s = fenced[1].trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  try {
    return JSON.parse(s);
  } catch {
    try {
      // Small models sometimes leave trailing commas.
      return JSON.parse(s.replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

export function hashStr(value) {
  let h = 2166136261;
  const s = String(value ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function maskKey(key) {
  const s = String(key || '');
  if (!s) return 'не задан';
  if (s.length <= 10) return '••••••';
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

export function fmtDateTime(ts, timezone) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timezone || 'Europe/Moscow',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(Number(ts) * 1000));
  } catch {
    return new Date(Number(ts) * 1000).toLocaleString('ru-RU');
  }
}

export function fmtDate(ts, timezone) {
  if (!ts) return '—';
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      timeZone: timezone || 'Europe/Moscow',
      day: '2-digit',
      month: 'short',
    }).format(new Date(Number(ts) * 1000));
  } catch {
    return new Date(Number(ts) * 1000).toLocaleDateString('ru-RU');
  }
}

export function fmtRelative(ts) {
  if (!ts) return '—';
  const diff = Math.max(0, nowSec() - Number(ts));
  if (diff < 60) return 'только что';
  if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} ч назад`;
  if (diff < 30 * 86400) return `${Math.floor(diff / 86400)} дн назад`;
  return fmtDate(ts);
}

export function fmtDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return `${s} сек`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} мин ${s % 60} сек`;
  const h = Math.floor(m / 60);
  return `${h} ч ${m % 60} мин`;
}

export function num(value) {
  const n = Number(value) || 0;
  try {
    return n.toLocaleString('ru-RU');
  } catch {
    return String(n);
  }
}

export function pct(part, total) {
  const p = Number(part) || 0;
  const t = Number(total) || 0;
  if (!t) return '0%';
  return `${Math.round((p / t) * 100)}%`;
}

const BARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function bar(value, max, width = 10) {
  const v = Number(value) || 0;
  const m = Math.max(1, Number(max) || 1);
  const filled = Math.max(v > 0 ? 1 : 0, Math.round((v / m) * width));
  return BARS[Math.min(BARS.length - 1, Math.max(0, Math.round((filled / Math.max(1, width)) * (BARS.length - 1))))].repeat(
    Math.max(1, Math.min(width, filled)),
  );
}

export function formatPrice(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  return n < 0.1 ? n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

export function periodRange(period) {
  const key = PERIODS[period] ? period : '24h';
  const def = PERIODS[key];
  const to = nowSec();
  const from = def.seconds ? to - def.seconds : 0;
  return { key, from, to, label: def.label };
}

export function isValidTimezone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function parseWorkTime(value) {
  const m = String(value || '').match(/^(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h1 = Number(m[1]);
  const m1 = Number(m[2]);
  const h2 = Number(m[3]);
  const m2 = Number(m[4]);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null;
  return {
    start: `${String(h1).padStart(2, '0')}:${String(m1).padStart(2, '0')}`,
    end: `${String(h2).padStart(2, '0')}:${String(m2).padStart(2, '0')}`,
  };
}

export function isWithinWorkHours(settings, date = new Date()) {
  if (!settings.workHoursEnabled) return true;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: settings.timezone || 'Europe/Moscow',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '';
    const dayMap = { Sun: 7, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const weekday = dayMap[get('weekday')] || 0;
    let hour = Number(get('hour'));
    if (hour === 24) hour = 0;
    const minute = Number(get('minute'));
    const days = String(settings.workDays || '1,2,3,4,5')
      .split(',')
      .map((x) => Number(x.trim()))
      .filter(Boolean);
    if (!days.includes(weekday)) return false;
    const nowMinutes = hour * 60 + minute;
    const [sh, sm] = String(settings.workStart || '09:00').split(':').map(Number);
    const [eh, em] = String(settings.workEnd || '18:00').split(':').map(Number);
    const start = sh * 60 + sm;
    const end = eh * 60 + em;
    if (start === end) return true;
    if (start < end) return nowMinutes >= start && nowMinutes < end;
    return nowMinutes >= start || nowMinutes < end;
  } catch {
    return true;
  }
}

export function rawText(message) {
  return String(message?.text || message?.caption || '').trim();
}

export function mediaType(message) {
  if (!message) return '';
  if (message.photo) return 'photo';
  if (message.voice) return 'voice';
  if (message.video_note) return 'video_note';
  if (message.video) return 'video';
  if (message.document) return 'document';
  if (message.sticker) return 'sticker';
  if (message.audio) return 'audio';
  if (message.animation) return 'animation';
  if (message.location) return 'location';
  if (message.contact) return 'contact';
  if (message.poll) return 'poll';
  if (message.story) return 'story';
  return '';
}

export const MEDIA_LABELS = {
  photo: '[фото]',
  voice: '[голосовое сообщение]',
  video_note: '[видеосообщение]',
  video: '[видео]',
  document: '[документ]',
  sticker: '[стикер]',
  audio: '[аудио]',
  animation: '[гифка]',
  location: '[геолокация]',
  contact: '[контакт]',
  poll: '[опрос]',
  story: '[история]',
};

export function mediaFileId(message) {
  if (!message) return '';
  if (message.voice?.file_id) return message.voice.file_id;
  if (message.audio?.file_id) return message.audio.file_id;
  if (message.video_note?.file_id) return message.video_note.file_id;
  if (message.video?.file_id) return message.video.file_id;
  if (message.document?.file_id) return message.document.file_id;
  if (message.animation?.file_id) return message.animation.file_id;
  if (message.sticker?.file_id) return message.sticker.file_id;
  if (Array.isArray(message.photo) && message.photo.length) {
    return message.photo[message.photo.length - 1]?.file_id || '';
  }
  return '';
}

export function displayText(message) {
  if (message?.document?.file_name) {
    return `[документ: ${message.document.file_name}]`;
  }
  return rawText(message) || MEDIA_LABELS[mediaType(message)] || '[сообщение]';
}

export function shortName(value, max = 28) {
  return clip(String(value || 'Без имени').replace(/\s+/g, ' ').trim(), max);
}

export function errorText(error) {
  if (!error) return 'Неизвестная ошибка';
  const msg = String(error.description || error.message || error);
  return clip(msg, 500);
}

export function defaultReplyLength() {
  return APP.maxReplyChars;
}

export function maskMiddle(value, max = 80) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return clip(s, max);
}
