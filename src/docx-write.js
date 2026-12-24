// An edited copy of a Word document, with every value a scrub found replaced by its placeholder in place, so the
// formatting, tables and layout stay. It covers the body, headers, footers, footnotes, endnotes, comments and link
// targets. Tracked deletions are dropped and insertions accepted (old text and change authors would otherwise ride
// along), and the author, editor, company and manager are cleared from the file's properties. Every other XML
// part has its text and attribute values scrubbed; parts nothing here can check (building blocks, custom XML,
// embedded files, the thumbnail, any file but pictures, fonts and recordings) are left out. The copy is read back,
// every part of it: XML in full (schema-named attributes too), a picture that reads as text (an SVG) as XML, and
// the bytes of pictures and fonts as UTF-8 and UTF-16 in either byte order, and every value folded as the text's leak
// gate folds it (TECHE PARTNERS, TechePartners). If any value survived, no file is returned. Parts are read in their own encoding (UTF-16 too) and
// written as UTF-8; a part that cannot be decoded refuses the copy. Runs in Node and browsers.
import { unzip, extract, xmlPart } from './docs.js';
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
  list.sort((a, b) => b[0].length - a[0].length);
  return list.map(([v, p]) => [new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(v)}(?![\\p{L}\\p{N}])`, 'gu'), p, v]);
}

/** Replace inside one WordprocessingML or DrawingML part (a chart, SmartArt), paragraph by paragraph, across run boundaries. */
function scrubPart(xml, needles) {
  const runs = []; // { a, b: the inner text's offsets in xml, text, para }
  const stack = [];
  let next = 0;
  // w:t is text; w:instrText is a field code, which can hold a link: HYPERLINK "mailto:maria@…". Every pattern in
  // this file stays linear as docs.js's do: attributes are [^<>]*, a body stops at the next tag of its own name.
  for (const m of xml.matchAll(/<[wa]:p\b[^<>]*\/>|<[wa]:p\b[^<>]*>|<\/[wa]:p>|<(w:t|w:instrText|a:t)(?:\s[^<>]*)?>((?:(?!<\/?(?:w:t|w:instrText|a:t)\b)[\s\S])*)<\/\1>/g)) {
    if (m[1]) {
      const a = m.index + m[0].indexOf('>') + 1;
      runs.push({ a, b: a + m[2].length, open: [m.index, a], text: unesc(m[2]), para: stack.at(-1) ?? -1 });
    } else if (m[0][1] === '/') stack.pop();
    else if (!m[0].endsWith('/>')) stack.push(next++);
  }
  const byPara = new Map();
  for (const r of runs) { if (!byPara.has(r.para)) byPara.set(r.para, []); byPara.get(r.para).push(r); }
  for (const rs of byPara.values()) {
    const full = rs.map((r) => r.text).join('');
    if (!full.trim()) continue;
    const owner = []; // char index → [run, offset]
    rs.forEach((r) => { for (let k = 0; k < r.text.length; k++) owner.push([r, k]); });
    const cut = new Uint8Array(full.length);
    const put = new Map(); // char index → placeholder
    for (const [re, ph] of needles) {
      re.lastIndex = 0;
      for (const m of full.matchAll(re)) {
        const a = m.index, b = a + m[0].length;
        if (cut.subarray(a, b).some(Boolean)) continue; // a longer value already took it
        cut.fill(1, a, b);
        put.set(a, ph);
      }
    }
    if (!put.size) continue;
    for (const r of rs) r.out = '';
    for (let i = 0; i < full.length; i++) {
      const [r] = owner[i];
      if (put.has(i)) r.out += put.get(i);
      if (!cut[i]) r.out += full[i];
    }
    for (const r of rs) r.changed = r.out !== r.text;
  }
  // write back from the end, so earlier offsets stay right
  for (const r of [...runs].reverse()) {
    if (!r.changed) continue;
    const tag = xml.slice(r.open[0], r.open[1]);
    const preserved = /^<a:|xml:space=/.test(tag) ? tag : tag.replace(/^<w:(t|instrText)/, '<w:$1 xml:space="preserve"');
    xml = xml.slice(0, r.open[0]) + preserved + esc(r.out) + xml.slice(r.b);
  }
  return xml;
}

function dropHistory(xml) {
  return xml
    .replace(/<w:del\b[^<>]*>(?:(?!<\/?w:del\b)[\s\S])*<\/w:del>/g, '')
    .replace(/<w:moveFrom\b[^<>]*>(?:(?!<\/?w:moveFrom\b)[\s\S])*<\/w:moveFrom>/g, '')
    .replace(/<\/?w:(?:ins|moveTo)\b[^<>]*>/g, '')
    .replace(/<w:(rPr|pPr|sectPr|tblPr|trPr|tcPr|tblGridChange|numberingChange)Change\b[^<>]*(?:\/>|>(?:(?!<\/?w:\1Change\b)[\s\S])*<\/w:\1Change>)/g, '')
    .replace(/\bw:author="[^"]*"/g, 'w:author="Reviewer"')
    .replace(/\bw:initials="[^"]*"/g, 'w:initials="R"');
}

// left out of the copy: glossary (building blocks), custom XML (content-control data), embedded files and controls,
// add-ins' saved settings, the thumbnail, and any part that is neither XML nor a picture, font or recording Word shows (a .txt in word/media)
const DROP = /^(?:word\/glossary\/|customXml\/|word\/embeddings\/|word\/activeX\/|word\/webextensions\/|docProps\/thumbnail\.)/i;
const isXml = (name) => /\.(?:xml|rels|vml)$/i.test(name);
const MEDIA = /^word\/(?:media|fonts)\/[^/]+\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|emz|wmz|svg|webp|wdp|jxr|ico|odttf|ttf|otf|fntdata|wav|mp3|m4a|wma|mp4|wmv|avi|mov)$/i;
const dropped = (name) => DROP.test(name) || (!isXml(name) && !MEDIA.test(name));
// a rels file's target, as a name in the zip
const partOf = (rels, target) => new URL(target, `http://x/${rels.replace(/_rels\/[^/]*$/, '')}`).pathname.slice(1);
// schema names, never document content
const STRUCTURAL = /^(?:xmlns(?::.*)?|Type|ContentType|PartName|Extension|mc:\w+)$/;

/**
 * Calls text(t) for each text node and attr(v) for each attribute value (both unescaped); returns the rewritten XML.
 * Schema-named attributes are passed over unless all is set (the read-back sees them; the writer never rewrites them).
 */
function eachValue(xml, text, attr, all = false) {
  return xml.replace(/(<(?:[^<>"']|"[^<"]*"|'[^<']*')*>)|([^<]+)/g, (m, tag, t) => {
    if (t) { const v = unesc(t), out = text(v); return out === v ? m : esc(out); }
    if (/^<[!?]/.test(tag)) { text(tag); return tag; } // CDATA is seen by the read-back, never rewritten
    return tag.replace(/(\s([\w:.-]+)\s*=\s*)(?:"([^"]*)"|'([^']*)')/g, (a, pre, name, dq, sq) => {
      if (!all && STRUCTURAL.test(name)) return a;
      const v = unesc(dq ?? sq), out = attr(v);
      return out === v ? a : `${pre}"${escAttr(out)}"`;
    });
  });
}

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
  const needles = needlesOf(result.entities);
  const enc = new TextEncoder();
  const swap = (s) => needles.reduce((t, [re, ph]) => t.replace(re, ph), s);
  // a value of 2 or 3 bytes turns up by chance in any picture or font, so one that holds such a value is copied empty
  // (Word shows a picture it cannot read as a blank box); longer values refuse the copy below
  const short = needles.flatMap(([, , v]) => [enc.encode(v), utf16le(v), utf16be(v)]).filter((b) => b.length < 4).map(latin1);
  const files = [];
  for (const [name, read] of entries) {
    if (dropped(name)) continue;
    let data = await read();
    if (!isXml(name)) { const raw = latin1(data); files.push([name, short.some((b) => raw.includes(b)) ? new Uint8Array(0) : data]); continue; }
    // read in the part's own encoding, written back as UTF-8: the declaration says so
    let xml = xmlPart(data).replace(/^(<\?xml[^>]*?\bencoding\s*=\s*)(["'])[^"']*\2/, '$1"UTF-8"').replace(/<!--(?:(?!<!--)[\s\S])*?-->/g, '')
      // the embedded object, control or chart workbook is gone: drop what pointed at it
      .replace(/<(o:OLEObject|c:externalData|w:control)\b(?:[^<>"']|"[^<"]*"|'[^<']*')*?(?:\/>|>(?:(?!<\/?\1\b)[\s\S])*<\/\1>)/g, '');
    if (/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments\w*)\.xml$/.test(name)) {
      xml = scrubPart(dropHistory(xml), needles);
    } else if (/^word\/(?:charts|diagrams|drawings)\/[^/]*\.xml$/.test(name)) {
      xml = scrubPart(xml, needles);
    } else if (/^word\/people\.xml$/.test(name)) {
      xml = xml.replace(/\b(w|w15):author="[^"]*"/g, '$1:author="Reviewer"').replace(/<w15:presenceInfo\b[^<>]*\/>/g, '');
    } else if (/\.rels$/.test(name)) {
      xml = xml.replace(/<Relationship\b[^<>]*>/g, (rel) => {
        const t = rel.match(/\bTarget="([^"]*)"/)?.[1];
        return t != null && !/\bTargetMode="External"/.test(rel) && dropped(partOf(name, unesc(t))) ? '' : rel;
      })
        // a link to mailto:maria@… or a client's site points nowhere in the copy
        .replace(/\bTarget="([^"]*)"/g, (m, t) => (needles.some(([re]) => (re.lastIndex = 0, re.test(unesc(t)))) ? 'Target="#"' : m));
    } else if (name === '[Content_Types].xml') {
      xml = xml.replace(/<Override\b[^<>]*>/g, (m) => { const p = m.match(/\bPartName="\/?([^"]*)"/)?.[1]; return p != null && dropped(p) ? '' : m; });
    } else if (name === 'docProps/core.xml') {
      xml = xml.replace(/<(dc:creator|cp:lastModifiedBy|dc:title|dc:subject|cp:keywords|dc:description|cp:category)>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/g, '<$1></$1>');
    } else if (name === 'docProps/app.xml') {
      xml = xml.replace(/<(Company|Manager|HyperlinkBase)>(?:(?!<\/?\1\b)[\s\S])*<\/\1>/g, '<$1></$1>');
    }
    // then every text node and attribute value in every part: alt text, titles of parts, SmartArt, chart labels
    files.push([name, enc.encode(eachValue(xml, swap, swap))]);
  }
  const out = await zip(files);
  // read the copy back the way an AI tool would, and every part of it raw; refuse it if any value is still there
  const seen = [(await extract(out, 'copy.docx')).text];
  const binary = []; // the parts copied as they are, one byte a character
  for (const [name, read] of unzip(out)) {
    seen.push(name);
    const raw = await read();
    let xml;
    if (isXml(name)) xml = xmlPart(raw);
    else {
      binary.push(latin1(raw));
      // a picture that is text (an SVG) is read as XML too: '&#77;aria' or <tspan>s are a name to whoever draws it
      try { xml = xmlPart(raw); } catch { continue; }
    }
    const nodes = [];
    // every attribute value, schema names too, as written and with %-escapes decoded (a link's query string)
    eachValue(xml, (t) => (nodes.push(t), t), (v) => (seen.push(v, unpct(v), unpct(v.replace(/\+/g, ' '))), v), true);
    seen.push(xml, ...nodes, nodes.join(''));
  }
  // a picture or font with a value in its bytes (text after the image's end, metadata), as UTF-8 or UTF-16 either
  // way round
  const inBinary = (v) => [enc.encode(v), utf16le(v), utf16be(v)].some((b) => binary.some((p) => p.includes(latin1(b))));
  const left = needles.filter(([re, , v]) => seen.some((s) => (re.lastIndex = 0, re.test(s))) || inBinary(v));
  // and everything read, folded as the text's leak gate folds it: another case or width, a look-alike letter, an
  // invisible mark, no space between the words (Word's styleId for a style named "Teche Partners" is TechePartners).
  // One pass over all of it, kept apart by a letter and more than three separators so nothing joins across.
  const folded = leaksIn(seen.join('\n\n\n\nx\n\n\n\n'), result.entities);
  if (left.length || folded.length) throw new Error(`the edited copy still held ${left.length || folded.length} value(s), so it was not written`);
  return out;
}
