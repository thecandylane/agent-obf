// Redaction for PDFs, for good. Poppler gives every word with its box (pdftotext -bbox-layout); the scrub runs on
// that text; each page is rasterized (pdftoppm) and every word that holds a found value is painted black; the pages
// are written back as an image-only PDF. Nothing of the original survives except pixels: no text layer, metadata,
// annotations, form fields, attachments or hidden text (white text, text under images, text off the page).
// It fails closed: a page with no readable text (a scan) stops it, and so does any text left in the output.
// Text that is itself an image (a scan, a logo, a signature) is not read, so it is not redacted: check those pages.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

export const POPPLER = 'poppler: brew install poppler, apt install poppler-utils, or scoop install poppler on Windows';
const run = (cmd, args, opts = {}) => {
  try { return execFileSync(cmd, args, { maxBuffer: 1 << 30, ...opts }); } catch (e) {
    // Git for Windows brings Xpdf's pdftotext, which gives no word boxes and comes first in Git Bash
    if (/xpdfreader/i.test(e.stderr)) throw new Error(`this ${cmd} is Xpdf's, and redacting a PDF needs the one from poppler, first on the PATH (${POPPLER}; in Git Bash, Git's own comes first, so use PowerShell)`);
    throw new Error(e.code === 'ENOENT' ? `redacting a PDF needs ${cmd} (${POPPLER})` : `${cmd} failed: ${e.stderr?.toString().trim() || e.message}`);
  }
};
const unxml = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()] ?? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)));

/** Every word on every page with its box (PDF points, origin top left), and the text the scrub reads. */
export function pdfWords(path) {
  const xml = run('pdftotext', ['-bbox-layout', '-enc', 'UTF-8', path, '-']).toString('utf8');
  const pages = [], words = [];
  let text = '';
  for (const pm of xml.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    const page = { width: +pm[1], height: +pm[2], words: 0 };
    for (const block of pm[3].matchAll(/<block[^>]*>([\s\S]*?)<\/block>/g)) {
      for (const line of block[1].matchAll(/<line[^>]*>([\s\S]*?)<\/line>/g)) {
        for (const w of line[1].matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/g)) {
          const t = unxml(w[5]);
          if (text && !/\s$/.test(text)) text += ' ';
          words.push({ page: pages.length, x0: +w[1], y0: +w[2], x1: +w[3], y1: +w[4], start: text.length, end: text.length + t.length });
          text += t;
          page.words++;
        }
        text += '\n';
      }
      text += '\n';
    }
    text += '\f';
    pages.push(page);
  }
  return { pages, words, text };
}

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words to black out: every span the scrub replaced, and every other mention of a replaced value (as the leak gate does). */
export function wordsToRedact(doc, result) {
  const ranges = result.spans.map((s) => [s.start, s.end]);
  for (const v of new Set(Object.values(result.key.map)))
    for (const m of doc.text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${reEsc(v).replace(/\\? /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'giu'))) ranges.push([m.index, m.index + m[0].length]);
  const hit = new Set();
  for (const [a, b] of ranges) {
    let any = false;
    for (const [i, w] of doc.words.entries()) if (w.start < b && w.end > a) { hit.add(i); any = true; }
    if (!any && b > a && doc.text.slice(a, b).trim()) throw new Error(`a found value is not on any word box (offset ${a}); nothing was written`);
  }
  return [...hit].map((i) => doc.words[i]);
}

function readPpm(buf) {
  const head = buf.toString('latin1', 0, 64).match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  if (!head) throw new Error('pdftoppm gave an image this reader does not know');
  return { w: +head[1], h: +head[2], rgb: buf.subarray(head[0].length) };
}

/** A PDF of one RGB image per page, each page the size (in points) of the original. */
export function imagePdf(pages) {
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const offsets = [];
  let size = parts[0].length;
  const obj = (n, body) => { offsets[n] = size; const b = Buffer.concat([Buffer.from(`${n} 0 obj\n`), ...(Array.isArray(body) ? body : [Buffer.from(body)]), Buffer.from('\nendobj\n')]); parts.push(b); size += b.length; };
  const n = pages.length;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((p, i) => {
    const [pg, im, ct] = [3 + i * 3, 4 + i * 3, 5 + i * 3];
    const W = p.width.toFixed(2), H = p.height.toFixed(2);
    obj(pg, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>`);
    const data = deflateSync(p.rgb, { level: 9 });
    obj(im, [Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);
    const c = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(ct, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
  });
  const count = 3 + n * 3;
  const xref = [`xref\n0 ${count}\n0000000000 65535 f \n`, ...offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/**
 * redactPdf(path, doc, result, { dpi }) → { pdf: Buffer, boxes, pages }. `doc` is pdfWords(path) and `result` the
 * scrub of doc.text. Throws, writing nothing, on a page without readable text unless allowImagePages is set.
 */
export function redactPdf(path, doc, result, { dpi = 150, allowImagePages = false, pad = 1.5 } = {}) {
  const empty = doc.pages.map((p, i) => (p.words ? 0 : i + 1)).filter(Boolean);
  if (empty.length && !allowImagePages) throw new Error(`page(s) ${empty.join(', ')} have no readable text (scanned?); their text cannot be found or redacted. Nothing was written. --allow-image-pages to go ahead anyway`);
  const boxes = wordsToRedact(doc, result);
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-pdf-'));
  try {
    run('pdftoppm', ['-r', String(dpi), path, join(dir, 'p')]);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ppm')).sort((a, b) => +a.match(/(\d+)\.ppm$/)[1] - +b.match(/(\d+)\.ppm$/)[1]);
    if (files.length !== doc.pages.length) throw new Error(`pdftoppm made ${files.length} page(s), pdftotext read ${doc.pages.length}`);
    const pages = files.map((f, i) => {
      const img = readPpm(readFileSync(join(dir, f)));
      const sx = img.w / doc.pages[i].width, sy = img.h / doc.pages[i].height;
      for (const b of boxes.filter((x) => x.page === i)) {
        const x0 = Math.max(0, Math.floor((b.x0 - pad) * sx)), x1 = Math.min(img.w, Math.ceil((b.x1 + pad) * sx));
        const y0 = Math.max(0, Math.floor((b.y0 - pad) * sy)), y1 = Math.min(img.h, Math.ceil((b.y1 + pad) * sy));
        for (let y = y0; y < y1; y++) img.rgb.fill(0, (y * img.w + x0) * 3, (y * img.w + x1) * 3);
      }
      return { ...img, width: doc.pages[i].width, height: doc.pages[i].height };
    });
    const pdf = imagePdf(pages);
    // read it back: an image-only PDF has no text at all
    const check = join(dir, 'out.pdf');
    writeFileSync(check, pdf);
    const left = run('pdftotext', ['-enc', 'UTF-8', check, '-']).toString('utf8').trim();
    if (left) throw new Error('the redacted PDF still holds text; nothing was written');
    return { pdf, boxes: boxes.length, pages: pages.length, imagePages: empty };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
