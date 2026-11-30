// Misses the dev split showed, by class: names written in lower case, and what the rules had no clue for.
// Every value here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';

const fast = (t, ms = 3000) => { const t0 = Date.now(); scrub(t); assert.ok(Date.now() - t0 < ms, `${JSON.stringify(t.slice(0, 12))}… took ${Date.now() - t0} ms`); };

test('chat in lower case: a known first name that is not also a word, with a known surname after it', () => {
  for (const [t, gone] of [
    ['greg said the deck is late', 'greg'],
    ['loop in sarah and marcus before friday', 'sarah'],
    ['loop in sarah and marcus before friday', 'marcus'],
    ["theo's numbers look off", 'theo'],
    ['also kate russo from the bank reached out', 'russo'],
  ]) assert.ok(!scrub(t).text.includes(gone), `${gone} survived: ${t}`);
  // names that are also words stay words; so do Latin and NaN
  for (const t of ['will you mark the rose bed', 'the court found, inter alia, a breach', 'value was nan after the cast'])
    assert.equal(scrub(t).text, t);
});

test('a name part inside a longer value keeps that value its own: a Slack id is not the person named elsewhere', () => {
  const r = scrub('followed up with Dave Reinhardt today. also <@U02DAVE_OKAFOR> asked about it');
  const ids = r.spans.map((s) => s.id);
  assert.equal(new Set(ids).size, 2, JSON.stringify(r.spans));
});

test('the lower case name rule stays linear', () => {
  fast('greg '.repeat(40000));
  fast('kate russo '.repeat(20000));
});
