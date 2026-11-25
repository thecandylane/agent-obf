// Model detectors. Skipped where the weights are not pulled (agent-obf models pull <name>), as in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasModel, MODELS } from '../src/detect/models.js';
import { createPool } from '../src/detect/pool.js';

for (const name of Object.keys(MODELS).filter((n) => MODELS[n].kind !== 'asr')) {
  test(`${name} finds what the rules miss, in its own thread`, { skip: !hasModel(name) && `${name} not pulled` }, async () => {
    const pool = await createPool([name]);
    try {
      const found = await pool.find('hey kev, Foundation Medicine sent the numbers. Ask Mike Tessler about case no. 40593/04.');
      assert.deepEqual(found.failed, []);
      const got = found.map((f) => f.text);
      assert.ok(got.some((t) => /Mike Tessler/.test(t)), JSON.stringify(found));
      if (name === 'gliner-pii') assert.ok(got.includes('Foundation Medicine'), JSON.stringify(found));
    } finally {
      await pool.close();
    }
  });
}

test('a detector that fails reports it and removes nothing', async () => {
  await assert.rejects(createPool(['no-such-model']), /unknown model detector/);
});
