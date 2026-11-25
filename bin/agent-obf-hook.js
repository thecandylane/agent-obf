#!/usr/bin/env node
// Claude Code hook (PreToolUse): an agent that reads a file in a protected folder reads a scrubbed copy instead.
//
//   .claude/settings.json:
//   { "hooks": { "PreToolUse": [ { "matcher": "Read|Grep|Bash", "hooks": [ { "type": "command", "command": "agent-obf-hook" } ] } ] } }
//
// Read:  the file is scrubbed into the session folder and the call is rewritten to read the copy (updatedInput).
//        The original never reaches the tool, so it never reaches the model or telemetry.
// Grep:  a search inside a protected folder is refused; Grep would show original lines.
// Bash:  a command naming a protected file goes to the permission prompt.
// Anything that fails while scrubbing refuses the read; nothing is ever let through unscrubbed.
// Restore an answer with: agent-obf restore answer.md --key ~/.cache/agent-obf/sessions/<session id>/key.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { protectedBy, sessionDir, withSession, copyPath } from '../src/guard.js';

const out = (o) => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } })); process.exit(0); };
const deny = (reason) => out({ permissionDecision: 'deny', permissionDecisionReason: reason });

let ev;
try { ev = JSON.parse(readFileSync(0, 'utf8')); } catch { process.exit(0); }
const input = ev.tool_input ?? {};
const cwd = ev.cwd ?? process.cwd();
const abs = (p) => (isAbsolute(p) ? p : resolve(cwd, p));

try {
  if (ev.tool_name === 'Read' && input.file_path) {
    const file = abs(input.file_path);
    const guard = protectedBy(file);
    if (!guard || file.endsWith('/.agent-obf.json') || !existsSync(file)) process.exit(0);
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
    if (protectedBy(target)) deny(`agent-obf: ${target} is in a protected folder, and a search would show original lines. Read the files instead; they are scrubbed.`);
  }
  if (ev.tool_name === 'Bash' && input.command) {
    const hit = input.command.split(/[\s'"`;|&<>()]+/).filter(Boolean).map(abs).find((p) => existsSync(p) && protectedBy(p));
    if (hit) out({ permissionDecision: 'ask', permissionDecisionReason: `agent-obf: this command touches ${hit}, in a protected folder; its output would not be scrubbed` });
  }
} catch (e) {
  deny(`agent-obf failed (${e.message}); the protected file was not read.`);
}
process.exit(0);
