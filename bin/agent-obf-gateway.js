#!/usr/bin/env node
// agent-obf-gateway [config.json]: an OpenAI- and Anthropic-compatible proxy that scrubs each request and restores
// the answer. Point a client's base URL at it (http://127.0.0.1:8787 for OpenAI clients; the same for Anthropic's).
// It stores no keys and logs no values; the audit log has counts, ids, the policy's hash and timings only.
import { readFileSync } from 'node:fs';
import { createGateway } from '../src/gateway.js';
import { decodeText } from '../src/docs.js';
import { namesFile } from '../src/terms.js';

const die = (m) => { process.stderr.write(`agent-obf-gateway: ${m}\n`); process.exit(1); };
let config = {};
if (process.argv[2]) try { config = JSON.parse(readFileSync(process.argv[2], 'utf8')); } catch (e) { die(`could not read ${process.argv[2]}: ${e.message}`); }
// a word list named and not there would leave every client's name to chance
if (namesFile(config.terms)) try { config.terms = decodeText(readFileSync(config.terms)).text; } catch (e) { die(`could not read the word list ${config.terms}: ${e.message}`); }
if (config.detectors?.length) {
  // models load once, each in its own worker thread, and serve every request
  // ponytail: one worker per model, so requests queue at a busy model; run more replicas behind a load balancer to scale
  const { createPool } = await import('../src/detect/pool.js');
  config.find = (await createPool(config.detectors)).find;
}
const [host, port] = (config.listen ?? '127.0.0.1:8787').split(':');
let gateway;
try { gateway = createGateway(config); } catch (e) { die(e.message); }
gateway.listen(+port, host, () => process.stderr.write(`agent-obf gateway on http://${host}:${port} (policy ${config.policy ?? 'flag'})\n`));
if (config.policy === 'review') {
  if (!config.decisions) process.stderr.write('no "decisions" file in the config: what reviewers decide is forgotten when the gateway stops\n');
  const { createAdmin } = await import('../src/gateway-admin.js');
  const [ah, ap] = (config.admin ?? '127.0.0.1:8788').split(':');
  createAdmin(gateway, config).listen(+ap, ah, () => process.stderr.write(`review page on http://${ah}:${ap}\n`));
}
