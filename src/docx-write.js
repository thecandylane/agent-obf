// An edited copy of a Word document, with every value a scrub found replaced by its placeholder in place, so the
// formatting, tables and layout stay. Each line of the document is found in the text that was scrubbed and changed where
// that text was, so the copy says what the scrubbed text says; what has no line there (alt text, a chart, a line with a
// tracked deletion) has every value looked for in it. It covers the body, headers, footers, footnotes, endnotes, comments and link
// targets. Tracked deletions are dropped and insertions accepted (old text and change authors would otherwise ride
// along), and the author, editor, company and manager are cleared from the file's properties. Every other XML
// part has its text and attribute values scrubbed. What a person never sees in the text, so could not check, does not
// come along: only the parts KEPT names are copied (no building blocks, custom XML, embedded files, signatures or
// thumbnail); mail-merge sources, document variables, add-ins' field data and links to files on a computer or a
// network go; the styles, bookmarks and pictures a person named, the theme and a chart's sheets get plain names. Font
// names stay. The copy is read back, every part of it: text and attribute values in full (schema-named ones too), a
// picture that reads as text (an SVG) as XML, and the bytes of pictures and fonts as UTF-8 and UTF-16 in either byte
// order, and every value folded as the text's leak gate folds it (TECHE PARTNERS, TechePartners). If it holds a value
// the scrubbed text does not, no file is returned; what Word writes in every file (standard()) is no value. Parts are
// read in their own encoding (UTF-16 too) and written as UTF-8; a part that cannot be decoded refuses the copy. Runs in
// Node and browsers.
import { unzip, extract, xmlPart, shownPart, shown, byNumber, MARK } from './docs.js';
import { leaksIn } from './engine.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[e.toLowerCase()] ?? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unpct = (s) => s.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return s; };
const utf16le = (v) => { const b = new Uint8Array(v.length * 2); for (let i = 0; i < v.length; i++) { const c = v.charCodeAt(i); b[2 * i] = c & 255; b[2 * i + 1] = c >> 8; } return b; };
const utf16be = (v) => { const b = utf16le(v); for (let i = 0; i < b.length; i += 2) [b[i], b[i + 1]] = [b[i + 1], b[i]]; return b; };

/** Every mention a scrub replaced, longest first, as [regex, placeholder, value]. */
function needlesOf(entities) {
  const list = [];
  for (const e of entities) for (const v of new Set(e.values)) if (v.trim().length >= 2) list.push([v, `[${e.id}]`]);
  // a value that runs over lines stands in some other place one line at a time; a line that is a value itself is in the list already
  for (const e of entities) for (const v of new Set(e.values)) if (/[\n|]/.test(v)) for (const [l] of v.matchAll(LINE)) if ((l.match(/[\p{L}\p{N}]/gu) ?? []).length >= 4) list.push([l.trim(), `[${e.id}]`]);
  list.sort((a, b) => b[0].length - a[0].length);
  // the text was read with the spaces before a line's end taken off
  return list.map(([v, p]) => [new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(v).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'gu'), p, v]);
}

// a line of the text, or a cell of its table: cells stand apart by |, and one of a cell's own is written \|
const LINE = /(?:(?!\\?\|)[^\n])+/g;

// table rows, paragraphs, their text, where a field starts and ends, and the breaks, tabs and hyphens that are elements:
// without them "Teche Partners<br/>Date" is one word
const PIECES = new RegExp(`</?[wa]:(?:p|tr)\\b[^<>]*>|<w:fldChar\\b[^<>]*>|<(w:t|w:instrText|a:t)(?:\\s[^<>]*)?>((?:(?!</?(?:w:t|w:instrText|a:t)\\b)[\\s\\S])*)</\\1>|<(${Object.keys(MARK).join('|')})\\b[^<>]*>`, 'g');

const MARKS = new RegExp(`<(${Object.keys(MARK).join('|')})\\b[^<>]*>`, 'g');

/** The scrubbed text's lines, each with the edits that touch it, and where every line's words are. */
function linesOf(text, edits) {
  const lines = [], index = new Map();
  for (const { 0: raw, index: at } of text.matchAll(LINE)) {
    const words = raw.trim(), start = at + raw.indexOf(words);
    if (!words) continue;
    if (!index.has(words)) index.set(words, []);
    index.get(words).push(lines.length);
    lines.push({ start, end: start + words.length, edits: [] });
  }
  let k = 0;
  for (const e of edits) {
    while (k < lines.length && lines[k].end <= e.start) k++;
    for (let i = k; i < lines.length && lines[i].start < e.end; i++) lines[i].edits.push(e);
  }
  // the first line with these words from `from` on, or else from `base` on
  const find = (words, from, base) => {
    const all = index.get(words) ?? [];
    let a = 0, b = all.length;
    while (a < b) { const m = (a + b) >> 1; if (all[m] < from) a = m + 1; else b = m; }
    return all[a] ?? (from > base ? find(words, base, base) : undefined);
  };
  return { lines, find };
}

/**
 * Replace inside one WordprocessingML or DrawingML part (a chart, SmartArt), paragraph by paragraph, across run
 * boundaries. where: { lines, find, base }, the scrubbed text's lines and the first one of this part; the text of a
 * paragraph all of whose lines are there is final, and handed to hide(), which returns what stands for it until then.
 */
function scrubPart(xml, needles, where, hide) {
  const runs = []; // { a, b: the inner text's offsets in xml, text, para }
  const stack = [], rows = [], rowOf = [], byPara = new Map(); // paragraph -> its runs
  let next = 0, row = 0, field = 0;
  const open = (r) => { rowOf[next] = r; return next++; };
  const add = (r) => { runs.push(r); if (!byPara.has(r.para)) byPara.set(r.para, []); byPara.get(r.para).push(r); };
  // w:t is text; w:instrText is a field code, which can hold a link: HYPERLINK "mailto:maria@…". Every pattern in
  // this file stays linear as docs.js's do: attributes are [^<>]*, a body stops at the next tag of its own name.
  for (const m of xml.matchAll(PIECES)) {
    const para = stack.at(-1) ?? -1, end = m[0][1] === '/';
    if (m[3]) add({ mark: true, a: m.index, b: m.index + (m[0].endsWith('/>') ? m[0].length : 0), text: MARK[m[3]], para });
    else if (m[1]) {
      const a = m.index + m[0].indexOf('>') + 1, code = m[1] === 'w:instrText';
      if (code && !byPara.has(para)) byPara.set(para, []);
      // a field's code is a line of its own in the text, after its paragraph
      add({ a, b: a + m[2].length, open: [m.index, a], text: unesc(m[2]), para: code ? `${para} ${field}` : para, code });
    } else if (m[0].startsWith('<w:fldChar')) field++;
    else if (/^<\/?[wa]:tr/.test(m[0])) { if (end) rows.pop(); else if (!m[0].endsWith('/>')) rows.push(row++); }
    // a text box stands inside a paragraph, and what follows it there is a line of its own
    else if (end) { stack.pop(); if (stack.length) stack.push(open(rowOf[stack.pop()])); }
    else if (!m[0].endsWith('/>')) stack.push(open(rows.at(-1)));
  }
  let from = where?.base ?? 0, first = from, inRow, taken = new Set();
  for (const [para, rs] of byPara) {
    // the cells of a table's row are read a line of each at a time: all are looked for from where the row starts
    const code = rs[0]?.code;
    if (code) { rs.unshift({ mark: true, text: '{' }); rs.push({ mark: true, text: '}' }); }
    if (!code && (inRow === undefined || rowOf[para] !== inRow)) { inRow = rowOf[para]; first = from; taken = new Set(); }
    const full = rs.map((r) => r.text).join('');
    if (!full.trim()) continue;
    const owner = []; // char index → its run
    for (const r of rs) for (let k = 0; k < r.text.length; k++) owner.push(r);
    const cut = new Uint8Array(full.length), done = new Uint8Array(full.length);
    const put = new Map(); // char index → placeholder
    let known = !!where;
    for (const { 0: raw, index: at } of where ? full.matchAll(LINE) : []) {
      const words = raw.trim(), a = at + raw.indexOf(words);
      if (!words) continue;
      let n = where.find(words, inRow === undefined ? from : first, where.base);
      while (taken.has(n)) n = where.find(words, n + 1, n + 1);
      if (n === undefined) { known = false; continue; }
      if (!code) { from = Math.max(from, n + 1); taken.add(n); }
      const line = where.lines[n];
      done.fill(1, a, a + words.length);
      for (const e of line.edits) {
        if (e.start >= line.start) put.set(a + e.start - line.start, `[${e.id}]`);
        // a value that runs on into the next line takes the break with it
        cut.fill(1, a + Math.max(0, e.start - line.start), e.end > line.end ? at + raw.length + 1 : a + e.end - line.start);
      }
    }
    if (!known) for (const [re, ph] of needles) {
      re.lastIndex = 0;
      for (const m of full.matchAll(re)) {
        const a = m.index, b = a + m[0].length;
        if (cut.subarray(a, b).some(Boolean) || done.subarray(a, b).some(Boolean)) continue; // a longer value, or a line's own edits, have it
        cut.fill(1, a, b);
        put.set(a, ph);
      }
    }
    if (!put.size && !cut.some(Boolean) && !known) continue;
    for (const r of rs) r.out = '';
    for (let i = 0; i < full.length; i++) {
      if (put.has(i)) (owner[i].mark ? rs.slice(rs.indexOf(owner[i])).find((r) => !r.mark) ?? owner[i] : owner[i]).out += put.get(i);
      if (!cut[i]) owner[i].out += full[i];
    }
    for (const r of rs) { r.changed = r.out !== r.text; r.final = known && !r.mark && !r.code; }
  }
  const parts = [];
  let at = 0;
  for (const r of runs) {
    if (!r.changed && !r.final) continue;
    if (r.mark) { parts.push(xml.slice(at, r.a)); at = r.b; continue; } // a break inside a value goes with it
    const tag = xml.slice(r.open[0], r.open[1]);
    const preserved = !r.changed || /^<a:|xml:space=/.test(tag) ? tag : tag.replace(/^<w:(t|instrText)/, '<w:$1 xml:space="preserve"');
    parts.push(xml.slice(at, r.open[0]), preserved, r.final ? hide(r.out) : esc(r.out));
    at = r.b;
  }
  return parts.join('') + xml.slice(at);
}

function dropHistory(xml) {
  return xml
    .replace(/<w:del\b[^<>]*>(?:(?!<\/?w:del\b)[\s\S])*<\/w:del>/g, '')
    .replace(/<w:moveFrom\b[^<>]*>(?:(?!<\/?w:moveFrom\b)[\s\S])*<\/w:moveFrom>/g, '')
    .replace(/<\/?w:(?:ins|moveTo)\b[^<>]*>/g, '')
    .replace(/<w:(rPr|pPr|sectPr|tblPr|trPr|tcPr|tblGridChange|numberingChange)Change\b[^<>]*(?:\/>|>(?:(?!<\/?w:\1Change\b)[\s\S])*<\/w:\1Change>)/g, '')
    .replace(/\bw:author\s*=\s*(?:"[^"]*"|'[^']*')/g, 'w:author="Reviewer"')
    .replace(/\bw:initials\s*=\s*(?:"[^"]*"|'[^']*')/g, 'w:initials="R"');
}

// the parts that are copied, besides the pictures, fonts and recordings Word shows (MEDIA); anything else is left out
const KEPT = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app|custom)\.xml|word\/(?:(?:document|styles|settings|numbering|fontTable|people|footnotes|endnotes|comments\w*|header\w*|footer\w*)\.xml|(?:charts|diagrams|drawings|theme|ink)\/[^/]+\.xml|(?:(?:charts|diagrams|drawings|theme)\/)?_rels\/[^/]+\.rels))$/;
const isXml = (name) => /\.(?:xml|rels|vml)$/i.test(name);
const MEDIA = /^(?:word\/)?(?:media|fonts)\/[^/]+$/i;
const isMedia = (name) => MEDIA.test(name) && !isXml(name);
// the types whose words the read-back can see as they stand; a picture of any other (Word for Mac's image1.pdf, a .tmp) is
// copied empty: left out, it leaves a link to nothing, and Word calls the file corrupt
const READABLE = /\.(?:png|jpe?g|jfif|gif|bmp|tiff?|emf|wmf|emz|wmz|svg|webp|wdp|jxr|ico|odttf|ttf|otf|fntdata|wav|mp3|m4a|wma|mp4|wmv|avi|mov)$/i;
const dropped = (name) => !(KEPT.test(name) || isMedia(name)) || (/[^/]\.rels$/.test(name) && dropped(name.replace(/_rels\/([^/]+)\.rels$/, '$1')));
// a rels file's target, as a name in the zip
const partOf = (rels, target) => new URL(target, `http://x/${rels.replace(/_rels\/[^/]*$/, '')}`).pathname.slice(1);
const STORY = /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments\w*)\.xml$/; // the parts a person reads
// characters that stand for finished text while a part is rewritten; a part that holds one has every value looked for
const PRIVATE_USE = /[\u{f0000}-\u{10ffff}]|&#(?:x0*(?:f|10)[\da-f]{4}|0*(?:98|99|1[01]\d)\d{4});/iu;
// schema names, never document content
const STRUCTURAL = /^(?:xmlns(?::.*)?|Type|ContentType|PartName|Extension|mc:\w+)$/;
// what the file format or Word itself wrote, the same in anyone's document: a client named Lines or Times is not in it.
// The namespaces and types of the format, its parts' own names, the languages, Word's styles and the usual fonts
const STANDARD = /^(?:https?:\/\/(?:schemas\.(?:openxmlformats\.org|microsoft\.com|libreoffice\.org)|www\.w3\.org|purl\.org|purl\.oclc\.org\/ooxml)\/|urn:schemas-microsoft-com:|application\/(?:vnd\.(?:openxmlformats|ms)-|xml$)|image\/)[\w./+:#-]*$/;
const PART_NAME = /^(?:\/|\.\.\/)?(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app|custom)\.xml|(?:word\/)?(?:(?:charts|diagrams|drawings|theme|ink|media|fonts)\/)?(?:_rels\/)?(?:document|styles|settings|numbering|fontTable|people|footnotes|endnotes|comments(?:Extended|Extensible|Ids)?|header|footer|theme|chart|colors|style|data|layout|quickStyle|drawing|image|font|ink)\d*\.[a-z]{2,5}(?:\.rels)?)$/;
const FONTS = new RegExp(`^(?:${['Times(?: New Roman)?', 'Courier(?: New)?', 'Arial(?: Black| Narrow| Unicode MS)?', 'Helvetica(?: Neue)?', 'Calibri(?: Light)?', 'Cambria(?: Math)?', 'Aptos(?: Display| Narrow| Mono)?', 'Georgia', 'Verdana', 'Tahoma', 'Trebuchet MS',
  'Garamond', 'Century(?: Gothic| Schoolbook)?', 'Book Antiqua', 'Bookman Old Style', 'Palatino(?: Linotype)?', 'Candara', 'Consolas', 'Constantia', 'Corbel', 'Franklin Gothic (?:Book|Medium)', 'Gill Sans(?: MT)?', 'Segoe UI(?: Symbol| Emoji)?',
  'Symbol', 'Wingdings(?: [23])?', 'Webdings', 'Lucida (?:Console|Grande|Sans Unicode)', 'MS (?:Mincho|Gothic|PMincho|PGothic)', 'SimSun', 'Liberation (?:Sans|Serif|Mono)', 'Open Sans', 'Roboto', 'Lato'].join('|')})$`);
// the format's own words that hold a name: Roman, Page, Asia, East and Back
const FORMAT_WORD = /^(?:(?:upper|lower)(?:Roman|Letter)|(?:next|even|odd)Page|nextColumn|(?:major|minor)(?:HAnsi|EastAsia|Bidi|Ascii)|_GoBack)$/;
const GUID = /^\{?[\dA-F]{8}-(?:[\dA-F]{4}-){3}[\dA-F]{12}\}?$/i; // drawn at random: one in thousands spells Ada
const standard = (tag, name, v) => FORMAT_WORD.test(v) || (STRUCTURAL.test(name) || /^(?:\w+:)?uri$/.test(name) ? STANDARD.test(v) || PART_NAME.test(v) || (name === 'Extension' && /^\w{2,5}$/.test(v)) || name === 'mc:Ignorable' || name === 'mc:Requires'
  : /^<Relationship\s/.test(tag) ? name === 'Target' && PART_NAME.test(v)
  : /^<w:(?:lsdException|name|style|pStyle|rStyle|tblStyle|basedOn|next|link|styleLink|numStyleLink|clickAndTypeStyle|defaultTableStyle)\s/.test(tag) ? builtIn(v)
  : /^w:(?:rsid\w*|fill)$|^w14:(?:paraId|textId)$/.test(name) || /^<(?:w:color|w:nsid|w:tmpl|w:rsid\w*|a:srgbClr|a:sysClr)\s/.test(tag) ? /^(?:[\dA-Fa-f]{6}(?:[\dA-Fa-f]{2})?|window(?:Text)?)$/.test(v)
  : /^<w:multiLevelType\s/.test(tag) ? /^(?:single|multi|hybridMulti)[lL]evel$/.test(v)
  : /^<w:compatSetting\s/.test(tag) ? /^(?:compatibilityMode|overrideTableStyleFontSizeAndJustification|enableOpenTypeFeatures|doNotFlipMirrorIndents|differentiateMultirowTableHeaders|useWord2013TrackBottomHyphenation)$/.test(v)
  : /^<w:(?:lang|themeFontLang)\s/.test(tag) ? /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v)
  : /^<(?:w:rFonts|w:font|w:altName|w:sym|a:latin|a:ea|a:cs|a:sym|a:font|a:buFont)\s/.test(tag) && FONTS.test(v));

/**
 * Calls text(t) for each text node and attr(v) for each attribute value (both unescaped); returns the rewritten XML.
 * Schema-named attributes are passed over unless all is set (the read-back sees them; the writer never rewrites them),
 * and so is what is the same in anyone's document, always.
 */
const MEASURE = /^-?\d{1,6}(?:\.\d+)?(?:pt|in|cm|mm|pc|px|%)?$/;
// one lower-case word where nobody reads it is a setting ("paragraph", "before"): Word will not open a file with another
// word there. The writer leaves it, and the read-back, which sees it, refuses the copy if it is a hidden word
const KEYWORD = /^[a-z][A-Za-z\d]*$/;
function eachValue(xml, text, attr, all = false) {
  let last = '';
  return xml.replace(/(<(?:[^<>"']|"[^<"]*"|'[^<']*')*>)|([^<]+)/g, (m, tag, t) => {
    if (t && !all && /^<wp(?:14)?:/.test(last)) return m; // where a picture stands: "center", or a number
    if (t) { const v = unesc(t), out = text(v); return out === v ? m : esc(out); }
    last = tag;
    if (/^<[!?]/.test(tag)) { text(tag); return tag; } // CDATA is seen by the read-back, never rewritten
    return tag.replace(/(\s([\w:.-]+)\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (a, pre, name, dq, sq) => {
      if (!all && STRUCTURAL.test(name)) return a;
      const v = unesc(dq ?? sq);
      if (standard(tag, name, v) || (all && GUID.test(v)) || ((MEASURE.test(v) || (!all && KEYWORD.test(v))) && !shown(tag, name))) return a;
      const out = attr(v);
      return out === v ? a : `${pre}"${escAttr(out)}"`;
    });
  });
}

// Word's own style names, their spaces and case aside ("heading 1", "Heading 1 Char"); any other is a name someone chose
const BUILT_IN = new RegExp(`^(?:${[
  'normal(?:indent|table|web)?', '(?:heading|toc|index)[1-9]', '(?:toc|toa|index|note)heading', '(?:message)?header', 'footer', 'caption', '(?:foot|end)note(?:text|reference)',
  '(?:annotation|comment)(?:text|reference|subject)', 'tableof(?:figures|authorities)', 'envelope(?:address|return)', '(?:line|page)number', 'macro(?:text)?', 'list(?:bullet|number|continue)?[2-5]?',
  '(?:sub)?title', 'closing', 'signature', 'defaultparagraphfont', 'bodytext(?:first)?(?:indent)?[23]?', 'salutation', 'date', 'blocktext', '(?:followed|smart)?hyperlink', 'strong',
  '(?:subtle|intense)?(?:emphasis|reference|quote)', 'documentmap', 'plaintext', 'emailsignature', 'html(?:topofform|bottomofform|acronym|address|cite|code|definition|keyboard|preformatted|sample|typewriter|variable)',
  'nolist', 'outlinelist[1-3]', '1ai', 'articlesection', '111111', 'balloontext', 'placeholdertext', 'nospacing', 'revision', 'listparagraph', 'booktitle', 'bibliography', '(?:unresolved)?mention', 'hashtag', 'smartlink',
  'table(?:grid|theme|normal|simple|classic|colorful|columns|list|3deffects|contemporary|elegant|professional|subtle|web)[1-8]?(?:light)?', 'gridtablelight', 'plaintable[1-5]',
  '(?:light|medium|dark|colorful)(?:shading|list|grid)[1-3]?(?:accent[1-6])?', '(?:grid|list)table[1-7](?:light|dark|colorful)?(?:accent[1-6])?',
].join('|')})(?:char)?$`);
const builtIn = (s) => BUILT_IN.test(s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
/** A style id → the id it has in the copy: Word's own stay, the ones someone named become Sty1, Sty2, ... (Style1 is Word's own first choice) */
function styleIds(xml = '') {
  const map = new Map();
  const kept = new Set([...xml.matchAll(STYLE)].filter(([, , body]) => builtIn(attrOf(body.match(/<w:name\b[^<>]*>/)?.[0] ?? '', 'w:val') ?? '')).map(([, tag]) => attrOf(tag, 'w:styleId')));
  let n = 0;
  const idOf = (id, name = id) => { if (!map.has(id)) { if (!builtIn(name)) do n++; while (kept.has(`Sty${n}`)); map.set(id, builtIn(name) ? id : `Sty${n}`); } return map.get(id); };
  for (const [, tag, body] of xml.matchAll(STYLE)) idOf(attrOf(tag, 'w:styleId') ?? '', attrOf(body.match(/<w:name\b[^<>]*>/)?.[0] ?? '', 'w:val') ?? '');
  return idOf;
}
const STYLE = /<w:style\b([^<>]*)>((?:(?!<\/?w:style\b)[\s\S])*)<\/w:style>/g;
const STYLE_REF = /(<w:(?:pStyle|rStyle|tblStyle|basedOn|next|link|styleLink|numStyleLink|clickAndTypeStyle|defaultTableStyle)\b[^<>]*?\bw:val=)(?:"([^"]*)"|'([^']*)')/g;
// a field that points at a bookmark: REF name, PAGEREF name, HYPERLINK \l "name"
// ponytail: a field code split over several runs keeps the old name, so that cross-reference breaks when Word updates it
const MARK_REF = /(\b(?:PAGE|NOTE)?REF\s+|\\l\s+(?:"|&quot;)?)([\p{L}_][\p{L}\p{N}_]*)/giu;
const attrOf = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)); return m && unesc(m[1] ?? m[2]); };
/** Elements by name, with all they hold. */
const without = (xml, ...tags) => xml.replace(new RegExp(`<(${tags.join('|')})\\b(?:[^<>"']|"[^<"]*"|'[^<']*')*?(?:\\/>|>(?:(?!<\\/?\\1\\b)[\\s\\S])*<\\/\\1>)`, 'g'), '');

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
async function deflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A zip from [[name, bytes], ...], deflated, in the given order. */
export async function zip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const n = enc.encode(name), z = await deflate(data), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 8, 2], [14, crc, 4], [18, z.length, 4], [22, data.length, 4], [26, n.length, 2]].forEach(([o, v, s]) => (s === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true)));
    parts.push(new Uint8Array(h.buffer), n, z);
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 8, 2], [16, crc, 4], [20, z.length, 4], [24, data.length, 4], [28, n.length, 2], [42, offset, 4]].forEach(([o, v, s]) => (s === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true)));
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + z.length;
  }
  const size = central.reduce((s, x) => s + x.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, offset, 4]].forEach(([o, v, s]) => (s === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true)));
  return new Uint8Array(await new Blob([...parts, ...central, new Uint8Array(e.buffer)]).arrayBuffer());
}

/**
 * scrubDocx(bytes, result): result is what scrub() returned for this document's extracted text (with any session).
 * Returns the edited copy's bytes, or throws if a value would survive in it.
 */
export async function scrubDocx(bytes, result) {
  const entries = unzip(bytes);
  if (!entries.has('word/document.xml')) throw new Error('not a Word document');
  // a word the caller listed is looked for in the copy even when the text never showed it
  const values = [...result.entities, ...(result.listed ?? []).filter((t) => !result.entities.some((e) => e.values.includes(t.values[0])))];
  const needles = needlesOf(values);
  // the text the scrub was given, and what it became. A result for another text, or one with no edits, has every value
  // looked for instead, and the copy may hold none
  const given = result.edits ? (await extract(bytes, 'document.docx')).text : '';
  const same = !!result.edits && result.spans.every((s) => given.slice(s.start, s.end) === s.text);
  let scrubbed = '', upTo = 0;
  if (same) { for (const e of result.edits) { scrubbed += given.slice(upTo, e.start) + `[${e.id}]`; upTo = e.end; } scrubbed += given.slice(upTo); }
  const text = same ? linesOf(given, result.edits) : null;
  const own = new Map();
  if (text) for (const [re, label] of [[/^word\/header\d*\.xml$/, 'Header'], [/^word\/footer\d*\.xml$/, 'Footer']]) {
    let at = 0;
    for (const n of [...entries.keys()].filter((x) => re.test(x)).sort(byNumber)) {
      const i = shownPart(xmlPart(await entries.get(n)())) ? text.find(`--- ${label} ---`, at, at) : undefined;
      if (i !== undefined) { own.set(n, i); at = i + 1; }
    }
  }
  const partLines = (name) => {
    const label = { header: 'Header', footer: 'Footer', footnotes: 'Footnotes', endnotes: 'Endnotes', comments: 'Comments' }[name.replace(/^word\/|\d*\.xml$/g, '')];
    const base = !text ? undefined : name === 'word/document.xml' ? 0 : own.get(name) ?? (label && text.find(`--- ${label} ---`, 0, 0));
    return base === undefined ? null : { ...text, base };
  };
  const enc = new TextEncoder();
  // what stands in the text already as a placeholder is left alone: a client may be called ORG
  const ids = new RegExp(`(\\[(?:${result.entities.map((e) => reEsc(e.id)).join('|') || '(?!)'})\\])`);
  const swap = (s) => s.split(ids).map((x, i) => (i % 2 ? x : needles.reduce((t, [re, ph]) => t.replace(re, ph), x))).join('');
  // a value of 2 or 3 bytes turns up by chance in any picture or font, so one that holds such a value is copied empty
  // (Word shows a picture it cannot read as a blank box); longer values refuse the copy below
  const short = needles.flatMap(([, , v]) => [enc.encode(v), utf16le(v), utf16be(v)]).filter((b) => b.length < 4).map(latin1);
  const files = [];
  // a picture's file name is one someone gave it, unless it is the format's own (image1.png)
  const renamed = new Map([...entries.keys()].filter((n) => isMedia(n) && !PART_NAME.test(n)).map((n, i) => [n, n.replace(/[^/]+?(\.\w+)?$/, `image${90000 + i}$1`).toLowerCase()]));
  // bookmarks: Word's own (_Toc123, _Ref123) keep their names; one name in two parts is one bookmark
  const marks = new Map();
  const mark = (s) => { const k = s.toLowerCase(); if (/^_(?:toc|ref|hlk|hlt|goback)\w*$/.test(k)) return s; if (!marks.has(k)) marks.set(k, `Bm${marks.size + 1}`); return marks.get(k); };
  let shapes = 0;
  const idOf = styleIds(entries.has('word/styles.xml') ? xmlPart(await entries.get('word/styles.xml')()) : '');
  for (const [name, read] of entries) {
    if (dropped(name)) continue;
    let data = await read();
    if (!isXml(name)) { const raw = latin1(data); files.push([renamed.get(name) ?? name, !READABLE.test(name) || short.some((b) => raw.includes(b)) ? new Uint8Array(0) : data]); continue; }
    // read in the part's own encoding, written back as UTF-8: the declaration says so
    let xml = xmlPart(data).replace(/^(<\?xml[^>]*?\bencoding\s*=\s*)(["'])[^"']*\2/, '$1"UTF-8"').replace(/<!--(?:(?!<!--)[\s\S])*?-->/g, '');
    // the embedded object, control, chart workbook or custom XML is gone: drop what pointed at it
    xml = without(xml, 'o:OLEObject', 'c:externalData', 'cx:externalData', 'w:control', 'w:altChunk', 'w:dataBinding', 'w15:dataBinding', 'w:smartTagPr', 'w:customXmlPr',
      'w:placeholder', 'w:docPartCategory', 'w15:sectionTitle', 'w:fldData', 'w:permStart', 'w:permEnd', 'w:entryMacro', 'w:exitMacro', 'c:pivotSource', 'o:signatureline', 'w:printerSettings')
      .replace(/\s(?:w:fullDate|o:gfxdata)=(?:"[^"]*"|'[^']*')/g, '')
      // a picture's name is often its file's; its alt text is read, and stays
      .replace(/(<(?:wp:docPr|\w+:cNvPr)\b(?:[^<>"']|"[^<"]*"|'[^<']*')*?\sname=)(?:"[^"]*"|'[^']*')/g, '$1"Obj"')
      .replace(/<\/?w:(?:smartTag|customXml)\b[^<>]*>/g, '').replace(STYLE_REF, (m, pre, dq, sq) => `${pre}"${escAttr(idOf(unesc(dq ?? sq)))}"`);
    if (STORY.test(name)) {
      // finished text is out of the way of the replacing that follows, as one private-use character a run
      const held = [], taken = PRIVATE_USE.test(xml);
      xml = scrubPart(dropHistory(xml), needles, taken ? null : partLines(name), (t) => (held.length < 0x1ffff ? String.fromCodePoint(0xf0000 + held.push(t) - 1) : esc(t)))
        .replace(/(<w:bookmarkStart\b[^<>]*?\sw:name=|<w:hyperlink\b(?:[^<>"']|"[^<"]*"|'[^<']*')*?\sw:anchor=|<w:name\b[^<>]*?\sw:val=)(?:"([^"]*)"|'([^']*)')/g, (m, pre, dq, sq) => `${pre}"${escAttr(mark(unesc(dq ?? sq)))}"`)
        .replace(/<w:instrText\b[^<>]*>[^<]*|\sw:instr=(?:"[^"]*"|'[^']*')/g, (m) => m.replace(MARK_REF, (n, pre, s) => pre + mark(s)))
        .replace(/(<v:(?!shapetype\b)\w+\b(?:[^<>"']|"[^<"]*"|'[^<']*')*?\sid=)(?:"(?!_x0000_)[^"]*"|'[^']*')/g, (m, pre) => `${pre}"Obj${++shapes}"`);
      xml = eachValue(xml, swap, swap);
      files.push([name, enc.encode(held.length ? xml.replace(/[\u{f0000}-\u{10ffff}]/gu, (c) => esc(held[c.codePointAt(0) - 0xf0000])) : xml)]);
      continue;
    } else if (/^word\/(?:charts|diagrams|drawings)\/[^/]*\.xml$/.test(name)) {
      // the cells a chart was drawn from are gone with its workbook; the figures it shows are in the chart
      xml = scrubPart(xml, needles, null).replace(/<(c\w*:(?:f|sqref))\b[^<>]*>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/g, '<$1>Sheet1!$$A$$1</$1>')
        .replace(/\sphldrT=(?:"[^"]*"|'[^']*')/g, '').replace(/(<dgm:(?:title|desc)\b[^<>]*?\sval=)(?:"[^"]*"|'[^']*')/g, '$1""');
    } else if (name === 'word/styles.xml') {
      xml = without(xml, 'w:aliases').replace(STYLE, (m, tag, body) => {
        const to = idOf(attrOf(tag, 'w:styleId') ?? '');
        return `<w:style${tag.replace(/\bw:styleId=(?:"[^"]*"|'[^']*')/, () => `w:styleId="${escAttr(to)}"`)}>${/^Sty\d+$/.test(to) && !builtIn(attrOf(body.match(/<w:name\b[^<>]*>/)?.[0] ?? '', 'w:val') ?? '') ? body.replace(/(<w:name\b[^<>]*?\bw:val=)(?:"[^"]*"|'[^']*')/, (n, pre) => `${pre}"${to.replace('Sty', 'Sty ')}"`) : body}</w:style>`;
      });
    } else if (name === 'word/settings.xml') {
      xml = without(xml, 'w:mailMerge', 'w:attachedTemplate', 'w:docVars', 'w:captions', 'w:attachedSchema', 'w:smartTagType', 'w:saveThroughXslt', 'sl:schemaLibrary');
    } else if (name === 'word/numbering.xml') {
      xml = without(xml, 'w:name');
    } else if (/^word\/theme\/[^/]*\.xml$/.test(name)) {
      // a theme's font for each script is one list in every document: left out, so a client named Latha is not in it
      xml = xml.replace(/(\sname=)(?:"[^"]*"|'[^']*')/g, '$1"Office"').replace(/<a:font\b[^<>]*\/>/g, '');
    } else if (/^word\/people\.xml$/.test(name)) {
      xml = without(xml, 'w15:presenceInfo').replace(/\b(w|w15):author\s*=\s*(?:"[^"]*"|'[^']*')/g, '$1:author="Reviewer"');
    } else if (/\.rels$/.test(name)) {
      xml = xml.replace(/<Relationship\b[^<>]*>/g, (rel) => {
        const t = attrOf(rel, 'Target') ?? '', to = (target) => rel.replace(/\bTarget\s*=\s*(?:"[^"]*"|'[^']*')/, () => `Target="${escAttr(target)}"`);
        if (/^#./.test(t)) return to(`#${mark(t.slice(1))}`); // a picture that links to a bookmark
        if (attrOf(rel, 'TargetMode') !== 'External') { const part = partOf(name, t), as = renamed.get(decodeURIComponent(part)); return dropped(part) ? '' : as ? to(`/${as}`) : rel; }
        // outside the file, only a link in the text to the web or a mailbox stays: a linked workbook, picture or template
        // is a path on someone's computer
        return /^word\/_rels\//.test(name) && /hyperlink$/.test(attrOf(rel, 'Type') ?? '') && /^(?:https?:|mailto:|tel:)/i.test(t) ? rel : to('#');
      })
        // a link to mailto:maria@… or a client's site points nowhere in the copy
        .replace(/\bTarget="([^"]*)"/g, (m, t) => (!PART_NAME.test(t) && needles.some(([re]) => (re.lastIndex = 0, re.test(unesc(t)))) ? 'Target="#"' : m));
    } else if (name === '[Content_Types].xml') {
      xml = xml.replace(/<Override\b[^<>]*>/g, (m) => { const p = m.match(/\bPartName="\/?([^"]*)"/)?.[1]; return p != null && dropped(p) ? '' : renamed.has(p) ? m.replace(p, renamed.get(p)) : m; });
    } else if (name === 'docProps/core.xml') {
      // nothing but dates and the revision number stays
      xml = xml.replace(/<((?:[\w.-]+:)?(?:creator|lastModifiedBy|title|subject|keywords|description|category|contentStatus|version|identifier))((?:\s[^<>]*)?)>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/g, '<$1$2></$1>');
    } else if (name === 'docProps/app.xml') {
      xml = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"/>'; // company, manager, template, links
    }
    if (name === 'docProps/custom.xml') xml = xml.replace(/\slinkTarget=(?:"[^"]*"|'[^']*')/g, '');
    // then every text node and attribute value in every part: alt text, titles of parts, SmartArt, chart labels
    xml = eachValue(xml, swap, swap);
    // a property that was a number or a date is text once a placeholder stands in it
    if (name === 'docProps/custom.xml') xml = xml.replace(/<vt:(?!lpw?str\b)(\w+)>([^<]*\[[^<]*)<\/vt:\1>/g, '<vt:lpwstr>$2</vt:lpwstr>');
    files.push([name, enc.encode(xml)]);
  }
  const out = await zip(files);
  // read the copy back the way an AI tool would, and every part of it raw; refuse it if any value is still there
  const seen = [(await extract(out, 'copy.docx')).text];
  const binary = []; // the parts copied as they are, one byte a character
  for (const [name, read] of unzip(out)) {
    if (!PART_NAME.test(name)) seen.push(name);
    const raw = await read();
    let xml;
    if (isXml(name)) xml = xmlPart(raw);
    else {
      binary.push(latin1(raw).replace(/Copyright \(c\) 1998 Hewlett-Packard Company/g, '')); // in the sRGB profile most photos carry
      // a picture that is text (an SVG) is read as XML too: '&#77;aria' or <tspan>s are a name to whoever draws it
      try { xml = xmlPart(raw); } catch { continue; }
    }
    // every attribute value, schema names too, as written and with %-escapes decoded (a link's query string)
    const attr = (v) => (seen.push(v, unpct(v), unpct(v.replace(/\+/g, ' '))), v);
    const nodes = [], text = (t) => (nodes.push(t), t);
    // the text of a part a person reads, a paragraph at a time: "Jan" is not in "January" because the word is two runs.
    // What stands outside the runs, and every text node of the other parts, is read on its own, and those joined up too
    if (STORY.test(name)) {
      eachValue(xml, (t) => t, attr, true);
      for (const p of xml.split(/<\/?[wa]:p\b[^<>]*>/)) {
        seen.push(unesc(p.replace(MARKS, (m, tag) => MARK[tag]).replace(/<\/?w:instrText\b[^<>]*>/g, ' ').replace(/<[^<>]*>/g, '')));
        eachValue(p.replace(/<(w:t|a:t)(?:\s[^<>]*)?>[^<]*<\/\1>/g, ''), text, (v) => v);
      }
      seen.push(...nodes);
    } else {
      eachValue(xml, text, attr, true);
      seen.push(...nodes, nodes.join(''));
    }
    // CDATA and instructions to a program, and in a part with names from outside the format, the names too
    seen.push(...(xml.match(/<!\[CDATA\[(?:(?!\]\]>)[\s\S])*|<(?:!(?!\[CDATA)|\?(?!xml\s))[^<>]*>/g) ?? []));
    if ([...xml.matchAll(/\sxmlns(?::[\w.-]+)?\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].some((m) => !/^$/.test(m[1] ?? m[2]) && !STANDARD.test(m[1] ?? m[2]))) seen.push(xml);
  }
  // a picture or font with a value in its bytes (text after the image's end, metadata), as UTF-8 or UTF-16 either
  // way round
  const inBinary = (v) => [enc.encode(v), utf16le(v), utf16be(v)].some((b) => binary.some((p) => p.includes(latin1(b))));
  // a word the scrubbed text still holds ("termination", though TERMINATION was hidden) may be in the copy too, as often
  const times = (re, s) => { re.lastIndex = 0; return s.match(re)?.length ?? 0; };
  const over = (count, of) => count(seen[0]) > of || (!of && seen.some((s) => count(s)));
  const left = needles.filter(([re, , v]) => over((s) => times(re, s), times(re, scrubbed)) || inBinary(v));
  // and everything read, folded as the text's leak gate folds it: another case or width, a look-alike letter, an
  // invisible mark, no space between the words (Word's styleId for a style named "Teche Partners" is TechePartners).
  // One pass over all of it, kept apart by a letter and more than three separators so nothing joins across.
  const idOfWord = new Map();
  const words = (s) => { const n = new Map(); for (const h of leaksIn(s, values)) { const w = h.text.replace(/[^\p{L}\p{N}]/gu, ''); n.set(w, (n.get(w) ?? 0) + 1); idOfWord.set(w, values[h.entity]?.id); } return n; };
  const before = words(scrubbed), body = words(seen[0]);
  const folded = [...words(seen.join('\n\n\n\nx\n\n\n\n')).keys()].filter((w) => !before.has(w) || body.get(w) > before.get(w));
  if (result.edits && result.text != null) { const set = (t) => new Set(t.match(/[\p{L}\p{N}]{2,}/gu)), kept = set(result.text), now = set(seen[0]); for (const w of set(given)) if (!kept.has(w) && now.has(w)) folded.push(w); }
  // by placeholder, never by value: an AI tool may be the one reading this message
  const held = [...new Set([...left.map(([, p]) => p.slice(1, -1)), ...folded.map((w) => idOfWord.get(w))])].filter(Boolean);
  if (left.length || folded.length) throw new Error(`the edited copy still held ${left.length || folded.length} value(s)${held.length ? ` (${held.slice(0, 8).join(', ')})` : ''}, so it was not written`);
  return out;
}
