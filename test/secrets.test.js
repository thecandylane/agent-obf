// Credentials of many providers are hidden. Every value is generated at random here, so no real-looking secret sits
// in the repository for a scanner to flag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, restore } from '../src/node.js';

const pick = (cs) => (n) => Array.from({ length: n }, () => cs[Math.floor(Math.random() * cs.length)]).join('');
const r = pick('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'), hex = pick('0123456789abcdef');
const b64 = pick('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'), up = pick('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
const D = '$';
const CASES = {
  'github fine-grained': () => `github_pat_${r(22)}_${r(59)}`, 'aws secret': () => `aws_secret_access_key = ${b64(40)}`,
  stripe: () => `whsec_${r(32)}`, sendgrid: () => `SG.${r(22)}.${r(43)}`, slack: () => `https://hooks.slack.com/services/T${up(8)}/B${up(8)}/${r(24)}`,
  shopify: () => `shpat_${hex(32)}`, digitalocean: () => `dop_v1_${hex(64)}`, supabase: () => `sbp_${hex(40)}`, mailgun: () => `key-${hex(32)}`,
  'new relic': () => `NRAK-${up(27)}`, age: () => `AGE-SECRET-KEY-1${pick('QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L')(58)}`,
  openrouter: () => `sk-or-v1-${hex(64)}`, 'azure storage': () => `AccountName=acme;AccountKey=${b64(86)}==`,
  postgres: () => `postgres://app:${r(16)}@db:5432/app`, htpasswd: () => `admin:${D}apr1${D}${r(8)}${D}${r(22)}`, bcrypt: () => `${D}2b${D}12${D}${r(53)}`,
  'curl -u': () => `curl -u admin:${r(14)} https://api.example.io`, 'env lower': () => `db_password=${r(14).toLowerCase()}`,
  'seed phrase': () => 'seed phrase: abandon ability able about above absent absorb abstract absurd abuse access accident',
  ssh: () => `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64(64)}\n-----END OPENSSH PRIVATE KEY-----`,
};

test('credential formats are hidden, and restored exactly', () => {
  for (const [name, make] of Object.entries(CASES)) {
    const v = make();
    // the secret itself: the longest run of token characters in the line
    const core = (v.match(/[A-Za-z0-9+/_$.-]{12,}/g) ?? [v]).sort((a, b) => b.length - a.length)[0]; // the seed phrase: the whole line
    const tail = core.slice(-10);
    const res = scrub(`config: ${v}\n`);
    assert.ok(!res.text.includes(tail), `${name}: ${res.text}`);
    assert.equal(restore(res.text, res.key), `config: ${v}\n`, name);
  }
});

test('a SendGrid key whose halves have no digits', () => {
  const k = `SG.${'PHfJlrWNNZNJxCVJkeabcd'}.${'ZxUPdnZsjeTiLtLqWQxhilrrUKCYZFRbeGOGtKLFNLp'}`;
  assert.doesNotMatch(scrub(`config: ${k}`).text, /ZxUPdn/);
});

test('two secrets that differ only in case stay two secrets', () => {
  const a = `ghp_${r(36)}`, b = a.slice(0, 4) + a.slice(4).toLowerCase();
  const res = scrub(`old ${a} new ${b}`);
  assert.equal(restore(res.text, res.key), `old ${a} new ${b}`);
});

test('internal host names are hidden', () => {
  assert.doesNotMatch(scrub('deploy to jenkins.corp.acme.internal now').text, /jenkins/);
});
