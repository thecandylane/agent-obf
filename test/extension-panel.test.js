// What the person can see, undo and add in the extension's panel (extension/background.js), with a stand-in browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { background } from './fake-browser.js';
import { setWord, dropWord } from '../extension/words.js';
import { keepKeys, parseTermList } from '../src/node.js';

// a message box, changed as extension/content.js changes it
function chat(text = '') {
  const box = { text, typed: null, alive: true };
  box.page = (msg) => {
    if (!box.alive) throw new Error('no receiver');
    if (msg.type === 'box-read') return { text: box.text };
    if (msg.type === 'box-type') { box.text += msg.text; return { ok: true }; }
    let done = 0;
    for (const e of [...msg.edits].sort((a, b) => b.start - a.start)) if (box.text.slice(e.start, e.end) === e.from) { box.text = box.text.slice(0, e.start) + e.to + box.text.slice(e.end); done++; }
    return { done };
  };
  return box;
}
const MEMO = 'Memo for Dr. Maria Thibodeaux at Egret Energy LLC. Wire to acct 4471920385.';

test('a hidden value can be left in, in the box and from then on, and hidden again', async () => {
  const box = chat(), { ask, panel, local } = await background({ page: box.page });
  box.text = (await ask({ type: 'scrub', text: MEMO })).text;
  assert.equal(box.text, 'Memo for Dr. [PERSON_1] at [ORG_1]. Wire to acct [ACCOUNT_1].');
  const { values } = await panel({ type: 'hidden' });
  assert.deepEqual(values.map((v) => [v.id, v.value, v.kept]), [['PERSON_1', 'Maria Thibodeaux', false], ['ORG_1', 'Egret Energy LLC', false], ['ACCOUNT_1', '4471920385', false]]);

  assert.deepEqual(await panel({ type: 'unhide', id: 'ORG_1' }), { changed: 1, missed: 0 });
  assert.equal(box.text, 'Memo for Dr. [PERSON_1] at Egret Energy LLC. Wire to acct [ACCOUNT_1].');
  assert.equal((await ask({ type: 'scrub', text: 'Egret pays Maria.' })).text, 'Egret pays [PERSON_1].');
  assert.equal(local.get('terms'), undefined, 'remembered without being asked');
  assert.equal((await ask({ type: 'status' })).hidden, 2);
  // an answer written before that still has its placeholder
  assert.equal((await panel({ type: 'restore', text: 'Ask [ORG_1].' })).text, 'Ask Egret Energy LLC.');

  const again = await panel({ type: 'rehide', id: 'ORG_1' });
  assert.equal(again.changed, 1);
  assert.equal(box.text, 'Memo for Dr. [PERSON_1] at [ORG_1]. Wire to acct [ACCOUNT_1].');
  assert.equal((await ask({ type: 'scrub', text: 'Egret pays Maria.' })).text, '[ORG_1] pays [PERSON_1].');
});

test('"remember" writes the word list, and hiding again takes it out', async () => {
  const { ask, panel, local } = await background({ page: chat().page });
  local.set('terms', '# mine\nCocodrie = ORG\n');
  await ask({ type: 'scrub', text: MEMO });
  await panel({ type: 'unhide', id: 'ORG_1', always: true });
  assert.equal(local.get('terms'), '# mine\nCocodrie = ORG\nEgret Energy LLC = KEEP\n');
  await panel({ type: 'forget' });
  assert.equal((await ask({ type: 'scrub', text: MEMO })).text, 'Memo for Dr. [PERSON_1] at Egret Energy LLC. Wire to acct [ACCOUNT_1].', 'forgotten with the tab');
  await panel({ type: 'hide', word: 'Egret Energy LLC', kind: 'ORG', always: true });
  assert.equal(local.get('terms'), '# mine\nCocodrie = ORG\nEgret Energy LLC = ORG\n');
  assert.match((await ask({ type: 'scrub', text: MEMO })).text, /at \[ORG_\d\]\./);
});

test('a word left in can be hidden, and what is typed by hand can be checked', async () => {
  const box = chat('Tell Remy Guidry that bluebird slips; call 985-555-0110.'), { ask, panel } = await background({ page: box.page });
  assert.equal((await panel({ type: 'box' })).changed, 2);
  assert.equal(box.text, 'Tell [PERSON_1] that bluebird slips; call [PHONE_1].');
  assert.equal((await panel({ type: 'hide', word: 'Bluebird', kind: 'PRIVATE' })).changed, 1);
  assert.equal(box.text, 'Tell [PERSON_1] that [PRIVATE_1] slips; call [PHONE_1].');
  assert.equal((await ask({ type: 'scrub', text: 'BLUEBIRD ships.' })).text, '[PRIVATE_1] ships.');
  assert.match((await panel({ type: 'hide', word: 'x' })).error, /2 to 200/);
  box.alive = false; // the page is gone: the choice still counts, and the panel says nothing was changed
  assert.deepEqual(await panel({ type: 'box' }), { box: 'none' });
});

test("the firm's words stay hidden, whatever the person asks", async () => {
  const box = chat(), { ask, panel, local } = await background({ page: box.page, managed: async () => ({ terms: 'Egret Energy = ORG\nBluebird' }) });
  box.text = (await ask({ type: 'scrub', text: `${MEMO} Bluebird.` })).text;
  const before = box.text, { values, firmWords } = await panel({ type: 'hidden' });
  assert.equal(firmWords, 2);
  assert.deepEqual(values.filter((v) => v.firm).map((v) => v.id).sort(), ['ORG_1', 'PRIVATE_1']);
  for (const id of ['ORG_1', 'PRIVATE_1']) assert.match((await panel({ type: 'unhide', id, always: true })).error, /firm/);
  assert.equal(box.text, before);
  local.set('terms', 'Egret Energy = KEEP\nBluebird = KEEP');
  assert.doesNotMatch((await ask({ type: 'scrub', text: `${MEMO} Bluebird.` })).text, /Egret|Bluebird/);
});

test('a held paste is looked at in the panel, then pasted', async () => {
  const box = chat(), { ask, panel, local, session } = await background({ page: box.page });
  local.set('policy', 'block');
  assert.deepEqual(await ask({ type: 'scrub', text: 'Spoke with Maria about it.' }), { held: true, weak: 1 });
  const { held } = await panel({ type: 'hidden' });
  assert.deepEqual(held.map((w) => [w.value, w.type]), [['Maria', 'PERSON']]);
  assert.equal((await panel({ type: 'release', leave: [] })).typed, true);
  assert.equal(box.text, 'Spoke with [PERSON_1] about it.');
  assert.equal(session.has('pending:7'), false);
  // looked at once, it is not held again
  assert.equal((await ask({ type: 'scrub', text: 'Maria agrees.' })).text, '[PERSON_1] agrees.');

  await panel({ type: 'forget' }); box.text = '';
  await ask({ type: 'scrub', text: 'Spoke with Maria about it.' });
  await panel({ type: 'release', leave: held.map((w) => w.key) });
  assert.equal(box.text, 'Spoke with Maria about it.');
  assert.deepEqual((await panel({ type: 'hidden' })).check.map((c) => c.text), ['Maria'], 'nothing left to hide it again with');
  assert.equal((await panel({ type: 'hide', word: 'Maria', kind: 'PERSON' })).changed, 1);
  assert.equal(box.text, 'Spoke with [PERSON_1] about it.');
});

test('the chat page can ask for none of this', async () => {
  const box = chat(), { ask, session } = await background({ page: box.page });
  await ask({ type: 'scrub', text: MEMO });
  const before = JSON.stringify(session.get('tab:7'));
  for (const type of ['hidden', 'unhide', 'rehide', 'hide', 'box', 'release', 'discard', 'words', 'policies', 'policies-on', 'policies-forget'])
    assert.equal((await ask({ type, id: 'ORG_1', tabId: 7, word: 'Egret', list: '' })).error, 'refused', type);
  assert.equal(JSON.stringify(session.get('tab:7')), before);
  const status = JSON.stringify(await ask({ type: 'status' }));
  assert.doesNotMatch(status, /Egret|Maria|terms|"own"|"firm"/);
});

test('two pastes at once never share a placeholder', async () => {
  const { ask, panel } = await background();
  const [a, b] = await Promise.all([ask({ type: 'scrub', text: 'Dr. Maria Thibodeaux signed.' }), ask({ type: 'scrub', text: 'Dr. Remy Guidry signed.' })]);
  assert.equal((await panel({ type: 'restore', text: `${a.text} ${b.text}` })).text, 'Dr. Maria Thibodeaux signed. Dr. Remy Guidry signed.');
});

test('the word list changes one word at a time', () => {
  const list = '# clients\nTeche Consulting = ORG\nBluebird\n';
  assert.equal(setWord(list, 'teche consulting', 'KEEP'), '# clients\nBluebird\nteche consulting = KEEP\n');
  assert.equal(setWord('', 'Bluebird', 'ORG'), 'Bluebird = ORG\n');
  assert.equal(setWord(list, 'a # b', 'ORG'), null, 'a line can not hold it');
  assert.equal(dropWord(list, keepKeys('Teche Consulting'), (t) => t === 'KEEP'), list);
  assert.deepEqual(parseTermList(dropWord(list, keepKeys('BLUEBIRD'))).map((t) => t.word), ['Teche Consulting']);
});
