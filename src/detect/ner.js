// A BIO token tagger (BERT NER, such as dslim/bert-base-NER) over text of any length. The model reads at most 512
// pieces, so the text is cut into windows of whole words that overlap; a word in an overlap takes the label of the
// window it sits deeper in. Each word takes its first piece's label, and runs of one tag become spans at the text's
// own offsets (the pipeline's decoded words would put spaces around an apostrophe or a hyphen).

const WORDS = /\w+|\S/g; // BERT splits punctuation off a word itself
const softmax = (a) => { const m = Math.max(...a), e = a.map((x) => Math.exp(x - m)), s = e.reduce((x, y) => x + y); return e.map((x) => x / s); };

// In a browser pass ort, a tokenizer, the config and the model's bytes; in Node the defaults load them from dir.
export async function loadNer(dir, { modelFile = 'onnx/model_quantized.onnx', maxPieces = 510, overlap = 32, ort = null, tokenizer = null, config = null, model = null, session = null } = {}) {
  ort ??= await import('onnxruntime-node');
  if (!config) config = JSON.parse((await import('node:fs')).readFileSync(`${dir}/config.json`, 'utf8'));
  if (!tokenizer) {
    const { AutoTokenizer, env } = await import('@huggingface/transformers');
    Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir.replace(/[^/]+\/[^/]+\/?$/, '')}`, useFSCache: false });
    tokenizer = await AutoTokenizer.from_pretrained(dir.replace(/\/$/, '').split('/').slice(-2).join('/'));
  }
  session ??= await ort.InferenceSession.create(model ?? `${dir}/${modelFile}`, { graphOptimizationLevel: 'all' });
  const labels = Object.keys(config.id2label).map((k) => config.id2label[k]);
  const pieceCache = new Map();
  const pieces = (w) => {
    let p = pieceCache.get(w);
    if (!p) { p = tokenizer.encode(w).slice(1, -1).slice(0, maxPieces); if (pieceCache.size < 50000) pieceCache.set(w, p); }
    return p;
  };
  const i64 = (a) => BigInt64Array.from(a, BigInt);

  /** [{ word, label: 'B-PER', score }] for each word, in one window. */
  async function run(words) {
    const ids = [tokenizer.cls_token_id ?? 101], first = [];
    for (const w of words) { first.push(ids.length); ids.push(...pieces(w)); }
    ids.push(tokenizer.sep_token_id ?? 102);
    const dims = [1, ids.length];
    const logits = (await session.run({
      input_ids: new ort.Tensor('int64', i64(ids), dims),
      attention_mask: new ort.Tensor('int64', i64(ids.map(() => 1)), dims),
      token_type_ids: new ort.Tensor('int64', new BigInt64Array(ids.length), dims),
    })).logits.data;
    const L = labels.length;
    return first.map((t) => {
      const p = softmax(Array.from(logits.subarray(t * L, t * L + L)));
      const k = p.indexOf(Math.max(...p));
      return { label: labels[k], score: p[k] };
    });
  }

  /** Spans [{ start, end, text, label: 'PER', score }], the score being the mean of its words'. */
  return async function find(text) {
    const all = [...text.matchAll(WORDS)].map((m) => ({ w: m[0], a: m.index, b: m.index + m[0].length }));
    const tags = new Array(all.length);
    for (let s = 0, done = 0; s < all.length;) {
      let e = s, n = 0;
      while (e < all.length && (e === s || n + pieces(all[e].w).length <= maxPieces)) n += pieces(all[e++].w).length;
      const got = await run(all.slice(s, e).map((x) => x.w));
      const from = Math.min(done - s, overlap >> 1); // the first half of the overlap stays with the window before
      for (let i = from; i < got.length; i++) tags[s + i] = got[i];
      done = e;
      if (e >= all.length) break;
      s = Math.max(s + 1, e - overlap);
    }
    const spans = [];
    let open = null;
    tags.forEach((t, i) => {
      const [bio, tag] = t.label === 'O' ? ['O'] : t.label.split('-');
      if (bio === 'I' && open?.label === tag && open.last === i - 1) { open.last = i; open.scores.push(t.score); return; }
      open = bio === 'O' ? null : { label: tag, first: i, last: i, scores: [t.score] };
      if (open) spans.push(open);
    });
    return spans.map((x) => {
      const start = all[x.first].a, end = all[x.last].b;
      return { start, end, text: text.slice(start, end), label: x.label, score: x.scores.reduce((a, b) => a + b) / x.scores.length };
    });
  };
}
