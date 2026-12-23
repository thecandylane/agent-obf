// examples/round-trip: a memo that went to a chat AI on 2026-12-23, and the answer as it came back. A record, not a
// fixture: sent.txt and key.json are what that answer was written from, so they are never made again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restore } from '../src/index.js';

const read = (f) => readFileSync(new URL(`../examples/round-trip/${f}`, import.meta.url), 'utf8');

test('the example: nothing in the key was sent, and the answer gets its names back', () => {
  const key = JSON.parse(read('key.json'));
  for (const [id, value] of Object.entries(key.map)) {
    if (id === 'PERSON_1') continue; // "Spring", taken for a name in the title; the season further down is rightly left
    for (const f of ['sent.txt', 'answer.txt']) assert.ok(!read(f).toLowerCase().includes(value.toLowerCase()), `${value} is in ${f}`);
  }
  assert.equal(restore(read('answer.txt'), key), read('restored.txt'));
});
