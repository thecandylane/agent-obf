// The pinned models: repository, revision, license and each file's SHA-256. Data only, so the browser can use it.
export const MODELS = {
  'privacy-filter': {
    repo: 'openai/privacy-filter',
    revision: '7ffa9a043d54d1be65afb281eddf0ffbe629385b',
    license: 'Apache-2.0',
    dtype: 'q4',
    files: {
      'config.json': 'b2b26a4a4a000639ad30b0c264adbefe365bdb567fbd7bb27303b8c438375bd1',
      'tokenizer.json': '0614fe83cadab421296e664e1f48f4261fa8fef6e03e63bb75c20f38e37d07d3',
      'tokenizer_config.json': '6c14af9ce1a284d3c3c5146b26efe4cd589c68e1dd4e9d94455606ec911ba774',
      'onnx/model_q4.onnx': '8f7dee8b46d096f052b359375dfba5d983cc4d18c44a783bf548615c472f8dea',
      'onnx/model_q4.onnx_data': 'f30998e28c71c5374cc7e8b7de8f0f83e981592c0c2d652d2ad4928454dbb496',
    },
    // its eight classes; it has no organization class. Dates are left to the rules and the policy.
    types: { private_person: 'PERSON', private_address: 'ADDRESS', private_email: 'EMAIL', private_phone: 'PHONE', private_url: 'URL', account_number: 'ACCOUNT', secret: 'SECRET' },
  },
  'gliner-pii': {
    kind: 'gliner',
    repo: 'knowledgator/gliner-pii-base-v1.0',
    minScore: 0.3, // chosen on dev (eval/run.js --min-score): leaks fell sharply from 0.5 at a small cost in wrong cuts
    revision: '61726e0ad791dcab3e29339bbec3ad42ded65641',
    license: 'Apache-2.0',
    files: {
      'tokenizer.json': 'ee028763434d18611c1c36356ea1d050e90a9fa94ede57fac48b39f85f818ad1',
      'tokenizer_config.json': '3ec8a90d8758fbc56d50831990c3a3a65660f020c5b06534adf43b04091ffa9e',
      'special_tokens_map.json': 'b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21',
      'added_tokens.json': 'c358eb74586ab438484d8acf4534f67283b33041bc5ffee6b20a4a075cdc3cd6',
      'onnx/model_quint8.onnx': '0514c8fd86d0513ce5351a3267f132b57d5bcd8f99a90d43cde1228092881d19',
    },
    // labels are asked for at run time; these are what the rules miss most
    types: { name: 'PERSON', organization: 'ORG', 'case number': 'ID', username: 'HANDLE', 'employee id': 'ID', 'account number': 'ACCOUNT', 'location address': 'ADDRESS' },
  },
  // gliner-pii fine-tuned on the train splits of Nemotron-PII, Gretel finance, TAB and PrivacyBench's generated sets
  // (scripts/finetune-gliner.py). Built on this machine and not published: pullModel refuses it. Opt-in.
  'gliner-pii-ft': {
    kind: 'gliner',
    local: 'scripts/finetune-gliner.py, then scripts/export-gliner-onnx.py (see README)',
    repo: 'local/gliner-pii-ft',
    minScore: 0.02, // chosen on dev like the stock one: its scores run lower; leaks kept falling down to 0.02 while wrong cuts stayed under the stock model's
    revision: 'local',
    license: 'Apache-2.0', // the base model's; the training data's attribution is in its NOTICE
    files: {
      'tokenizer.json': 'ee028763434d18611c1c36356ea1d050e90a9fa94ede57fac48b39f85f818ad1',
      'tokenizer_config.json': '3ec8a90d8758fbc56d50831990c3a3a65660f020c5b06534adf43b04091ffa9e',
      'special_tokens_map.json': 'b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21',
      'added_tokens.json': 'c358eb74586ab438484d8acf4534f67283b33041bc5ffee6b20a4a075cdc3cd6',
      'NOTICE': '58d88edbcfbff7c7dc257bf96a2cf854039d474082cabb1a46e768e420dcb120',
      'onnx/model_quint8.onnx': 'e9d51ec107bf864146320a03d77e30f770ec5b411baa3b28cb02ba14e4805b7d',
    },
    // the stock labels, plus one it was trained on for the other ID numbers (customer, patient, plan, licence)
    types: { name: 'PERSON', organization: 'ORG', 'case number': 'ID', username: 'HANDLE', 'employee id': 'ID', 'account number': 'ACCOUNT', 'location address': 'ADDRESS', 'id number': 'ID' },
  },
  // not a detector: speech to text for recordings (src/transcribe.js), so a meeting can be scrubbed like any text
  'whisper-base': {
    kind: 'asr',
    repo: 'onnx-community/whisper-base',
    revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    license: 'Apache-2.0',
    dtype: 'q8',
    files: {
      'config.json': 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b',
      'generation_config.json': '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0',
      'preprocessor_config.json': 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
      'tokenizer.json': '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
      'tokenizer_config.json': '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573',
      'onnx/encoder_model_quantized.onnx': '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46',
      'onnx/decoder_model_merged_quantized.onnx': 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b',
    },
  },
};
