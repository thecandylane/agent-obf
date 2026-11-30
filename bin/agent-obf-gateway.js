#!/usr/bin/env node
// agent-obf-gateway [config.json]: an OpenAI- and Anthropic-compatible proxy that scrubs each request and restores
// the answer. Point a client's base URL at it (http://127.0.0.1:8787 for OpenAI clients; the same for Anthropic's).
// It stores no keys and logs no values; the audit log has counts, ids, the policy's hash and timings only.
import { readFileSync } from 'node:fs';
import { createGateway } from '../src/gateway.js';
import { decodeText } from '../src/docs.js';

const config = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : {};
if (typeof config.terms === 'string' && !config.terms.includes('\n') && config.terms.endsWith('.txt')) config.terms = decodeText(readFileSync(config.terms)).text;
if (config.detectors?.length) {
  // models load once, each in its own worker thread, and serve every request
  // ponytail: one worker per model, so requests queue at a busy model; run more replicas behind a load balancer to scale
  const { createPool } = await import('../src/detect/pool.js');
  config.find = (await createPool(config.detectors)).find;
}
const [host, port] = (config.listen ?? '127.0.0.1:8787').split(':');
const gateway = createGateway(config);
gateway.listen(+port, host, () => process.stderr.write(`agent-obf gateway on http://${host}:${port} (policy ${config.policy ?? 'flag'})\n`));
if (config.policy === 'review') {
  const { createAdmin } = await import('../src/gateway-admin.js');
  const [ah, ap] = (config.admin ?? '127.0.0.1:8788').split(':');
  createAdmin(gateway, config).listen(+ap, ah, () => process.stderr.write(`review page on http://${ah}:${ap}\n`));
}
