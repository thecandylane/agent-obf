# Writes the benchmark subsets eval/run.js reads, from two openly licensed datasets on Hugging Face:
#   NVIDIA Nemotron-PII (CC-BY-4.0): 600 of its US-locale test documents
#   Gretel synthetic_pii_finance_multilingual (Apache-2.0): 300 of its English test documents
# The ai4privacy sets are not used: their license allows non-commercial use only.
# Run: uv run --with pyarrow --with pandas python eval/fetch.py
import ast, json, os, pathlib, urllib.request
import pandas as pd

OUT = pathlib.Path(__file__).parent / 'data'
OUT.mkdir(exist_ok=True)
CACHE = OUT / 'raw'
CACHE.mkdir(exist_ok=True)
SOURCES = {
    'nemotron_test.parquet': 'https://huggingface.co/datasets/nvidia/Nemotron-PII/resolve/main/data/test-00000-of-00001.parquet',
    'gretel_fin_en_test.parquet': 'https://huggingface.co/datasets/gretelai/synthetic_pii_finance_multilingual/resolve/main/data/English_test-00000-of-00001.parquet',
}
for name, url in SOURCES.items():
    if not (CACHE / name).exists():
        print('fetching', url)
        urllib.request.urlretrieve(url, CACHE / name)

df = pd.read_parquet(CACHE / 'nemotron_test.parquet')
us = df[df.locale == 'us'].sample(n=600, random_state=7)
with open(OUT / 'nemotron_us_600.jsonl', 'w') as fh:
    for _, r in us.iterrows():
        spans = ast.literal_eval(r['spans'])
        fh.write(json.dumps({'id': r['uid'], 'domain': r['domain'], 'type': r['document_type'], 'format': r['document_format'], 'text': r['text'],
                             'spans': [{'start': s['start'], 'end': s['end'], 'label': s['label']} for s in spans]}) + '\n')

g = pd.read_parquet(CACHE / 'gretel_fin_en_test.parquet').sample(n=300, random_state=7)
with open(OUT / 'gretel_fin_en_300.jsonl', 'w') as fh:
    for _, r in g.iterrows():
        fh.write(json.dumps({'id': int(r['__index_level_0__']), 'type': r['document_type'], 'text': r['generated_text'], 'spans': json.loads(r['pii_spans'])}) + '\n')
print('wrote', OUT / 'nemotron_us_600.jsonl', OUT / 'gretel_fin_en_300.jsonl')
