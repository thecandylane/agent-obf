"""Looks inside downloaded model files for anything that could run code when they are loaded.

    uv run --with onnx python -I scripts/scan-models.py ~/.cache/agent-obf/models

- pickle (.bin, .pt, .pth, .pkl): every import; only torch's and collections' are expected
- ONNX: operator domains (a custom one needs a native library) and external-data paths (must stay in the folder)
- JSON: auto_map, custom_pipelines, or trust_remote_code set to anything but false
"""
import json, os, pickletools, sys, zipfile
import onnx

root = os.path.expanduser(sys.argv[1])
SAFE_PICKLE = ('torch.', 'collections.OrderedDict', '_codecs.encode', 'builtins.set')
STD_DOMAINS = {'', 'ai.onnx', 'ai.onnx.ml', 'com.microsoft'}
problems = 0


def pickle_globals(data):
    out, strings = set(), []
    for op, arg, _ in pickletools.genops(data):
        if 'UNICODE' in op.name or 'STRING' in op.name:
            strings.append(arg)
        elif op.name == 'GLOBAL':
            out.add(arg.replace(' ', '.'))
        elif op.name == 'STACK_GLOBAL':
            out.add('.'.join(map(str, strings[-2:])) if len(strings) >= 2 else 'unreadable')
    return out


def hooks(value):
    if isinstance(value, list):
        return [h for v in value for h in hooks(v)]
    if not isinstance(value, dict):
        return []
    found = [k for k in ('auto_map', 'custom_pipelines') if value.get(k)]
    if value.get('trust_remote_code', False) is not False:
        found.append('trust_remote_code')
    return found + [h for v in value.values() for h in hooks(v)]


for folder, _, files in os.walk(root):
    for f in sorted(files):
        p = os.path.join(folder, f)
        rel, bad, note = os.path.relpath(p, root), [], ''
        if f.endswith(('.bin', '.pt', '.pth', '.pkl')):
            if zipfile.is_zipfile(p):
                with zipfile.ZipFile(p) as z:
                    names = set().union(*(pickle_globals(z.read(n)) for n in z.namelist() if n.endswith('.pkl')))
            else:
                with open(p, 'rb') as fh:
                    names = pickle_globals(fh.read())
            bad, note = [n for n in names if not n.startswith(SAFE_PICKLE)], f'imports {sorted(names)}'
        elif f.endswith('.onnx'):
            m = onnx.load(p, load_external_data=False)
            domains = {n.domain for n in m.graph.node} | {n.domain for fn in m.functions for n in fn.node} | {o.domain for o in m.opset_import}
            external = {e.value for t in m.graph.initializer for e in t.external_data if e.key == 'location'}
            bad = sorted(domains - STD_DOMAINS) + [e for e in external if os.path.isabs(e) or '..' in e or '/' in e]
            note = f'domains {sorted(domains)}, external data {sorted(external) or "none"}'
        elif f.endswith('.json'):
            with open(p, encoding='utf-8') as fh:
                bad = hooks(json.load(fh))
            if not bad:
                continue
        else:
            continue
        problems += bool(bad)
        print(f'{"BAD " if bad else "ok  "} {rel}: {note}{f" UNEXPECTED {bad}" if bad else ""}')
print(f'\n{problems} problem(s)' if problems else '\nno code-execution hooks found')
sys.exit(bool(problems))
