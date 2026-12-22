// Checks every downloaded model file, and every pin in src/detect/registry.js, against Hugging Face's own record of
// the pinned commit: the SHA-256 it keeps for large files, the git blob SHA-1 for small ones.
//   node scripts/verify-models.mjs [models folder]
// It proves the files are the publisher's own, not that the weights are harmless. scripts/scan-models.py looks inside.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { MODELS, modelsDir } from '../src/detect/models.js';

const dir = process.argv[2] ?? modelsDir();
const sha256 = async (p) => { const h = createHash('sha256'); await pipeline(createReadStream(p), h); return h.digest('hex'); };
const blobSha1 = (p) => { const b = readFileSync(p); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };

let bad = 0;
for (const [name, m] of Object.entries(MODELS)) {
  if (m.local) { console.log(`${name}: built here, nothing to compare`); continue; }
  const res = await fetch(`https://huggingface.co/api/models/${m.repo}/tree/${m.revision}?recursive=true`);
  if (!res.ok) { console.log(`BAD  ${name}: ${m.repo} @ ${m.revision}: HTTP ${res.status}`); bad++; continue; }
  const entries = new Map((await res.json()).filter((e) => e.type === 'file').map((e) => [e.path, e]));
  console.log(`${name}: ${m.repo} @ ${m.revision.slice(0, 8)}`);
  for (const [f, pin] of Object.entries(m.files)) {
    const e = entries.get(f), p = `${dir}/${m.repo}/${f}`;
    const pinOk = e && (!e.lfs || e.lfs.oid === pin);
    const here = existsSync(p);
    const fileOk = e && (!here || (e.lfs ? (await sha256(p)) === e.lfs.oid : blobSha1(p) === e.oid));
    if (!pinOk || !fileOk) bad++;
    console.log(`  ${pinOk && fileOk ? 'ok  ' : 'BAD '} ${f}${e ? '' : ' (not in the repository at that commit)'}${pinOk || !e ? '' : ' (pin differs)'}${here ? '' : ' (not downloaded; pin only)'}`);
  }
}
console.log(bad ? `\n${bad} problem(s)` : '\nevery file and pin matches Hugging Face');
process.exitCode = bad ? 1 : 0;
