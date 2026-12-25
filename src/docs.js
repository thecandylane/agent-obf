// Text out of Word, Excel and PowerPoint files, read here with no library and no network. Office files carry identifying
// text outside the body: the author and last editor, the company in the file's properties, comment and tracked-change
// authors, deleted text that tracked changes keep, headers, footers, footnotes, speaker notes and link targets. All of it
// comes out, labelled, so it is scrubbed with the rest; the original file is never changed, and the scrubbed result is
// plain text, so no metadata travels with it.

import { decodeText, ENTITY } from './fold.js';
import { tableReader } from './structure.js';

export { decodeText };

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
  // as an XML reader sees it: one kind of line end, and CDATA is text written another way
  const [first, ...rest] = s.replace(/\r\n?/g, '\n').split('<![CDATA[');
  return first + rest.map((t) => {
    const end = t.indexOf(']]>');
    return end < 0 ? `<![CDATA[${t}` : t.slice(0, end).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + t.slice(end + 3);
  }).join('');
}
const part = async (entries, n) => xmlPart(await entries.get(n)());
const strip = (s) => xmlText(s.replace(/<[^<>]+>/g, ''));

// The patterns here stay linear on any part, however it is built. A tag holds no '<', so its attributes are [^<>]*;
// an element's body stops at the next tag of the same name ((?:(?!<\/?name\b)[\s\S])*), which on well-formed XML
// is where a lazy [\s\S]*? would stop too; and a tag's attributes are read from the tag on its own, not by one
// pattern that walks the tag once for each attribute. A pattern that can run on to the end of the part is quadratic.

// a character the file writes as an element of its own (<a:br><a:rPr/></a:br> has a body; the opening tag counts)
export const MARK = { 'w:tab': '\t', 'w:ptab': '\t', 'a:tab': '\t', 'w:br': '\n', 'w:cr': '\n', 'a:br': '\n', 'w:noBreakHyphen': '-' };
const MARKS = new RegExp(`<(${Object.keys(MARK).join('|')})\\b[^<>]*>`, 'g');

// what Word keeps as an element's text and nobody reads as words: where a picture stands, a link's kind, a form field's data
const UNSEEN = /<(wp:(?:posOffset|align)|wp14:\w+|cdr:[xy]|o:(?:LinkType|LockedField|FieldCodes)|w:fldData)\b[^<>]*>[^<>]*<\/\1>/g;
const PARA = /<\/[wa]:p>|<w:txbxContent\b[^<>]*>/; // a text box stands inside the paragraph it is tied to
/** What `end` closes in s; what is left after the last one, only if it holds words. */
const parts = (s, end) => { const list = s.split(end); if (!strip(list.at(-1)).trim()) list.pop(); return list; };

/**
 * A table as lines, a row a line: "| Client | Date of birth |", so the scrub reads each cell by its heading. `rows` are
 * rows of cells of lines. A heading's lines are joined; a further line of any other cell gets a row of its own, in the
 * same column. A table with neither headings nor labels is often there for its layout, a letterhead, and so is a form's
 * row that holds a whole address: those stay a line each.
 */
function tableLines(rows) {
  const full = rows.map((r) => r.map((c) => c.map((l) => l.trim().replace(/\|/g, '\\|')).filter(Boolean)));
  const kinds = tableReader().kinds(full.map((r) => r.map((c) => ({ text: c.join(' ') }))));
  const deep = (r) => r.reduce((n, c) => Math.max(n, c.length), 0), wide = full.reduce((n, r) => Math.max(n, r.length), 0);
  const named = kinds.filter(Boolean).length;
  if (wide < 2 ? named !== 1 : !named && (rows.length < 2 || full.some((r) => deep(r) > 1))) return rows.flat(2);
  let head = false;
  return ['', ...full.flatMap((r, k) => {
    head ||= kinds[k] === 'head' || kinds[k] === 'both';
    if (kinds[k] && !head && deep(r) > 1) return rows[k].flat();
    const cells = kinds[k] === 'head' ? r.map((c) => [c.join(' ')]) : r;
    return Array.from({ length: deep(cells) }, (_, i) => `| ${Array.from({ length: wide }, (_, j) => cells[j]?.[i] ?? '').join(' | ')} |`);
  }), ''];
}

/**
 * A paragraph's lines, then what tracked changes deleted from it, each with the label it stood after: between a label and
 * its value, deleted text and a field's code would hide the value ("Date of birth: FORMTEXT 3/14/1985"). The codes go to `codes`.
 */
function paragraph(p, codes) {
  const gone = [];
  let code = -1;
  const text = p.replace(/<\/w:delText>(?:<(?!\/?w:delText\b)[^<>]*>)*<w:delText\b[^<>]*>/g, '')
    .replace(/<w:(delText|delInstrText|instrText)\b[^<>]*>((?:(?!<\/?w:\1\b)[\s\S])*)<\/w:\1>|<w:fldChar\b[^<>]*>/g, (m, tag, t, at, all) => {
      if (!tag) code = -1; // one field ends, or another starts
      else if (tag === 'instrText') { if (code < 0) code = codes.push('') - 1; codes[code] += t; }
      else gone.push(`[deleted: ${strip(all.slice(Math.max(0, at - 2000), at)).slice(-60).match(/([\p{L}#][\p{L} .'/#-]{1,40}:)\s*$/u)?.[1] ?? ''} ${strip(t)}]`.replace(/ {2,}/g, ' '));
      return '';
    });
  return [...strip(text).split('\n'), ...gone];
}

// as Word shows a field's code: "MERGEFIELD Client" is no label for the code on the next line
const asCode = (c) => `{${strip(c)}}`;

/** A WordprocessingML or DrawingML part as text: a paragraph a line, a table a row a line, tabs and breaks kept, deleted text marked. */
function ooxmlText(xml) {
  const isOpen = (tag) => /^<[wa]:tbl/.test(tag ?? '');
  const count = (s, tag) => Math.min(63, +(s.match(new RegExp(`<w:${tag}\\b[^<>]*\\bw:val="(\\d+)"`))?.[1] ?? 0));
  return xml.replace(/(?<!<(?:[wa]:t|w:(?:del|instr)Text)(?:\s[^<>]*)?)>(\s+)(?=<)/g, (m, s) => (s.includes('\n') ? '>' : m)) // indented XML
    .replace(UNSEEN, '')
    .replace(MARKS, (m, tag) => MARK[tag])
    .split(/(<\/?[wa]:tbl(?:\s[^<>]*)?>)/)
    .flatMap((s, i, all) => {
      if (i % 2) return [];
      // a table that holds another is there for the layout: its paragraphs a line each
      if (!isOpen(all[i - 1]) || isOpen(all[i + 1])) return s.split(PARA).flatMap((p) => { const codes = []; return [...paragraph(p, codes), ...codes.map(asCode)]; });
      const codes = [], cell = (c) => parts(c, PARA).flatMap((p) => paragraph(p, codes));
      return [...tableLines(parts(s, /<\/[wa]:tr>/).map((r) => [
        ...Array.from({ length: count(r, 'gridBefore') }, () => []),
        ...parts(r, /<\/[wa]:tc>/).flatMap((c) => [cell(c), ...Array.from({ length: Math.max(1, count(c, 'gridSpan')) - 1 }, () => [])]),
      ])), ...codes.map(asCode)];
    }).join('\n')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Text Word and PowerPoint show from an attribute, not an element: a picture's alt text and title, a link's screen
// tip, a simple field's code (w:fldSimple w:instr holds a link as w:instrText does), a VML shape's alt text and link, a
// watermark (v:textpath string), the alias, tag and list items of a content control or form field, a table's alt text,
// and the words of a numbering level ("Article %1").
const SHOWN = /^(?:descr|title|tooltip|w:tooltip|alt|o:title|w:instr|w:displayText|w:value|w:lastValue|string|href|o:href)$/;
const SHOWN_VAL = /^w:(?:alias|tag|default|listEntry|statusText|helpText|docVar|tblCaption|tblDescription|lvlText)$/; // these hold it in w:val; a document variable is not shown, and travels with the file
export const shown = (tag, name) => SHOWN.test(name) || (name === 'w:val' && SHOWN_VAL.test(tag.match(/^<([\w:.-]+)/)?.[1] ?? ''));
function shownText(xml) {
  const out = [];
  // a tag on its own (a quoted value may hold '>'), then its attributes, either quote
  for (const [, tag, attrs] of xml.matchAll(/<([\w:.-]+)((?:[^<>"']|"[^<"]*"|'[^<']*')*)>/g))
    for (const [, name, dq, sq] of attrs.matchAll(/\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
      if (SHOWN.test(name) || (name === 'w:val' && SHOWN_VAL.test(tag) && (tag !== 'w:lvlText' || /\p{L}{3}/u.test(dq ?? sq)))) out.push(name === 'w:instr' ? asCode(dq ?? sq) : xmlText(dq ?? sq));
  return out.filter((t) => t.trim());
}
/** A part as text: its elements' text, then the text its attributes show. */
export const shownPart = (xml) => [ooxmlText(xml), ...shownText(xml)].filter(Boolean).join('\n');

/** Authors named in comments and tracked changes: w:author="…" and <p:cmAuthor name="…">. */
const authors = (xml) => [...xml.matchAll(/\b(?:w:author|w15:author|initials)="([^"]{1,100})"|<p:cmAuthor\b[^<>]*?\sname="([^"]{1,100})"/g)].map((m) => xmlText(m[1] ?? m[2]));

/** The file's properties: author, last editor, company, manager, title, subject, keywords, description, custom fields. */
async function properties(entries) {
  const out = [];
  const read = async (n) => (entries.has(n) ? part(entries, n) : '');
  const labelled = (xml, labels) => {
    for (const [tag, label] of labels) { // in whatever namespace the file gives it
      const words = xml.match(new RegExp(`<((?:[\\w.-]+:)?${tag})(?:\\s[^<>]*)?>((?:(?!<\\/?\\1\\b)[\\s\\S])*)</\\1>`))?.[2].trim();
      if (words) out.push(`${label}: ${xmlText(words)}`);
    }
  };
  labelled(await read('docProps/core.xml'), [['creator', 'Author'], ['lastModifiedBy', 'Last modified by'], ['title', 'Title'], ['subject', 'Subject'], ['keywords', 'Keywords'], ['description', 'Description'], ['category', 'Category']]);
  labelled(await read('docProps/app.xml'), [['Company', 'Company'], ['Manager', 'Manager'], ['HyperlinkBase', 'Link base']]);
  for (const [, tag, inner] of (await read('docProps/custom.xml')).matchAll(/<(?:[\w.-]+:)?property\b([^<>]*)>((?:(?!<\/?(?:[\w.-]+:)?property\b)[\s\S])*)/g))
    out.push(`${xmlText(tag.match(/\bname="([^"]*)"/)?.[1] ?? '')}: ${xmlText(inner.replace(/<[^<>]+>/g, ' ')).trim()}`);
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

export const byNumber = (a, b) => (+(a.match(/(\d+)\.xml$/)?.[1] ?? 0)) - (+(b.match(/(\d+)\.xml$/)?.[1] ?? 0));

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

// where a browser breaks a line
const BREAK = / ?<br\b[^<>]*> ?|(?: ?<\/?(?:p|div|li|[ou]l|d[ldt]|tr|t[dh]|h\d|table|caption|pre|title|option|address|blockquote|section|article|header|footer|hr)\b[^<>]*> ?)+/gi;
/** An HTML page as a browser shows it: its lines, and its tables a row a line. */
function htmlText(html) {
  const lines = (s) => strip(s.replace(BREAK, '\n')).split('\n');
  const count = (cell, name) => Math.min(63, +cell.match(new RegExp(`^<[^<>]*\\b${name}\\s*=\\s*["']?(\\d+)`, 'i'))?.[1] || 1);
  const table = (s) => {
    const before = [], rows = [], down = []; // down: how many more rows the cell above reaches into, by column
    for (const r of s.split(/<tr\b[^<>]*>/i)) {
      const row = [], pass = () => { while (down[row.length] > 0) { down[row.length]--; row.push([]); } };
      for (const c of r.split(/(?=<t[dh]\b)/i)) {
        if (!/^<t[dh]\b/i.test(c)) { before.push(...lines(c)); continue; } // a caption
        pass();
        for (let n = count(c, 'colspan'), words = lines(c); n; n--, words = []) { down[row.length] = count(c, 'rowspan') - 1; row.push(words); }
      }
      pass();
      if (row.length) rows.push(row);
    }
    return [...before, ...tableLines(rows)];
  };
  let pre = false;
  const isOpen = (tag) => /^<table/i.test(tag ?? '');
  return html.replace(/<(script|style)\b(?:(?!<\/?\1\b)[\s\S])*<\/\1>/gi, '')
    // a line break in the source is a blank, but in <pre>
    .split(/(<\/?pre\b[^<>]*>)/i).map((s, i) => { if (i % 2) pre = s[1] !== '/'; return pre ? s : s.replace(/[ \t\r\n\f]+/g, ' '); }).join('')
    .split(/(<\/?table\b[^<>]*>)/i).flatMap((s, i, all) => (i % 2 ? [] : isOpen(all[i - 1]) && !isOpen(all[i + 1]) ? table(s) : lines(s))).join('\n')
    .replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}

// older Office, LibreOffice and Apple files, and what each program can save them as
const SAVE_AS = { doc: 'docx', rtf: 'docx', odt: 'docx', pages: 'docx', xls: 'xlsx', ods: 'xlsx', numbers: 'xlsx', ppt: 'pptx', odp: 'pptx' };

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
  // read as text, these would be noise, or a name split up by codes ("Jos\'e9") that no check sees
  if (SAVE_AS[ext]) throw new Error(`.${ext} files are not read: save it as .${SAVE_AS[ext]} first`);
  let { text, note } = decodeText(b);
  if (/^\s*\{\\rtf/.test(text)) throw new Error('an RTF file: save it as .docx first');
  const notes = note ? [note] : [];
  if (ext === 'eml') text = unQuotedPrintable(text);
  if (ext === 'html' || ext === 'htm' || /^\s*<(?:!doctype html|html)/i.test(text)) {
    return { text: htmlText(text), kind: 'html', notes };
  }
  return { text, kind: ext || 'text', notes };
}
