// Runs every model detector in its own worker thread, all at once, and returns the union of what they found.
// A detector that fails counts as finding nothing and is reported in `failed`; it never removes another's findings.
import { Worker } from 'node:worker_threads';

export async function createPool(names, options = {}) {
  const workers = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
    const w = new Worker(new URL('./worker.js', import.meta.url), { workerData: { name, options }, execArgv: process.execArgv.some((a) => a.startsWith('--input-type')) ? [] : undefined });
    const pending = new Map();
    let next = 0, dead = null;
    // a thread that ends answers nothing: every call waiting on it, and every later one, fails instead of hanging
    const fail = (why) => { dead ??= why; for (const res of pending.values()) res({ error: dead }); pending.clear(); reject(new Error(`${name}: ${dead}`)); };
    w.on('error', (e) => fail(String(e?.message ?? e)));
    w.on('exit', (code) => fail(`the detector thread exited (${code})`));
    w.on('message', (m) => {
      if (m.ready) return resolve({ name, w, pending, call: (text) => new Promise((res) => {
        if (dead) return res({ error: dead });
        const id = next++;
        pending.set(id, res);
        w.postMessage({ id, text });
      }) });
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    });
  })));
  return {
    async find(text) {
      const results = await Promise.all(workers.map((x) => x.call(text).then((m) => ({ name: x.name, ...m }))));
      const found = results.flatMap((r) => r.found ?? []);
      found.failed = results.filter((r) => r.error).map((r) => `${r.name}: ${r.error}`);
      return found;
    },
    close: () => Promise.all(workers.map((x) => x.w.terminate())),
  };
}
