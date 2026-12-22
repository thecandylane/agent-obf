import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wilson, scoreDoc, summarize, isDepartment } from '../eval/score.js';

test('wilson interval', () => {
  const [lo, hi] = wilson(84, 100);
  assert.ok(Math.abs(lo - 0.7564) < 1e-3 && Math.abs(hi - 0.9000) < 1e-3, `${lo} ${hi}`);
  assert.deepEqual(wilson(0, 0), [0, 1]);
  assert.equal(wilson(0, 50)[0], 0);
});

test('a leak, a partial, a wrong cut, a split and a merge', () => {
  const text = 'Ann Lee met Bo Diaz. Ann paid acct 12345 in May.';
  const row = { id: 'd1', text, spans: [
    { start: 0, end: 7, label: 'name', tier: 'direct', entity: 'ann' },
    { start: 12, end: 19, label: 'name', tier: 'direct', entity: 'bo' },
    { start: 21, end: 24, label: 'name', tier: 'direct', entity: 'ann' },
    { start: 35, end: 40, label: 'account', tier: 'direct', entity: null },
    { start: 44, end: 47, label: 'month', tier: 'quasi', entity: null },
  ] };
  // the engine gave Ann two ids, gave Bo Ann's first id, missed the account and cut the word "paid"
  const r = { text: '[PERSON_1] met [PERSON_1]. [PERSON_2] [X_1] acct 12345 in May.', spans: [
    { start: 0, end: 7, id: 'PERSON_1' }, { start: 12, end: 19, id: 'PERSON_1' }, { start: 21, end: 24, id: 'PERSON_2' }, { start: 25, end: 29, id: 'X_1' },
  ] };
  const d = scoreDoc(row, r);
  assert.equal(d.direct, 4);
  assert.equal(d.directRemoved, 3);
  assert.deepEqual(d.leaks.map((l) => l.value), ['12345']);
  assert.equal(d.quasiRemoved, 0);
  assert.equal(d.plainCut, 4); // "paid"
  const t = summarize([d, { ...d, leaks: [] }]);
  assert.equal(t.leakedDocs, 1);
  assert.deepEqual(t.consistency, { entities: 2, split: 1, ids: 2, merged: 1 });
});

test('a value the leak gate removed from the output counts as removed', () => {
  const row = { id: 'd', text: 'Call Zed now', spans: [{ start: 5, end: 8, label: 'name', tier: 'direct', entity: null }] };
  const d = scoreDoc(row, { text: 'Call [PERSON_1] now', spans: [] });
  assert.equal(d.directRemoved, 1);
});

test('a department any firm may have is told from a team that points to one client', () => {
  for (const v of ['Legal', 'the HR team', 'Finance & Accounting', 'Legal & Regulatory', 'Supply Chain', 'R&D']) assert.ok(isDepartment(v), v);
  for (const v of ['737 Supply Chain', 'Artist Relations', 'Fabric Care', 'Acme Legal', 'Simple Truth', '', 'On']) assert.ok(!isDepartment(v), v);
});
