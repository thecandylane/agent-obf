# Runs one tool inside its container: {key, text} lines in, {key, spans: [[start, end, kind]]} lines out.
# It is given the text only, never the labels. Each tool runs as it ships; where a setting was changed, it says so.
import json, os, sys


def presidio(companies=False):
    from presidio_analyzer import AnalyzerEngine
    from presidio_analyzer.nlp_engine import NlpEngineProvider
    if not companies:
        engine = AnalyzerEngine()  # as shipped: en_core_web_lg, no companies
    else:  # its organization finder, off by default for its false alarms, turned on
        names = {'PER': 'PERSON', 'PERSON': 'PERSON', 'NORP': 'NRP', 'FAC': 'LOCATION', 'LOC': 'LOCATION', 'GPE': 'LOCATION', 'LOCATION': 'LOCATION',
                 'ORG': 'ORGANIZATION', 'ORGANIZATION': 'ORGANIZATION', 'DATE': 'DATE_TIME', 'TIME': 'DATE_TIME'}
        nlp = NlpEngineProvider(nlp_configuration={
            'nlp_engine_name': 'spacy', 'models': [{'lang_code': 'en', 'model_name': 'en_core_web_lg'}],
            'ner_model_configuration': {'model_to_presidio_entity_mapping': names, 'low_score_entity_names': [], 'labels_to_ignore': []},
        }).create_engine()
        engine = AnalyzerEngine(nlp_engine=nlp, supported_languages=['en'])
    return lambda text: [(r.start, r.end, r.entity_type) for r in engine.analyze(text, 'en')]


def llm_guard(everything=False):
    import logging, structlog
    structlog.configure(wrapper_class=structlog.make_filtering_bound_logger(logging.ERROR))
    from llm_guard.input_scanners import Anonymize
    from llm_guard.input_scanners.anonymize import DEFAULT_ENTITY_TYPES
    from llm_guard.vault import Vault
    # as shipped it hides no companies, addresses or links; `everything` turns on the ones its model can find
    more = ['ORGANIZATION', 'LOCATION', 'URL', 'DATE_OF_BIRTH']
    scanner = Anonymize(Vault(), entity_types=[*DEFAULT_ENTITY_TYPES, *more] if everything else None)
    # It splits a text longer than its tokenizer's limit into pieces, but this model's tokenizer states no limit: a text of
    # 26,000 characters is read in one go and takes more than 6 GB. Over 4,000 characters its own splitter is switched on.
    tokenizer = next(r for r in scanner._analyzer.registry.recognizers if hasattr(r, 'pipeline')).pipeline.tokenizer
    no_limit = tokenizer.model_max_length
    last = []
    replace = scanner._anonymize

    def recorded(prompt, entities, vault, use_faker):  # what it is about to replace, after its own merging
        last[:] = [(e.start, e.end, e.entity_type) for e in entities]
        return replace(prompt, entities, vault, use_faker)
    scanner._anonymize = recorded

    def find(text):
        last.clear()
        scanner._vault = Vault()  # each document on its own
        tokenizer.model_max_length = 512 if len(text) > 4000 else no_limit
        scanner.scan(text)
        return list(last)
    return find


def cloakroom():
    os.environ['CLOAKROOM_BACKEND'] = 'torch'
    from cloakroom import engine
    engine.load_model().float()  # the same weights: they are stored in bf16, which many CPUs only emulate, very slowly
    return lambda text: [(f.start, f.end, f.kind) for f in engine.detect(text, 'full')[0]]


def detars():
    from detars_pii import Detector
    detector = Detector.from_pretrained(cache_dir='/hf', threads=int(os.environ.get('OMP_NUM_THREADS', 4)))
    return lambda text: [(s['start'], s['end'], s['category']) for s in detector.detect(text)]


TOOLS = {'presidio': presidio, 'presidio-companies': lambda: presidio(True), 'llm-guard': llm_guard, 'llm-guard-all': lambda: llm_guard(True),
         'cloakroom': cloakroom, 'detars': detars}


def utf16(text):  # Python counts code points; JavaScript, which scores, counts UTF-16 units
    at, n = [0], 0
    for c in text:
        n += 2 if ord(c) > 0xFFFF else 1
        at.append(n)
    return at


if __name__ == '__main__':
    out = os.fdopen(os.dup(1), 'w')
    os.dup2(2, 1)  # whatever a library prints goes to stderr, so the answers stay clean
    find = TOOLS[sys.argv[1]]()
    for line in sys.stdin:
        row = json.loads(line)
        at = utf16(row['text'])
        print(json.dumps({'key': row['key'], 'spans': [[at[a], at[b], kind] for a, b, kind in find(row['text']) if b > a]}), file=out, flush=True)
