import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrub } from '../src/node.js';
import { pdfWords, redactPdf } from '../src/pdf-redact.js';

const hasPoppler = (() => { try { execFileSync('pdftoppm', ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } })();

// a one-page text PDF in Helvetica, with metadata and a hidden white line, made by hand
function textPdf(lines) {
  const body = lines.map(([y, t, white]) => `BT ${white ? '1 1 1 rg ' : ''}/F1 12 Tf 72 ${y} Td (${t}) Tj ET`).join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
    '<< /Author (Maria Thibodeaux) /Title (Egret retainer) >>'];
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return out;
}

test('PDF redaction: words blacked out, no text, metadata or hidden text left', { skip: !hasPoppler && 'poppler not installed' }, () => {
  const t = mkdtempSync(join(tmpdir(), 'agent-obf-pdf-test-'));
  const src = join(t, 'memo.pdf');
  writeFileSync(src, textPdf([[700, 'Memo for Dr. Maria Thibodeaux at Egret Energy LLC.'], [680, 'Wire the retainer to acct 4471920385 by Friday.'], [660, 'Maria will sign.'], [640, 'hidden note for Remy Guidry', true]]));
  const doc = pdfWords(src);
  assert.match(doc.text, /Maria Thibodeaux/);
  const r = scrub(doc.text);
  const { pdf, boxes } = redactPdf(src, doc, r);
  assert.ok(boxes >= 6, `boxes: ${boxes}`);
  const out = join(t, 'out.pdf');
  writeFileSync(out, pdf);
  assert.equal(execFileSync('pdftotext', [out, '-']).toString().trim(), '');
  for (const v of ['Thibodeaux', 'Egret', '4471920385', 'Remy', 'Author']) assert.ok(!pdf.includes(Buffer.from(v)), v);
  // the pixels: the middle of "Thibodeaux" is black, the middle of "Memo" is not all black
  execFileSync('pdftoppm', ['-r', '72', '-gray', out, join(t, 'g')]);
  const pgm = execFileSync('cat', [join(t, 'g-1.pgm')]);
  const [, w] = pgm.toString('latin1', 0, 40).match(/^P5\s+(\d+)\s+(\d+)\s+255\s/);
  const data = pgm.subarray(pgm.length - w * 792);
  const word = (name) => doc.words.find((x) => doc.text.slice(x.start, x.end).startsWith(name));
  const dark = (b) => { let d = 0, n = 0; for (let y = Math.ceil(b.y0) + 2; y < b.y1 - 2; y++) for (let x = Math.ceil(b.x0) + 1; x < b.x1 - 1; x++) { n++; if (data[y * w + x] < 40) d++; } return d / n; };
  assert.ok(dark(word('Thibodeaux')) > 0.95, 'Thibodeaux covered');
  assert.ok(dark(word('4471920385')) > 0.95, 'account covered');
  assert.ok(dark(word('Memo')) < 0.6, 'Memo left readable');
});

test('PDF redaction refuses a page with no readable text', { skip: !hasPoppler && 'poppler not installed' }, () => {
  const t = mkdtempSync(join(tmpdir(), 'agent-obf-pdf-test-'));
  const src = join(t, 'scan.pdf');
  writeFileSync(src, textPdf([]));
  const doc = pdfWords(src);
  assert.throws(() => redactPdf(src, doc, scrub(doc.text)), /no readable text/);
});

test('the command line reads a PDF', { skip: !hasPoppler && 'poppler not installed' }, () => {
  const file = join(mkdtempSync(join(tmpdir(), 'agent-obf-')), 'memo.pdf');
  writeFileSync(file, textPdf([[700, 'Dr. Maria Thibodeaux of Egret Energy LLC called.']]), 'latin1');
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url)), 'scrub', file, '--redact', '--detectors', 'none'], { encoding: 'utf8', stdio: 'pipe' });
  assert.match(out, /Dr\. \[PERSON\] of \[ORG\] called\./);
});

test('Xpdf\'s pdftotext, which Git for Windows brings, is named in the error instead of its usage page', { skip: process.platform === 'win32' && 'a shell script stands in for it' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-')), path = process.env.PATH;
  writeFileSync(join(dir, 'pdftotext'), '#!/bin/sh\necho "pdftotext version 4.06 [www.xpdfreader.com]" >&2\necho "Usage: pdftotext [options]" >&2\nexit 99\n');
  chmodSync(join(dir, 'pdftotext'), 0o755);
  process.env.PATH = dir + delimiter + path;
  try { assert.throws(() => pdfWords('x.pdf'), (e) => /this pdftotext is Xpdf's/.test(e.message) && !/Usage/.test(e.message)); } finally { process.env.PATH = path; }
});
