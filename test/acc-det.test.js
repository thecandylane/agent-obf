// Candidate third detectors (opt-in): a BIO tagger (bert-base-ner) and token-level GLiNER (gliner-pii-large).
// The runners are checked with a stub model and tokenizer, so these run without the weights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODELS, hasModel, loadDetector } from '../src/detect/models.js';

// one piece per word, ids from a fixed table; [CLS] 101, [SEP] 102
const vocab = new Map();
const tokenizer = {
  cls_token_id: 101, sep_token_id: 102,
  encode: (w) => { if (!vocab.has(w)) vocab.set(w, 1000 + vocab.size); return [101, vocab.get(w), 102]; },
};
const ort = { Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } } };
const tagged = (tags) => ({ // a model that tags each word by its own text
  run: async ({ input_ids }) => {
    const ids = Array.from(input_ids.data, Number), L = 9, out = new Float32Array(ids.length * L);
    const word = new Map([...vocab].map(([w, id]) => [id, w]));
    ids.forEach((id, i) => { out[i * L + (tags[word.get(id)] ?? 0)] = 10; });
    return { logits: { data: out } };
  },
});
const config = { id2label: { 0: 'O', 1: 'B-MISC', 2: 'I-MISC', 3: 'B-PER', 4: 'I-PER', 5: 'B-ORG', 6: 'I-ORG', 7: 'B-LOC', 8: 'I-LOC' } };

test('ner: BIO tags become spans at the text\'s own offsets, across windows', async () => {
  const { loadNer } = await import('../src/detect/ner.js');
  const find = await loadNer(null, { ort, tokenizer, config, session: tagged({ Maria: 3, Thibodeaux: 4, "'": 4, Cocodrie: 5, Holdings: 6, Teche: 5 }), maxPieces: 12, overlap: 4 });
  const filler = 'and then the call went on for a while '.repeat(3);
  const text = `${filler}Maria Thibodeaux of Cocodrie Holdings, ${filler}then Teche Partners.`;
  const got = (await find(text)).map((e) => `${e.label}:${e.text}`);
  assert.deepEqual(got, ['PER:Maria Thibodeaux', 'ORG:Cocodrie Holdings', 'ORG:Teche']);
  for (const e of await find(text)) assert.equal(text.slice(e.start, e.end), e.text);
});

test('ner: a single long run of pieces still moves forward', async () => {
  const { loadNer } = await import('../src/detect/ner.js');
  const find = await loadNer(null, { ort, tokenizer, config, session: tagged({}), maxPieces: 4, overlap: 8 });
  assert.deepEqual(await find('a b c d e f g h i j k l m n o p'), []);
});

test('gliner-token: start, end and inside scores make spans; the lowest of them is the score', async () => {
  const { loadGlinerToken } = await import('../src/detect/gliner-token.js');
  const words = ['Maria', 'Thibodeaux', 'called', 'Cocodrie', 'Holdings', '.'];
  // logits [words, labels, 3]: name = label 0, organization = label 1
  const want = { 0: [[0, 'start', 3], [1, 'end', 2]], 1: [[3, 'start', 4], [4, 'end', 4]] };
  const session = {
    run: async ({ text_lengths }) => {
      const n = Number(text_lengths.data[0]), out = new Float32Array(n * 2 * 3).fill(-10);
      for (const [e, marks] of Object.entries(want)) {
        const [[a], [b]] = marks;
        for (let i = a; i <= b; i++) out[(i * 2 + +e) * 3 + 2] = 3; // inside
        for (const [i, what, v] of marks) out[(i * 2 + +e) * 3 + (what === 'start' ? 0 : 1)] = v;
      }
      return { logits: { data: out } };
    },
  };
  const find = await loadGlinerToken(null, { ort, tokenizer, session });
  const text = words.join(' ').replace(' .', '.');
  const got = await find(text, ['name', 'organization'], 0.5);
  assert.deepEqual(got.map((e) => `${e.label}:${e.text}`), ['name:Maria Thibodeaux', 'organization:Cocodrie Holdings']);
  const sig = (x) => 1 / (1 + Math.exp(-x));
  assert.ok(Math.abs(got[0].score - sig(2)) < 1e-6, 'the lowest of start, end and inside');
  assert.deepEqual(await find(text, ['name', 'organization'], 0.99), [], 'nothing clears a high cut-off');
});

test('the candidates are pinned and opt-in', () => {
  for (const name of ['gliner-pii-large', 'bert-base-ner']) {
    const spec = MODELS[name];
    assert.ok(Object.values(spec.files).every((h) => /^[0-9a-f]{64}$/.test(h)), `${name}: every file has its SHA-256 pinned`);
    assert.match(spec.revision, /^[0-9a-f]{40}$/);
  }
});

test('bert-base-ner finds a name and a company', { skip: !hasModel('bert-base-ner') && 'bert-base-ner not pulled' }, async () => {
  const find = await loadDetector('bert-base-ner');
  const got = (await find('Maria Thibodeaux at Cocodrie Holdings called Teche Partners on 337-555-0142.')).map((f) => `${f.type}:${f.text}`);
  assert.ok(got.includes('PERSON:Maria Thibodeaux'), JSON.stringify(got));
  assert.ok(got.some((g) => /^ORG:Cocodrie/.test(g)), JSON.stringify(got));
});

test('gliner-pii-large finds a name and a company', { skip: !hasModel('gliner-pii-large') && 'gliner-pii-large not pulled' }, async () => {
  const find = await loadDetector('gliner-pii-large');
  const got = (await find('Maria Thibodeaux at Cocodrie Holdings called Teche Partners on 337-555-0142.')).map((f) => `${f.type}:${f.text}`);
  assert.ok(got.includes('PERSON:Maria Thibodeaux'), JSON.stringify(got));
  assert.ok(got.includes('ORG:Cocodrie Holdings'), JSON.stringify(got));
});
