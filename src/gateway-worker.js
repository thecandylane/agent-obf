// A gateway scrub worker (scrubPool in gateway.js): one request body at a time, parsed and scrubbed off the main
// thread. A model detector call goes back to the main thread, whose detector pool holds the loaded models.
import { parentPort } from 'node:worker_threads';
import { scrubBody } from './gateway.js';

const asked = new Map();
let next = 0;
const find = (text) => new Promise((resolve) => { const n = next++; asked.set(n, resolve); parentPort.postMessage({ find: n, text }); });
parentPort.on('message', async (m) => {
  if ('n' in m) { asked.get(m.n)?.(Object.assign(m.found, { failed: m.failed })); asked.delete(m.n); return; }
  const result = await scrubBody(m.api, m.bytes, m.opts, m.find ? find : null).catch((e) => ({ error: e.message }));
  parentPort.postMessage({ result });
});
