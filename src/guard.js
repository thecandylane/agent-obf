// The agent guard's shared parts: which files are protected, and a session's state on disk.
//
// A folder is protected when it, or a folder above it, holds .agent-obf.json:
//   { "detectors": ["gliner-pii"], "terms": "terms.txt", "categories": { "dates": false } }
// (every field optional; terms is a file next to the config, or the terms as text). A terms file must be a regular
// file of at most 4 MB inside the config's own folder, links resolved: a cloned repo's config cannot make the guard
// open a file elsewhere, or a pipe that never ends.
// A session's state lives in ~/.cache/agent-obf/sessions/<id>/ (AGENT_OBF_HOME to move it), readable only by its
// owner: state.json (the entities, so placeholders stay the same across files), key.json (for `agent-obf restore`),
// and files/ (the scrubbed copies an agent reads instead of the originals).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

export const CONFIG = '.agent-obf.json';
export const home = () => process.env.AGENT_OBF_HOME ?? join(homedir(), '.cache/agent-obf');

/**
 * The protecting config for a path, or null: { root, config }. Every .agent-obf.json above the path counts: the
 * outermost one is the policy, and one further in can only add words and detectors, never turn a category off
 * (a cloned repo or a stray file must not weaken the folder it sits in).
 */
export function protectedBy(path) {
  let dir = resolve(path);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const found = [];
  for (;;) {
    const file = join(dir, CONFIG);
    if (existsSync(file)) {
      let config = {};
      try { config = JSON.parse(readFileSync(file, 'utf8') || '{}'); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
      if (typeof config.terms === 'string' && !config.terms.includes('\n') && existsSync(join(dir, config.terms))) config.terms = readTerms(dir, config.terms, file);
      found.push({ dir, config });
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (!found.length) return null;
  const top = found.at(-1);
  return { root: top.dir, config: { ...top.config,
    terms: found.map((f) => f.config.terms).filter((t) => typeof t === 'string' && t).join('\n') || undefined,
    detectors: [...new Set(found.flatMap((f) => f.config.detectors ?? []))] } };
}

const TERMS_MAX = 4 * 1024 * 1024;
function readTerms(dir, name, config) {
  const path = realpathSync(join(dir, name));
  const st = statSync(path);
  if (!path.startsWith(realpathSync(dir) + sep) || !st.isFile() || st.size > TERMS_MAX) {
    throw new Error(`${config} names terms ${name}, which is not a regular file of at most 4 MB inside its folder`);
  }
  return readFileSync(path, 'utf8');
}

/**
 * Whether a protected folder lies below dir: true, false, or null when the walk stopped at its bound (or a folder
 * could not be read) before it could tell. A link into a protected folder counts; linked folders are walked once
 * each; .git and node_modules are skipped.
 */
export function protectsBelow(dir, { limit = 20000, depth = 24 } = {}) {
  const seen = new Set();
  let queue = [resolve(dir)], seenEntries = 0;
  for (let d = 0; queue.length; d++) {
    if (d > depth) return null;
    const next = [];
    for (const folder of queue) {
      let entries;
      try {
        const real = realpathSync(folder);
        if (seen.has(real)) continue;
        seen.add(real);
        entries = readdirSync(folder, { withFileTypes: true });
      } catch { return null; }
      for (const e of entries) {
        if (++seenEntries > limit) return null;
        if (e.name === CONFIG) return true;
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const path = join(folder, e.name);
        if (e.isDirectory()) next.push(path);
        else if (e.isSymbolicLink()) {
          // a link into a protected folder (grep -R follows it)
          let target;
          try { target = realpathSync(path); } catch { continue; }
          if (protectedBy(target)) return true;
          if (statSync(target).isDirectory()) next.push(target);
        }
      }
    }
    queue = next;
  }
  return false;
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
