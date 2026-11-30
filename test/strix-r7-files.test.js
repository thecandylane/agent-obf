// Seventh Strix run (range/strix_runs/gw-8787_a9c7): files the tool writes, the edited Word copy, the extension.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = new URL('../bin/agent-obf.js', import.meta.url).pathname;
const t = mkdtempSync(join(tmpdir(), 'agent-obf-r7-'));
const run = (args, input) => spawnSync('sh', ['-c', 'umask 022 && exec node "$@"', 'sh', cli, ...args], { input, encoding: 'utf8', env: { ...process.env, HOME: t } });

test('r7 #3 restore --out writes the real values readable only by their owner', () => {
  writeFileSync(join(t, 'a.txt'), 'Dear Dr. Maria Thibodeaux, maria@egret-energy.example, 337-555-0142.\n');
  assert.equal(run(['scrub', join(t, 'a.txt'), '--out', join(t, 's.txt'), '--key', join(t, 'k.json')]).status, 0);
  const r = run(['restore', join(t, 's.txt'), '--key', join(t, 'k.json'), '--out', join(t, 'restored.txt')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(t, 'restored.txt'), 'utf8'), /Maria Thibodeaux/);
  assert.equal(statSync(join(t, 'restored.txt')).mode & 0o777, 0o600);
});
