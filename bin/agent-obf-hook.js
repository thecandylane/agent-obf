#!/usr/bin/env node
// Claude Code hook (PreToolUse): an agent that reads a file in a protected folder reads a scrubbed copy instead.
//
//   .claude/settings.json:
//   { "hooks": { "PreToolUse": [ { "matcher": "Read|Grep|Bash", "hooks": [ { "type": "command", "command": "agent-obf-hook" } ] } ] } }
//
// Read:  the file is scrubbed into the session folder and the call is rewritten to read the copy (updatedInput).
//        The original never reaches the tool, so it never reaches the model or telemetry.
// Grep:  a search inside a protected folder is refused; Grep would show original lines.
// Bash:  a command run inside a protected folder, or naming a protected file or the key store, goes to the
//        permission prompt.
// The key store (~/.cache/agent-obf, all but the scrubbed copies) and .agent-obf.json are never read.
// Credential files (dotenv files, *.pem, id_rsa, .npmrc and the like) are read anywhere with their secrets hidden,
// and a shell command that names one asks first.
// Anything that fails while scrubbing refuses the read; nothing is ever let through unscrubbed.
// Restore an answer with: agent-obf restore answer.md --key ~/.cache/agent-obf/sessions/<session id>/key.json
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { protectedBy, sessionDir, withSession, copyPath, home, CONFIG } from '../src/guard.js';

const out = (o) => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } })); process.exit(0); };
const deny = (reason) => out({ permissionDecision: 'deny', permissionDecisionReason: reason });

let ev;
try { ev = JSON.parse(readFileSync(0, 'utf8')); } catch { deny('agent-obf could not read the hook event; refused.'); }
const input = ev.tool_input ?? {};
const cwd = ev.cwd ?? process.cwd();
// the real path: a link outside a protected folder that points inside it is inside it
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const abs = (p) => real(isAbsolute(p) ? p : resolve(cwd, p.replace(/^~(?=\/|$)/, homedir())));
// agent-obf's own folder holds the keys and session state (the real values); only the scrubbed copies may be read
const store = real(resolve(home()));
const inStore = (p) => p === store || p.startsWith(store + '/');
const isCopy = (p) => p.startsWith(join(store, 'sessions') + '/') && /^[^/]+\/files\/[^/]+$/.test(p.slice(join(store, 'sessions').length + 1));

// Files that hold credentials, anywhere (no .agent-obf.json needed): read with their secrets and internal hosts
// hidden, nothing else changed. A cloud agent never needs a key's value to work with the file around it.
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.[\w.-]+)?|\.envrc|\.dev\.vars|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.pgpass|\.htpasswd|credentials(?:\.json)?|kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519)|[\w.-]+\.(?:pem|key|p12|pfx|tfvars|tfstate)|secrets?\.(?:ya?ml|json|toml|env))$/i;
const secretsOnly = async () => { const { CATEGORIES } = await import('../src/patterns.js'); return Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, c === 'secrets' || c === 'network'])); };

try {
  if (ev.tool_name === 'Read' && input.file_path) {
    const file = abs(input.file_path);
    if (inStore(file) && !isCopy(file)) deny('agent-obf: that file holds the real values behind the placeholders; it is never read by an agent.');
    let guard = protectedBy(file);
    if (!guard && SECRET_FILE.test(file)) guard = { config: { categories: await secretsOnly() } };
    if (!guard || !existsSync(file)) process.exit(0);
    if (file.endsWith('/' + CONFIG)) deny(`agent-obf: ${file} holds the protected words; it is not read by an agent.`);
    const { scrub } = await import('../src/node.js');
    const { extract } = await import('../src/docs.js');
    const { text, notes = [] } = await extract(readFileSync(file), file);
    let found = [];
    if (guard.config.detectors?.length) {
      // the daemon keeps the models loaded between reads; the first read starts it
      const { findWith } = await import('../src/detect/daemon.js');
      found = await findWith(guard.config.detectors, text, { start: true });
      if (found.failed.length) deny(`agent-obf could not scrub ${file} (${found.failed.join('; ')}); not read.`);
    }
    const dir = sessionDir(ev.session_id ?? 'default');
    const copy = copyPath(dir, file);
    const r = await withSession(dir, (state) => scrub(text, { terms: guard.config.terms, categories: guard.config.categories, found, session: state }));
    writeFileSync(copy, r.text, { mode: 0o600 });
    const summary = Object.entries(r.counts).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ') || 'nothing';
    out({
      permissionDecision: 'allow',
      permissionDecisionReason: `agent-obf: ${file} is in a protected folder; reading its scrubbed copy`,
      updatedInput: { ...input, file_path: copy },
      additionalContext: `agent-obf replaced names, numbers and other identifying values in ${input.file_path} with placeholders like [PERSON_1] (${summary}). Use the placeholders as written; the user restores the real values.${notes.length ? ' ' + notes.join(' ') : ''}`,
    });
  }
  if (ev.tool_name === 'Grep') {
    const target = abs(input.path ?? cwd);
    if (inStore(target) || store.startsWith(target + '/')) deny('agent-obf: a search there would reach the real values behind the placeholders.');
    if (protectedBy(target)) deny(`agent-obf: ${target} is in a protected folder, and a search would show original lines. Read the files instead; they are scrubbed.`);
  }
  if (ev.tool_name === 'Bash' && input.command) {
    // A best effort, not a wall: a shell can reach a file without naming it. Inside a protected folder (cat *, grep -r)
    // every command asks; elsewhere, a command that names a protected file or agent-obf's own folder asks.
    if (protectedBy(abs(cwd))) out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: this command runs inside a protected folder; its output would not be scrubbed` });
    if (/agent-obf\/sessions|AGENT_OBF_HOME/.test(input.command) || input.command.includes(store)) out({ permissionDecision: 'ask', permissionDecisionReason: 'agent-obf: this command names the folder that holds the real values' });
    const secretFile = input.command.split(/[\s'"`;|&<>()]+/).filter(Boolean).find((t) => SECRET_FILE.test(t) && existsSync(abs(t)));
    if (secretFile) out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: this command reads ${secretFile}, which holds credentials; its output would not be scrubbed` });
    const hit = input.command.split(/[\s'"`;|&<>()]+/).filter(Boolean).map(abs).find((p) => existsSync(p) && (protectedBy(p) || (inStore(p) && !isCopy(p))));
    if (hit) out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: this command touches ${hit}, in a protected folder; its output would not be scrubbed` });
  }
} catch (e) {
  deny(`agent-obf failed (${e.message}); the protected file was not read.`);
}
process.exit(0);
