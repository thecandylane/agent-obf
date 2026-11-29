// Recordings to text, on this machine: Whisper (whisper-base, pinned, offline) turns speech into timed captions, so a
// meeting can be scrubbed like any transcript. WAV is read here; other formats go through ffmpeg, or afconvert on a
// Mac, to 16 kHz mono first. Whisper does not tell speakers apart: names said aloud are found, voices are not.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODELS, checkPins, hasModel, modelsDir } from './detect/models.js';

const MAX_SECONDS = 4 * 3600;
export const AUDIO = /\.(?:wav|mp3|m4a|aac|aiff?|flac|ogg|opus|webm|mp4|mov|caf)$/i;

/** 16 kHz mono samples from a WAV file (PCM 16 or 24 bit, or 32-bit float), mixed down and resampled. */
export function decodeWav(buf) {
  if (buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let fmt, data;
  for (let o = 12; o + 8 <= buf.length;) {
    const id = buf.toString('latin1', o, o + 4), size = buf.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { format: buf.readUInt16LE(o + 8), channels: buf.readUInt16LE(o + 10), rate: buf.readUInt32LE(o + 12), bits: buf.readUInt16LE(o + 22) };
    if (id === 'data') data = buf.subarray(o + 8, o + 8 + size);
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('a WAV file without format or data');
  // The header is not trusted: the output is sized from it, so a 1 Hz rate would ask for 16,000 samples a second of
  // input. Rates outside 8-384 kHz, channel counts past 32 and recordings over four hours are refused.
  if (fmt.rate < 8000 || fmt.rate > 384000) throw new Error(`a WAV file at ${fmt.rate} Hz is not a sample rate this reader resamples; convert it to 16 kHz first`);
  if (fmt.channels < 1 || fmt.channels > 32) throw new Error(`a WAV file with ${fmt.channels} channels is not one this reader takes`);
  // WAVE_FORMAT_EXTENSIBLE (0xfffe) is read as integer PCM; ffmpeg and afconvert write plain PCM, so it is rare here
  const float = fmt.format === 3;
  const bytes = fmt.bits / 8, frames = Math.floor(data.length / (bytes * fmt.channels));
  const read = float ? (o) => data.readFloatLE(o) : fmt.bits === 16 ? (o) => data.readInt16LE(o) / 32768 : fmt.bits === 24 ? (o) => data.readIntLE(o, 3) / 8388608 : null;
  if (!read || ![1, 3, 0xfffe].includes(fmt.format)) throw new Error(`a WAV file this reader does not know (format ${fmt.format}, ${fmt.bits} bit)`);
  if (frames / fmt.rate > MAX_SECONDS) throw new Error(`a recording over ${MAX_SECONDS / 3600} hours is not transcribed here; split it first`);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) { let s = 0; for (let c = 0; c < fmt.channels; c++) s += read((i * fmt.channels + c) * bytes); mono[i] = s / fmt.channels; }
  if (fmt.rate === 16000) return mono;
  const out = new Float32Array(Math.floor(frames * 16000 / fmt.rate));
  for (let i = 0; i < out.length; i++) { const x = i * fmt.rate / 16000, a = Math.floor(x), t = x - a; out[i] = mono[a] * (1 - t) + (mono[a + 1] ?? mono[a]) * t; }
  return out;
}

/** Any recording as 16 kHz mono samples: WAV read here, the rest converted by ffmpeg or (on a Mac) afconvert. */
export function readAudio(path) {
  if (/\.wav$/i.test(path)) { try { return decodeWav(readFileSync(path)); } catch (e) { if (!/does not know/.test(e.message)) throw e; } }
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-audio-'));
  const wav = join(dir, 'a.wav');
  try {
    try { execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { stdio: 'pipe' }); } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`ffmpeg could not read ${path}: ${e.stderr?.toString().trim()}`);
      try { execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path, wav], { stdio: 'pipe' }); } catch (e2) {
        throw new Error(e2.code === 'ENOENT' ? 'reading this recording needs ffmpeg (or a Mac, which has afconvert); WAV works without either' : `afconvert could not read ${path}: ${e2.stderr?.toString().trim()}`);
      }
    }
    return decodeWav(readFileSync(wav));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const stamp = (s) => { const t = Math.max(0, s ?? 0); return `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${(t % 60).toFixed(3).padStart(6, '0')}`; };

/** A recording as WebVTT captions, made on this machine. */
export async function transcribe(path, { language = null, dir = modelsDir() } = {}) {
  const spec = MODELS['whisper-base'];
  if (!hasModel('whisper-base', dir)) throw new Error(`whisper-base is not in ${dir}; run: agent-obf models pull whisper-base`);
  await checkPins('whisper-base', dir);
  const audio = readAudio(path);
  const { pipeline, env } = await import('@huggingface/transformers');
  Object.assign(env, { allowRemoteModels: false, allowLocalModels: true, localModelPath: `${dir}/`, useFSCache: false });
  const asr = await pipeline('automatic-speech-recognition', spec.repo, { dtype: spec.dtype });
  const out = await asr(audio, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: true, ...(language ? { language, task: 'transcribe' } : {}) });
  await asr.dispose?.();
  const chunks = out.chunks?.length ? out.chunks : [{ timestamp: [0, audio.length / 16000], text: out.text }];
  return 'WEBVTT\n\n' + chunks.filter((c) => c.text.trim()).map((c) => `${stamp(c.timestamp[0])} --> ${stamp(c.timestamp[1] ?? audio.length / 16000)}\n${c.text.trim()}`).join('\n\n') + '\n';
}
