// Text out of Word, Excel and PowerPoint files, read here with no library and no network. Office files carry identifying
// text outside the body: the author and last editor, the company in the file's properties, comment and tracked-change
// authors, deleted text that tracked changes keep, headers, footers, footnotes, speaker notes and link targets. All of it
// comes out, labelled, so it is scrubbed with the rest; the original file is never changed, and the scrubbed result is
// plain text, so no metadata travels with it.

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

const ENTITY = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// a reference past U+10FFFF is no character: it reads as U+FFFD, as a browser shows it, rather than failing the file
const codePoint = (n) => String.fromCodePoint(n <= 0x10ffff ? n : 0xfffd);
export const xmlText = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? codePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITY[e] ?? m);

/** A WordprocessingML or DrawingML part as text: paragraphs on their own lines, tabs and breaks kept, deleted text marked. */
function ooxmlText(xml) {
  return xmlText(xml
    .replace(/<w:tab\b[^>]*\/>|<a:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>|<a:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>|<\/a:p>/g, '\n')
    .replace(/<w:delText\b[^>]*>([\s\S]*?)<\/w:delText>/g, ' [deleted: $1] ')
    .replace(/<w:instrText\b[^>]*>([\s\S]*?)<\/w:instrText>/g, ' $1 ')
    .replace(/<[^>]+>/g, '')) // OOXML keeps text only inside elements, so what is left between tags is the text
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Authors named in comments and tracked changes: w:author="…" and <p:cmAuthor name="…">. */
const authors = (xml) => [...xml.matchAll(/\b(?:w:author|name|initials)="([^"]{1,100})"/g)].map((m) => xmlText(m[1]));

/** The file's properties: author, last editor, company, manager, title, subject, keywords, description, custom fields. */
async function properties(entries) {
  const out = [];
  const read = async (n) => (entries.has(n) ? new TextDecoder().decode(await entries.get(n)()) : '');
  const core = await read('docProps/core.xml');
  for (const [tag, label] of [['dc:creator', 'Author'], ['cp:lastModifiedBy', 'Last modified by'], ['dc:title', 'Title'], ['dc:subject', 'Subject'], ['cp:keywords', 'Keywords'], ['dc:description', 'Description'], ['cp:category', 'Category']]) {
    const m = core.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
    if (m && m[1].trim()) out.push(`${label}: ${xmlText(m[1].trim())}`);
  }
  const app = await read('docProps/app.xml');
  for (const [tag, label] of [['Company', 'Company'], ['Manager', 'Manager'], ['HyperlinkBase', 'Link base']]) {
    const m = app.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    if (m && m[1].trim()) out.push(`${label}: ${xmlText(m[1].trim())}`);
  }
  const custom = await read('docProps/custom.xml');
  for (const m of custom.matchAll(/<property\b[^>]*\bname="([^"]*)"[^>]*>[\s\S]*?<vt:\w+>([\s\S]*?)<\/vt:\w+>/g)) out.push(`${xmlText(m[1])}: ${xmlText(m[2])}`);
  return out;
}

/** Link targets from a part's relationships: hyperlinks and mailto addresses. */
async function links(entries, relsName) {
  if (!entries.has(relsName)) return [];
  const xml = new TextDecoder().decode(await entries.get(relsName)());
  return [...xml.matchAll(/Target="([^"]+)"[^>]*TargetMode="External"|TargetMode="External"[^>]*Target="([^"]+)"/g)].map((m) => xmlText(m[1] ?? m[2]));
}

const byNumber = (a, b) => (+(a.match(/(\d+)\.xml$/)?.[1] ?? 0)) - (+(b.match(/(\d+)\.xml$/)?.[1] ?? 0));

async function docx(entries) {
  const dec = async (n) => new TextDecoder().decode(await entries.get(n)());
  const names = [...entries.keys()];
  const sections = [];
  const who = new Set();
  const body = await dec('word/document.xml');
  authors(body).forEach((a) => who.add(a));
  sections.push(ooxmlText(body));
  for (const [re, label] of [[/^word\/header\d*\.xml$/, 'Header'], [/^word\/footer\d*\.xml$/, 'Footer'], [/^word\/footnotes\.xml$/, 'Footnotes'], [/^word\/endnotes\.xml$/, 'Endnotes'], [/^word\/comments\.xml$/, 'Comments']]) {
    for (const n of names.filter((x) => re.test(x)).sort(byNumber)) {
      const xml = await dec(n);
      authors(xml).forEach((a) => who.add(a));
      const t = ooxmlText(xml);
      if (t) sections.push(`--- ${label} ---\n${t}`);
    }
  }
  const l = await links(entries, 'word/_rels/document.xml.rels');
  if (l.length) sections.push(`--- Links ---\n${l.join('\n')}`);
  return { sections, who };
}

async function pptx(entries) {
  const dec = async (n) => new TextDecoder().decode(await entries.get(n)());
  const names = [...entries.keys()];
  const sections = [];
  const who = new Set();
  for (const n of names.filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x)).sort(byNumber)) {
    sections.push(`--- Slide ${n.match(/(\d+)\.xml$/)[1]} ---\n${ooxmlText(await dec(n))}`);
    const l = await links(entries, n.replace('slides/', 'slides/_rels/') + '.rels');
    if (l.length) sections.push(l.join('\n'));
  }
  for (const n of names.filter((x) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(x)).sort(byNumber)) {
    const t = ooxmlText(await dec(n));
    if (t) sections.push(`--- Notes ${n.match(/(\d+)\.xml$/)[1]} ---\n${t}`);
  }
  for (const n of names.filter((x) => /^ppt\/comments\/.*\.xml$|^ppt\/commentAuthors\.xml$/.test(x))) {
    const xml = await dec(n);
    authors(xml).forEach((a) => who.add(a));
    const t = xmlText(xml.replace(/<p:text>([\s\S]*?)<\/p:text>/g, '$1\n').replace(/<[^>]+>/g, '')).trim();
    if (t) sections.push(`--- Comments ---\n${t}`);
  }
  return { sections, who };
}

async function xlsx(entries) {
  const dec = async (n) => (entries.has(n) ? new TextDecoder().decode(await entries.get(n)()) : '');
  const shared = [...(await dec('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => xmlText([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const wb = await dec('xl/workbook.xml');
  const rels = await dec('xl/_rels/workbook.xml.rels');
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const sheets = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/g)].map((m) => ({ name: xmlText(m[1]), file: 'xl/' + (target.get(m[2]) ?? '').replace(/^\/?xl\//, '') }));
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
  const csv = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  for (const s of sheets) {
    const xml = await dec(s.file);
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = c[1].match(/\br="([A-Z]+\d+)"/)?.[1];
        const t = c[1].match(/\bt="(\w+)"/)?.[1];
        const v = c[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const inline = c[2]?.match(/<is>([\s\S]*?)<\/is>/)?.[1];
        let val = t === 's' ? shared[+v] ?? '' : t === 'inlineStr' ? xmlText((inline ?? '').replace(/<[^>]+>/g, '')) : xmlText(v ?? '');
        if (t === 'b') val = val === '1' ? 'TRUE' : 'FALSE';
        row[ref ? col(ref) : row.length] = val;
      }
      if ((cells += row.length) > 10_000_000) throw new Error('the workbook has more than ten million cells');
      rows.push(Array.from(row, (x) => csv(x ?? '')).join(','));
    }
    sections.push(`--- Sheet: ${s.name} ---\n${rows.join('\n')}`);
  }
  for (const n of [...entries.keys()].filter((x) => /^xl\/comments\d*\.xml$|^xl\/threadedComments\/.*\.xml$/.test(x))) {
    const xml = await dec(n);
    authors(xml).forEach((a) => who.add(a));
    for (const a of xml.matchAll(/<author>([\s\S]*?)<\/author>/g)) who.add(xmlText(a[1]));
    const t = xmlText(xml.replace(/<author>[\s\S]*?<\/author>/g, '').replace(/<\/comment>|<\/threadedComment>/g, '\n').replace(/<[^>]+>/g, '')).trim();
    if (t) sections.push(`--- Comments ---\n${t}`);
  }
  return { sections, who };
}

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
    if (/macroEnabled|vbaProject/.test([...entries.keys()].join(' '))) notes.push('the file contains macros; they are not read');
    return { text: [...sections, props.length ? `--- File properties ---\n${props.join('\n')}` : ''].filter(Boolean).join('\n\n'), kind, notes };
  }
  if (ext === 'pdf' || (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46)) throw new Error('PDF: use the agent-obf CLI (it reads PDFs with pdftotext), or copy the text out and paste it');
  if (['doc', 'xls', 'ppt'].includes(ext)) throw new Error(`.${ext} is the old binary Office format: save it as .${ext}x first`);
  let text = new TextDecoder('utf-8', { fatal: false }).decode(b);
  if (ext === 'html' || ext === 'htm' || /^\s*<(?:!doctype html|html)/i.test(text)) {
    text = xmlText(text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ''));
    return { text, kind: 'html', notes: [] };
  }
  return { text, kind: ext || 'text', notes: [] };
}
