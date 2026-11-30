// Values in structured text, typed by the header or key above or before them: markdown tables, CSV and TSV with a
// header row, JSON keys and XML tags. "| Name | DOB |" marks every cell under it; {"customer_id": "BOS-5679"} and
// <fpml:name>…</fpml:name> mark their values. A spreadsheet's figures stay: only the columns a header names as
// identifying are replaced.
import { fieldOf } from './patterns.js';

const WORDY = new Set(['PERSON', 'ORG', 'PLACE', 'HANDLE']);
const BLANK = /^(?:|n\/?a|none|null|nil|-+|—|unknown|tbd|\[.*\]|<.*>|\{.*\})$/i;

/** One line split into cells on `sep` (quotes respected for CSV): [{ text, a, b }] with offsets in the line. */
function cells(line, sep) {
  const out = [];
  let a = 0, q = false;
  for (let i = 0; i <= line.length; i++) {
    const c = line[i];
    if (c === '"' && sep !== '|') q = !q;
    if (i === line.length || (c === sep && !q)) {
      out.push({ text: line.slice(a, i), a, b: i });
      a = i + 1;
    }
  }
  return out;
}

/** The trimmed part of a cell, without quotes or Markdown emphasis: [a, b) or null when empty. */
function core(line, c) {
  let a = c.a, b = c.b;
  while (a < b && /[\s"'*_`]/.test(line[a])) a++;
  while (b > a && /[\s"'*_`]/.test(line[b - 1])) b--;
  return b > a ? [a, b] : null;
}

export function detectStructured(f, on, spanOf) {
  const out = [];
  const text = f.folded;
  const lines = [];
  for (let at = 0; at <= text.length;) {
    const end = text.indexOf('\n', at);
    const e = end === -1 ? text.length : end;
    lines.push({ s: text.slice(at, e), at });
    if (end === -1) break;
    at = end + 1;
  }
  const add = (field, line, c) => {
    if (!field || !on[field.category]) return;
    const r = core(line.s, c);
    if (!r) return;
    const v = line.s.slice(r[0], r[1]);
    if (BLANK.test(v.trim()) || !/[\p{L}\p{N}]/u.test(v)) return;
    const [start, end] = spanOf(f, line.at + r[0], line.at + r[1]);
    out.push({ start, end, type: field.type, category: field.category, source: 'column' });
  };

  // tables: a run of lines with the same separator count; the first line is the header
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].s;
    // a CSV needs only one comma a line, since the header must name a field before any cell is touched
    // a Markdown table may leave out the outer pipes ("Name | Employee ID | Role"); such a line could also be prose
    // with pipes in it, so only numbers are taken from it (an id, an account number), and only cells that hold a digit
    const loose = !/^\s*\|/.test(l) && /\|.*\|/.test(l);
    const sep = /^\s*\|/.test(l) || loose ? '|' : l.includes('\t') ? '\t' : l.includes(',') ? ',' : (l.match(/;/g) || []).length >= 1 ? ';' : null;
    if (!sep) continue;
    const count = (s) => cells(s, sep).length;
    const n = count(l);
    let j = i + 1;
    while (j < lines.length && lines[j].s.trim() && count(lines[j].s) === n) j++;
    if (j - i < 2) continue;
    const head = cells(l, sep).map((c) => fieldOf(c.text));
    if (head.some(Boolean)) {
      for (let k = i + 1; k < j; k++) {
        if (/^[\s|:-]+$/.test(lines[k].s)) continue; // the markdown separator row
        cells(lines[k].s, sep).forEach((c, ci) => (!loose || (/\d/.test(c.text) && !WORDY.has(head[ci]?.type))) && add(head[ci], lines[k], c));
      }
    }
    i = j - 1;
  }

  // JSON (and JSON-like) keys: "key": "value"
  for (const m of text.matchAll(/["']([^"'\n]{1,60})["']\s*:\s*["']([^"'\n]{1,300})["']/dg)) {
    const field = fieldOf(m[1]);
    if (!field || !on[field.category] || BLANK.test(m[2].trim())) continue;
    const [start, end] = spanOf(f, m.indices[2][0], m.indices[2][1]);
    out.push({ start, end, type: field.type, category: field.category, source: 'key' });
  }
  // XML elements: <ns:tag attr="…">value</ns:tag>
  // attributes stop at the next < and run 2,000 characters at most: "<a <a <a ..." on one line was quadratic
  for (const m of text.matchAll(/<([\w:.-]{1,60})(?:\s[^<>\n]{0,2000})?>([^<\n]{1,300})<\/\1>/dg)) {
    const field = fieldOf(m[1]);
    if (!field || !on[field.category] || BLANK.test(m[2].trim())) continue;
    const [start, end] = spanOf(f, m.indices[2][0], m.indices[2][1]);
    out.push({ start, end, type: field.type, category: field.category, source: 'key' });
  }
  return out;
}

/**
 * Speakers in a meeting transcript (WebVTT or SRT, as Teams, Zoom and Meet export them): the name in a WebVTT voice
 * tag (<v Maria Thibodeaux>) and the "Name:" that starts a caption line. A speaker label is as strong as the word
 * list: every mention of that name in the transcript is replaced.
 */
export function transcriptSpeakers(text) {
  if (!/^WEBVTT|\d{2}:\d{2}[.,]\d{3} --> \d/m.test(text)) return [];
  const names = new Set();
  for (const m of text.matchAll(/<v(?:\.[\w.-]+)?\s+([^>\n]{2,60})>/g)) names.add(m[1].trim());
  for (const m of text.matchAll(/^[\d:.,]+ --> [\d:.,]+[^\n]*\n(\p{L}[\p{L}.'’ -]{1,40}?):[ \t]/gmu)) names.add(m[1].trim());
  return [...names].filter((n) => /\p{L}{2}/u.test(n) && !/^(?:speaker|unknown|guest|note|nota|host)(?:\s*\d+)?$/i.test(n));
}
