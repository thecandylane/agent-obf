// Strict mode: every word that may be a name and is not an ordinary word is hidden, wherever strict can be turned on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { scrub, restore } from '../src/node.js';
import { protectedBy } from '../src/guard.js';
import { createGateway } from '../src/gateway.js';

const strict = (t) => scrub(t, { strict: true }).text;

test('a surname no rule knows is hidden only in strict mode', () => {
  const t = 'The file from Okonkwo arrived late.';
  assert.equal(scrub(t).text, t);
  assert.equal(strict(t), 'The file from [NAME_1] arrived late.');
});

test('ordinary words stay, capitalized or not, at the start of a sentence or inside it', () => {
  for (const t of ['The Report. However, it was fine.', 'He drew a map near the park.', 'Ray tracing is fast.', 'Paid in May by the Board.'])
    assert.equal(strict(t), t);
});

// where the default name rules already find a name, it keeps their type, PERSON; strict mode's own is NAME
test('a name on the lists written in lower case is hidden; one that is a common word is not', () => {
  assert.equal(strict('ask maria about it'), 'ask [PERSON_1] about it');
  assert.equal(strict('she will drew the line'), 'she will drew the line');
});

test('a first name that is also a word is hidden where a capital means a name', () => {
  assert.equal(strict('Looping in Ray here.'), 'Looping in [NAME_1] here.');
  assert.equal(strict('Thanks for this.\n\nRay'), 'Thanks for this.\n\n[PERSON_1]');
  assert.equal(strict('Ray,\n\nthe memo is done.'), '[PERSON_1],\n\nthe memo is done.');
});

test('words next to each other are one value, and restore exactly', () => {
  const t = 'Payment from Xiomara Kpodo and A. D. Goldberg, then Jean-Luc Okafor-Mwangi.';
  const r = scrub(t, { strict: true });
  assert.equal(r.text, 'Payment from [PERSON_1] and [NAME_1], then [PERSON_2].');
  assert.equal(restore(r.text, r.key), t);
  const m = scrub('Maria Thibodeaux called. Maria Thibodeaux left.', { strict: true });
  assert.equal(m.text, '[PERSON_1] called. [PERSON_1] left.');
  assert.equal(m.key.map.PERSON_1, 'Maria Thibodeaux');
});

test('a nickname in quotes or brackets after a hidden word is hidden', () => {
  assert.doesNotMatch(strict('Camille "Cam" Dubois signed.'), /Cam\b|Dubois/);
  assert.doesNotMatch(strict('Sent to Camille Dubois (Cam) today.'), /Cam\b|Dubois/);
});

test('another rule\'s type wins over strict mode\'s NAME', () => {
  assert.equal(strict('Wire it to Cocodrie Holdings now.'), 'Wire it to [ORG_1] now.');
});

test('strict mode stays linear on long hostile runs', () => {
  for (const t of ['Maria Thibodeaux\n'.repeat(12000), 'Ray\n'.repeat(50000), 'A' + "'".repeat(200000) + 'b', 'a' + '.'.repeat(200000) + 'b',
    'Xq "Yq" '.repeat(25000), 'A. '.repeat(66000) + 'Thibodeaux']) {
    for (const s of [false, true]) {
      const t0 = Date.now(); scrub(t, { strict: s });
      assert.ok(Date.now() - t0 < 4000, `${JSON.stringify(t.slice(0, 8))}… strict ${s} took ${Date.now() - t0} ms`);
    }
  }
});

test('CLI --strict', () => {
  const cli = fileURLToPath(new URL('../bin/agent-obf.js', import.meta.url));
  const home = mkdtempSync(join(tmpdir(), 'agent-obf-strict-'));
  const run = (args) => spawnSync('node', [cli, 'scrub', '-', '--key', join(home, `k${args.length}.json`), ...args], { input: 'Sent by Okonkwo.', encoding: 'utf8', env: { ...process.env, HOME: home } });
  assert.equal(run([]).stdout, 'Sent by Okonkwo.\n');
  assert.equal(run(['--strict']).stdout, 'Sent by [NAME_1].\n');
  assert.equal(run(['--stream', '--strict']).stdout, 'Sent by [NAME_1].\n');
});

test('.agent-obf.json: strict is on when any config above turns it on', () => {
  const t = mkdtempSync(join(tmpdir(), 'agent-obf-strict-'));
  mkdirSync(join(t, 'a/b'), { recursive: true });
  writeFileSync(join(t, '.agent-obf.json'), '{"strict": true}');
  writeFileSync(join(t, 'a/b/.agent-obf.json'), '{"strict": false}');
  assert.equal(protectedBy(join(t, 'a/b/x.txt')).config.strict, true);
  writeFileSync(join(t, '.agent-obf.json'), '{}');
  assert.equal(protectedBy(join(t, 'a/b/x.txt')).config.strict, false);
});

test('gateway: strict in its config', async () => {
  let sent = null;
  const fake = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    sent = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const ask = async (config) => {
    const gw = createGateway({ upstreams: { openai: `http://127.0.0.1:${fake.address().port}` }, audit: null, ...config });
    await new Promise((r) => gw.listen(0, '127.0.0.1', r));
    await fetch(`http://127.0.0.1:${gw.address().port}/v1/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'Sent by Okonkwo.' }] }) });
    gw.close();
    return sent.messages[0].content;
  };
  try {
    assert.equal(await ask({}), 'Sent by Okonkwo.');
    assert.equal(await ask({ strict: true }), 'Sent by [NAME_1].');
  } finally { fake.close(); }
});
