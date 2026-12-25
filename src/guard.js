// The agent guard's shared parts: which files are protected, and a session's state on disk.
//
// A folder is protected when it, or a folder above it, holds .agent-obf.json:
//   { "detectors": ["gliner-pii"], "terms": "terms.txt", "categories": { "dates": false }, "strict": true }
// (every field optional; terms is a file next to the config, or the terms as text; a field it does not know, a value of
// the wrong kind, or a terms file that is not there is an error: protection that is asked for and not given must not
// pass in silence). The config and a terms file must each be a regular file of at most 4 MB inside the config's own folder, links resolved, opened without waiting: a
// cloned repo cannot make the guard open a file elsewhere, or a pipe that never ends.
// A session's state lives in ~/.cache/agent-obf/sessions/<id>/ (AGENT_OBF_HOME to move it), readable only by its
// owner: state.json (the entities, so placeholders stay the same across files), key.json (for `agent-obf restore`),
// and files/ (the scrubbed copies an agent reads instead of the originals).
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { decodeText } from './fold.js';
import { namesFile, parseTermList } from './terms.js';

export const CONFIG = '.agent-obf.json';
const FIELDS = ['detectors', 'terms', 'categories', 'strict'];
// CATEGORIES in patterns.js, by name (a test holds them equal): loading its patterns here would slow every tool call
export const CATEGORY = ['names', 'orgs', 'contact', 'gov', 'finance', 'address', 'network', 'ids', 'dob', 'secrets', 'dates', 'quasi'];
const onOff = [(v) => typeof v === 'boolean', 'true or false, without quotes'];
/** What a config's values must be: field → [test, in words]. */
export const TYPES = {
  detectors: [(v) => Array.isArray(v) && v.every((x) => typeof x === 'string'), 'a list of model names'],
  terms: [(v) => typeof v === 'string', 'the name of a file, or the words as one text'],
  categories: [(v) => typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, x]) => CATEGORY.includes(k) && typeof x === 'boolean'), `true or false for any of ${CATEGORY.join(', ')}`],
  strict: onOff, allowAttachments: onOff, restoreToolCalls: onOff,
};
/** What is wrong with a config's values, in words, or null. A "true" in quotes must not read as off, or as on. */
export function wrongKind(config, types = TYPES) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return 'it must be one object: { ... }';
  const bad = Object.keys(types).find((k) => config[k] != null && !types[k][0](config[k]));
  return bad ? `${bad} must be ${types[bad][1]}` : null;
}

// macOS and Windows open a file under any letter case (and "ſ" is an "s" to them), so names are compared folded. On a
// system that tells them apart, two names count as one, which only protects more.
const fold = (s) => s.normalize('NFKC').toUpperCase().toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu, '');
const id = (p) => { try { const s = statSync(p); return `${s.dev}:${s.ino}`; } catch { return ''; } };
/** Whether path is dir or below it, by name or because a folder above it is that folder (on a Mac /System/Volumes/Data/... is a second name for every path). */
export const under = (path, dir) => {
  if (`${fold(path)}/`.startsWith(`${fold(dir).replace(/\/$/, '')}/`)) return true;
  const want = id(dir);
  for (let p = path; want; p = dirname(p)) { if (id(p) === want) return true; if (p === dirname(p)) return false; }
  return false;
};
export const isConfig = (path) => fold(basename(path)) === CONFIG;
export const names = (text, name) => fold(text).includes(fold(name));
/** The real path: links resolved, each name in the case it is stored in. What is not there yet follows its nearest folder that is. */
export const realPath = (p) => { try { return realpathSync.native(p); } catch { const up = dirname(p); return up === p ? p : join(realPath(up), basename(p)); } };
export const home = () => process.env.AGENT_OBF_HOME ?? join(homedir(), '.cache/agent-obf');

/**
 * The protecting config for a path, or null: { root, config }. Every .agent-obf.json above the path counts, and
 * together they protect the most any one of them asks for: their words and detectors are joined, a category any of
 * them turns on is on, a category is off only when every one of them turns it off, and strict mode is on when any of
 * them turns it on. A config planted anywhere
 * above or below (a cloned repo, a stray file, one an agent wrote) adds protection; it never takes any away.
 */
export function protectedBy(path) {
  let dir = resolve(path);
  try { if (!statSync(dir).isDirectory()) dir = dirname(dir); } catch { dir = dirname(dir); }
  const found = [];
  for (;;) {
    const file = join(dir, CONFIG);
    if (lstatSync(file, { throwIfNoEntry: false })) {
      const raw = readInside(dir, CONFIG, `${file} is not`).toString('utf8');
      let config = {};
      try { config = JSON.parse(raw || '{}'); } catch (e) { throw new Error(`${file} is not valid JSON: ${e.message}`); }
      const odd = Object.keys(config ?? {}).filter((k) => !FIELDS.includes(k));
      if (odd.length) throw new Error(`${file}: unknown field ${odd.join(', ')} (it takes ${FIELDS.join(', ')})`);
      const wrong = wrongKind(config);
      if (wrong) throw new Error(`${file}: ${wrong}`);
      if (namesFile(config.terms) && !existsSync(join(dir, config.terms))) throw new Error(`${file} names terms ${config.terms}, which is not there`);
      if (typeof config.terms === 'string' && !config.terms.includes('\n') && existsSync(join(dir, config.terms))) {
        config.terms = decodeText(readInside(dir, config.terms, `${file} names terms ${config.terms}, which is not`)).text; // Notepad and PowerShell save UTF-16
      }
      found.push({ dir, config });
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (!found.length) return null;
  const top = found.at(-1);
  const categories = {};
  for (const c of new Set(found.flatMap((f) => Object.keys(f.config.categories ?? {})))) {
    const says = found.map((f) => f.config.categories?.[c]);
    if (says.includes(true)) categories[c] = true;
    else if (says.every((v) => v === false)) categories[c] = false;
  }
  return { root: top.dir, config: { ...top.config, categories: Object.keys(categories).length ? categories : undefined,
    terms: found.map((f) => f.config.terms).filter((t) => typeof t === 'string' && t).join('\n') || undefined,
    detectors: [...new Set(found.flatMap((f) => f.config.detectors ?? []))],
    strict: found.some((f) => f.config.strict === true) } };
}

/**
 * A folder's words and the person's own list (~/.config/agent-obf/terms.txt), as one list. "= KEEP" lines stay out of
 * both: a cloned repo can bring a list and an agent can write one, and here a list only ever adds protection.
 */
export function withOwnTerms(terms) {
  const own = join(homedir(), '.config/agent-obf/terms.txt');
  return [terms, existsSync(own) ? decodeText(readFileSync(own)).text : ''].flatMap(parseTermList).filter((t) => t.type !== 'KEEP');
}

const MAX = 4 * 1024 * 1024;
/** A regular file of at most 4 MB inside dir, links resolved. Opened without blocking, so a pipe is refused, not waited on. */
function readInside(dir, name, what) {
  const path = realpathSync(join(dir, name));
  const fd = path.startsWith(realpathSync(dir) + sep) ? openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)) : null;
  try {
    const st = fd === null ? null : fstatSync(fd);
    if (!st?.isFile() || st.size > MAX) throw new Error(`${what} a regular file of at most 4 MB inside its folder`);
    return readFileSync(fd);
  } finally { if (fd !== null) closeSync(fd); }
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
        if (isConfig(e.name)) return true;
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
  // a session folder swapped for a link would carry the key out of the store
  for (const d of [dir, join(dir, 'files')]) if (!lstatSync(d).isDirectory()) throw new Error('a session folder is a link; refused');
  chmodSync(dir, 0o700);
  return dir;
}

/**
 * Write a whole file through a new name beside it, renamed over it (readable only by its owner unless `mode` says
 * otherwise). A link planted at the name, or at a fixed temporary name, is replaced or refused, never written through.
 */
export function writeNew(file, data, mode = 0o600) {
  const tmp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, data, { mode, flag: 'wx' });
    renameSync(tmp, file);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/**
 * Run fn(state) under the session's lock (hooks can run in parallel), then save what it returns. The lock records its
 * holder's pid and is broken only when that process is gone, never because the holder is slow; once `wait` ms have
 * passed the call fails closed instead.
 */
export async function withSession(dir, fn, { wait = 10 * 60 * 1000 } = {}) {
  const lock = join(dir, 'lock');
  for (const until = Date.now() + wait; ;) {
    try { mkdirSync(lock); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0, age = 0;
      try { pid = +readFileSync(join(lock, 'pid'), 'utf8') || 0; } catch {}
      if (!pid) try { age = Date.now() - statSync(lock).mtimeMs; } catch { continue; }
      // a dead holder's lock, or one with no pid for 30 s (a crash right after mkdir, or an older version's lock)
      // ponytail: another waiter could retake it between this check and rmSync; that needs a crash and two waiters at once
      if (pid ? !alive(pid) : age > 30000) { rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() > until) throw new Error(`the session is locked by process ${pid || '?'}, still running; try again when it finishes`);
      sleep(100);
      continue;
    }
    writeFileSync(join(lock, 'pid'), String(process.pid));
    break;
  }
  try {
    const path = join(dir, 'state.json');
    const state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { entities: [] };
    const next = await fn(state);
    for (const [name, value] of [['state.json', next.session], ['key.json', next.key]]) {
      writeNew(join(dir, name), JSON.stringify(value));
    }
    return next;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Where a file's scrubbed copy goes inside a session: named by a hash of its path, never by the file's own name or
 * folder (firms name both after clients), with its extension kept when it is a plain one.
 */
export const copyPath = (dir, file) => join(dir, 'files', `${createHash('sha256').update(resolve(file)).digest('hex').slice(0, 16)}${/^\.[A-Za-z0-9]{1,8}$/.test(extname(file)) && extname(file) !== '.txt' ? extname(file) : ''}.txt`);
