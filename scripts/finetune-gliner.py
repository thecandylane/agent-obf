# Fine-tunes knowledgator/gliner-pii-base-v1.0 on the TRAIN splits of four openly licensed PII datasets, so it misses
# fewer organisations and people. Seeded; the weights stay on this machine and are never uploaded.
#
#   python3 -m venv .venv && .venv/bin/pip install torch gliner accelerate onnx onnxruntime pyarrow pandas
#   .venv/bin/python -I scripts/finetune-gliner.py            fetch, build, check overlap, train
#   .venv/bin/python -I scripts/finetune-gliner.py --check    fetch, build and check overlap only
#   then: .venv/bin/python -I scripts/export-gliner-onnx.py
#
# Base model: https://huggingface.co/knowledgator/gliner-pii-base-v1.0 @ 61726e0ad791dcab3e29339bbec3ad42ded65641,
# Apache-2.0 (the PyTorch weights of the ONNX file src/detect/registry.js pins).
#
# Training data, each from its public source at a pinned revision, TRAIN split only:
#   Nemotron-PII      https://huggingface.co/datasets/nvidia/Nemotron-PII @ b70ffaf5ff39e079776134c5bf4381f00a9fd1ed,
#                     data/train-00000-of-00001.parquet, CC-BY-4.0 ("ready for commercial use")
#   Gretel finance    https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual
#                     @ 7b844d16738527a04264f50214cb426a4cea0897, data/English_train-00000-of-00001.parquet, Apache-2.0
#   TAB               https://github.com/NorskRegnesentral/text-anonymization-benchmark
#                     @ 558e09e26d6b36f5f78440074e6a233946d98bd9, echr_train.json, MIT (c) Norsk Regnesentral
#   PrivacyBench      https://huggingface.co/datasets/TonicAI/Privacy-Bench @ a558605ebae33fa8251661cbdec01f27984f3bfc,
#                     CC-BY-4.0: the 15 generated persona sets in eval/data/raw/pb, minus every row eval/fetch.py put in
#                     the dev split. The card calls it a benchmark; its licence allows training and redistribution.
# Never used: the Nemotron and Gretel TEST parquet (dev and holdout come from it), TAB's dev and test files, and the
# six human-annotated PrivacyBench sets (PB_HUMAN in eval/fetch.py), which are the holdout.
#
# NOTICE for the weights: fine-tuned from knowledgator/gliner-pii-base-v1.0 (Apache-2.0) on Nemotron-PII by NVIDIA
# (CC-BY-4.0), Gretel synthetic_pii_finance_multilingual (Apache-2.0), TAB by Norsk Regnesentral (MIT) and Tonic
# PrivacyBench (CC-BY-4.0).
import argparse, ast, hashlib, json, os, pathlib, random, re, sys, time, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
CACHE = pathlib.Path(os.environ.get('AGENT_OBF_TRAIN', pathlib.Path.home() / '.cache/agent-obf/train'))
RAW, BASE, OUT = CACHE / 'raw', CACHE / 'base', CACHE / 'ft'
DEV = ROOT / 'eval/data/dev'
PB_RAW = ROOT / 'eval/data/raw/pb'

BASE_URL = 'https://huggingface.co/knowledgator/gliner-pii-base-v1.0/resolve/61726e0ad791dcab3e29339bbec3ad42ded65641'
BASE_FILES = 'gliner_config.json pytorch_model.bin added_tokens.json special_tokens_map.json spm.model tokenizer.json tokenizer_config.json'.split()
SOURCES = {  # file: (url, sha256)
    'nemotron_train.parquet': ('https://huggingface.co/datasets/nvidia/Nemotron-PII/resolve/b70ffaf5ff39e079776134c5bf4381f00a9fd1ed/data/train-00000-of-00001.parquet',
                               '9cb1a88c339ab84ddbc35ccdde4f6bb713300f5585881f9e02b8db1e0dfdbece'),
    'gretel_en_train.parquet': ('https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual/resolve/7b844d16738527a04264f50214cb426a4cea0897/data/English_train-00000-of-00001.parquet',
                                '2858af81ec59d8528f81059facb099ac33e6b47caf2501da3eac113bccfee9c7'),
    'echr_train.json': ('https://raw.githubusercontent.com/NorskRegnesentral/text-anonymization-benchmark/558e09e26d6b36f5f78440074e6a233946d98bd9/echr_train.json',
                        '4aba41f8ac305ff9e93dd6f0bbc16756e57e9ace396c827931fab70e18d8c6a6'),
}
PB_SETS = '''aaron_pfizer camille_nike devon_marriott_international elena_stripe grace_deere_company hannah_salesforce
  malik_spotify marcus_boeing priya_charles_schwab ray_raymond_james sofia_netflix tanya_kroger victor_delta_air_lines
  wells_wells_fargo yusuf_procter_gamble'''.split()
PB_HUMAN = 'megan_donovan_eli_lilly morgan_morgan_stanley daniel_lincoln_financial_group isabella_chipotle nora_caterpillar renee_tyson_foods'.split()
assert not set(PB_SETS) & set(PB_HUMAN)

# The labels registry.js asks for, in its order, plus 'id number' for the other ID numbers the eval counts as direct.
# Each source is trained only on the labels it annotates, so a value it never labels is not taught as a negative.
# (The first run left customer, patient and plan numbers unlabelled; the model then learned to skip them.)
LABELS = ['name', 'organization', 'case number', 'username', 'employee id', 'account number', 'location address', 'id number']
IDS = 'customer_id medical_record_number health_plan_beneficiary_number certificate_license_number unique_id tax_id ssn passport_number driver_license_number license_plate vehicle_identifier device_identifier'.split()
BANK = 'bank_routing_number swift_bic swift_bic_code credit_debit_card credit_card_number'.split()
MAP = {
    'nemotron': {'first_name': 'name', 'last_name': 'name', 'company_name': 'organization', 'user_name': 'username',
                 'employee_id': 'employee id', 'account_number': 'account number', 'street_address': 'location address'},
    'gretel': {'name': 'name', 'first_name': 'name', 'last_name': 'name', 'company': 'organization', 'user_name': 'username',
               'employee_id': 'employee id', 'bban': 'account number', 'iban': 'account number', 'street_address': 'location address'},
    'pb': {'NAME_GIVEN': 'name', 'NAME_FAMILY': 'name', 'ORGANIZATION': 'organization', 'USERNAME': 'username',
           'EMPLOYEE_ID': 'employee id', 'ACCOUNT_NUMBER': 'account number', 'LOCATION_ADDRESS': 'location address'},
    # TAB: people and application numbers someone must not see; its courts and governments are left out
    'tab': {'PERSON': 'name', 'CODE': 'case number'},
}
# the rest of the ID numbers: account-like ones as account numbers, every other one as an ID number
for k in ('nemotron', 'gretel'):
    MAP[k].update({x: 'id number' for x in IDS}, **{x: 'account number' for x in BANK})
SOURCE_LABELS = {k: [l for l in LABELS if l in set(v.values())] for k, v in MAP.items()}
SOURCE_LABELS['negative'] = LABELS

# the same words gliner.js reads: JS's \w is ASCII only
WORDS = re.compile(r'\w+(?:[-_]\w+)*|\S', re.ASCII)
WINDOW, MAX_WIDTH = 256, 12
SEED = 7


def fetch(url, path, sha=None):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        print('fetching', url, flush=True)
        urllib.request.urlretrieve(url, f'{path}.part')
        os.rename(f'{path}.part', path)
    if sha and hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        sys.exit(f'{path}: SHA-256 does not match the pinned one')
    return path


def merge_names(spans, text):
    """Given name + family name side by side become one name, as the model is asked for them."""
    out = []
    for s in sorted(spans, key=lambda s: (s[0], s[1])):
        if out and out[-1][2] == s[2] == 'name' and text[out[-1][1]:s[0]].strip() == '' and s[0] >= out[-1][1]:
            out[-1] = (out[-1][0], s[1], 'name')
        else:
            out.append(s)
    return out


def chunks(text, spans, source, doc_id):
    """Words and word-level spans, cut into windows of WINDOW words that never cut a span."""
    words = [(m.group(), m.start(), m.end()) for m in WORDS.finditer(text)]
    ner = []
    for a, b, label in spans:
        idx = [i for i, (_, s, e) in enumerate(words) if s < b and e > a]
        if not idx:
            continue
        if idx[-1] - idx[0] + 1 > MAX_WIDTH:
            return []  # a span the model cannot score: leave the document out rather than teach it as a negative
        ner.append((idx[0], idx[-1], label))
    ner.sort()
    out, start = [], 0
    while start < len(words):
        end = min(start + WINDOW, len(words))
        for s, e, _ in ner:  # move the cut back before a span it would split
            if s < end <= e:
                end = s
        if end <= start:
            end = min(start + WINDOW, len(words))
        part = [(s - start, e - start, l) for s, e, l in ner if s >= start and e < end]
        out.append({'tokenized_text': [w for w, _, _ in words[start:end]], 'ner': part, 'ner_labels': SOURCE_LABELS[source],
                    'source': source, 'doc': doc_id, 'text': text[words[start][1]:words[end - 1][2]]})
        start = end
    return out


def load_sources(limits, rng):
    import pandas as pd
    raw = {k: fetch(u, RAW / k, h) for k, (u, h) in SOURCES.items()}
    docs = []  # (source, id, text, [(start, end, label)])

    df = pd.read_parquet(raw['nemotron_train.parquet'])
    df = df[df.locale == 'us']  # dev is US documents; the international ones are left for a later run
    for _, r in df.sample(n=min(limits['nemotron'], len(df)), random_state=SEED).iterrows():
        spans = [(s['start'], s['end'], MAP['nemotron'][s['label']]) for s in ast.literal_eval(r['spans']) if s['label'] in MAP['nemotron']]
        docs.append(('nemotron', r['uid'], r['text'], merge_names(spans, r['text'])))

    g = pd.read_parquet(raw['gretel_en_train.parquet'])
    for _, r in g.sample(n=min(limits['gretel'], len(g)), random_state=SEED).iterrows():
        spans = [(s['start'], s['end'], MAP['gretel'][s['label']]) for s in json.loads(r['pii_spans']) if s['label'] in MAP['gretel']]
        docs.append(('gretel', int(r['__index_level_0__']), r['generated_text'], merge_names(spans, r['generated_text'])))

    tab = json.load(open(raw['echr_train.json']))
    rng.shuffle(tab)
    for d in tab[:limits['tab']]:
        ann = sorted(d['annotations'].items())[0][1]  # one annotator, so a span is never both labelled and not
        spans = [(m['start_offset'], m['end_offset'], MAP['tab'][m['entity_type']]) for m in ann['entity_mentions']
                 if m['entity_type'] in MAP['tab'] and (m['identifier_type'] == 'DIRECT' or (m['entity_type'] == 'PERSON' and m['identifier_type'] == 'QUASI'))]
        docs.append(('tab', d['doc_id'], d['text'], spans))

    dev_ids = {json.loads(l)['id'] for l in open(DEV / 'privacybench_gen.jsonl')}
    pb = []
    for name in PB_SETS:
        for l in open(PB_RAW / f'{name}_spans.jsonl'):
            r = json.loads(l)
            if f"{name}:{r['meta']['row_id']}" in dev_ids:
                continue
            spans = [(s['start'], s['end'], MAP['pb'][s['label']]) for s in r['ground_truth_spans'] if s['label'] in MAP['pb']]
            pb.append(('pb', f"{name}:{r['meta']['row_id']}", r['text'], merge_names(spans, r['text'])))
    rng.shuffle(pb)
    docs += pb[:limits['pb']]
    return docs


# --- negatives: capitalised ordinary words, product names and job titles, none of them an identifier ---------------
TITLES = '''Chief Financial Officer|Senior Software Engineer|Account Executive|Regional Sales Manager|Head of Product|
  Data Analyst|Vice President of Marketing|Registered Nurse|Paralegal|Compliance Officer|Project Manager|Director of
  Operations|Customer Success Manager|Staff Accountant|HR Business Partner|General Counsel|Store Manager|Line Cook|
  Supply Chain Analyst|Principal Investigator|Clinical Research Coordinator|Board Member|Treasurer|Office Manager'''
PRODUCTS = '''Excel|PowerPoint|Outlook|Teams|Zoom|Jira|Confluence|Tableau|SharePoint|Word|iPhone|Android|Chrome|Kindle|
  Windows|macOS|Python|PDF|Gmail|Google Sheets|OneDrive|Dropbox|Calendar|Wi-Fi|Bluetooth|Docker|GitHub|Notion'''
WORDS_CAP = '''Monday|Tuesday|Friday|January|March|Q3|Q4|Budget|Agenda|Action Items|Next Steps|Quarterly Review|Annual
  Report|Board|Finance|Marketing|Holiday|Thanksgiving|Summary|Overview|Appendix|Draft|Final|Urgent|Reminder|Update|
  Policy|Section 4|Table 2|North|West Coast|Phase Two|Kickoff|Launch|Roadmap|Status|Invoice|Receipt|Terms'''
TEMPLATES = [
    'The {t} shared the {p} file before the {w} meeting.',
    '{w}: please update the {p} deck and send it to the {t}.',
    'As {t}, I reviewed the {w} numbers in {p} this morning.',
    'Reminder for the {t}: the {w} notes are in {p}.',
    '{w} update - the {t} will walk through the {p} dashboard on {w2}.',
    'Our new {t} starts on {w2}; set up their {p} access first.',
    'Can the {t} export the {w} report from {p} as a PDF?',
    'Notes from {w2}: {p} crashed twice, so the {t} moved the {w} review.',
]


def negatives(n, rng):
    split = lambda s: [x.strip() for x in s.split('|')]
    t, p, w = split(TITLES), split(PRODUCTS), split(WORDS_CAP)
    out = []
    for i in range(n):
        text = rng.choice(TEMPLATES).format(t=rng.choice(t), p=rng.choice(p), w=rng.choice(w), w2=rng.choice(w))
        out.append(('negative', f'neg{i}', text, []))
    return out


# --- the overlap check: no training text may be the same as, or nearly the same as, a dev document ---------------
def norm(s):
    return ' '.join(re.findall(r'\w+', s.lower()))


def shingles(s, k=5):
    w = norm(s).split()
    return {' '.join(w[i:i + k]) for i in range(max(1, len(w) - k + 1))} if w else set()


class DevIndex:
    def __init__(self):
        self.exact, self.index, self.sizes, self.docs = set(), {}, {}, {}
        for f in sorted(DEV.glob('*.jsonl')):
            for l in open(f):
                r = json.loads(l)
                key = f'{f.stem}:{r["id"]}'
                self.exact.add(norm(r['text']))
                sh = shingles(r['text'])
                self.sizes[key] = len(sh)
                self.docs[key] = r['text']
                for x in sh:
                    self.index.setdefault(x, []).append(key)

    def near(self, text, threshold=0.5):
        """The dev document this text is the same as, or shares half its 5-word shingles with (either way round)."""
        n = norm(text)
        if n in self.exact:
            return 'exact'
        sh = shingles(text)
        if len(sh) < 3:  # too short to compare by shingles; exact match above is the test
            return None
        hits = {}
        for x in sh:
            for k in self.index.get(x, ()):
                hits[k] = hits.get(k, 0) + 1
        for k, c in hits.items():
            if c / len(sh) >= threshold or c / max(1, self.sizes[k]) >= threshold:
                return k
        return None


def check_overlap(examples, dev):
    """Drops training chunks that match a dev document; then proves none is left. Returns the kept chunks and counts."""
    dropped = {'exact': 0, 'near': 0}
    by_source = {}
    kept = []
    for ex in examples:
        hit = dev.near(ex['text'])
        if hit:
            dropped['exact' if hit == 'exact' else 'near'] += 1
            by_source[ex['source']] = by_source.get(ex['source'], 0) + 1
        else:
            kept.append(ex)
    # the proof, on what will actually be trained: no kept chunk is a dev text or shares half its shingles with one
    left = sum(1 for ex in kept if dev.near(ex['text']))
    assert left == 0, f'{left} training chunks still overlap a dev document'
    return kept, {'dropped': dropped, 'dropped_by_source': by_source, 'overlapping_after': left, 'kept': len(kept)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true', help='build the data and run the overlap check only')
    ap.add_argument('--nemotron', type=int, default=4000)
    ap.add_argument('--gretel', type=int, default=2000)
    ap.add_argument('--tab', type=int, default=150)
    ap.add_argument('--pb', type=int, default=5000)
    ap.add_argument('--negatives', type=int, default=600)
    ap.add_argument('--epochs', type=float, default=2)
    ap.add_argument('--batch', type=int, default=8)
    ap.add_argument('--lr', type=float, default=1e-5)
    ap.add_argument('--others-lr', type=float, default=3e-5)
    ap.add_argument('--max-steps', type=int, default=-1)
    a = ap.parse_args()

    random.seed(SEED)
    rng = random.Random(SEED)
    for f in BASE_FILES:
        fetch(f'{BASE_URL}/{f}', BASE / f)
    docs = load_sources({'nemotron': a.nemotron, 'gretel': a.gretel, 'tab': a.tab, 'pb': a.pb}, rng) + negatives(a.negatives, rng)
    examples = [c for src, i, text, spans in docs for c in chunks(text, spans, src, i)]
    dev = DevIndex()
    examples, report = check_overlap(examples, dev)
    report['docs'] = {s: len({e['doc'] for e in examples if e['source'] == s}) for s in SOURCE_LABELS}
    report['chunks'] = {s: sum(1 for e in examples if e['source'] == s) for s in SOURCE_LABELS}
    report['entities'] = {l: sum(1 for e in examples for x in e['ner'] if x[2] == l) for l in LABELS}
    print(json.dumps(report, indent=2), flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'data-report.json').write_text(json.dumps(report, indent=2))
    if a.check:
        return

    import torch
    from gliner import GLiNER
    torch.manual_seed(SEED)
    rng.shuffle(examples)
    train = [{k: e[k] for k in ('tokenized_text', 'ner', 'ner_labels')} for e in examples]
    model = GLiNER.from_pretrained(str(BASE), local_files_only=True)
    device = 'mps' if torch.backends.mps.is_available() else 'cpu'
    model.to(device)
    args = model.create_training_args(
        output_dir=str(CACHE / 'ckpt'), learning_rate=a.lr, others_lr=a.others_lr, weight_decay=0.01, others_weight_decay=0.01,
        focal_loss_alpha=0.75, focal_loss_gamma=0, loss_reduction='sum',  # the base model's own settings (gliner_config.json)
        lr_scheduler_type='cosine', warmup_ratio=0.05, per_device_train_batch_size=a.batch, max_grad_norm=10.0,
        num_train_epochs=a.epochs, max_steps=a.max_steps, save_strategy='no', logging_steps=50, seed=SEED, data_seed=SEED,
        dataloader_num_workers=0, use_cpu=device == 'cpu', report_to='none')
    t0 = time.time()
    model.train_model(train_dataset=train, eval_dataset=None, training_args=args)
    took = time.time() - t0
    model.to('cpu')
    model.save_pretrained(str(OUT))
    (OUT / 'NOTICE').write_text(NOTICE)
    (OUT / 'train-report.json').write_text(json.dumps({**report, 'seconds': round(took), 'examples': len(train), 'device': device,
                                                       'args': vars(a), 'seed': SEED}, indent=2))
    print(f'trained {len(train)} chunks in {took / 60:.1f} min on {device}; saved {OUT}')


NOTICE = '''gliner-pii-ft: fine-tuned from knowledgator/gliner-pii-base-v1.0 @ 61726e0ad791dcab3e29339bbec3ad42ded65641 (Apache-2.0).
Training data (train splits only): Nemotron-PII by NVIDIA @ b70ffaf5ff39e079776134c5bf4381f00a9fd1ed (CC-BY-4.0);
gretelai/synthetic_pii_finance_multilingual English train @ 7b844d16738527a04264f50214cb426a4cea0897 (Apache-2.0);
TAB, the Text Anonymization Benchmark by Norsk Regnesentral, echr_train.json @ 558e09e26d6b36f5f78440074e6a233946d98bd9 (MIT);
Tonic PrivacyBench @ a558605ebae33fa8251661cbdec01f27984f3bfc (CC-BY-4.0), 15 generated persona sets.
Built by scripts/finetune-gliner.py in agent-obf. Local only: not published.
'''

if __name__ == '__main__':
    main()
