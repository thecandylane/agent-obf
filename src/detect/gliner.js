// GLiNER (span mode) in Node: the model reads a list of labels and the text, and scores every span of up to
// max_width words against every label. Pre- and post-processing follow the gliner npm package (MIT,
// github.com/Ingvarstep/GLiNER.js), rewritten for onnxruntime (Node or web) and transformers.js v4.

const WORDS = /\w+(?:[-_]\w+)*|\S/g;
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

// In a browser (the extension) pass ort (onnxruntime-web), a tokenizer and the model's bytes; in Node the defaults
// load onnxruntime-node and the files under dir.
export async function loadGliner(dir, { modelFile = 'onnx/model_quint8.onnx', maxWidth = 12, window = 256, overlap = 32, ort = null, tokenizer = null, model = null } = {}) {
  ort ??= await import('onnxruntime-node');
  if (!tokenizer) {
    const { AutoTokenizer, env } = await import('@huggingface/transformers');
    Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir.replace(/[^/]+\/[^/]+\/?$/, '')}`, useFSCache: false });
    tokenizer = await AutoTokenizer.from_pretrained(dir.replace(/\/$/, '').split('/').slice(-2).join('/'));
  }
  const session = await ort.InferenceSession.create(model ?? `${dir}/${modelFile}`, { graphOptimizationLevel: 'all' });
  const pieceCache = new Map();
  const pieces = (w) => {
    let p = pieceCache.get(w);
    if (!p) { p = tokenizer.encode(w).slice(1, -1); if (pieceCache.size < 50000) pieceCache.set(w, p); }
    return p;
  };

  async function run(words, labels) {
    // the prompt: <<ENT>> label <<ENT>> label … <<SEP>>, then the words; only each word's first piece is marked
    const prompt = labels.flatMap((l) => ['<<ENT>>', l]).concat('<<SEP>>');
    const ids = [tokenizer.cls_token_id ?? 1], mask = [0];
    let c = 1;
    prompt.forEach((w) => { for (const t of pieces(w)) { ids.push(t); mask.push(0); } });
    for (const w of words) pieces(w).forEach((t, k) => { ids.push(t); mask.push(k === 0 ? c++ : 0); });
    ids.push(tokenizer.sep_token_id ?? 2); mask.push(0);
    const n = words.length;
    const spanIdx = new BigInt64Array(n * maxWidth * 2), spanMask = new Uint8Array(n * maxWidth);
    for (let i = 0; i < n; i++) for (let j = 0; j < maxWidth; j++) {
      const k = i * maxWidth + j, end = Math.min(i + j, n - 1);
      spanIdx[2 * k] = BigInt(i); spanIdx[2 * k + 1] = BigInt(end); spanMask[k] = i + j < n ? 1 : 0;
    }
    const i64 = (a) => BigInt64Array.from(a, BigInt);
    const feeds = {
      input_ids: new ort.Tensor('int64', i64(ids), [1, ids.length]),
      attention_mask: new ort.Tensor('int64', i64(ids.map(() => 1)), [1, ids.length]),
      words_mask: new ort.Tensor('int64', i64(mask), [1, ids.length]),
      text_lengths: new ort.Tensor('int64', i64([n]), [1, 1]),
      span_idx: new ort.Tensor('int64', spanIdx, [1, n * maxWidth, 2]),
      span_mask: new ort.Tensor('bool', spanMask, [1, n * maxWidth]),
    };
    const logits = (await session.run(feeds)).logits.data; // [1, n, maxWidth, labels]
    return logits;
  }

  /** Spans for the labels, scored; overlapping spans resolved greedily by score (flat NER). */
  return async function find(text, labels, threshold = 0.5) {
    const all = [...text.matchAll(WORDS)].map((m) => ({ w: m[0], a: m.index, b: m.index + m[0].length }));
    const cands = [];
    for (let s = 0; s < all.length; s += window - overlap) {
      const part = all.slice(s, s + window);
      const logits = await run(part.map((x) => x.w), labels);
      const L = labels.length;
      for (let i = 0; i < part.length; i++) for (let j = 0; j < maxWidth && i + j < part.length; j++) for (let e = 0; e < L; e++) {
        const p = sigmoid(logits[(i * maxWidth + j) * L + e]);
        if (p >= threshold) cands.push({ start: part[i].a, end: part[i + j].b, label: labels[e], score: p });
      }
      if (s + window >= all.length) break;
    }
    cands.sort((x, y) => y.score - x.score);
    const kept = [];
    for (const c of cands) if (!kept.some((k) => c.start < k.end && k.start < c.end)) kept.push(c);
    return kept.sort((x, y) => x.start - y.start).map((k) => ({ ...k, text: text.slice(k.start, k.end) }));
  };
}
