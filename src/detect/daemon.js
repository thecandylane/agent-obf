// The daemon keeps the model detectors loaded between calls, so the agent hook and repeated CLI runs do not reload
// a gigabyte of weights for every file. It listens on a Unix socket in agent-obf's home folder (0700, the socket
// 0600), so only this user can reach it; it reads one JSON request a line ({ detectors, text }) and answers one
// ({ found, failed }). It exits after idleMinutes without a request, which frees the memory.
import { createServer, connect } from 'node:net';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { home } from '../guard.js';

// Node has no Unix sockets on Windows, and who owns a named pipe there cannot be checked: no daemon, each command loads
// the models itself.
const WINDOWS = process.platform === 'win32';

// A Unix socket path holds at most 104 bytes on macOS (108 on Linux). A long home folder moves the socket to a
// folder of this user's own under the temp folder; either way the folder must be this user's, mode 0700.
const socketDir = () => (join(home(), 'daemon.sock').length <= 100 ? home() : join(tmpdir(), `agent-obf-${process.getuid?.() ?? 'u'}`));
export const socketPath = () => join(socketDir(), 'daemon.sock');

/** The socket is this user's own and nobody else can reach its folder; otherwise refuse (someone may have put it there). */
function ownSocket(path) {
  const uid = process.getuid?.();
  if (uid == null) return;
  // the socket first: no socket (ENOENT) means no daemon, and the caller loads the models itself
  for (const [p, want] of [[path, 0o600], [socketDir(), 0o700]]) {
    const st = lstatSync(p);
    if (st.uid !== uid || (st.mode & 0o077) !== 0 || (p === path && !st.isSocket()) || (st.mode & 0o777) > want)
      throw new Error(`refusing ${p}: not this user's own private ${p === path ? 'socket' : 'folder'}`);
  }
}

const alive = (path) => new Promise((r) => { const c = connect(path); c.on('connect', () => { c.end(); r(true); }); c.on('error', () => r(false)); });

export async function serveDaemon({ idleMinutes = 30, pool = null } = {}) {
  if (WINDOWS) throw new Error('the daemon does not run on Windows; each command loads the models itself');
  const createPool = pool ?? ((names) => import('./pool.js').then((m) => m.createPool(names)));
  mkdirSync(socketDir(), { recursive: true, mode: 0o700 });
  if (lstatSync(socketDir()).uid !== process.getuid?.() && process.getuid) throw new Error(`${socketDir()} belongs to someone else`);
  chmodSync(socketDir(), 0o700);
  const path = socketPath();
  if (existsSync(path)) {
    if (await alive(path)) throw new Error('a daemon is already running');
    rmSync(path); // left by a daemon that died
  }
  const pools = new Map(); // "a,b" → Promise<pool>
  let idle;
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => server.close(() => process.exit(0)), idleMinutes * 60_000); idle.unref?.(); };
  const server = createServer((sock) => {
    let buf = '';
    sock.on('data', async (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        touch();
        let reply;
        try {
          const { detectors, text } = JSON.parse(line);
          const key = [...new Set(detectors)].sort().join(',');
          if (!pools.has(key)) pools.set(key, createPool(key.split(',')).catch((e) => { pools.delete(key); throw e; }));
          const found = await (await pools.get(key)).find(text);
          reply = { found: [...found], failed: found.failed ?? [] };
        } catch (e) { reply = { error: e.message }; }
        sock.write(JSON.stringify(reply) + '\n');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(path, () => { chmodSync(path, 0o600); touch(); r(); }));
  return server;
}

function ask(detectors, text) {
  return new Promise((resolve, reject) => {
    try { ownSocket(socketPath()); } catch (e) { return reject(e); } // ENOENT when no daemon runs
    const sock = connect(socketPath());
    let buf = '';
    sock.on('connect', () => sock.write(JSON.stringify({ detectors, text }) + '\n'));
    sock.on('data', (c) => {
      buf += c;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      sock.end();
      const r = JSON.parse(buf.slice(0, nl));
      if (r.error) return reject(new Error(`the detector daemon failed: ${r.error}`));
      resolve(Object.assign(r.found, { failed: r.failed }));
    });
    sock.on('error', reject);
  });
}

/**
 * The detectors' findings for `text`: from the daemon if it runs; else, with start: true, start it and ask it;
 * else load the models in this process for this one call.
 */
export async function findWith(detectors, text, { start = false, waitMs = 120_000 } = {}) {
  if (!WINDOWS) try { return await ask(detectors, text); } catch (e) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e;
  }
  if (start && !WINDOWS) {
    const bin = fileURLToPath(new URL('../../bin/agent-obf.js', import.meta.url));
    spawn(process.execPath, [bin, 'daemon'], { detached: true, stdio: 'ignore' }).unref();
    for (const t0 = Date.now(); Date.now() - t0 < waitMs;) {
      await new Promise((r) => setTimeout(r, 200));
      try { return await ask(detectors, text); } catch (e) { if (!['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e; }
    }
  }
  const { createPool } = await import('./pool.js');
  const pool = await createPool(detectors);
  try { return await pool.find(text); } finally { await pool.close(); }
}
