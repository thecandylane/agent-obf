# Builds the frozen benchmark splits eval/run.js reads, from openly licensed datasets at pinned revisions.
#
#   dev      tune against these freely
#   holdout  never tune against these; eval/run.js --split holdout logs every run to eval/holdout-log.jsonl
#   compare  documents in neither of those, for the test beside other tools (eval/compare/run.mjs)
#
# Sources (all commercial-use licenses; the ai4privacy sets are not used, their license is non-commercial):
#   NVIDIA Nemotron-PII, CC-BY-4.0: US-locale test documents
#   Gretel synthetic_pii_finance_multilingual, Apache-2.0: English test documents
#   TAB, the Text Anonymization Benchmark (Pilan et al. 2022), MIT: real European Court of Human Rights cases,
#     annotated as direct identifiers, quasi-identifiers and text to keep
#   Tonic PrivacyBench v2.5, CC-BY-4.0: synthetic workplace email, Slack and documents; every span names the
#     person it belongs to, so the eval can check that one person gets one placeholder and two people never share one
#
# Every row becomes {id, set, kind, text, spans: [{start, end, label, tier, entity}]}:
#   tier   direct (must be removed) | quasi (context that narrows who it is) | keep (labelled, must stay)
#   entity who or what the span refers to, when the dataset says; else null
#
# Run: uv run --with pyarrow --with pandas python eval/fetch.py
# It writes eval/data/{dev,holdout,compare}/*.jsonl and eval/splits.json (row counts and sha256 of each file; commit that).
import ast, hashlib, json, pathlib, urllib.request
import pandas as pd

ROOT = pathlib.Path(__file__).parent
DATA = ROOT / 'data'
RAW = DATA / 'raw'
for d in (DATA / 'dev', DATA / 'holdout', DATA / 'compare', DATA / 'answers', RAW / 'pb'):
    d.mkdir(parents=True, exist_ok=True)

NEMOTRON = 'https://huggingface.co/datasets/nvidia/Nemotron-PII/resolve/b70ffaf5ff39e079776134c5bf4381f00a9fd1ed'
GRETEL = 'https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual/resolve/7b844d16738527a04264f50214cb426a4cea0897'
TAB = 'https://raw.githubusercontent.com/NorskRegnesentral/text-anonymization-benchmark/558e09e26d6b36f5f78440074e6a233946d98bd9'
PB = 'https://huggingface.co/datasets/TonicAI/Privacy-Bench/resolve/a558605ebae33fa8251661cbdec01f27984f3bfc'
PB_SETS = '''aaron_pfizer camille_nike daniel_lincoln_financial_group devon_marriott_international elena_stripe
  grace_deere_company hannah_salesforce isabella_chipotle malik_spotify marcus_boeing megan_donovan_eli_lilly
  morgan_morgan_stanley nora_caterpillar priya_charles_schwab ray_raymond_james renee_tyson_foods sofia_netflix
  tanya_kroger victor_delta_air_lines wells_wells_fargo yusuf_procter_gamble'''.split()
# PrivacyBench's six human-annotated sets are the holdout; the other fifteen, with generated labels, are dev
PB_HUMAN = 'megan_donovan_eli_lilly morgan_morgan_stanley daniel_lincoln_financial_group isabella_chipotle nora_caterpillar renee_tyson_foods'.split()

# Labels that identify someone or something on their own; every other label is context (a quasi-identifier)
DIRECT = set('''first_name last_name name company_name company email phone_number fax_number street_address ssn credit_debit_card
  credit_card_number account_number bank_routing_number swift_bic swift_bic_code iban bban customer_id employee_id medical_record_number
  health_plan_beneficiary_number date_of_birth passport_number driver_license_number certificate_license_number tax_id user_name url
  ipv4 ipv6 mac_address api_key password pin account_pin cvv credit_card_security_code http_cookie license_plate vehicle_identifier
  device_identifier unique_id biometric_identifier coordinate local_latlng postcode'''.split())
SEED_DEV, SEED_HOLDOUT, SEED_COMPARE = 7, 11, 23


def fetch(url, name):
    path = RAW / name
    if not path.exists():
        print('fetching', url)
        urllib.request.urlretrieve(url, path)
    return path


def write(split, name, rows):
    with open(DATA / split / f'{name}.jsonl', 'w') as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + '\n')
    print(f'{split}/{name}: {len(rows)} rows')


def unseen(df, n, *used):
    """n rows that are in neither split, and whose text is in neither"""
    used = pd.concat(used)
    text = 'text' if 'text' in df else 'generated_text'
    rest = df.drop(used.index)
    return rest[~rest[text].isin(set(used[text]))].drop_duplicates(text).sample(n=n, random_state=SEED_COMPARE)


def span(s, label, tier, entity=None):
    return {'start': s['start'], 'end': s['end'], 'label': label, 'tier': tier, 'entity': entity}


# --- Nemotron-PII and Gretel: the dev rows are the same 600 + 300 documents the rules were tuned on --------------
df = pd.read_parquet(fetch(f'{NEMOTRON}/data/test-00000-of-00001.parquet', 'nemotron_test.parquet'))
us = df[df.locale == 'us']
dev = us.sample(n=600, random_state=SEED_DEV)
hold = us.drop(dev.index).sample(n=600, random_state=SEED_HOLDOUT)
comp = unseen(us, 200, dev, hold)
for split, name, part in (('dev', 'nemotron_us_600', dev), ('holdout', 'nemotron_us_600', hold), ('compare', 'nemotron_us_200', comp), ('answers', 'nemotron_us_100', unseen(us, 100, dev, hold, comp))):
    write(split, name, [{
        'id': r['uid'], 'set': 'nemotron', 'kind': r['document_format'], 'domain': r['domain'], 'type': r['document_type'], 'text': r['text'],
        'spans': [span(s, s['label'], 'direct' if s['label'] in DIRECT else 'quasi') for s in ast.literal_eval(r['spans'])],
    } for _, r in part.iterrows()])

g = pd.read_parquet(fetch(f'{GRETEL}/data/English_test-00000-of-00001.parquet', 'gretel_fin_en_test.parquet'))
dev = g.sample(n=300, random_state=SEED_DEV)
hold = g.drop(dev.index).sample(n=300, random_state=SEED_HOLDOUT)
comp = unseen(g, 100, dev, hold)
for split, name, part in (('dev', 'gretel_fin_en_300', dev), ('holdout', 'gretel_fin_en_300', hold), ('compare', 'gretel_fin_en_100', comp), ('answers', 'gretel_fin_en_100', unseen(g, 100, dev, hold, comp))):
    write(split, name, [{
        'id': int(r['__index_level_0__']), 'set': 'gretel', 'kind': 'document', 'type': r['document_type'], 'text': r['generated_text'],
        'spans': [span(s, s['label'], 'direct' if s['label'] in DIRECT else 'quasi') for s in json.loads(r['pii_spans'])],
    } for _, r in part.iterrows()])

# --- TAB: its dev split is dev, its test split is holdout, 30 cases of its train split are compare -------------------------------------------------------
# A document can have several annotators. A span is kept once, at the strictest tier any annotator gave it, so a
# value one annotator called a direct identifier must go. Entities come from the first annotator only (their ids
# are per annotator).
TIER = {'DIRECT': 'direct', 'QUASI': 'quasi', 'NO_MASK': 'keep'}
RANK = {'direct': 2, 'quasi': 1, 'keep': 0}
for split, name in (('dev', 'echr_dev'), ('holdout', 'echr_test'), ('compare', 'echr_train')):
    rows = []
    cases = json.load(open(fetch(f'{TAB}/{name}.json', f'{name}.json')))
    if split == 'compare':
        cases = list(pd.Series(cases).sample(n=30, random_state=SEED_COMPARE))
    for doc in cases:
        spans = {}
        for i, (_, ann) in enumerate(sorted(doc['annotations'].items())):
            for m in ann['entity_mentions']:
                k = (m['start_offset'], m['end_offset'])
                t = TIER[m['identifier_type']]
                ent = m['entity_id'] if i == 0 else (spans[k]['entity'] if k in spans else None)
                if k not in spans or RANK[t] > RANK[spans[k]['tier']]:
                    spans[k] = span({'start': k[0], 'end': k[1]}, m['entity_type'], t, ent)
        rows.append({'id': doc['doc_id'], 'set': 'tab', 'kind': 'court-case', 'text': doc['text'],
                     'spans': sorted(spans.values(), key=lambda x: (x['start'], x['end']))})
    write(split, f'tab_{name.split("_")[1]}', rows)


# --- PrivacyBench ------------------------------------------------------------------------------------------------
# Every label is a direct identifier. A span that refers to exactly one character carries that character as its
# entity; organizations (shared by many characters) carry none.
def pb_entity(set_name, s):
    chars = s.get('characters') or []
    return f'{set_name}:{chars[0]}' if len(chars) == 1 and s['label'] != 'ORGANIZATION' else None


def pb_spans(raw):
    return ast.literal_eval(raw) if isinstance(raw, str) else raw


dev_rows, new_rows = [], []
for name in PB_SETS:
    gen = [json.loads(l) for l in open(fetch(f'{PB}/ground_truth/{name}/spans.jsonl', f'pb/{name}_spans.jsonl'))]
    if name in PB_HUMAN:
        continue
    msgs = pd.Series([r for r in gen if r['file']['kind'] in ('eml', 'slack')])
    docs = [r for r in gen if r['file']['kind'] in ('pdf', 'docx')]
    in_dev = msgs.sample(n=min(40, len(msgs)), random_state=SEED_DEV)
    seen = {r['text'] for r in in_dev} | {r['text'] for r in docs[:3]}
    new = [pd.Series([r for r in part if r['text'] not in seen]).sample(n=n, random_state=SEED_COMPARE) for part, n in ((msgs.drop(in_dev.index), 14), (docs[3:], 2))]
    # the same fifteen invented people and firms as dev, in messages and documents dev does not have
    for rows, part in ((dev_rows, list(in_dev) + docs[:3]), (new_rows, [r for p in new for r in p])):
        rows.extend({'id': f"{name}:{r['meta']['row_id']}", 'set': 'privacybench', 'kind': r['file']['kind'], 'text': r['text'],
                     'spans': [span(s, s['label'], 'direct', pb_entity(name, s)) for s in r['ground_truth_spans']]} for r in part)
write('dev', 'privacybench_gen', dev_rows)
write('compare', 'privacybench_messages', [r for r in new_rows if r['kind'] in ('eml', 'slack')])
write('compare', 'privacybench_documents', [r for r in new_rows if r['kind'] in ('pdf', 'docx')])

# Holdout: the human-approved spans. They carry no character, so each borrows one from a generated span with the
# same offsets in the same row (document pages are slices of their document, offset by canonical_start).
hold_msgs, hold_pages = [], []
for name in PB_HUMAN:
    gen = {}
    for l in open(RAW / f'pb/{name}_spans.jsonl'):
        r = json.loads(l)
        for s in r['ground_truth_spans']:
            gen[(r['meta']['row_id'], s['start'], s['end'])] = pb_entity(name, s)
    msgs = pd.Series([json.loads(l) for l in open(fetch(f'{PB}/human_annotations/{name}.jsonl', f'pb/{name}_human.jsonl'))])
    for r in msgs.sample(n=min(100, len(msgs)), random_state=SEED_HOLDOUT):
        rid = r['meta']['row_id']
        hold_msgs.append({'id': f'{name}:{rid}', 'set': 'privacybench', 'kind': 'message', 'text': r['text'],
                          'spans': [span(s, s['label'], 'direct', gen.get((rid, s['start'], s['end']))) for s in pb_spans(r['ground_truth_spans'])]})
    for l in open(fetch(f'{PB}/human_annotations/{name}_documents.jsonl', f'pb/{name}_human_documents.jsonl')):
        r = json.loads(l)
        m = r['meta']
        off = m.get('canonical_start') or 0
        hold_pages.append({'id': f"{name}:{m['row_id']}:p{m.get('page')}", 'set': 'privacybench', 'kind': m.get('format', 'page'), 'text': r['text'],
                           'spans': [span(s, s['label'], 'direct', gen.get((m['row_id'], s['start'] + off, s['end'] + off))) for s in pb_spans(r['ground_truth_spans'])]})
write('holdout', 'privacybench_messages', hold_msgs)
write('holdout', 'privacybench_pages', hold_pages)

# --- the manifest: a later fetch must reproduce these bytes, or the numbers are not comparable --------------------
files = {}
for path in [p for split in ('dev', 'holdout', 'compare', 'answers') for p in sorted((DATA / split).glob('*.jsonl'))]:
    b = path.read_bytes()
    files[f'{path.parent.name}/{path.name}'] = {'rows': b.count(b'\n'), 'sha256': hashlib.sha256(b).hexdigest()}
json.dump({'version': 1, 'sources': {'nemotron': NEMOTRON, 'gretel': GRETEL, 'tab': TAB, 'privacybench': PB}, 'files': files},
          open(ROOT / 'splits.json', 'w'), indent=2)
print('wrote', ROOT / 'splits.json')
