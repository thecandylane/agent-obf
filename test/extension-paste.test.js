// The extension's paste guard, run in a bare context: whatever flavour holds the text, the page's paste is stopped
// and the text goes to be scrubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../extension/content.js', import.meta.url), 'utf8');

function paste(flavours, box = { isContentEditable: true, tagName: 'DIV' }) {
  let handler;
  const sent = [];
  const ctx = {
    addEventListener: (type, fn) => { if (type === 'paste') handler = fn; },
    getSelection: () => ({ rangeCount: 0 }),
    // text and attributes by pattern: enough for these snippets
    DOMParser: class { parseFromString(html) { return { body: { textContent: html.replace(/<[^>]*>/g, ''),
      querySelectorAll: () => [...html.matchAll(/<\w[^>]*>/g)].map(([tag]) => ({ attributes: [...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => ({ name, value })) })) } }; } },
    document: { documentElement: { append() {} }, createElement: () => ({ attachShadow: () => ({ append() {} }), style: {}, setAttribute() {}, remove() {} }) },
    setTimeout() {},
    chrome: { runtime: { sendMessage: (m) => { sent.push(m); return new Promise(() => {}); }, onMessage: { addListener() {} } } },
  };
  vm.runInNewContext(src, ctx);
  const e = { isTrusted: true, stopped: false, composedPath: () => [box], clipboardData: { getData: (t) => flavours[t] ?? '' },
    preventDefault() { this.stopped = true; }, stopImmediatePropagation() {} };
  handler(e);
  return { stopped: e.stopped, sent };
}

test('a blank plain-text flavour does not let the HTML flavour through unscrubbed', () => {
  const r = paste({ 'text/plain': ' ', 'text/html': '<p>Maria Thibodeaux, SSN 123-45-6789</p>' });
  assert.equal(r.stopped, true);
  assert.equal(r.sent[0]?.text, 'Maria Thibodeaux, SSN 123-45-6789');
});

test('plain text is scrubbed as before; an empty clipboard is left alone', () => {
  assert.equal(paste({ 'text/plain': 'Maria' }).sent[0].text, 'Maria');
  assert.equal(paste({ 'text/plain': ' ' }).stopped, false);
});

// #8 (second pentest): every field the browser pastes into is guarded, and a target the guard cannot recognise
// (a closed shadow root's host, a custom editor) has its paste stopped and scrubbed all the same
test('a paste into any field, or one the guard cannot see into, is stopped and scrubbed', () => {
  for (const el of [{ tagName: 'INPUT', type: 'search' }, { tagName: 'INPUT', type: 'email' }, { tagName: 'INPUT', type: 'url' },
    { tagName: 'DIV', getAttribute: (a) => (a === 'role' ? 'textbox' : null) }, { tagName: 'CHAT-COMPOSER' }]) {
    const r = paste({ 'text/plain': 'Maria Thibodeaux, SSN 123-45-6789' }, el);
    assert.equal(r.stopped, true, JSON.stringify(el));
    assert.equal(r.sent[0]?.text, 'Maria Thibodeaux, SSN 123-45-6789');
  }
});

// #9 (fourth pentest): HTML with no text of its own carries values in attributes (alt, href, style, title); the page
// must never get that HTML. The paste is stopped, and the attribute values go to be scrubbed as text.
test('an HTML paste with no text is stopped; its attribute values are scrubbed, never pasted as HTML', () => {
  for (const html of ['<img alt="Dr. Maria Thibodeaux" src="data:image/gif;base64,R0lGOD">', '<a href="mailto:maria@egret-energy.example"><img src="x.gif"></a>',
    '<div style="background-image:url(https://x.example/p?ssn=123-45-6789)"></div>', '<span title="acct 4471920385"></span>']) {
    const r = paste({ 'text/plain': ' ', 'text/html': html });
    assert.equal(r.stopped, true, html);
    const value = html.match(/(?:alt|href|style|title)="([^"]*)"/)[1];
    assert.ok(r.sent[0]?.text.includes(value), html);
    assert.ok(!r.sent[0].text.includes('data:image'), 'a data: URI is not text');
  }
  // HTML with nothing to read is still stopped, and nothing is sent or pasted
  const r = paste({ 'text/html': '<img src="data:image/gif;base64,R0lGOD">' });
  assert.equal(r.stopped, true);
  assert.equal(r.sent.length, 0);
});
