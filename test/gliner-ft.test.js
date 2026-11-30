// The fine-tuned GLiNER (gliner-pii-ft): built on this machine by scripts/finetune-gliner.py, not published. It is
// pinned like any other model, so the hash check still runs, but there is nothing to pull.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS, hasModel, loadDetector, pullModel } from '../src/detect/models.js';

const dir = mkdtempSync(join(tmpdir(), 'agent-obf-ft-'));

test('gliner-pii-ft is pinned, opt-in and local only', async () => {
  const spec = MODELS['gliner-pii-ft'];
  assert.equal(spec.kind, 'gliner');
  assert.equal(spec.repo, 'local/gliner-pii-ft');
  assert.ok(Object.values(spec.files).every((h) => /^[0-9a-f]{64}$/.test(h)), 'every file has its SHA-256 pinned');
  for (const [label, type] of Object.entries(MODELS['gliner-pii'].types)) assert.equal(spec.types[label], type, `asks for ${label} as the stock model does`);
  let logged = 0;
  await assert.rejects(pullModel('gliner-pii-ft', { dir, log: () => logged++ }), /gliner-pii-ft is local only: it is not published, so it cannot be pulled/);
  assert.equal(logged, 0, 'nothing is fetched');
});

test('gliner-pii-ft says how to build it when missing, and refuses files that do not match', async () => {
  await assert.rejects(loadDetector('gliner-pii-ft', { dir }), /not in .*Build it with scripts\/finetune-gliner\.py/);
  const spec = MODELS['gliner-pii-ft'];
  for (const f of Object.keys(spec.files)) {
    mkdirSync(join(dir, spec.repo, f, '..'), { recursive: true });
    writeFileSync(join(dir, spec.repo, f), 'not the pinned weights');
  }
  await assert.rejects(loadDetector('gliner-pii-ft', { dir }), /pinned SHA-256; Build it with/);
});

test('gliner-pii-ft loads when its files match, and finds a name and a company', { skip: !(MODELS['gliner-pii-ft'] && hasModel('gliner-pii-ft')) && 'gliner-pii-ft not built' }, async () => {
  const find = await loadDetector('gliner-pii-ft');
  const got = (await find('Maria Thibodeaux at Cocodrie Holdings called Teche Partners on 337-555-0142.')).map((f) => `${f.type}:${f.text}`);
  assert.ok(got.includes('PERSON:Maria Thibodeaux'), JSON.stringify(got));
  assert.ok(got.includes('ORG:Cocodrie Holdings'), JSON.stringify(got));
});
