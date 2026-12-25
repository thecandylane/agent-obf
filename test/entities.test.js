// Two companies or two people never share a placeholder, and one never gets two: an answer that
// says "[ORG_1] pays [ORG_2]" has to come back with the right names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each group holds the ways one company or person is written in the text.
const apart = (cases) => {
  for (const [t, groups, opts] of cases) {
    const r = scrub(t, opts);
    const idsOf = (m) => [...t.matchAll(new RegExp(`(?<!\\p{L})${esc(m)}(?!\\p{L})`, 'gu'))].map((x) => r.edits.find((e) => e.start <= x.index && e.end > x.index)?.id);
    const seen = groups.map((g) => {
      const ids = new Set(g.flatMap(idsOf));
      assert.ok(!ids.has(undefined), `${g} is visible: ${r.text}`);
      assert.equal(ids.size, 1, `${g} has ${[...ids]}: ${r.text}`);
      assert.equal(r.key.map[[...ids][0]].toLowerCase(), g[0].toLowerCase(), r.text);
      return [...ids][0];
    });
    assert.equal(new Set(seen).size, groups.length, `two share a placeholder: ${r.text}`);
  }
};

test('the parties of a contract', () => apart([
  ['This Agreement is between Teche Marine LLC and Cocodrie Holdings LLC. Teche Marine pays Cocodrie Holdings.', [['Teche Marine LLC', 'Teche Marine'], ['Cocodrie Holdings LLC', 'Cocodrie Holdings']]],
  ['This Agreement is between Teche Marine LLC\nand Cocodrie Holdings LLC.\nTeche Marine pays Cocodrie Holdings.', [['Teche Marine LLC', 'Teche Marine'], ['Cocodrie Holdings LLC', 'Cocodrie Holdings']]],
  ['between Teche Marine LLC, a Louisiana limited liability company, and Cocodrie Holdings LLC, a Delaware limited liability company. Teche Marine pays Cocodrie Holdings.', [['Teche Marine LLC', 'Teche Marine'], ['Cocodrie Holdings LLC', 'Cocodrie Holdings']]],
  ['by and among Teche Marine LLC, Cocodrie Holdings LLC, and Egret Energy Inc. Teche Marine pays Cocodrie Holdings. Egret Energy guarantees.', [['Teche Marine LLC', 'Teche Marine'], ['Cocodrie Holdings LLC', 'Cocodrie Holdings'], ['Egret Energy Inc', 'Egret Energy']]],
  ['BY AND BETWEEN TECHE MARINE LLC AND COCODRIE HOLDINGS LLC.', [['TECHE MARINE LLC'], ['COCODRIE HOLDINGS LLC']]],
  ['Maria Thibodeaux and Remy Guidry signed. Thibodeaux pays Guidry.', [['Maria Thibodeaux', 'Thibodeaux'], ['Remy Guidry', 'Guidry']]],
  ['Teche Marine LLC and Remy Guidry signed. Guidry pays Teche Marine.', [['Teche Marine LLC', 'Teche Marine'], ['Remy Guidry', 'Guidry']]],
  ["Teche Marine LLC's and Cocodrie Holdings LLC's offers", [['Teche Marine LLC'], ['Cocodrie Holdings LLC']]],
  ['Teche Marine LLC/Cocodrie Holdings LLC joint venture', [['Teche Marine LLC'], ['Cocodrie Holdings LLC']]],
  // Found as one by a model.
  ['This is between Teche Marine LLC and Cocodrie Holdings LLC.', [['Teche Marine LLC'], ['Cocodrie Holdings LLC']], { found: [{ text: 'Teche Marine LLC and Cocodrie Holdings LLC', type: 'ORG' }] }],
]));

test('a firm with "and" in its name is one', () => apart([
  ['Guidry and Sons LLC filed. Guidry and Sons paid.', [['Guidry and Sons LLC', 'Guidry and Sons']]],
  ['Dorsey, Hale and Company LLP filed.', [['Dorsey, Hale and Company LLP']]],
  ['Teche Bank and Trust Company called.', [['Teche Bank and Trust Company']]],
  ['Teche Health and Human Services LLC called.', [['Teche Health and Human Services LLC']]],
]));

test('companies that share a word, people that share a surname, a firm named after its owner', () => apart([
  ['Heron Shipping LLC pays Heron Quay Holdings LLC. Heron Shipping is late. Heron Quay is not.', [['Heron Shipping LLC', 'Heron Shipping'], ['Heron Quay Holdings LLC', 'Heron Quay']]],
  ['Teche Consulting Group (TCG) advised Teche Marine LLC. Teche Consulting billed Teche Marine.', [['Teche Consulting Group', 'Teche Consulting', 'TCG'], ['Teche Marine LLC', 'Teche Marine']]],
  ['Egret Energy, Inc. bought Egret Energy Services LLC. Egret Energy Services pays.', [['Egret Energy, Inc'], ['Egret Energy Services LLC', 'Egret Energy Services']]],
  ['Remy Guidry and Paul Guidry signed. Remy Guidry pays Paul Guidry.', [['Remy Guidry'], ['Paul Guidry']]],
  ['Baker Consulting LLC hired Paul Baker. Baker Consulting pays Baker.', [['Baker Consulting LLC', 'Baker Consulting'], ['Paul Baker']]],
  ['Maria Thibodeaux founded Thibodeaux Marine. Thibodeaux Marine pays Thibodeaux.', [['Maria Thibodeaux'], ['Thibodeaux Marine']]],
  ['Thibodeaux & Hale LLP represents Maria Thibodeaux and Paul Hale. Thibodeaux & Hale filed.', [['Thibodeaux & Hale LLP', 'Thibodeaux & Hale'], ['Maria Thibodeaux'], ['Paul Hale']]],
  ['Guidry Family Trust and Guidry Holdings LLC agree. Guidry Holdings pays.', [['Guidry Family Trust'], ['Guidry Holdings LLC', 'Guidry Holdings']]],
]));

test('the word before a name is no part of it', () => {
  const words = 'When If After Before Since While Because Although Whereas Upon Under Between Both Does Has Is Should Can Will Once Unless Until Where Then Also Only Even Here There Today Currently Unfortunately Per Via During Within Without Despite Yes Now Why How What Who Which Notify Client';
  apart(words.split(' ').map((w) => [`${w} Egret Energy LLC pays, all is well. Egret Energy LLC pays on time.`, [['Egret Energy LLC']]]));
  apart([
    ['Teche Marine LLC and Cocodrie Holdings LLC agree.\n\nIN NO EVENT SHALL TECHE MARINE BE LIABLE TO COCODRIE HOLDINGS FOR LOST PROFITS.', [['Teche Marine LLC', 'TECHE MARINE'], ['Cocodrie Holdings LLC', 'COCODRIE HOLDINGS']]],
    ['Egret Energy LLC sells pumps.\n\nEGRET ENERGY LLC MAKES NO WARRANTIES, AND EGRET ENERGY DISCLAIMS ALL OTHERS.', [['Egret Energy LLC', 'EGRET ENERGY']]],
    ['AMENDMENT TO EGRET ENERGY LLC LEASE\n\nEgret Energy LLC rents.', [['Egret Energy LLC', 'EGRET ENERGY LLC']]],
  ]);
});

test('the documents of a session', () => {
  for (const [a, b, name, same] of [
    ['Maria Thibodeaux signed.', 'Paul Thibodeaux called. Thibodeaux paid.', 'Paul Thibodeaux', false],
    ['Heron Quay Holdings LLC signed.', 'Heron Shipping LLC called. Heron Shipping paid.', 'Heron Shipping LLC', false],
    ['Paul Baker signed.', 'Baker Consulting LLC called. Baker paid.', 'Baker Consulting LLC', false],
    ['Baker Consulting LLC signed.', 'Paul Baker called. Baker Consulting paid.', 'Paul Baker', false],
    ['Teche Consulting Group signed.', 'Teche Consulting called.', 'Teche Consulting', true],
    ['Teche Consulting called.', 'Teche Consulting Group signed.', 'Teche Consulting Group', true],
    ['Maria Thibodeaux signed.', 'Maria called.', 'Maria', true],
    ['Maria called.', 'Maria Thibodeaux signed.', 'Maria Thibodeaux', true],
    ['Dr. Maria Thibodeaux signed.', 'M. Thibodeaux called.', 'M. Thibodeaux', true],
  ]) {
    const one = scrub(a), two = scrub(b, { session: one.session }), at = b.indexOf(name);
    const id = two.edits.find((e) => e.start <= at && e.end > at)?.id;
    assert.ok(id, two.text);
    assert.equal(id === one.edits[0].id, same, `${one.text} | ${two.text}`);
  }
});

test('ordinary words and titles are left alone', () => {
  for (const t of ['Client Q1 revenue rose.', 'The Master Services Agreement is signed.', 'He agreed. You agreed. So did they.']) assert.equal(scrub(t).text, t);
});

test('a company with its own legal form is not the longer name beside it, in one text or in the next of a session', () => {
  for (const [a, b] of [['Egret Energy LLC', 'Egret Energy Partners LLC'], ['Teche Capital, Inc.', 'Teche Capital Holdings, Inc.'], ['Quorvex Ltd', 'Quorvex Services Ltd']]) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const one = `This Agreement is between ${x} and ${y}.`, r = scrub(one);
      assert.match(r.text, /between \[ORG_1\]\.? and \[ORG_2\]/, one);
      assert.equal(restore(r.text, r.key), one);
      const first = scrub(`${x} owns the yard.`), next = scrub(`${y} runs it.`, { session: first.session });
      assert.equal(restore(next.text, next.key), `${y} runs it.`);
    }
  }
  // without a form of its own the short name is the long one's
  assert.equal(scrub('Egret Energy Partners LLC owns the yard. Egret Energy runs it.').text, '[ORG_1] owns the yard. [ORG_1] runs it.');
});
