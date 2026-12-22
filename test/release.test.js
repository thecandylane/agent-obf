// What a release must carry: the license texts of what it bundles, and a manifest the Chrome Web Store accepts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the third-party license texts are whole, and the npm package carries them', () => {
  const t = read('THIRD_PARTY_LICENSES.txt');
  for (const part of ['nicknames.js', 'common-words.js', 'name-words.js', 'confusables.js', '@huggingface/transformers', 'onnxruntime-web',
    'END OF TERMS AND CONDITIONS', 'Copyright 2000-2026 by Kevin Atkinson', 'UNICODE LICENSE V3', 'Permission is hereby granted, free of charge']) assert.ok(t.includes(part), part);
  assert.ok(!t.includes('-->')); // build-web.mjs puts it in an HTML comment
  assert.ok(JSON.parse(read('package.json')).files.includes('THIRD_PARTY_LICENSES.txt'));
});

test("the extension's description fits Chrome's 132 characters", () => {
  assert.ok(JSON.parse(read('extension/manifest.json')).description.length <= 132);
});
