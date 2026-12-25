// The second Strix pentest (November 2026): the hook's copy names (#15), scan's unreadable files (#16), the xlsx
// reader's cell bounds (#18), the session lock (#19), the WAV header (#20) and the pinned weights at load (#21).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract } from '../src/docs.js';
import { zip } from '../src/docx-write.js';
import { withSession, sessionDir } from '../src/guard.js';
import { decodeWav } from '../src/transcribe.js';
import { MODELS, loadDetector } from '../src/detect/models.js';

const t = mkdtempSync(join(tmpdir(), 'agent-obf-r2-'));

test('#15: no part of the original path reaches the hook\'s output or the copy\'s name', { skip: process.platform === 'win32' && 'the folder guard does not run on Windows' }, () => {
  const dir = join(t, 'clients', 'Cocodrie Holdings');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.agent-obf.json'), '{}');
  const doc = join(dir, 'Maria_Thibodeaux_intake.txt');
  writeFileSync(doc, 'Dr. Maria Thibodeaux, SSN 123-45-6789.\n');
  const out = execFileSync('node', [fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url))], {
    input: JSON.stringify({ session_id: 's1', cwd: t, tool_name: 'Read', tool_input: { file_path: doc } }),
    env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') },
  }).toString();
  const o = JSON.parse(out).hookSpecificOutput;
  assert.equal(o.permissionDecision, 'allow');
  assert.match(o.updatedInput.file_path, /\/files\/[0-9a-f]+\.txt$/);
  assert.ok(!/Cocodrie|Thibodeaux|intake|clients/.test(JSON.stringify(o)), JSON.stringify(o));
});

test('#16: scan reports a file it cannot read and does not pass the gate', () => {
  const repo = join(t, 'scan');
  mkdirSync(repo);
  writeFileSync(join(repo, 'notes.docx'), 'Client: Teche Partners. Dr. Maria Thibodeaux\n');
  const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
  const r = spawnSync('node', [cli, 'scan', repo], { encoding: 'utf8', env: { ...process.env, HOME: t } });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /could not read .*notes\.docx/);
  assert.equal(spawnSync('node', [cli, 'scan', repo, '--skip-unreadable'], { encoding: 'utf8', env: { ...process.env, HOME: t } }).status, 0);
});

test('#16: an out-of-range character reference reads as U+FFFD, not an error', async () => {
  const { text } = await extract(new TextEncoder().encode('<html><body>Maria Thibodeaux &#x110000;</body></html>'), 'a.html');
  assert.equal(text, 'Maria Thibodeaux �');
});

const enc = new TextEncoder();
const xlsx = (cells) => zip([
  ['[Content_Types].xml', enc.encode('<?xml version="1.0"?><Types/>')],
  ['xl/workbook.xml', enc.encode('<workbook xmlns:r="r"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')],
  ['xl/_rels/workbook.xml.rels', enc.encode('<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>')],
  ['xl/worksheets/sheet1.xml', enc.encode(`<worksheet><sheetData>${cells}</sheetData></worksheet>`)],
]);

test('#18: a cell reference past the sheet\'s width or a sheet past the cell bound is refused', async () => {
  const one = (ref) => `<row r="1"><c r="${ref}" t="inlineStr"><is><t>Maria Thibodeaux</t></is></c></row>`;
  assert.match((await extract(await xlsx(one('C1')), 'a.xlsx')).text, /^--- Sheet: Sheet1 ---\n,,Maria Thibodeaux$/);
  await assert.rejects(extract(await xlsx(one('ZZZZZ1')), 'a.xlsx'), /column/);
  // every row at the last column: 16,384 cells a row, so 700 rows pass ten million
  await assert.rejects(extract(await xlsx(Array.from({ length: 700 }, (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"><v>1</v></c></row>`).join('')), 'a.xlsx'), /cells/);
});

test('#19: a live holder\'s lock is never taken; the wait fails closed', async () => {
  process.env.AGENT_OBF_HOME = join(t, 'lockhome');
  const dir = sessionDir('held');
  mkdirSync(join(dir, 'lock'));
  writeFileSync(join(dir, 'lock', 'pid'), String(process.pid)); // this process is alive
  const old = new Date(Date.now() - 120000);
  utimesSync(join(dir, 'lock'), old, old);
  let ran = false;
  await assert.rejects(withSession(dir, () => { ran = true; return { session: {}, key: {} }; }, { wait: 500 }), /locked/);
  assert.equal(ran, false);
});

test('#19: a lock whose holder has died is taken at once', async () => {
  const dir = sessionDir('dead');
  const dead = spawnSync('node', ['-e', '']).pid;
  mkdirSync(join(dir, 'lock'));
  writeFileSync(join(dir, 'lock', 'pid'), String(dead));
  const t0 = Date.now();
  await withSession(dir, () => ({ session: { entities: [] }, key: {} }), { wait: 5000 });
  assert.ok(Date.now() - t0 < 1000);
});

function wav({ rate = 16000, ch = 1, bits = 16, frames = 1000 }) {
  const dataLen = frames * ch * (bits / 8);
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + dataLen, 4); b.write('WAVE', 8, 'latin1');
  b.write('fmt ', 12, 'latin1'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * ch * bits / 8, 28);
  b.writeUInt16LE(ch * bits / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(dataLen, 40);
  return b;
}

test('#20: a WAV header asking for an impossible rate, channel count or length is refused', () => {
  assert.equal(decodeWav(wav({ rate: 8000 })).length, 2000);
  assert.throws(() => decodeWav(wav({ rate: 1 })), /sample rate/);
  assert.throws(() => decodeWav(wav({ rate: 0 })), /sample rate/);
  assert.throws(() => decodeWav(wav({ ch: 0, frames: 0 })), /channels/);
  assert.throws(() => decodeWav(wav({ bits: 0, frames: 0 })), /does not know/);
});

test('#21: weights that do not match their pinned SHA-256 are refused at load; a match is remembered', async () => {
  const dir = join(t, 'models');
  const spec = MODELS['gliner-pii'];
  for (const f of Object.keys(spec.files)) {
    mkdirSync(join(dir, spec.repo, f, '..'), { recursive: true });
    writeFileSync(join(dir, spec.repo, f), 'not the pinned weights');
  }
  await assert.rejects(loadDetector('gliner-pii', { dir }), /pinned SHA-256/);
  // a stand-in model whose one file matches: it passes the pin, then fails in the loader on what it is
  const body = 'stand-in weights';
  MODELS['pin-test'] = { kind: 'gliner', repo: 'test/pin', types: {}, files: { 'w.bin': createHash('sha256').update(body).digest('hex') } };
  mkdirSync(join(dir, 'test/pin'), { recursive: true });
  writeFileSync(join(dir, 'test/pin/w.bin'), body);
  await assert.rejects(loadDetector('pin-test', { dir }), (e) => !/pinned SHA-256/.test(e.message));
  writeFileSync(join(dir, 'test/pin/w.bin'), 'swapped weights'); // hashed at every load (r5 #26)
  await assert.rejects(loadDetector('pin-test', { dir }), /pinned SHA-256/);
  delete MODELS['pin-test'];
});
