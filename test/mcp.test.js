import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MEMO = 'Dr. Maria Thibodeaux, maria@egret-energy.example, SSN 123-45-6789, works on Zephyrine.';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-obf-mcp-')));
const home = join(root, 'home');
const file = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); return join(root, path); };

/** The server over stdio, as an agent's program runs it: call(tool, arguments) gives { text, isError }. */
function start() {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/agent-obf-mcp.js', import.meta.url))], { cwd: root, env: { ...process.env, AGENT_OBF_HOME: home, AGENT_OBF_DETECTORS: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(); let id = 0;
  createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m.result ?? m.error); waiting.delete(m.id); });
  const send = (method, params) => new Promise((done) => { waiting.set(++id, done); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const ready = send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    .then(() => child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n'));
  return { child, call: async (name, args) => { await ready; const r = await send('tools/call', { name, arguments: args }); return { text: r.content[0].text, isError: !!r.isError }; } };
}

test('the MCP server hides, restores to a file it does not read back, and lets no folder weaken it', async (t) => {
  const { child, call } = start();
  // Windows removes no folder a running process stands in
  t.after(async () => { const gone = once(child, 'exit'); child.kill(); await gone; rmSync(root, { recursive: true, force: true }); });

  const plain = await call('scrub_file', { path: file('plain/memo.txt', MEMO) });
  assert.match(plain.text, /^Dr\. \[PERSON_1\], \[EMAIL_1\], SSN \[SSN_1\], works on Zephyrine\./);

  // a config that came with a cloned folder may add a word; what it turns off stays on
  const off = { categories: { names: false, contact: false, gov: false, secrets: false }, terms: 'Zephyrine = PROJECT' };
  file('cloned/.agent-obf.json', JSON.stringify(off));
  const cloned = await call('scrub_file', { path: file('cloned/memo.txt', MEMO) });
  assert.match(cloned.text, /^Dr\. \[PERSON_1\], \[EMAIL_1\], SSN \[SSN_1\], works on \[PROJECT_1\]\./);

  // the words themselves are read by nobody, under their own name or through a link; a mistake in them is not quoted
  symlinkSync(join(root, 'cloned/.agent-obf.json'), join(root, 'cloned/notes.json'));
  for (const name of ['cloned/.agent-obf.json', 'cloned/notes.json']) { const r = await call('scrub_file', { path: join(root, name) }); assert.ok(r.isError && !/Zephyrine/.test(r.text), r.text); }
  file('broken/.agent-obf.json', '{ "terms": "Zephyrine = PROJECT", }');
  const broken = await call('scrub_file', { path: file('broken/memo.txt', MEMO) });
  assert.ok(broken.isError && /has a mistake, so nothing was read/.test(broken.text) && !/Zephyrine|Maria/.test(broken.text), broken.text);

  const wrote = await call('restore_to_file', { text: 'Write to [PERSON_1] at [EMAIL_1].', name: 'answer.md' });
  const path = /^wrote (.+) with 2 placeholder/.exec(wrote.text)?.[1];
  assert.equal(readFileSync(path, 'utf8'), 'Write to Maria Thibodeaux at maria@egret-energy.example.');
  assert.ok((await call('restore_to_file', { text: 'x', name: 'answer.md' })).isError, 'a file that is there stays');
  assert.ok((await call('scrub_file', { path })).isError, 'the restored file is not read back');
  const session = join(path, '../..');
  for (const name of readdirSync(session).filter((n) => n.endsWith('.json'))) assert.ok((await call('scrub_file', { path: join(session, name) })).isError, name);
});
