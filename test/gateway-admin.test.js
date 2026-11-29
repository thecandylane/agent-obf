// The review page in proxy mode: X-Forwarded-Email counts only on a request that carries the proxy's shared secret.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../src/gateway.js';
import { createAdmin } from '../src/gateway-admin.js';

test('proxy mode: a forged X-Forwarded-Email without the proxy secret is refused', async () => {
  const g = createGateway({ audit: null });
  const admin = createAdmin(g, { adminAuth: 'proxy', proxySecret: 'proxy-s3cret', admin: '0.0.0.0:8788' });
  await new Promise((r) => admin.listen(0, '127.0.0.1', r));
  const ad = `http://127.0.0.1:${admin.address().port}/api/held`;
  const h = { 'x-agent-obf': 'review', 'x-forwarded-email': 'attacker@evil.example' };
  try {
    assert.equal((await fetch(ad, { headers: h })).status, 401);
    assert.equal((await fetch(ad, { headers: { ...h, 'x-agent-obf-proxy-secret': 'wrong' } })).status, 401);
    assert.equal((await fetch(ad, { headers: { ...h, 'x-agent-obf-proxy-secret': 'proxy-s3cret' } })).status, 200);
  } finally { admin.close(); }
});

test('proxy mode will not start without a proxy secret', () => {
  const saved = process.env.AGENT_OBF_PROXY_SECRET;
  delete process.env.AGENT_OBF_PROXY_SECRET;
  try {
    assert.throws(() => createAdmin(createGateway({ audit: null }), { adminAuth: 'proxy', admin: '0.0.0.0:8788' }), /proxySecret/);
  } finally { if (saved != null) process.env.AGENT_OBF_PROXY_SECRET = saved; }
});
