import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub } from '../src/node.js';
import { decodeWav } from '../src/transcribe.js';
import { hasModel } from '../src/detect/models.js';

test('transcripts: speaker labels (WebVTT voice tags, SRT "Name:") are names everywhere in the file', () => {
  const srt = '1\n00:00:01,000 --> 00:00:04,500\nMaria Thibodeaux: Thanks everyone.\n\n2\n00:00:05,000 --> 00:00:09,000\nJT Landry: Sure, Maria.\n\n3\n00:00:09,500 --> 00:00:11,000\nSpeaker 3: ok\n';
  assert.equal(scrub(srt).text, '1\n00:00:01,000 --> 00:00:04,500\n[PERSON_1]: Thanks everyone.\n\n2\n00:00:05,000 --> 00:00:09,000\n[PERSON_2]: Sure, [PERSON_1].\n\n3\n00:00:09,500 --> 00:00:11,000\nSpeaker 3: ok\n');
  const vtt = 'WEBVTT\n\n00:00:05.000 --> 00:00:09.000\n<v Ana Broussard>Ana here.</v>\n';
  assert.equal(scrub(vtt).text, 'WEBVTT\n\n00:00:05.000 --> 00:00:09.000\n<v [PERSON_1]>[PERSON_1] here.</v>\n');
  assert.equal(scrub('Note: Maria said hi.').counts.PERSON ?? 0, scrub('Maria said hi.').counts.PERSON ?? 0, 'no transcript, no speaker rule');
});

test('WAV: 44.1 kHz stereo 16-bit mixed down and resampled to 16 kHz mono', () => {
  const rate = 44100, n = rate; // one second
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { buf.writeInt16LE(16384, 44 + i * 4); buf.writeInt16LE(0, 46 + i * 4); }
  const a = decodeWav(buf);
  assert.equal(a.length, 16000);
  assert.ok(Math.abs(a[100] - 0.25) < 1e-6, a[100]);
});

test('a recording is transcribed and scrubbed on this machine', { skip: !hasModel('whisper-base') && 'whisper-base not pulled' }, async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  try { execFileSync('say', ['-v', '?'], { stdio: 'ignore' }); } catch { return; } // macOS speech, to make a recording
  const f = `${mkdtempSync(`${tmpdir()}/agent-obf-say-`)}/m.aiff`;
  execFileSync('say', ['-o', f, 'Please call me at five oh four, five five five, zero one four two.']);
  const { transcribe } = await import('../src/transcribe.js');
  const vtt = await transcribe(f, { language: 'en' });
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.000 --> /);
  assert.match(scrub(vtt).text, /\[PHONE_1\]/);
});
