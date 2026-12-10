import { clip } from './util.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function safeUrl(value) {
  const url = String(value || '').trim();
  if (/^https?:\/\//i.test(url)) return url;
  if (/^tg:\/\//i.test(url)) return url;
  if (/^mailto:/i.test(url)) return url;
  return '';
}

function inlineMarkdown(value) {
  let text = String(value || '');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  text = text.replace(/__([^_\n]+)__/g, '<b>$1</b>');
  text = text.replace(/~~([^~\n]+)~~/g, '<s>$1</s>');
  text = text.replace(/\|\|([^|\n]+)\|\|/g, '<tg-spoiler>$1</tg-spoiler>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>');
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>');
  return text;
}

/**
 * Converts the subset of Markdown the assistant can emit into Telegram HTML.
 * HTML is escaped first, code spans are protected, and only supported Telegram
 * tags are produced. Tables are intentionally left as plain text: Telegram
 * Bot API has no table entity.
 */
function extractTables(text) {
  const lines = String(text || '').split('\n');
  const tables = [];
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const header = lines[i];
    const separator = lines[i + 1];
    const isHeader = /^\s*\|.*\|\s*$/.test(header);
    const isSeparator =
      separator &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(separator) &&
      separator.includes('-') &&
      separator.includes('|');
    if (isHeader && isSeparator) {
      const tableLines = [];
      let j = i;
      while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) {
        tableLines.push(lines[j]);
        j += 1;
      }
      const rows = tableLines.map((line) =>
        line
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim()),
      );
      const dataRows = rows.filter((_, index) => index !== 1);
      const widths = [];
      for (const row of dataRows) {
        row.forEach((cell, index) => {
          widths[index] = Math.max(widths[index] || 0, cell.length);
        });
      }
      const formatRow = (row) =>
        row.map((cell, index) => cell.padEnd(widths[index] || 0)).join(' | ');
      const headerLine = dataRows.length ? formatRow(dataRows[0]) : '';
      const separatorLine = widths.map((width) => '-'.repeat(width || 1)).join('-+-');
      const bodyLines = dataRows.slice(1).map(formatRow);
      const formatted = [headerLine, separatorLine, ...bodyLines]
        .filter(Boolean)
        .join('\n');
      tables.push(`<pre>${escapeHtml(formatted)}</pre>`);
      out.push(`\u0000T${tables.length - 1}\u0000`);
      i = j - 1;
      continue;
    }
    out.push(header);
  }
  return { text: out.join('\n'), tables };
}

export function markdownToTelegramHtml(input) {
  let text = String(input || '').replace(/\r\n?/g, '\n');
  const blocks = [];
  const links = [];
  const codes = [];
  const tables = [];

  // Fenced code blocks first, so their contents are never parsed as Markdown.
  text = text.replace(/```([A-Za-z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const body = String(code || '').replace(/\n$/, '');
    const className = lang
      ? ` class="language-${escapeAttr(lang)}"`
      : '';
    blocks.push(`<pre><code${className}>${escapeHtml(body)}</code></pre>`);
    return `\u0000B${blocks.length - 1}\u0000`;
  });

  // Inline code.
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000C${codes.length - 1}\u0000`;
  });

  // Markdown tables are rendered as monospace preformatted blocks because
  // Telegram has no table entity.
  const extractedTables = extractTables(text);
  text = extractedTables.text;
  tables.push(...extractedTables.tables);

  // Markdown links are extracted before HTML escaping so query strings are
  // not double-escaped.
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const safe = safeUrl(url);
    if (!safe) return label;
    links.push(`<a href="${escapeAttr(safe)}">${escapeHtml(label)}</a>`);
    return `\u0000L${links.length - 1}\u0000`;
  });

  text = escapeHtml(text);

  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*&gt;\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*&gt;\s?/, ''));
        i += 1;
      }
      i -= 1;
      out.push(`<blockquote>${inlineMarkdown(quote.join('\n'))}</blockquote>`);
      continue;
    }
    if (/^\s*#{1,6}\s+/.test(line)) {
      out.push(`<b>${inlineMarkdown(line.replace(/^\s*#{1,6}\s+/, ''))}</b>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      out.push(inlineMarkdown(line.replace(/^(\s*)[-*+]\s+/, '$1• ')));
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      out.push('──────────');
      continue;
    }
    out.push(inlineMarkdown(line));
  }
  text = out.join('\n');

  text = text.replace(/\u0000B(\d+)\u0000/g, (_, index) => blocks[Number(index)] || '');
  text = text.replace(/\u0000T(\d+)\u0000/g, (_, index) => tables[Number(index)] || '');
  text = text.replace(/\u0000C(\d+)\u0000/g, (_, index) => codes[Number(index)] || '');
  text = text.replace(/\u0000L(\d+)\u0000/g, (_, index) => links[Number(index)] || '');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Returns a safe payload for Telegram. If the rendered HTML would exceed the
 * message limit, fall back to plain text instead of sending broken entities.
 */
export function markdownForTelegram(text, maxLength = 4000) {
  const source = String(text || '');
  const html = markdownToTelegramHtml(source);
  if (html.length <= maxLength) {
    return { text: html, parse_mode: 'HTML' };
  }
  return { text: clip(source, maxLength), parse_mode: undefined };
}
