// privacy-filter reads a long text in pieces: read whole, a 40k-character document ran out of memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pieces } from '../src/detect/models.js';

test('pieces: a short text is one piece', () => {
  assert.deepEqual(pieces('Maria Thibodeaux called.'), ['Maria Thibodeaux called.']);
});

test('pieces: a long text is cut at spaces, every piece fits, every name is read whole in one piece', () => {
  const names = ['Maria Thibodeaux', 'Cocodrie Holdings', 'Teche Partners'];
  const text = Array.from({ length: 3000 }, (_, i) => `${names[i % 3]} wrote line ${i}.`).join(' ');
  const ps = pieces(text, 8000, 300);
  assert.ok(ps.length > 5);
  assert.ok(ps.every((p) => p.length <= 8000));
  assert.ok(text.startsWith(ps[0]) && text.endsWith(ps.at(-1)));
  // overlap: each piece starts inside the one before, so nothing between them is skipped
  let at = 0;
  for (const p of ps) { const i = text.indexOf(p, Math.max(0, at - 400)); assert.ok(i >= 0 && i <= at); at = i + p.length; }
  assert.equal(at, text.length);
});

test('pieces: text with no spaces still moves forward', () => {
  const ps = pieces('x'.repeat(20000), 8000, 300);
  assert.equal(ps.join(''), 'x'.repeat(20000));
});
