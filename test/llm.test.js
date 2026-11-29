// The model client against a fake Ollama: findings come back deduplicated, a looping piece is retried then skipped,
// and a missing server is an error, never a silent pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findWithModel, chunks } from '../src/llm.js';

const reply = (items) => new Response(JSON.stringify({ message: { content: JSON.stringify({ items }) } }), { status: 200 });

test('findings are returned once each, with ID and CONTACT folded into PRIVATE', async () => {
  const fetch = async () => reply([{ text: 'Zephyrine', type: 'PERSON' }, { text: 'Zephyrine', type: 'PERSON' }, { text: 'BOS-1', type: 'ID' }, { text: 'x', type: 'PERSON' }]);
  const out = await findWithModel('Zephyrine, BOS-1', { fetch });
  assert.deepEqual(out.map((x) => [x.text, x.type]), [['Zephyrine', 'PERSON'], ['BOS-1', 'PRIVATE']]);
  assert.equal(out.skipped, 0);
});

test('a piece the model loops on is retried warmer, then skipped and counted', async () => {
  const temps = [];
  const fetch = async (_, init) => {
    temps.push(JSON.parse(init.body).options.temperature);
    return new Response('{"error":"prediction aborted, token repeat limit reached"}', { status: 500 });
  };
  const out = await findWithModel('some text', { fetch });
  assert.deepEqual(temps, [0, 0.4]);
  assert.equal(out.skipped, 1);
});

test('no server, or no such model, is an error the caller sees', async () => {
  await assert.rejects(findWithModel('t', { fetch: async () => { throw new TypeError('fetch failed'); } }), /fetch failed/);
  await assert.rejects(findWithModel('t', { fetch: async () => new Response('{"error":"model not found"}', { status: 404 }) }), /404/);
});

test('long text is cut at line ends into pieces the model can read whole', () => {
  const text = Array.from({ length: 200 }, (_, i) => `Line ${i} with some words in it.`).join('\n');
  const parts = chunks(text, 500);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every((p) => p.length <= 500));
  assert.ok(parts.slice(1).every((p) => p.startsWith('\n')));
});

test('a redirect from the model URL is refused: the document never goes to the Location host', async () => {
  const { createServer } = await import('node:http');
  const listen = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)));
  let leaked = false;
  const other = createServer((req, res) => { leaked = true; req.resume(); res.end(JSON.stringify({ message: { content: '{"items":[]}' } })); });
  const otherPort = await listen(other);
  const ollama = createServer((req, res) => { req.resume(); res.writeHead(307, { location: `http://127.0.0.1:${otherPort}/api/chat` }).end(); });
  const port = await listen(ollama);
  try {
    await assert.rejects(findWithModel('Zephyrine Okonkwo', { url: `http://127.0.0.1:${port}` }));
    assert.equal(leaked, false);
  } finally { ollama.close(); other.close(); }
});
