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
  // Candidates for a third detector, opt-in. Their dev numbers are in README.md.
  'gliner-pii-large': {
    kind: 'gliner-token', // token-level GLiNER: start, end and inside scores per word (src/detect/gliner-token.js)
    repo: 'knowledgator/gliner-pii-large-v1.0',
    revision: 'f847f54fbc97ad6e78bfa20ed9c5e5d5c43327b9',
    license: 'Apache-2.0',
    files: {
      'tokenizer.json': '8ab96e6f4643bf269d56818f7f507c8ac1173adb28402704dfe7b7c1e6124ccf',
      'tokenizer_config.json': '884542579ae0063aaf25a0a19f66838428f3070b1740dc30c8dea20d79b51365',
      'special_tokens_map.json': 'b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21',
      'onnx/model_quint8.onnx': '65260f808caecc0a9f3ebf3c07303809155a82cd78b20ca5ea1fa06377436c44',
    },
    types: { name: 'PERSON', organization: 'ORG', 'case number': 'ID', username: 'HANDLE', 'employee id': 'ID', 'account number': 'ACCOUNT', 'location address': 'ADDRESS' },
  },
  'bert-base-ner': {
    kind: 'ner', // a plain BIO tagger (src/detect/ner.js); only people and organisations are kept
    repo: 'Xenova/bert-base-NER', // dslim/bert-base-NER (MIT) exported to ONNX
    revision: '8e892123e8b7c2c0c2bd1dcb598b7d244c4e53aa',
    license: 'MIT',
    files: {
      'config.json': 'a73a2eccc921bbdea95a94b49a157d3694b5c2abbae7a6f3000e14404a9c31a8',
      'tokenizer.json': '343989712a36cd8b253efeaf8baf6a08b9d2583f78e395e83832e8ee9f8d8ee1',
      'tokenizer_config.json': '5be1a180e9badb4811a6c31502d70fb35a085af5457982937419c42d7530bae6',
      'onnx/model_quantized.onnx': 'caaee70a5518ec7f9e46e5308fcc9263a8c227703a9ce46cf61c69a552349648',
    },
    types: { PER: 'PERSON', ORG: 'ORG' },
  },
  // nvidia/gliner-PII (revision bd23e8ef4425fd04e34c5204ab49ffaa706eae79), exported to ONNX on this machine: NVIDIA
  // publishes PyTorch weights only. Its licence allows commercial use and redistribution with a copy of the licence
  // and a NOTICE, but NVIDIA may change it and it ends if a guardrail is bypassed, so it is not Apache or MIT. Local only.
  'nvidia-gliner-pii': {
    kind: 'gliner',
    local: 'scripts/export-gliner-onnx.py --fp32 from nvidia/gliner-PII (see README.md)',
    modelFile: 'onnx/model.onnx', // 32-bit, 1.8 GB: in 8 bits it scores names and companies near zero
    repo: 'local/nvidia-gliner-pii',
    revision: 'local',
    license: 'NVIDIA Open Model License',
    files: {
      'tokenizer.json': '953deb290bdcbd985bb91223801eeb4bea79021f0d2e24ebb764dcd2b0816cf9',
      'tokenizer_config.json': '90ccec9ada3be53f8ef5da7187ab669ba0a8ae7d5c4d3b7cf10550a24fd7994d',
      'special_tokens_map.json': 'b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21',
      'added_tokens.json': '0a4df7f7953a90443fa51b6ca723242f6cb29e7fc34b1f27fc320c8e60de45b7',
      'NOTICE': '5180dd595192e5c39b97833ceff2424c5a25124a3464e679e620fec31ec23c2f',
      'onnx/model.onnx': 'a5e0a7c8f37efcdd35e7aa1a09b8a87489b49bd5a71d424010d7ca98ed933ca2',
    },
    // the labels it was trained on (Nemotron-PII's)
    types: { first_name: 'PERSON', last_name: 'PERSON', company_name: 'ORG', user_name: 'HANDLE', employee_id: 'ID', customer_id: 'ID', account_number: 'ACCOUNT', street_address: 'ADDRESS' },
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
