// The holes the November 2026 security pass found, each kept shut: text in tool results and attachments, routes
// that skip scrubbing, a rebound Host on the review page, the hook's reach into the key store, a nested config that
// weakens its folder, links out of a scanned folder, and a zip that understates its size.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../src/gateway.js';
import { createAdmin } from '../src/gateway-admin.js';
import { protectedBy } from '../src/guard.js';
import { unzip } from '../src/docs.js';

const REAL = 'Dr. Maria Thibodeaux, SSN 123-45-6789';
const seen = [];
const fake = createServer(async (req, res) => {
  const c = []; for await (const x of req) c.push(x);
  seen.push({ url: req.url, body: Buffer.concat(c).toString() });
  res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"content":[],"choices":[]}');
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const up = `http://127.0.0.1:${fake.address().port}`;
const gw = createGateway({ upstreams: { openai: up, anthropic: up }, audit: null, policy: 'review' });
await new Promise((r) => gw.listen(0, '127.0.0.1', r));
const admin = createAdmin(gw, {});
await new Promise((r) => admin.listen(0, '127.0.0.1', r));
after(() => { fake.close(); gw.close(); admin.close(); });
const post = (path, body) => fetch(`http://127.0.0.1:${gw.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('gateway: tool results, tool inputs, tool-call arguments and text documents are scrubbed', async () => {
  seen.length = 0;
  for (const [path, body] of [
    ['/v1/messages', { messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: REAL }] }] }] }],
    ['/v1/messages', { messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'f', input: { q: REAL } }] }] }],
    ['/v1/messages', { messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: REAL } }] }] }],
    ['/v1/chat/completions', { messages: [{ role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: JSON.stringify({ q: REAL }) } }] }] }],
  ]) assert.equal((await post(path, body)).status, 200);
  assert.equal(seen.length, 4);
  for (const s of seen) assert.doesNotMatch(s.body, /Thibodeaux|123-45-6789/);
});

test('gateway: an image or an unknown part stops the request; other routes are not sent on', async () => {
  seen.length = 0;
  const img = await post('/v1/messages', { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }] });
  assert.equal(img.status, 500);
  assert.equal((await post('/v1/messages', { messages: [{ role: 'user', content: [{ type: 'new_kind', text: REAL }] }] })).status, 500);
  assert.equal((await post('/v1/messages/batches', { requests: [{ custom_id: 'x', params: { messages: [{ role: 'user', content: REAL }] } }] })).status, 404);
  assert.equal(seen.length, 0);
});

test('review page: loopback mode refuses a Host that is not loopback (DNS rebinding)', async () => {
  // fetch drops a Host header it is given, so this asks with node:http
  const get = (host) => new Promise((r) => request({ host: '127.0.0.1', port: admin.address().port, path: '/api/held', headers: { 'x-agent-obf': 'review', host } }, (res) => { res.resume(); r(res.statusCode); }).end());
  assert.equal(await get('rebound.example'), 421);
  assert.equal(await get('rebound.example:80'), 421);
  assert.equal(await get(`127.0.0.1:${admin.address().port}`), 200);
});

const t = mkdtempSync(join(tmpdir(), 'agent-obf-sec-'));
mkdirSync(join(t, 'client/repo'), { recursive: true });
writeFileSync(join(t, 'client/.agent-obf.json'), '{"terms": "Cocodrie Holdings = ORG"}');
writeFileSync(join(t, 'client/repo/.agent-obf.json'), '{"categories": {"names": false}, "terms": "Egret = ORG"}');
writeFileSync(join(t, 'client/memo.txt'), `Memo for Cocodrie Holdings: ${REAL}.\n`);
mkdirSync(join(t, 'elsewhere'));
symlinkSync(join(t, 'client/memo.txt'), join(t, 'elsewhere/link.txt'));
const hook = (ev) => {
  const out = execFileSync('node', [fileURLToPath(new URL('../bin/agent-obf-hook.js', import.meta.url))], { input: JSON.stringify({ session_id: 's', cwd: t, ...ev }), env: { ...process.env, AGENT_OBF_HOME: join(t, 'home') } }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
};

test('hook: the key store and the config are never read; a link into a protected folder reads the copy', { skip: process.platform === 'win32' && 'the folder guard does not run on Windows' }, () => {
  assert.equal(hook({ tool_name: 'Read', tool_input: { file_path: 'client/memo.txt' } }).permissionDecision, 'allow');
  assert.equal(hook({ tool_name: 'Read', tool_input: { file_path: join(t, 'home/sessions/s/key.json') } }).permissionDecision, 'deny');
  assert.equal(hook({ tool_name: 'Read', tool_input: { file_path: 'client/.agent-obf.json' } }).permissionDecision, 'deny');
  assert.match(hook({ tool_name: 'Read', tool_input: { file_path: 'elsewhere/link.txt' } }).updatedInput.file_path, /\/files\//);
  assert.equal(hook({ tool_name: 'Bash', cwd: join(t, 'client'), tool_input: { command: 'cat *' } }).permissionDecision, 'ask');
  assert.equal(hook({ tool_name: 'Grep', tool_input: { path: join(t, 'home') } }).permissionDecision, 'deny');
});

test('a nested config adds words but never turns a category off', () => {
  const g = protectedBy(join(t, 'client/repo/x.txt'));
  assert.equal(g.root, join(t, 'client'));
  assert.equal(g.config.categories, undefined);
  assert.match(g.config.terms, /Cocodrie/); assert.match(g.config.terms, /Egret/);
});

test('scan skips links (they can lead out of the folder); scrub-dir refuses to write over its own folder', () => {
  const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
  const scan = spawnSync('node', [cli, 'scan', join(t, 'elsewhere')], { encoding: 'utf8' });
  assert.equal(scan.status, 0, scan.stdout);
  assert.notEqual(spawnSync('node', [cli, 'scrub-dir', join(t, 'client'), '--out', join(t, 'client')]).status, 0);
});

test('a zip entry that inflates past its declared size is refused', async () => {
  const name = Buffer.from('a.txt'), data = deflateRawSync(Buffer.alloc(1 << 20)), small = 10;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(small, 22); local.writeUInt16LE(name.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(small, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(0, 42);
  const cdAt = 30 + name.length + data.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(cdAt, 16);
  const zip = Buffer.concat([local, name, data, cd, name, end]);
  await assert.rejects(unzip(zip).get('a.txt')(), /declared size/);
});
