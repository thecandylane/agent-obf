// Token-level GLiNER (such as knowledgator/gliner-pii-large-v1.0): instead of scoring every span, the model scores
// each word as the start, the end or the inside of each label. A span runs from a start to an end of one label with
// every word between inside it, and scores the lowest of those. Decoding follows the gliner Python package's
// TokenDecoder (Apache-2.0); the prompt and the windows are the same as src/detect/gliner.js.

const WORDS = /\w+(?:[-_]\w+)*|\S/g;
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

// In a browser pass ort (onnxruntime-web), a tokenizer and the model's bytes; in Node the defaults load the files under dir.
export async function loadGlinerToken(dir, { modelFile = 'onnx/model_quint8.onnx', window = 256, overlap = 32, ort = null, tokenizer = null, model = null, session = null } = {}) {
  ort ??= await import('onnxruntime-node');
  if (!tokenizer) {
    const { AutoTokenizer, env } = await import('@huggingface/transformers');
    Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir.replace(/[^/]+\/[^/]+\/?$/, '')}`, useFSCache: false });
    tokenizer = await AutoTokenizer.from_pretrained(dir.replace(/\/$/, '').split('/').slice(-2).join('/'));
  }
  session ??= await ort.InferenceSession.create(model ?? `${dir}/${modelFile}`, { graphOptimizationLevel: 'all' });
  const pieceCache = new Map();
  const pieces = (w) => {
    let p = pieceCache.get(w);
    if (!p) { p = tokenizer.encode(w).slice(1, -1); if (pieceCache.size < 50000) pieceCache.set(w, p); }
    return p;
  };
  const i64 = (a) => BigInt64Array.from(a, BigInt);

  async function run(words, labels) {
    const prompt = labels.flatMap((l) => ['<<ENT>>', l]).concat('<<SEP>>');
    const ids = [tokenizer.cls_token_id ?? 1], mask = [0];
    let c = 1;
    prompt.forEach((w) => { for (const t of pieces(w)) { ids.push(t); mask.push(0); } });
    for (const w of words) pieces(w).forEach((t, k) => { ids.push(t); mask.push(k === 0 ? c++ : 0); });
    ids.push(tokenizer.sep_token_id ?? 2); mask.push(0);
    const feeds = {
      input_ids: new ort.Tensor('int64', i64(ids), [1, ids.length]),
      attention_mask: new ort.Tensor('int64', i64(ids.map(() => 1)), [1, ids.length]),
      words_mask: new ort.Tensor('int64', i64(mask), [1, ids.length]),
      text_lengths: new ort.Tensor('int64', i64([words.length]), [1, 1]),
    };
    return (await session.run(feeds)).logits.data; // [1, words, labels, 3]: start, end, inside
  }

  /** Spans for the labels, scored; overlapping spans resolved greedily by score (flat NER). */
  return async function find(text, labels, threshold = 0.5) {
    const all = [...text.matchAll(WORDS)].map((m) => ({ w: m[0], a: m.index, b: m.index + m[0].length }));
    const L = labels.length, cands = [];
    for (let s = 0; s < all.length; s += window - overlap) {
      const part = all.slice(s, s + window);
      const logits = await run(part.map((x) => x.w), labels);
      const p = (i, e, k) => sigmoid(logits[(i * L + e) * 3 + k]);
      for (let e = 0; e < L; e++) for (let i = 0; i < part.length; i++) {
        const start = p(i, e, 0);
        if (start < threshold) continue;
        // walk on while every word is inside; each end met on the way closes a span
        let low = start;
        for (let j = i; j < part.length; j++) {
          low = Math.min(low, p(j, e, 2));
          if (low < threshold) break;
          const end = p(j, e, 1);
          if (end >= threshold) cands.push({ start: part[i].a, end: part[j].b, label: labels[e], score: Math.min(low, end) });
        }
      }
      if (s + window >= all.length) break;
    }
    cands.sort((x, y) => y.score - x.score);
    const kept = [];
    for (const c of cands) if (!kept.some((k) => c.start < k.end && k.start < c.end)) kept.push(c);
    return kept.sort((x, y) => x.start - y.start).map((k) => ({ ...k, text: text.slice(k.start, k.end) }));
  };
}
