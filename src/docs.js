// Text out of Word, Excel and PowerPoint files, read here with no library and no network. Office files carry identifying
// text outside the body: the author and last editor, the company in the file's properties, comment and tracked-change
// authors, deleted text that tracked changes keep, headers, footers, footnotes, speaker notes and link targets. All of it
// comes out, labelled, so it is scrubbed with the rest; the original file is never changed, and the scrubbed result is
// plain text, so no metadata travels with it.

import { ENTITY } from './fold.js';

const MAX_TOTAL = 200 * 1024 * 1024; // uncompressed bytes read from one file: a zip bomb stops here
const MAX_ENTRIES = 5000;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

// stops at the size the entry declares: a zip that understates it (a bomb) cannot fill memory
async function inflate(data, size) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(size);
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (n + value.length > size) { reader.cancel(); throw new Error('an entry expands past its declared size'); }
    out.set(value, n); n += value.length;
  }
  return out.subarray(0, n);
}

/** The entries of a zip: Map(name → () => Promise<Uint8Array>). Stored and deflated entries; no zip64, no encryption. */
export function unzip(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  if (count > MAX_ENTRIES) throw new Error(`too many entries (${count})`);
  const entries = new Map();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('bad central directory');
    const method = u16(b, p + 10), flags = u16(b, p + 8);
    const csize = u32(b, p + 20), usize = u32(b, p + 24);
    const nlen = u16(b, p + 28), xlen = u16(b, p + 30), clen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new Error('the file is encrypted');
    if (csize === 0xffffffff || usize === 0xffffffff) throw new Error('zip64 files are not supported');
    total += usize;
    if (total > MAX_TOTAL) throw new Error('the file expands to more than 200 MB');
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const data = b.subarray(start, start + csize);
    entries.set(name, async () => {
      const out = method === 0 ? data : method === 8 ? await inflate(data, usize) : null;
      if (!out) throw new Error(`${name}: compression method ${method} is not supported`);
      return out;
    });
  }
  return entries;
}

// a reference past U+10FFFF is no character: it reads as U+FFFD, as a browser shows it, rather than failing the file
const codePoint = (n) => String.fromCodePoint(n <= 0x10ffff ? n : 0xfffd);
// XML's five names and HTML's (an .html file writes Mar&iacute;a); a name not in the table stays as written
export const xmlText = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : Object.hasOwn(ENTITY, e) ? ENTITY[e] : m);

/**
 * An XML part as text, by its byte-order mark, its first bytes (XML 1.0 appendix F: UTF-16 without a BOM starts
 * "<\0" or "\0<") and its declaration. A part that does not decode, or that holds a NUL (XML never does; UTF-32
 * and binary do), is refused: text nothing here can read is text nothing here can scrub.
 */
export function xmlPart(b) {
  let enc = b[0] === 0xff && b[1] === 0xfe || b[0] === 0x3c && b[1] === 0 ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff || b[0] === 0 && b[1] === 0x3c ? 'utf-16be' : null;
  // 8-bit bytes that declare UTF-16 or UTF-32 are not that; read them as UTF-8
  enc ??= new TextDecoder('latin1').decode(b.subarray(0, 200)).match(/^(?:\xef\xbb\xbf)?<\?xml[^>]*?\bencoding\s*=\s*["']((?!utf-?(?:16|32))[\w.:-]+)["']/i)?.[1] ?? 'utf-8';
  let s;
  try { s = new TextDecoder(enc, { fatal: true }).decode(b); } catch { throw new Error('a part of the file is in an encoding agent-obf cannot read, so it was not read'); }
  if (s.includes('\0')) throw new Error('a part of the file holds NUL bytes (UTF-32 or binary), so it was not read');
  return s;
}
const part = async (entries, n) => xmlPart(await entries.get(n)());

// The patterns here stay linear on any part, however it is built. A tag holds no '<', so its attributes are [^<>]*;
// an element's body stops at the next tag of the same name ((?:(?!<\/?name\b)[\s\S])*), which on well-formed XML
// is where a lazy [\s\S]*? would stop too; and a tag's attributes are read from the tag on its own, not by one
// pattern that walks the tag once for each attribute. A pattern that can run on to the end of the part is quadratic.

// a character the file writes as an element of its own (<a:br><a:rPr/></a:br> has a body; the opening tag counts)
export const MARK = { 'w:tab': '\t', 'w:ptab': '\t', 'a:tab': '\t', 'w:br': '\n', 'w:cr': '\n', 'a:br': '\n', 'w:noBreakHyphen': '-' };
const MARKS = new RegExp(`<(${Object.keys(MARK).join('|')})\\b[^<>]*>`, 'g');

/** A WordprocessingML or DrawingML part as text: paragraphs on their own lines, tabs and breaks kept, deleted text marked. */
function ooxmlText(xml) {
  return xmlText(xml
    .replace(MARKS, (m, tag) => MARK[tag])
    .replace(/<\/w:p>|<\/a:p>/g, '\n')
    .replace(/<w:delText\b[^<>]*>((?:(?!<\/?w:delText\b)[\s\S])*)<\/w:delText>/g, ' [deleted: $1] ')
    .replace(/<w:instrText\b[^<>]*>((?:(?!<\/?w:instrText\b)[\s\S])*)<\/w:instrText>/g, ' $1 ')
    .replace(/<[^<>]+>/g, '')) // OOXML keeps text only inside elements, so what is left between tags is the text
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Text Word and PowerPoint show from an attribute, not an element: a picture's alt text and title, a link's screen
// tip, a simple field's code (w:fldSimple w:instr holds a link as w:instrText does), a VML shape's alt text and link, a
// watermark (v:textpath string), the alias, tag and list items of a content control or form field, a table's alt text,
// and the words of a numbering level ("Article %1").
const SHOWN = /^(?:descr|title|tooltip|w:tooltip|alt|o:title|w:instr|w:displayText|w:value|w:lastValue|string|href|o:href)$/;
const SHOWN_VAL = /^w:(?:alias|tag|default|listEntry|statusText|helpText|docVar|tblCaption|tblDescription|lvlText)$/; // these hold it in w:val; a document variable is not shown, and travels with the file
function shownText(xml) {
  const out = [];
  // a tag on its own (a quoted value may hold '>'), then its attributes, either quote
  for (const [, tag, attrs] of xml.matchAll(/<([\w:.-]+)((?:[^<>"']|"[^<"]*"|'[^<']*')*)>/g))
    for (const [, name, dq, sq] of attrs.matchAll(/\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
      if (SHOWN.test(name) || (name === 'w:val' && SHOWN_VAL.test(tag) && (tag !== 'w:lvlText' || /\p{L}{3}/u.test(dq ?? sq)))) out.push(xmlText(dq ?? sq));
  return out.filter((t) => t.trim());
}
/** A part as text: its elements' text, then the text its attributes show. */
const shownPart = (xml) => [ooxmlText(xml), ...shownText(xml)].filter(Boolean).join('\n');

/** Authors named in comments and tracked changes: w:author="…" and <p:cmAuthor name="…">. */
const authors = (xml) => [...xml.matchAll(/\b(?:w:author|w15:author|name|initials)="([^"]{1,100})"/g)].map((m) => xmlText(m[1]));

/** The file's properties: author, last editor, company, manager, title, subject, keywords, description, custom fields. */
async function properties(entries) {
  const out = [];
  const read = async (n) => (entries.has(n) ? part(entries, n) : '');
  const core = await read('docProps/core.xml');
  for (const [tag, label] of [['dc:creator', 'Author'], ['cp:lastModifiedBy', 'Last modified by'], ['dc:title', 'Title'], ['dc:subject', 'Subject'], ['cp:keywords', 'Keywords'], ['dc:description', 'Description'], ['cp:category', 'Category']]) {
    const m = core.match(new RegExp(`<${tag}[^<>]*>((?:(?!<\\/?${tag}\\b)[\\s\\S])*)</${tag}>`));
    if (m && m[1].trim()) out.push(`${label}: ${xmlText(m[1].trim())}`);
  }
  const app = await read('docProps/app.xml');
  for (const [tag, label] of [['Company', 'Company'], ['Manager', 'Manager'], ['HyperlinkBase', 'Link base']]) {
    const m = app.match(new RegExp(`<${tag}>((?:(?!<\\/?${tag}\\b)[\\s\\S])*)</${tag}>`));
    if (m && m[1].trim()) out.push(`${label}: ${xmlText(m[1].trim())}`);
  }
  const custom = await read('docProps/custom.xml');
  for (const m of custom.matchAll(/<property\b([^<>]*)>(?:(?!<\/?property\b)[\s\S])*?<vt:\w+>((?:(?!<\/?vt:)[\s\S])*)<\/vt:\w+>/g))
    out.push(`${xmlText(m[1].match(/\bname="([^"]*)"/)?.[1] ?? '')}: ${xmlText(m[2])}`);
  return out;
}

/** Link targets from a part's relationships: hyperlinks and mailto addresses. */
async function links(entries, relsName) {
  if (!entries.has(relsName)) return [];
  const xml = await part(entries, relsName);
  return (xml.match(/<[^<>]*>/g) ?? []).filter((t) => t.includes('TargetMode="External"')).map((t) => t.match(/Target="([^"]+)"/)?.[1])
    .filter(Boolean).map(xmlText);
}

/**
 * The text of the parts nothing else reads: charts (titles, series and category labels; their figures are left out),
 * SmartArt, text boxes and whatever else `re` lets through. SmartArt is stored twice, as data and as a drawing, so a
 * line is listed once.
 */
async function otherParts(entries, re) {
  const found = new Map([['Charts', new Set()], ['Diagrams', new Set()], ['Other text', new Set()]]);
  for (const n of [...entries.keys()].filter((x) => re.test(x)).sort(byNumber)) {
    const chart = /\/charts\//.test(n);
    let xml = await part(entries, n);
    // words a chart's number format adds: "Heron Bay "#,##0
    const formats = !chart ? [] : [...xml.matchAll(/\bformatCode(?:="([^"]*)"|>([^<]*)<)/g)].flatMap((m) => xmlText(m[1] ?? m[2]).match(/"[^"]*\p{L}{3}[^"]*"/gu) ?? []);
    if (chart) xml = xml
      .replace(/<(c:f|cx:f)\b[^<>]*>((?:(?!<\/?\1\b)[\s\S])*)<\/\1>/g, (m, tag, f) => { // 'Egret Energy'!$B$2: the sheet's name
        const sheet = f.match(/^\s*'?([^!]*?)'?!/)?.[1];
        return sheet && !/^Sheet\d*$/i.test(sheet) ? `<a:t>${sheet}\n</a:t>` : '';
      })
      .replace(/<(c:numCache|c:numLit|cx:numDim)\b[^<>]*>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/g, '')
      .replace(/<\/(?:c:v|cx:pt|cx:v)>/g, '\n');
    const into = found.get(chart ? 'Charts' : /\/diagrams\//.test(n) ? 'Diagrams' : 'Other text');
    for (const line of [...shownPart(xml).split('\n'), ...formats.map((f) => f.slice(1, -1))]) if (line.trim()) into.add(line.trim());
  }
  return [...found].filter(([, lines]) => lines.size).map(([label, lines]) => `--- ${label} ---\n${[...lines].join('\n')}`);
}

const byNumber = (a, b) => (+(a.match(/(\d+)\.xml$/)?.[1] ?? 0)) - (+(b.match(/(\d+)\.xml$/)?.[1] ?? 0));

async function docx(entries) {
  const dec = (n) => part(entries, n);
  const names = [...entries.keys()];
  const sections = [];
  const who = new Set();
  const body = await dec('word/document.xml');
  authors(body).forEach((a) => who.add(a));
  sections.push(shownPart(body));
  for (const [re, label] of [[/^word\/header\d*\.xml$/, 'Header'], [/^word\/footer\d*\.xml$/, 'Footer'], [/^word\/footnotes\.xml$/, 'Footnotes'], [/^word\/endnotes\.xml$/, 'Endnotes'], [/^word\/comments\.xml$/, 'Comments']]) {
    for (const n of names.filter((x) => re.test(x)).sort(byNumber)) {
      const xml = await dec(n);
      authors(xml).forEach((a) => who.add(a));
      const t = shownPart(xml);
      if (t) sections.push(`--- ${label} ---\n${t}`);
    }
  }
  if (entries.has('word/people.xml')) authors(await dec('word/people.xml')).forEach((a) => who.add(a));
  // every part of word/ not read above, but the ones the scrubbed copy leaves out (docx-write.js) and the theme
  sections.push(...await otherParts(entries, /^word\/(?!(?:document|header\d*|footer\d*|footnotes|endnotes|comments|people)\.xml$|(?:glossary|embeddings|activeX|webextensions|theme)\/).*\.xml$/i));
  const l = new Set();
  for (const n of names.filter((x) => /^word\/_rels\/.*\.rels$/.test(x))) for (const t of await links(entries, n)) l.add(t);
  if (l.size) sections.push(`--- Links ---\n${[...l].join('\n')}`);
  return { sections, who };
}

async function pptx(entries) {
  const dec = (n) => part(entries, n);
  const names = [...entries.keys()];
  const sections = [];
  const who = new Set();
  for (const n of names.filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x)).sort(byNumber)) {
    sections.push(`--- Slide ${n.match(/(\d+)\.xml$/)[1]} ---\n${shownPart(await dec(n))}`);
    const l = await links(entries, n.replace('slides/', 'slides/_rels/') + '.rels');
    if (l.length) sections.push(l.join('\n'));
  }
  for (const n of names.filter((x) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(x)).sort(byNumber)) {
    const t = shownPart(await dec(n));
    if (t) sections.push(`--- Notes ${n.match(/(\d+)\.xml$/)[1]} ---\n${t}`);
  }
  for (const n of names.filter((x) => /^ppt\/comments\/.*\.xml$|^ppt\/commentAuthors\.xml$/.test(x))) {
    const xml = await dec(n);
    authors(xml).forEach((a) => who.add(a));
    const t = xmlText(xml.replace(/<p:text>((?:(?!<\/?p:text\b)[\s\S])*)<\/p:text>/g, '$1\n').replace(/<[^<>]+>/g, '')).trim();
    if (t) sections.push(`--- Comments ---\n${t}`);
  }
  sections.push(...await otherParts(entries, /^ppt\/(?:charts|diagrams)\/[^/]*\.xml$/));
  return { sections, who };
}

async function xlsx(entries) {
  const dec = async (n) => (entries.has(n) ? part(entries, n) : '');
  const shared = [...(await dec('xl/sharedStrings.xml')).matchAll(/<si>((?:(?!<\/?si\b)[\s\S])*)<\/si>/g)]
    .map((m) => xmlText([...m[1].matchAll(/<t\b[^<>]*>((?:(?!<\/?t\b)[\s\S])*)<\/t>/g)].map((t) => t[1]).join('')));
  const wb = await dec('xl/workbook.xml');
  const rels = await dec('xl/_rels/workbook.xml.rels');
  const at = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
  const target = new Map((rels.match(/<Relationship\b[^<>]*/g) ?? []).map((t) => [at(t, 'Id'), at(t, 'Target')]).filter(([id, t]) => id != null && t != null));
  const sheets = (wb.match(/<sheet\b[^<>]*/g) ?? []).map((t) => [at(t, 'name'), at(t, 'r:id')]).filter(([n, id]) => n != null && id != null)
    .map(([n, id]) => ({ name: xmlText(n), file: 'xl/' + (target.get(id) ?? '').replace(/^\/?xl\//, '') }));
  const sections = [];
  const who = new Set();
  // A sheet is at most 16,384 columns wide (XFD, Excel's own limit). A reference further out would size the row
  // (ZZZZZ1 asks for twelve million empty cells), so it is refused, and so is a workbook past ten million cells.
  const col = (ref) => {
    const n = [...ref.replace(/\d+/g, '')].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
    if (n >= 16384) throw new Error(`cell ${ref} is past the last column a sheet can have (XFD)`);
    return n;
  };
  let cells = 0;
  for (const s of sheets) {
    const xml = await dec(s.file);
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^<>]*>((?:(?!<\/?row\b)[\s\S])*)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c\b([^<>]*?)(?:\/>|>((?:(?!<\/?c\b)[\s\S])*)<\/c>)/g)) {
        const ref = c[1].match(/\br="([A-Z]+\d+)"/)?.[1];
        const t = c[1].match(/\bt="(\w+)"/)?.[1];
        const v = c[2]?.match(/<v>((?:(?!<\/?v\b)[\s\S])*)<\/v>/)?.[1];
        const inline = c[2]?.match(/<is>((?:(?!<\/?is\b)[\s\S])*)<\/is>/)?.[1];
        let val = t === 's' ? shared[+v] ?? '' : t === 'inlineStr' ? xmlText((inline ?? '').replace(/<[^<>]+>/g, '')) : xmlText(v ?? '');
        if (t === 'b') val = val === '1' ? 'TRUE' : 'FALSE';
        row[ref ? col(ref) : row.length] = val;
      }
      if ((cells += row.length) > 10_000_000) throw new Error('the workbook has more than ten million cells');
      rows.push(Array.from(row, (x) => csvField(x ?? '')).join(','));
    }
    sections.push(`--- Sheet: ${s.name} ---\n${rows.join('\n')}`);
  }
  for (const n of [...entries.keys()].filter((x) => /^xl\/comments\d*\.xml$|^xl\/threadedComments\/.*\.xml$/.test(x))) {
    const xml = await dec(n);
    authors(xml).forEach((a) => who.add(a));
    for (const a of xml.matchAll(/<author>((?:(?!<\/?author\b)[\s\S])*)<\/author>/g)) who.add(xmlText(a[1]));
    const t = xmlText(xml.replace(/<author>(?:(?!<\/?author\b)[\s\S])*<\/author>/g, '').replace(/<\/comment>|<\/threadedComment>/g, '\n').replace(/<[^<>]+>/g, '')).trim();
    if (t) sections.push(`--- Comments ---\n${t}`);
  }
  sections.push(...await otherParts(entries, /^xl\/(?:charts|diagrams|drawings)\/[^/]*\.xml$/));
  return { sections, who };
}

// A cell a spreadsheet would run as a formula (= + - @, a tab or CR first) gets a leading quote, as OWASP's CSV
// injection guidance has it; a plain number (-5, +1.5) is no formula and stays a number.
const FORMULA = /^[=+\-@\t\r]/, NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
/** One CSV field: formula cells defused, then quoted when it holds a quote, comma or line break. */
export const csvField = (v) => {
  if (FORMULA.test(v) && !NUMBER.test(v)) v = `'${v}`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

/**
 * A text file's bytes as text: { text, note }. A byte-order mark says UTF-8 or UTF-16; UTF-16 without one shows in
 * its NUL bytes (every other byte, for Latin text); bytes that are not UTF-8 are Windows-1252, which is what Windows
 * tools write. Anything but UTF-8 is noted, so a misread is never silent; NULs left after that (UTF-32, a binary
 * file) refuse the file, since values split by NULs match nothing and would pass unscrubbed.
 */
export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dec = (enc, fatal = false) => new TextDecoder(enc, { fatal }).decode(b);
  let text, note;
  if (b[0] === 0xff && b[1] === 0xfe) text = dec('utf-16le');
  else if (b[0] === 0xfe && b[1] === 0xff) text = dec('utf-16be');
  else if (!(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)) {
    let even = 0, odd = 0;
    const n = Math.min(b.length, 65536) & ~1;
    for (let i = 0; i < n; i += 2) { if (!b[i]) even++; if (!b[i + 1]) odd++; }
    if (odd > n / 8 && even < odd / 8) text = dec('utf-16le');
    else if (even > n / 8 && odd < even / 8) text = dec('utf-16be');
  }
  if (text != null) note = 'the file is UTF-16; it was read as such';
  else try { text = dec('utf-8', true); } catch {
    text = dec('windows-1252');
    note = 'the file is not UTF-8; it was read as Windows-1252, so check its accented letters';
  }
  if (text.includes('\0')) throw new Error('the file holds NUL bytes (binary, or an encoding such as UTF-32 that agent-obf does not read), so it was not read');
  return { text, note };
}

// Quoted-printable, as mail clients write any line with an accent in it: =C3=A9 is one letter in two bytes and "=" at a
// line end joins the next line. Left encoded, Mar=C3=ADa is not a name. Decoded in each part whose header says so, from
// the blank line after that header to the next boundary line ("--…") or the end; bytes that are not UTF-8 are Windows-1252.
const QP_PART = /^content-transfer-encoding:[ \t]*quoted-printable[ \t]*\r?\n(?:[^\r\n]+\r?\n){0,50}?\r?\n([\s\S]*?)(?=^--|(?![\s\S]))/gim;
const qpBytes = (run) => {
  const b = Uint8Array.from(run.match(/[0-9A-Fa-f]{2}/g), (h) => parseInt(h, 16));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
};
const unQuotedPrintable = (text) => text.replace(QP_PART, (part, body) =>
  part.slice(0, part.length - body.length) + body.replace(/=[ \t]*\r?\n/g, '').replace(/(?:=[0-9A-Fa-f]{2})+/g, qpBytes));

/**
 * A document's text, ready to scrub: { text, kind, notes }. `bytes` is the file's content; `name` picks the reader.
 * Plain text, Markdown, CSV, JSON, email and HTML are read as text (HTML without its tags). PDF is not read here
 * (the CLI uses pdftotext); a browser asks for the text to be pasted.
 */
export async function extract(bytes, name = '') {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (['docx', 'docm', 'dotx', 'xlsx', 'xlsm', 'pptx', 'pptm'].includes(ext) || (b[0] === 0x50 && b[1] === 0x4b && !ext)) {
    const entries = unzip(b);
    const kind = entries.has('word/document.xml') ? 'docx' : entries.has('xl/workbook.xml') ? 'xlsx' : entries.has('ppt/presentation.xml') ? 'pptx' : null;
    if (!kind) throw new Error('a zip file, but not a Word, Excel or PowerPoint document');
    const { sections, who } = await { docx, xlsx, pptx }[kind](entries);
    const props = await properties(entries);
    if (who.size) props.push(`Comment and change authors: ${[...who].join('; ')}`);
    const notes = [];
    if (props.length) notes.push('the file\'s properties (author, company and the like) are included at the end, to be scrubbed too');
    if (sections.some((s) => s.includes('[deleted:'))) notes.push('tracked changes kept deleted text; it is included, marked [deleted: …]');
    const count = (re) => [...entries.keys()].filter((n) => re.test(n)).length;
    const pictures = count(/^(?:word|xl|ppt)\/media\/./), inside = count(/^(?:word|xl|ppt)\/embeddings\/.|^word\/(?!media\/|fonts\/|embeddings\/).*\.(?!xml$|rels$|vml$|bin$)\w+$/);
    if (pictures) notes.push(`${pictures} picture${pictures > 1 ? 's' : ''} in the file ${pictures > 1 ? 'were' : 'was'} not read: look for names in ${pictures > 1 ? 'them' : 'it'} yourself`);
    if (inside) notes.push(`${inside} file${inside > 1 ? 's' : ''} embedded in it (a chart's workbook, an attached document) ${inside > 1 ? 'were' : 'was'} not read`);
    if (/macroEnabled|vbaProject/.test([...entries.keys()].join(' '))) notes.push('the file contains macros; they are not read');
    return { text: [...sections, props.length ? `--- File properties ---\n${props.join('\n')}` : ''].filter(Boolean).join('\n\n'), kind, notes };
  }
  if (ext === 'pdf' || (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46)) throw new Error('PDF: use the agent-obf CLI (it reads PDFs with pdftotext), or copy the text out and paste it');
  if (['doc', 'xls', 'ppt'].includes(ext)) throw new Error(`.${ext} is the old binary Office format: save it as .${ext}x first`);
  let { text, note } = decodeText(b);
  const notes = note ? [note] : [];
  if (ext === 'eml') text = unQuotedPrintable(text);
  if (ext === 'html' || ext === 'htm' || /^\s*<(?:!doctype html|html)/i.test(text)) {
    text = xmlText(text.replace(/<(script|style)\b(?:(?!<\/?\1\b)[\s\S])*<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h\d)>/gi, '\n').replace(/<[^<>]+>/g, ''));
    return { text, kind: 'html', notes };
  }
  return { text, kind: ext || 'text', notes };
}
