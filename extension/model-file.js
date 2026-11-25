// The model the extension can download: pinned file, size and SHA-256 (from src/detect/registry.js).
import { MODELS } from '../src/detect/registry.js';

const spec = MODELS['gliner-pii'];
export const MODEL = {
  file: 'gliner-pii-base-v1.0.quint8.onnx',
  sha256: spec.files['onnx/model_quint8.onnx'],
  // eslint-disable-next-line no-undef
  url: typeof MODEL_URL === 'string' ? MODEL_URL : `https://huggingface.co/${spec.repo}/resolve/${spec.revision}/onnx/model_quint8.onnx`,
  bytes: 196757174,
};
