// The agent guard's shared parts: which files are protected, and a session's state on disk.
//
// A folder is protected when it, or a folder above it, holds .agent-obf.json:
//   { "detectors": ["gliner-pii"], "terms": "terms.txt", "categories": { "dates": false } }
// (every field optional; terms is a file next to the config, or the terms as text).
// A session's state lives in ~/.cache/agent-obf/sessions/<id>/ (AGENT_OBF_HOME to move it), readable only by its
// owner: state.json (the entities, so placeholders stay the same across files), key.json (for `agent-obf restore`),
// and files/ (the scrubbed copies an agent reads instead of the originals).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

export const CONFIG = '.agent-obf.json';
export const home = () => process.env.AGENT_OBF_HOME ?? join(homedir(), '.cache/agent-obf');

/** The protecting config for a path, or null: { root, config }. */
export function protectedBy(path) {
  let dir = resolve(path);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  for (;;) {
    const file = join(dir, CONFIG);
    if (existsSync(file)) {
      let config = {};
      try { config = JSON.parse(readFileSync(file, 'utf8') || '{}'); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
      if (typeof config.terms === 'string' && !config.terms.includes('\n') && existsSync(join(dir, config.terms))) config.terms = readFileSync(join(dir, config.terms), 'utf8');
      return { root: dir, config };
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** A session folder, created readable only by its owner. Ids are kept to safe characters. */
export function sessionDir(id) {
  const dir = join(home(), 'sessions', String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'default');
  mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Run fn(state) under the session's lock (hooks can run in parallel), then save what it returns. */
export async function withSession(dir, fn) {
  const lock = join(dir, 'lock');
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      if (i > 300) { rmSync(lock, { recursive: true, force: true }); continue; } // a lock older than ~30 s was left by a crash
      sleep(100);
    }
  }
  try {
    const path = join(dir, 'state.json');
    const state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { entities: [] };
    const next = await fn(state);
    for (const [name, value] of [['state.json', next.session], ['key.json', next.key]]) {
      writeFileSync(join(dir, `${name}.tmp`), JSON.stringify(value), { mode: 0o600 });
      renameSync(join(dir, `${name}.tmp`), join(dir, name));
    }
    return next;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Where a file's scrubbed copy goes inside a session. */
export const copyPath = (dir, file) => join(dir, 'files', `${createHash('sha256').update(resolve(file)).digest('hex').slice(0, 12)}-${basename(file)}.txt`);
