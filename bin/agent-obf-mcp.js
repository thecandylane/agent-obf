#!/usr/bin/env node
// MCP server (stdio): scrub files and text for an agent, and restore answers into files the agent never reads.
// The model only ever sees placeholders; real values go to the key (in the session folder) and to restored files.
//
//   claude mcp add agent-obf -- agent-obf-mcp            (or any MCP client: command "agent-obf-mcp")
//   AGENT_OBF_DETECTORS=gliner-pii agent-obf-mcp         also run local model detectors (pulled first)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { scrub, restore, placeholders } from '../src/node.js';
import { extract } from '../src/docs.js';
import { protectedBy, withOwnTerms, sessionDir, withSession, home, realPath, under, isConfig, CONFIG } from '../src/guard.js';

const dir = sessionDir(`mcp-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`);
const detectors = (process.env.AGENT_OBF_DETECTORS ?? '').split(',').filter(Boolean);
const pools = new Map(); // the models a folder asks for → their pool: the next folder may ask for others
const text = (t) => ({ content: [{ type: 'text', text: t }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });

async function run(input, path) {
  const config = path ? protectedBy(path)?.config ?? {} : {};
  let found = [];
  const names = [...new Set([...detectors, ...(config.detectors ?? [])])];
  if (names.length) {
    const key = names.sort().join();
    if (!pools.has(key)) pools.set(key, await import('../src/detect/pool.js').then((m) => m.createPool(names)));
    found = await pools.get(key).find(input);
    if (found.failed.length) throw new Error(`a model detector failed: ${found.failed.join('; ')}`);
  }
  // without a config every category is on, so one in a cloned folder may only add: what it turns off stays on here
  const categories = Object.fromEntries(Object.entries(config.categories ?? {}).filter(([, on]) => on));
  return withSession(dir, (state) => scrub(input, { terms: withOwnTerms(config.terms), categories, strict: config.strict, found, session: state }));
}
// one call at a time, in order, so a restore never runs ahead of the scrub it depends on
let queue = Promise.resolve();
const mistake = (e) => fail(e.message.includes(CONFIG) ? `the ${CONFIG} that protects this has a mistake, so nothing was read; tell the user to fix it` : e.message);
const serial = (fn) => (args) => (queue = queue.then(() => fn(args)).catch(mistake));
const summary = (r) => Object.entries(r.counts).map(([t, n]) => `${n} ${t.toLowerCase()}`).join(', ') || 'nothing';

function server() {
  const s = new McpServer({ name: 'agent-obf', version: '0.2.0' });
  s.registerTool('scrub_file', {
    description: 'Read a document (txt, md, csv, json, eml, html, docx, xlsx, pptx) with names, companies, contact details, account and ID numbers replaced by placeholders such as [PERSON_1]. The same value keeps the same placeholder across every file in this session. Use this instead of reading client files directly.',
    inputSchema: z.object({ path: z.string().describe('Path to the file') }),
  }, serial(async ({ path }) => {
    if (!existsSync(path)) return fail(`no such file: ${resolve(path)}`);
    const file = realPath(resolve(path));
    if (under(file, realPath(resolve(home())))) return fail('that file is part of agent-obf\'s key store');
    if (isConfig(file)) return fail('that file holds the protected words; it is never read by an agent');
    const { text: t, notes = [] } = await extract(readFileSync(file), file);
    const r = await run(t, file);
    return text(`${r.text}\n\n[agent-obf: replaced ${summary(r)}${notes.length ? `; ${notes.join('; ')}` : ''}]`);
  }));
  s.registerTool('scrub_text', {
    description: 'Replace identifying values in a piece of text with placeholders, consistently with the files scrubbed in this session. Use before sending text to another service.',
    inputSchema: z.object({ text: z.string() }),
  }, serial(async ({ text: t }) => text((await run(t)).text)));
  s.registerTool('restore_to_file', {
    description: 'Write a text that uses this session\'s placeholders to a new file with the real values put back, for the user to read. The file goes in this session\'s restored folder, which you cannot read; tell the user its path. Refuses to overwrite an existing file.',
    inputSchema: z.object({ text: z.string(), name: z.string().describe('A file name, such as answer.md') }),
  }, serial(async ({ text: t, name }) => {
    // only inside the session's own folder: a path of the model's choosing could be a file it reads back, or a config
    // file something else runs
    const base = basename(name);
    if (!base || base.startsWith('.')) return fail('give a plain file name, such as answer.md');
    mkdirSync(`${dir}/restored`, { recursive: true, mode: 0o700 });
    const file = `${dir}/restored/${base}`;
    if (existsSync(file)) return fail(`${file} exists; choose a new file name`);
    if (!existsSync(`${dir}/key.json`)) return fail('nothing has been scrubbed in this session yet, so there is nothing to restore');
    const key = JSON.parse(readFileSync(`${dir}/key.json`, 'utf8'));
    const used = new Set(placeholders(t).filter((id) => Object.hasOwn(key.map, id)));
    writeFileSync(file, restore(t, key), { mode: 0o600, flag: 'wx' });
    return text(`wrote ${file} with ${used.size} placeholder(s) restored`);
  }));
  s.registerTool('session_key_path', {
    description: 'Where this session\'s key is, so the user can restore other answers with `agent-obf restore <file> --key <path>`. Returns the path only, never the values.',
  }, async () => text(`${dir}/key.json`));
  return s;
}

serveStdio(server);
process.stderr.write(`agent-obf MCP server; session folder ${dir}\n`);
