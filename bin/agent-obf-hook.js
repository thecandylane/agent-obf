#!/usr/bin/env node
// Claude Code hook (PreToolUse): an agent that reads a file in a protected folder reads a scrubbed copy instead.
//
//   .claude/settings.json:
//   { "hooks": { "PreToolUse": [ { "matcher": "*", "hooks": [ { "type": "command", "command": "agent-obf-hook" } ] } ] } }
//
// Every tool goes through the hook ("*"); one with no path in its input passes at once.
// Read:  the file is scrubbed into the session folder and the call is rewritten to read the copy (updatedInput).
//        The original never reaches the tool, so it never reaches the model or telemetry. A file outside any
//        protected folder that has a second name (a hard link) asks first.
// Grep:  a search inside a protected folder, or above one, is refused; Grep would show original lines. A file with a
//        second name asks first, as for Read.
// Bash, PowerShell, Monitor: a command run inside a protected folder, naming a protected file or the key store, or
//        searching recursively above a protected folder, goes to the permission prompt.
// Glob:  passes; it lists names, not contents, and an agent needs the names to read the scrubbed copies.
// Any other tool (NotebookEdit, Edit, LSP, WebFetch of file://, MCP tools...) whose input names a protected file,
//        a folder holding one, or the key store is refused. Writing a new file in a protected folder passes.
// The key store (~/.cache/agent-obf, all but the scrubbed copies) and .agent-obf.json are never read, and no tool may
//        write a .agent-obf.json (a shell command that names one asks).
// Credential files (dotenv files, *.pem, id_rsa, .npmrc and the like) are read anywhere with their secrets hidden.
// Grep in one, or another tool that names one, is refused (writing one passes), and a shell command that names one asks.
// Anything that fails while scrubbing refuses the read; nothing is ever let through unscrubbed.
// No path is ever named in what the hook returns: firms name files and folders after clients, and the copy is named
// by a hash. Restore an answer with: agent-obf restore answer.md --key ~/.cache/agent-obf/sessions/<session id>/key.json
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { protectedBy, withOwnTerms, protectsBelow, sessionDir, withSession, copyPath, home, writeNew, realPath, under, names, isConfig, CONFIG } from '../src/guard.js';

const out = (o) => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } })); process.exit(0); };
const deny = (reason) => out({ permissionDecision: 'deny', permissionDecisionReason: reason });

let ev;
try { ev = JSON.parse(readFileSync(0, 'utf8')); } catch { deny('agent-obf could not read the hook event; refused.'); }
const input = ev.tool_input ?? {};
const cwd = ev.cwd ?? process.cwd();
// the real path: a link outside a protected folder that points inside it is inside it
const real = realPath;
const written = (p) => (isAbsolute(p) ? p : resolve(cwd, p.replace(/^~(?=\/|$)/, homedir())));
const abs = (p) => real(written(p));
// agent-obf's own folder holds the keys and session state (the real values); only the scrubbed copies may be read
const store = real(resolve(home()));
const inStore = (p) => under(p, store);
const isCopy = (p) => p.startsWith(join(store, 'sessions') + '/') && /^[^/]+\/files\/[^/]+$/.test(p.slice(join(store, 'sessions').length + 1));

// Files that hold credentials, anywhere (no .agent-obf.json needed): read with their secrets and internal hosts
// hidden, nothing else changed. A cloud agent never needs a key's value to work with the file around it.
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.[\w.-]+)?|\.envrc|\.dev\.vars|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.pgpass|\.htpasswd|credentials(?:\.json)?|kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(?:pem|key|p12|pfx|tfvars|tfstate)|secrets?\.(?:ya?ml|json|toml|env))$/i;
// commands that read a whole tree: started above a protected folder, they reach it
const RECURSIVE = /\b(?:rg|ag|ack|ugrep|bfs|find|tar|zip|rsync|git\s+grep)\b|\b[ef]?grep\b[^|;&]*\s(?:-\w*[rR]|--recursive)|\bcp\b[^|;&]*\s-\w*[rR]/;
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
// by the name asked for as well: credentials.json may be a link to store-prod.txt
const isSecret = (p) => (SECRET_FILE.test(written(p)) || SECRET_FILE.test(abs(p))) && existsSync(abs(p)) && !isDir(abs(p));
// a hard link is a second name for the same file, which may sit in a protected folder: protection goes by folder,
// and a file's other names cannot be looked up, so a file with more than one asks first
const secondName = (p) => { try { const st = statSync(p); return st.isFile() && st.nlink > 1; } catch { return false; } };
const askSecondName = 'agent-obf: that file has more than one name (a hard link), so it may be a protected file; it would be read unscrubbed';
// every string in a tool's input, with the name of the field it sits under
const strings = (v, key = '') => typeof v === 'string' ? [[key, v]] : v && typeof v === 'object'
  ? Object.entries(v).flatMap(([k, x]) => strings(x, Array.isArray(v) ? key : k)) : [];
const secretsOnly = async () => { const { CATEGORIES } = await import('../src/patterns.js'); return Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, c === 'secrets' || c === 'network'])); };

try {
  if (ev.tool_name === 'Read' && input.file_path) {
    const file = abs(input.file_path);
    if (inStore(file) && !isCopy(file)) deny('agent-obf: that file holds the real values behind the placeholders; it is never read by an agent.');
    let guard = protectedBy(file);
    if (!guard && secondName(file)) out({ permissionDecision: 'ask', permissionDecisionReason: askSecondName });
    // in a protected folder too: a config that turns secrets off is not about these files
    if (isSecret(input.file_path)) guard = guard ? { ...guard, config: { ...guard.config, categories: { ...guard.config.categories, secrets: true, network: true } } } : { config: { categories: await secretsOnly() } };
    if (!guard || !existsSync(file)) process.exit(0);
    if (isConfig(file)) deny('agent-obf: that file holds the protected words; it is not read by an agent.');
    const { scrub } = await import('../src/node.js');
    const { extract } = await import('../src/docs.js');
    const { text, notes = [] } = await extract(readFileSync(file), file);
    let found = [];
    if (guard.config.detectors?.length) {
      // the daemon keeps the models loaded between reads; the first read starts it
      const { findWith } = await import('../src/detect/daemon.js');
      found = await findWith(guard.config.detectors, text, { start: true });
      if (found.failed.length) deny(`agent-obf could not scrub that file (${found.failed.join('; ')}); not read.`);
    }
    const dir = sessionDir(ev.session_id ?? 'default');
    const copy = copyPath(dir, file);
    const r = await withSession(dir, (state) => scrub(text, { terms: guard.root ? withOwnTerms(guard.config.terms) : undefined, categories: guard.config.categories, strict: guard.config.strict, found, session: state }));
    writeNew(copy, r.text);
    const summary = Object.entries(r.counts).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ') || 'nothing';
    out({
      permissionDecision: 'allow',
      permissionDecisionReason: 'agent-obf: that file is in a protected folder; reading its scrubbed copy',
      updatedInput: { ...input, file_path: copy },
      additionalContext: `agent-obf replaced names, numbers and other identifying values in the file you asked for with placeholders like [PERSON_1] (${summary}). Use the placeholders as written; the user restores the real values.${notes.length ? ' ' + notes.join(' ') : ''}`,
    });
  }
  if (ev.tool_name === 'Grep') {
    const target = abs(input.path ?? cwd);
    if (inStore(target) || under(store, target)) deny('agent-obf: a search there would reach the real values behind the placeholders.');
    if (protectedBy(target)) deny(`agent-obf: that folder is protected, and a search would show original lines. Read the files instead; they are scrubbed.`);
    if (isSecret(input.path ?? cwd)) deny('agent-obf: that file holds credentials, and a search would show them. Read it instead; its secrets are hidden.');
    if (secondName(target)) out({ permissionDecision: 'ask', permissionDecisionReason: askSecondName });
    const below = isDir(target) ? protectsBelow(target) : false;
    if (below) deny(`agent-obf: that folder holds a protected folder, and a search would show its original lines. Search a folder beside it, or Read the files; they are scrubbed.`);
    if (below === null) out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: that folder is too large to check for protected folders below it; a search would show original lines from any` });
    if (String(input.glob ?? '').split(/[{},\s]+/).some((g) => SECRET_FILE.test(g.replace(/\*+/g, '')) || SECRET_FILE.test(g.replace(/\*+/g, 'x')))) out({ permissionDecision: 'ask', permissionDecisionReason: 'agent-obf: this search picks files that hold credentials; it would show their lines as they are' });
    process.exit(0);
  }
  if (ev.tool_name === 'Glob') process.exit(0);
  if (['Bash', 'PowerShell', 'Monitor'].includes(ev.tool_name) && input.command) {
    // A best effort, not a wall: a shell can reach a file without naming it. Inside a protected folder (cat *, grep -r)
    // every command asks; elsewhere, a command that names a protected file or agent-obf's own folder asks.
    const ask = (why) => out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: ${why}` });
    const cmd = input.command;
    if (protectedBy(abs(cwd))) ask('this command runs inside a protected folder; its output would not be scrubbed');
    if (/AGENT_OBF_HOME/.test(cmd) || names(cmd, 'agent-obf/sessions') || names(cmd, store)) ask('this command names the folder that holds the real values');
    if (names(cmd, 'agent-obf.json')) ask('this command names a .agent-obf.json, which decides what is protected');
    // The shell reads words differently from this check. Every folder a `cd` moves to is a place later words start
    // from; a word is read as written, with quotes and backslashes taken out, and with ~, $HOME and $PWD put in.
    const roots = [abs(cwd)];
    for (const [, to = ''] of cmd.matchAll(/(?:^|[;&|(){}\n]|\b(?:then|do|else)\b)\s*(?:cd|pushd|chdir|set-location|push-location|sl)(?![\w-])[ \t]*([^\s;&|()]*)/gi)) {
      const target = to.replace(/['"]/g, '') || '~';
      const dir = /[$`*?[{\\]|^-/.test(target) ? null : real(resolve(roots.at(-1), target.replace(/^~(?=\/|$)/, homedir())));
      if (!dir || !isDir(dir) || roots.length > 8) ask('this command changes to a folder the hook cannot resolve; its output would not be scrubbed');
      roots.push(dir);
    }
    if (/\b(?:HOME|PWD)=/.test(cmd)) ask('this command sets HOME or PWD, so the hook cannot tell which files it reads');
    const expand = (w, root) => w.replace(/^~(?=\/|$)/, homedir()).replace(/\$(?:\{(HOME|PWD)\}|(HOME|PWD)\b)/g, (m, a, b) => ((a ?? b) === 'PWD' ? root : homedir()));
    const words = [...new Set([...cmd.split(/[\s'"`;|&<>()]+/), ...cmd.split(/[\s;|&<>()]+/).map((w) => w.replace(/['"\\]/g, '')),
      ...(cmd.match(/"[^"]*"|'[^']*'/g) ?? []).map((q) => q.slice(1, -1))].filter(Boolean))];
    const asked = [...new Set(roots.flatMap((root) => words.map((w) => resolve(root, expand(w, root)))))];
    const paths = [...new Set(asked.map(real))];
    if (asked.some(isSecret)) ask('this command reads a file that holds credentials; its output would not be scrubbed');
    if (paths.some((p) => (inStore(p) && !isCopy(p)) || (existsSync(p) && protectedBy(p)))) ask('this command touches a file in a protected folder; its output would not be scrubbed');
    // What the hook cannot resolve (a glob, another variable, $(...), `...`) could name any file below the folder it
    // starts in: as far as the word's literal text goes, or the folder the command runs in. None may hold a
    // protected folder or the key store.
    const SPECIAL = /[$`*?[\]{}~\\]/;
    if (SPECIAL.test(cmd) || roots.length > 1) {
      const dirs = new Set(roots);
      for (const w of words) for (const root of roots) {
        const e = expand(w, root), i = e.search(SPECIAL);
        if (i >= 0) dirs.add(real(resolve(root, e.slice(0, e.lastIndexOf('/', i) + 1) || '.')));
      }
      const reaches = (d) => protectedBy(d) || inStore(d) || under(store, d) || (isDir(d) && protectsBelow(d) !== false);
      if ([...dirs].some(reaches)) ask('this command expands a name (a glob, a variable, a cd) in a folder that holds a protected folder or the real values, or is too large to check; its output would not be scrubbed');
    }
    if (RECURSIVE.test(cmd)) {
      const dirs = paths.filter(isDir);
      const root = (dirs.length ? dirs : roots).find((p) => protectsBelow(p) !== false);
      if (root) ask('this command searches a folder that holds a protected folder (or is too large to check); its output would not be scrubbed');
    }
    process.exit(0);
  }
  // Any other tool: fail closed when its input names a protected file, a folder holding one, or the key store.
  for (const [key, value] of strings(input)) {
    if (!value || value.length > 4096 || value.includes('\n')) continue;
    const p = abs(value.replace(/^file:\/\//, ''));
    if (isConfig(p)) deny(`agent-obf: ${ev.tool_name} would change a .agent-obf.json, which decides what is protected; only you may edit one.`);
    if ((inStore(p) && !isCopy(p)) || (existsSync(p) && protectedBy(p))) deny(`agent-obf: ${ev.tool_name} would reach a path unscrubbed (it is in a protected folder or holds the real values). Use Read; it reads a scrubbed copy.`);
    if (!/^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(ev.tool_name) && isSecret(value.replace(/^file:\/\//, ''))) deny(`agent-obf: ${ev.tool_name} would show the credentials in that file. Use Read; it hides them.`);
    if (/path|dir|root|folder|cwd/i.test(key) && isDir(p) && protectsBelow(p) !== false) deny(`agent-obf: ${ev.tool_name} would reach a folder that holds a protected folder (or is too large to check), unscrubbed.`);
  }
} catch (e) {
  // the error can name the file; it goes to the user's terminal, not to the model
  process.stderr.write(`agent-obf hook: ${e.message}\n`);
  deny(e.message.includes(CONFIG) ? `agent-obf: the ${CONFIG} that protects this has a mistake (not valid JSON, a field or a value it does not take, or a terms file that is not there), so nothing was read. Tell the user to fix it.`
    : 'agent-obf failed while scrubbing; the protected file was not read.');
}
process.exit(0);
