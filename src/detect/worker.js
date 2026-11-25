// One model detector in its own thread, so a slow model never blocks the rules, the UI or another model.
import { parentPort, workerData } from 'node:worker_threads';
import { loadDetector } from './models.js';

const find = await loadDetector(workerData.name, workerData.options);
parentPort.postMessage({ ready: true });
parentPort.on('message', async ({ id, text }) => {
  try {
    parentPort.postMessage({ id, found: await find(text) });
  } catch (err) {
    parentPort.postMessage({ id, error: String(err?.message ?? err) });
  }
});
