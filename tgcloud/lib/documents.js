import {
  inflateSync,
  strFromU8,
  strToU8,
  unzipSync,
  unzlibSync,
  zipSync,
} from './fflate.js';
import { clip } from './util.js';

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
export const MAX_DOCUMENT_CHARS = 120000;

const EXECUTABLE = /\.(exe|apk|so|dll|bin|bat|cmd|com|msi|jar|sh|ps1|app|deb|rpm)$/i;

function toU8(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return new Uint8Array(value);
  return new Uint8Array(0);
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–');
}

function decodeText(bytes) {
  const data = toU8(bytes);
  if (!data.length) return '';
  if (data[0] === 0xff && data[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(data.subarray(2));
  }
  if (data[0] === 0xfe && data[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(data.subarray(2));
  }
  let text = '';
  try {
    text = new TextDecoder('utf-8').decode(data);
  } catch {
    text = strFromU8(data);
  }
  if (text.includes('\uFFFD')) {
    try {
      const cp = new TextDecoder('windows-1251').decode(data);
      if (!cp.includes('\uFFFD')) return cp;
    } catch {
      // Keep UTF-8.
    }
  }
  return text.replace(/^\uFEFF/, '');
}

function kindOf(name = '', mime = '') {
  const lowerName = String(name || '').toLowerCase();
  const lowerMime = String(mime || '').toLowerCase();
  if (lowerMime.includes('wordprocessingml') || /\.(docx|docm)$/.test(lowerName)) return 'docx';
  if (lowerMime.includes('spreadsheetml') || /\.(xlsx|xlsm)$/.test(lowerName)) return 'xlsx';
  if (lowerMime.includes('presentationml') || /\.(pptx|pptm)$/.test(lowerName)) return 'pptx';
  if (lowerMime.includes('pdf') || lowerName.endsWith('.pdf')) return 'pdf';
  if (/\.(odt|ods|odp)$/.test(lowerName) || lowerMime.includes('opendocument')) {
    if (lowerName.endsWith('.ods')) return 'ods';
    if (lowerName.endsWith('.odp')) return 'odp';
    return 'odt';
  }
  if (lowerMime.includes('rtf') || lowerName.endsWith('.rtf')) return 'rtf';
  if (lowerMime.includes('html') || /\.(html|htm)$/.test(lowerName)) return 'html';
  if (lowerMime === 'application/msword' || lowerName.endsWith('.doc')) return 'legacy_doc';
  if (
    lowerMime.startsWith('text/') ||
    lowerMime.includes('json') ||
    lowerMime.includes('xml') ||
    lowerMime.includes('yaml') ||
    /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|ini|log|conf|cfg|sql)$/.test(lowerName)
  ) {
    return 'text';
  }
  return 'unknown';
}

export function documentKind(name, mime) {
  return kindOf(name, mime);
}

export function mimeForName(name) {
  const lower = String(name || '').toLowerCase();
  if (/\.(docx|docm)$/.test(lower)) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (/\.(xlsx|xlsm)$/.test(lower)) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (/\.(pptx|pptm)$/.test(lower)) {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.rtf')) return 'application/rtf';
  if (/\.(html|htm)$/.test(lower)) return 'text/html';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.xml')) return 'application/xml';
  if (/\.(md|markdown)$/.test(lower)) return 'text/markdown';
  return 'text/plain';
}

function unzip(bytes) {
  try {
    return unzipSync(toU8(bytes));
  } catch (e) {
    throw new Error(`Не удалось распаковать документ: ${e?.message || e}`);
  }
}

function xmlText(xml, { paragraphTags = [], rowTags = [], cellTags = [], tabTags = [], breakTags = [] } = {}) {
  let value = String(xml || '');
  for (const tag of tabTags) {
    value = value.replace(new RegExp(`<${tag}(?:\\s[^>]*)?/>`, 'gi'), '\t');
  }
  for (const tag of breakTags) {
    value = value.replace(new RegExp(`<${tag}(?:\\s[^>]*)?/>`, 'gi'), '\n');
  }
  for (const tag of cellTags) {
    value = value.replace(new RegExp(`</${tag}>`, 'gi'), '\t');
  }
  for (const tag of rowTags) {
    value = value.replace(new RegExp(`</${tag}>`, 'gi'), '\n');
  }
  for (const tag of paragraphTags) {
    value = value.replace(new RegExp(`</${tag}>`, 'gi'), '\n');
  }
  value = value
    .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(value).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
}

function readDocx(zip) {
  const xml = zip['word/document.xml'];
  if (!xml) throw new Error('В DOCX не найден word/document.xml.');
  return xmlText(strFromU8(xml), {
    paragraphTags: ['w:p'],
    rowTags: ['w:tr'],
    cellTags: ['w:tc'],
    tabTags: ['w:tab'],
    breakTags: ['w:br', 'w:cr'],
  });
}

function readPptx(zip) {
  const slides = Object.keys(zip)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
  return slides
    .map((name, index) => {
      const text = xmlText(strFromU8(zip[name]), {
        paragraphTags: ['a:p'],
        breakTags: ['a:br'],
        tabTags: ['a:tab'],
      });
      return `[Слайд ${index + 1}]\n${text}`;
    })
    .join('\n\n');
}

function readOdf(zip, kind) {
  const xml = zip['content.xml'];
  if (!xml) throw new Error('В ODF не найден content.xml.');
  const text = xmlText(strFromU8(xml), {
    paragraphTags: ['text:p', 'text:h'],
    rowTags: ['table:table-row'],
    cellTags: ['table:table-cell'],
    tabTags: ['text:tab'],
    breakTags: ['text:line-break'],
  });
  return text.trim() || `[${kind.toUpperCase()}: текст не найден]`;
}

function sharedStrings(xml) {
  if (!xml) return [];
  const source = strFromU8(xml);
  return [...source.matchAll(/<si\b[\s\S]*?<\/si>/gi)].map((match) => {
    const item = match[0];
    return [...item.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
      .map((m) => decodeEntities(m[1]))
      .join('');
  });
}

function columnIndex(ref) {
  let value = 0;
  for (const char of String(ref || '')) {
    if (char < 'A' || char > 'Z') break;
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return Math.max(0, value - 1);
}

function readXlsx(zip) {
  const shared = sharedStrings(zip['xl/sharedStrings.xml']);
  const workbook = zip['xl/workbook.xml'] ? strFromU8(zip['xl/workbook.xml']) : '';
  const names = [...workbook.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/gi)].map((m) =>
    decodeEntities(m[1]),
  );
  const sheets = Object.keys(zip)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0));
  const out = [];
  sheets.forEach((sheet, index) => {
    const xml = strFromU8(zip[sheet]);
    const lines = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
      const cells = [];
      let column = 0;
      for (const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
        const attrs = cell[1];
        const inner = cell[2];
        const ref = attrs.match(/\br="([A-Z]+)\d+"/i)?.[1] || '';
        const target = ref ? columnIndex(ref) : column;
        while (column < target) {
          cells.push('');
          column += 1;
        }
        const type = attrs.match(/\bt="([^"]+)"/i)?.[1] || '';
        let value = '';
        if (type === 's') {
          const raw = inner.match(/<v>([\s\S]*?)<\/v>/i)?.[1] || '';
          value = shared[Number(raw)] || '';
        } else if (type === 'inlineStr') {
          value = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
            .map((m) => decodeEntities(m[1]))
            .join('');
        } else if (type === 'b') {
          value = inner.match(/<v>([\s\S]*?)<\/v>/i)?.[1] === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = decodeEntities(
            inner.match(/<v>([\s\S]*?)<\/v>/i)?.[1] ||
              [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)]
                .map((m) => decodeEntities(m[1]))
                .join(''),
          );
        }
        cells.push(value);
        column = target + 1;
      }
      while (cells.length && cells[cells.length - 1] === '') cells.pop();
      if (cells.length) lines.push(cells.join('\t'));
    }
    const title = names[index] || `Лист ${index + 1}`;
    out.push(`[Лист: ${title}]\n${lines.join('\n')}`);
  });
  return out.join('\n\n');
}

function pdfUnescape(value) {
  return String(value || '').replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, code) => {
    if (code === 'n') return '\n';
    if (code === 'r') return '\r';
    if (code === 't') return '\t';
    if (code === 'b') return '\b';
    if (code === 'f') return '\f';
    if (/^[0-7]+$/.test(code)) return String.fromCharCode(parseInt(code, 8));
    return code;
  });
}

function pdfStrings(content) {
  const out = [];
  const source = String(content || '');
  for (const match of source.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/gi)) {
    out.push(pdfUnescape(match[0].replace(/\)\s*Tj$/i, '').slice(1)));
  }
  for (const match of source.matchAll(/\[(.*?)\]\s*TJ/gi)) {
    const parts = [...match[1].matchAll(/\((?:\\.|[^\\()])*\)/g)].map((m) =>
      pdfUnescape(m[0].slice(1, -1)),
    );
    if (parts.length) out.push(parts.join(''));
  }
  for (const match of source.matchAll(/<([0-9a-f\s]+)>\s*Tj/gi)) {
    const hex = match[1].replace(/\s+/g, '');
    let text = '';
    for (let i = 0; i + 1 < hex.length; i += 2) {
      text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    }
    out.push(text);
  }
  return out;
}

function readPdf(bytes) {
  const data = toU8(bytes);
  const latin = strFromU8(data, true);
  const chunks = [];
  const streamRe = /stream\r?\n?([\s\S]*?)endstream/g;
  let match;
  while ((match = streamRe.exec(latin))) {
    const before = latin.slice(Math.max(0, match.index - 300), match.index);
    const raw = toU8(
      Uint8Array.from([...match[1]].map((char) => char.charCodeAt(0) & 0xff)),
    );
    let decoded = null;
    if (/\/FlateDecode/i.test(before)) {
      try {
        decoded = unzlibSync(raw);
      } catch {
        try {
          decoded = inflateSync(raw);
        } catch {
          decoded = null;
        }
      }
    } else {
      decoded = raw;
    }
    if (!decoded) continue;
    const content = strFromU8(decoded, true);
    if (!/\bTj\b|\bTJ\b/.test(content)) continue;
    const text = pdfStrings(content)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) chunks.push(text);
    if (chunks.join('\n').length > MAX_DOCUMENT_CHARS) break;
  }
  return chunks.join('\n\n').trim();
}

function readRtf(bytes) {
  const raw = decodeText(bytes);
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === '{' || c === '}') continue;
    if (c !== '\\') {
      out += c;
      continue;
    }
    i += 1;
    if (i >= raw.length) break;
    if (!/[A-Za-z]/.test(raw[i])) {
      if (raw[i] === "'" && i + 2 < raw.length) {
        const code = parseInt(raw.slice(i + 1, i + 3), 16);
        if (Number.isFinite(code)) out += String.fromCharCode(code);
        i += 2;
      } else {
        out += raw[i];
      }
      continue;
    }
    let word = '';
    while (i < raw.length && /[A-Za-z]/.test(raw[i])) {
      word += raw[i];
      i += 1;
    }
    let num = '';
    while (i < raw.length && /[0-9-]/.test(raw[i])) {
      num += raw[i];
      i += 1;
    }
    if (raw[i] === ' ') i += 1;
    if (word === 'par' || word === 'line') {
      out += '\n';
    } else if (word === 'tab') {
      out += '\t';
    } else if (word === 'u' && num) {
      let code = Number(num);
      if (!Number.isFinite(code)) code = 0;
      if (code < 0) code += 65536;
      out += String.fromCharCode(code);
      if (raw[i] === '?') i += 1;
    } else if (raw[i] === "'" && i + 2 < raw.length) {
      const code = parseInt(raw.slice(i + 1, i + 3), 16);
      if (Number.isFinite(code)) out += String.fromCharCode(code);
      i += 2;
    }
    i -= 1;
  }
  return out;
}

function readHtml(bytes) {
  const source = decodeText(bytes)
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(source)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function isReadableDocument(name, mime) {
  const kind = kindOf(name, mime);
  return kind !== 'unknown' && kind !== 'legacy_doc' && !EXECUTABLE.test(String(name || ''));
}

export function readDocument({ bytes, name = '', mime = '', maxChars = MAX_DOCUMENT_CHARS }) {
  const data = toU8(bytes);
  if (!data.length) throw new Error('Файл пустой.');
  if (data.length > MAX_DOCUMENT_BYTES) {
    throw new Error('Файл больше 15 МБ — такой документ не обрабатывается.');
  }
  if (EXECUTABLE.test(String(name || ''))) {
    throw new Error('Исполняемые файлы не поддерживаются.');
  }
  const kind = kindOf(name, mime);
  let text = '';
  switch (kind) {
    case 'text':
      text = decodeText(data);
      break;
    case 'html':
      text = readHtml(data);
      break;
    case 'rtf':
      text = readRtf(data);
      break;
    case 'docx':
      text = readDocx(unzip(data));
      break;
    case 'xlsx':
      text = readXlsx(unzip(data));
      break;
    case 'pptx':
      text = readPptx(unzip(data));
      break;
    case 'odt':
    case 'ods':
    case 'odp':
      text = readOdf(unzip(data), kind);
      break;
    case 'pdf':
      text = readPdf(data);
      break;
    case 'legacy_doc':
      throw new Error('Старый .doc не поддерживается. Сохраните файл как .docx.');
    default:
      throw new Error('Формат файла не поддерживается. Поддерживаются TXT, MD, CSV, JSON, XML, HTML, RTF, DOCX, XLSX, PPTX, ODT/ODS/ODP и PDF.');
  }
  text = String(text || '').replace(/\u0000/g, '').trim();
  if (!text) {
    throw new Error('В документе не найден текст (возможно, это скан или картинки).');
  }
  return {
    kind,
    text: clip(text, maxChars),
    chars: text.length,
    truncated: text.length > maxChars,
  };
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function columnName(index) {
  let value = index + 1;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function parseRows(content) {
  const rows = [];
  for (const line of String(content || '').split('\n')) {
    const value = line.trim();
    if (!value) {
      rows.push(['']);
      continue;
    }
    if (value.startsWith('|') && value.endsWith('|')) {
      const cells = value.slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      rows.push(cells);
    } else if (line.includes('\t')) {
      rows.push(line.split('\t'));
    } else {
      rows.push([line]);
    }
  }
  return rows.length ? rows : [['']];
}

function buildDocx(content) {
  const paragraphs = String(content || '')
    .split('\n')
    .map(
      (line) =>
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`,
    )
    .join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      'word/document.xml': strToU8(document),
    },
    { level: 0 },
  );
}

function buildXlsx(content) {
  const rows = parseRows(content);
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell, colIndex) => {
          const ref = `${columnName(colIndex)}${rowIndex + 1}`;
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      'xl/workbook.xml': strToU8(workbook),
      'xl/_rels/workbook.xml.rels': strToU8(workbookRels),
      'xl/worksheets/sheet1.xml': strToU8(sheet),
    },
    { level: 0 },
  );
}

function wrapLines(text, width = 90) {
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    if (!raw) {
      lines.push('');
      continue;
    }
    let rest = raw;
    while (rest.length > width) {
      let cut = rest.lastIndexOf(' ', width);
      if (cut < width * 0.5) cut = width;
      lines.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    lines.push(rest);
  }
  return lines.length ? lines : [''];
}

function pdfEscape(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7e]/g, '?');
}

function buildPdf(content) {
  const cleaned = String(content || '');
  if (/[^\x00-\x7F]/.test(cleaned)) {
    throw new Error(
      'PDF с кириллицей пока не поддерживается. Используйте DOCX, RTF или HTML — они сохраняют Unicode.',
    );
  }
  const lines = wrapLines(cleaned);
  const perPage = 44;
  const pages = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  if (!pages.length) pages.push(['']);
  const objects = [];
  const pageRefs = pages.map((_, index) => 3 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Count ${pages.length} /Kids [${pageRefs
    .map((n) => `${n} 0 R`)
    .join(' ')}] >>`;
  pages.forEach((pageLines, index) => {
    const contentRef = 4 + index * 2;
    objects[3 + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${
        3 + pages.length * 2
      } 0 R >> >> /Contents ${contentRef} 0 R >>`;
    const text = pageLines
      .map((line) => `(${pdfEscape(line)}) Tj T*`)
      .join('\n');
    const stream = `BT\n/F1 12 Tf\n50 792 Td\n16 TL\n${text}\nET`;
    objects[contentRef] = `<< /Length ${strToU8(stream).length} >>\nstream\n${stream}\nendstream`;
  });
  objects[3 + pages.length * 2] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i < objects.length; i += 1) {
    if (!objects[i]) continue;
    offsets[i] = body.length;
    body += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i += 1) {
    const offset = offsets[i] || 0;
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from([...body].map((char) => char.charCodeAt(0) & 0xff));
}

function buildRtf(content) {
  let out = '{\\rtf1\\ansi\\deff0 ';
  for (const char of String(content || '')) {
    if (char === '\\' || char === '{' || char === '}') out += `\\${char}`;
    else if (char === '\n') out += '\\par\n';
    else if (char.charCodeAt(0) > 127) out += `\\u${char.charCodeAt(0)}?`;
    else out += char;
  }
  return `${out}}`;
}

export function buildDocument({ name = 'document.txt', mime = '', content = '' }) {
  const kind = kindOf(name, mime);
  const body = String(content || '');
  switch (kind) {
    case 'text':
      return { bytes: strToU8(body), name, mime: mime || mimeForName(name), kind };
    case 'html':
      return {
        bytes: strToU8(
          /<html|<body/i.test(body)
            ? body
            : `<!doctype html><html><head><meta charset="utf-8"></head><body><pre>${escapeHtml(
                body,
              )}</pre></body></html>`,
        ),
        name,
        mime: 'text/html',
        kind,
      };
    case 'rtf':
      return { bytes: strToU8(buildRtf(body)), name, mime: 'application/rtf', kind };
    case 'docx':
      return {
        bytes: buildDocx(body),
        name,
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        kind,
      };
    case 'xlsx':
      return {
        bytes: buildXlsx(body),
        name,
        mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        kind,
      };
    case 'pdf':
      return { bytes: buildPdf(body), name, mime: 'application/pdf', kind };
    case 'legacy_doc':
      throw new Error('Создание старого .doc не поддерживается. Используйте .docx.');
    default:
      throw new Error('Этот формат пока нельзя создать. Доступны TXT, MD, CSV, JSON, HTML, RTF, DOCX, XLSX и PDF (латиница).');
  }
}
