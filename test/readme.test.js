import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scrub, restore } from '../src/node.js';

test("the README's first example is what the tool gives, there and back", () => {
  const [, block] = readFileSync(new URL('../README.md', import.meta.url), 'utf8').match(/```text\n([\s\S]*?)```/);
  const [left, right] = [0, 1].map((i) => block.trimEnd().split('\n').map((l) => l.split(/\s{2,}(?:→\s+)?/)[i]).join('\n'));
  const r = scrub(left);
  assert.equal(r.text, right);
  // "John" and "Smith" come back as the full name, "Egret" as the full company
  assert.equal(restore(r.text, r.key), left.replace(/^John(?=,)|(?<=\. )Smith/gm, 'John Smith').replace("Egret's", "Egret Energy Partners LLC's"));
});
