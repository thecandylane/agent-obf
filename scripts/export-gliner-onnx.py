# Exports the fine-tuned GLiNER (scripts/finetune-gliner.py) to ONNX in the layout src/detect/gliner.js reads, and
# quantises it the way the stock onnx/model_quint8.onnx is (onnxruntime dynamic quantisation, QUInt8 weights).
#
#   .venv/bin/python -I scripts/export-gliner-onnx.py [--src ~/.cache/agent-obf/train/ft] [--out <models>/local/gliner-pii-ft]
#   .venv/bin/python -I scripts/export-gliner-onnx.py --src <models>/nvidia/gliner-PII --tokenizer <models>/nvidia/gliner-PII \
#       --out <models>/local/nvidia-gliner-pii --fp32   another GLiNER checkpoint, with its own tokenizer files;
#       --fp32 keeps onnx/model.onnx unquantised (nvidia/gliner-PII loses its names and companies in 8 bits)
#
# Inputs input_ids, attention_mask, words_mask, text_lengths, span_idx, span_mask; output logits [1, words, 12, labels].
# The tokenizer files are the base model's own, byte for byte: fine-tuning does not change the vocabulary.
# Prints each file's SHA-256 for src/detect/registry.js. Nothing is uploaded.
import argparse, hashlib, os, pathlib, shutil, tempfile

HOME = pathlib.Path.home()
CACHE = pathlib.Path(os.environ.get('AGENT_OBF_TRAIN', HOME / '.cache/agent-obf/train'))
MODELS = pathlib.Path(os.environ.get('AGENT_OBF_MODELS', HOME / '.cache/agent-obf/models'))
TOKENIZER = ['tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'added_tokens.json']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', default=str(CACHE / 'ft'))
    ap.add_argument('--out', default=str(MODELS / 'local/gliner-pii-ft'))
    ap.add_argument('--fp32', action='store_true', help='write onnx/model.onnx, not quantised')
    ap.add_argument('--tokenizer', default=str(CACHE / 'base'), help='folder holding the tokenizer files')
    a = ap.parse_args()
    src, out = pathlib.Path(a.src), pathlib.Path(a.out)

    import torch
    from gliner import GLiNER
    from onnxruntime.quantization import QuantType, quantize_dynamic
    torch.manual_seed(0)
    model = GLiNER.from_pretrained(str(src), local_files_only=True, map_location='cpu')
    model.eval()
    with tempfile.TemporaryDirectory() as tmp:
        onnx = pathlib.Path(model.export_to_onnx(tmp, onnx_filename='model.onnx', quantize=False, opset=19)['onnx_path'])
        (out / 'onnx').mkdir(parents=True, exist_ok=True)
        if a.fp32: shutil.move(str(onnx), out / 'onnx/model.onnx')
        else: quantize_dynamic(model_input=str(onnx), model_output=str(out / 'onnx/model_quint8.onnx'), weight_type=QuantType.QUInt8)
    for f in TOKENIZER:
        shutil.copyfile(pathlib.Path(a.tokenizer) / f, out / f)
    if (src / 'NOTICE').exists():
        shutil.copyfile(src / 'NOTICE', out / 'NOTICE')
    for f in sorted(TOKENIZER + ['onnx/model_quint8.onnx', 'onnx/model.onnx', 'NOTICE']):
        p = out / f
        if p.exists():
            print(f"      '{f}': '{hashlib.sha256(p.read_bytes()).hexdigest()}',  # {p.stat().st_size} bytes")


if __name__ == '__main__':
    main()
