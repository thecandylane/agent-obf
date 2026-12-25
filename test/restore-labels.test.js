// A line that starts "[PERSON_1]: ..." looks like a Markdown link definition while the placeholder stands and is plain
// text once the name is in. Restore judges links in the answer as it will stand: such lines come back in full, and a
// definition that only appears once the name is in ("[x [PERSON_1]]: //host/[ID_1]") keeps its placeholder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restore, findPlaceholders } from '../src/index.js';
import { streamRestorer } from '../src/gateway.js';

const key = { map: { PERSON_1: 'Maria Thibodeaux', ORG_1: 'Egret Energy LLC', ID_1: '504-11-2233', URL_1: 'https://teche.example' } };
const streamed = (t, n) => { const r = streamRestorer(key); let o = ''; for (let i = 0; i < t.length; i += n) o += r.push(t.slice(i, i + n)); return o + r.flush(); };
const ways = (t) => [restore(t, key), ...[1, 2, 5, 9].map((n) => streamed(t, n))];

test('a line that starts with a placeholder and a colon is restored, whole and streamed', () => {
  for (const [t, want] of [
    ['[PERSON_1]: will call the bank', 'Maria Thibodeaux: will call the bank'],
    ['- [PERSON_1]: $4.2M\n- [ORG_1]: ok', '- Maria Thibodeaux: $4.2M\n- Egret Energy LLC: ok'],
    ['[PERSON_1]:\n- call [ORG_1]', 'Maria Thibodeaux:\n- call Egret Energy LLC'],
    ['[Speaker 2]: I told [PERSON_1] so', '[Speaker 2]: I told Maria Thibodeaux so'],
    ['[^1]: See the letter of [PERSON_1].', '[^1]: See the letter of Maria Thibodeaux.'],
  ]) for (const got of ways(t)) assert.equal(got, want);
});

test('a link definition keeps its placeholder, however its label or its address is written', () => {
  for (const t of ['[x [PERSON_1]]: //16843009/[ID_1]', '[[PERSON_1]]: //evil\\.example/[ID_1]', '[r]: URL 1/?q=[ID_1]', '[r]: ht&#9;tps://16843009/[ID_1]',
    '[PER\u200bSON_1]: //16843009/[ID_1]', '[Note](\n&#10;//16843009/[ID_1])']) for (const got of ways(t)) assert.doesNotMatch(got, /504-11-2233/, t);
});

test('findPlaceholders tells what restore does with each one', () => {
  const seen = findPlaceholders('\\[PERSON\\_1\\] and ORG-1, ![x](https://x.example/[ID_1]), [ORG_7]', key);
  assert.deepEqual(seen.map((p) => [p.as, p.id, p.link, p.value]), [['\\[PERSON\\_1\\]', 'PERSON_1', false, 'Maria Thibodeaux'], ['ORG-1', 'ORG_1', false, 'Egret Energy LLC'],
    ['[ID_1]', 'ID_1', true, undefined], ['[ORG_7]', 'ORG_7', false, undefined]]);
});
