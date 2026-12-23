import test from 'node:test';
import assert from 'node:assert/strict';
import { difference, numbered, right } from '../eval/answers/grade.js';

test('an answer is marked by rule, the same for both arms', () => {
  for (const [said, expected] of [['Dr. Maria Thibodeaux', 'Maria Thibodeaux'], ['Thibodeaux', 'Maria Thibodeaux'], ['$4,200.00', '$4,200'], ['February 12, 2026', '12 February 2026'],
    ['The answer is 12 days', '12'], ['Pellworth Tiles’s', 'Pellworth Tiles'], ['-8%', '-8%'], ['Three', '3'], ['A+', 'A+'], ['2026-03-30', '30 March 2026'], ["Gregory 'Greg' Nakamura", 'Gregory Nakamura']]) assert.ok(right(said, expected), `${said} = ${expected}`);
  for (const [said, expected] of [['', 'x'], ['Harlan', 'Maria Thibodeaux'], ['8%', '-8%'], ['2026-03-31', '30 March 2026'], ['A-', 'A+'], ['14200', '4,200'], ['[PERSON_1]', 'Maria Thibodeaux'], ['Bank', 'First National Bank of Iowa'],
    [`${'word '.repeat(40)}12`, '12']]) assert.ok(!right(said, expected), `${said} ≠ ${expected}`);
});

test('numbered lines are read, and a missing one is empty', () => {
  assert.deepEqual(numbered('1 ok\n2 bad\n', 2), ['ok', 'bad']);
  assert.deepEqual(numbered('Here:\n1. Harlan Voss\n**3)** 4,200\n9. no', 3), ['Harlan Voss', '', '4,200']);
});

test('the difference is hidden minus real, in points', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ doc: i % 10, real: 1, hidden: +(i % 4 !== 0) }));
  const d = difference(rows, 500);
  assert.equal(d.points, -25);
  assert.ok(d.range[0] <= -25 && d.range[1] >= -25);
});
