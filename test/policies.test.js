// Terms and privacy policies in the extension: which links count, which clauses are found, and what counts as a change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLAUSES, policyLinks, flagsIn, readsLikePolicy, noted, isDue, capped, fingerprint } from '../extension/policies.js';
import { background } from './fake-browser.js';

const url = 'https://shop.example/';
test('links to a policy, and not to an article about one', () => {
  const yes = [['Terms of Service', 'x'], ['Privacy', 'x'], ['Cookie settings', 'x'], ['T&Cs', 'x'], ['User Agreement', 'x'], ['Read more', 'legal/terms-of-use'], ['', 'privacy_policy.html'], ['Datenschutz', 'en/privacy']];
  const no = [['How privacy laws changed in twenty states this year', 'news/how-privacy-laws-changed-in-twenty-states-this-year'], ['Pricing', 'pricing'], ['Determined', 'determined'], ['Legally Blonde', 'films/legally-blonde']];
  for (const [text, path] of yes) assert.equal(policyLinks([{ text, url: url + path }]).length, 1, `${text} ${path}`);
  for (const [text, path] of no) assert.equal(policyLinks([{ text, url: url + path }]).length, 0, `${text} ${path}`);
  assert.deepEqual(policyLinks([{ text: 'Terms', url: `${url}t#a` }, { text: 'Terms', url: `${url}t#b` }, { text: 'Terms', url: 'mailto:terms@shop.example' }, { text: 'Terms', url: 'javascript:terms()' }]), [{ url: `${url}t`, title: 'Terms' }]);
});

const HIT = {
  arbitration: ['Any dispute shall be resolved by binding arbitration.', 'All claims will be finally settled under the rules of arbitration.'],
  'class-action': ['You waive any right to join a class action.', 'You may bring claims only in your individual capacity and not as a plaintiff or class member.'],
  'sells-data': ['We may sell your personal information to third parties.'],
  'ad-sharing': ['We share identifiers with our advertising partners.'],
  tracking: ['We and our partners use cookies for targeted advertising.', 'We use pixels and similar tracking technologies.'],
  biometrics: ['We may collect biometric identifiers such as a faceprint.'],
  location: ['The app collects your precise location.', 'We use geolocation to show nearby stores.'],
  'keeps-data': ['We retain your personal data for as long as necessary for our business.', 'We may store your messages indefinitely.'],
  'ai-training': ['We use your content to train our models.', 'Your messages help us improve our machine learning systems.'],
  'content-licence': ['You grant us a worldwide, perpetual, irrevocable licence to use your content.'],
  'auto-renewal': ['Your subscription will automatically renew each month.', 'The plan auto-renews.'],
  'no-refunds': ['All fees are non-refundable.', 'We do not offer refunds.'],
  changes: ['We may modify these terms at any time.', 'We can update the price without notice.'],
  closing: ['We may terminate your account at any time for any reason.', 'We may suspend access without notice.'],
  liability: ['Our total liability shall not exceed one hundred dollars.'],
};
const MISS = ['We do not sell your personal information.', 'We never share your email with advertisers.', "We don't use your content to train AI models.", 'Your plan does not automatically renew.',
  'We will not change these terms without notice to you by email.', 'The train leaves at nine.', 'We do not collect biometric data.', 'We never collect your precise location.', 'We do not use targeted advertising.', 'We keep your order for 30 days.', 'Our location is Opelousas.', 'Refunds are paid within 30 days.', 'A court in Louisiana decides any dispute.'];
test('each clause is found in plain examples, and its denial is not', () => {
  assert.deepEqual(Object.keys(HIT).sort(), CLAUSES.map((c) => c.id).sort());
  for (const [id, list] of Object.entries(HIT)) for (const t of list) assert.ok(flagsIn(`Hello there. ${t} More text.`).some((f) => f.id === id && f.snippet.length <= 422), `${id}: ${t}`);
  for (const t of MISS) assert.deepEqual(flagsIn(t).map((f) => f.id), [], t);
});
test('the clause search stays linear on a long, hostile text', () => {
  const t0 = performance.now();
  for (const w of ['waive ', 'share ', 'licence ', 'liability ', 'perpetual ', 'may not terminate ', 'never auto-renew ', 'a']) flagsIn(w.repeat(400_000 / w.length));
  assert.ok(performance.now() - t0 < 4000, `${performance.now() - t0} ms`);
});

test('new, changed and unreadable policies', () => {
  const at = 1e12, base = { url: `${url}t`, site: 'shop.example', title: 'Terms', how: 'fetch' };
  const flags = (...ids) => ids.map((id) => ({ id, snippet: id }));
  const first = noted(null, { ...base, hash: 'a', flags: flags('changes'), at });
  assert.deepEqual([first.unseen, first.changedAt, first.fresh], [true, undefined, []]);
  const seen = { ...first, unseen: false };
  assert.equal(noted(seen, { ...base, hash: 'a', flags: flags('changes'), at: at + 1 }).unseen, false);
  const changed = noted(seen, { ...base, hash: 'b', flags: flags('changes', 'arbitration'), at: at + 2 });
  assert.deepEqual([changed.unseen, changed.changedAt, changed.fresh], [true, at + 2, ['arbitration']]);
  // changed twice before anyone looked: what the first change brought is still marked
  assert.deepEqual(noted(changed, { ...base, hash: 'c', flags: flags('changes', 'arbitration', 'no-refunds'), at: at + 3 }).fresh, ['arbitration', 'no-refunds']);
  // read another way (the page as shown): no change; and one that can't be fetched today keeps what is known
  assert.equal(noted(seen, { ...base, how: 'page', hash: 'z', flags: [], at: at + 4 }), seen);
  assert.deepEqual([noted(seen, { ...base, hash: null, flags: [], at: at + 5 })].map((e) => [e.hash, e.unseen, e.checkedAt]), [['a', false, at + 5]]);
  const unread = noted(null, { ...base, hash: null, flags: [], at });
  assert.deepEqual([unread.hash, unread.unseen], [undefined, false]);
  assert.deepEqual([noted(unread, { ...base, how: 'page', hash: 'p', flags: [], at }).unseen, isDue(undefined, at), isDue(first, at + 1000), isDue(first, at + 864e5)], [true, true, false, true]);
  const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`u${i}`, { url: `u${i}`, checkedAt: i, unseen: i === 0 }]));
  assert.deepEqual(Object.keys(capped(many, 3)), ['u0', 'u8', 'u7']);
  // one site with many addresses cannot push the others out
  const flood = Object.fromEntries([...Array.from({ length: 40 }, (_, i) => ['f' + i, 'flood.example', 100 + i]), ['mine', 'bank.example', 1]].map(([u, site, checkedAt]) => [u, { url: u, site, checkedAt, unseen: u !== 'mine' }]));
  assert.ok('mine' in capped(flood, 20)); assert.equal(Object.keys(capped(flood, 20)).length, 20);
});

const TERMS = `Terms of Service. By using the shop you agree to these terms. ${'We care about privacy and handle personal information with consent. Third-party services may apply. '.repeat(20)} All fees are non-refundable.`;
test('in the extension: off until turned on, own site only, counted on the button', async () => {
  let granted = false;
  const b = await background({ granted: () => granted });
  const site = b.from({ url: 'https://shop.example/cart', tab: { id: 9 }, frameId: 0 });
  const policy = { type: 'policy', url: 'https://shop.example/terms', title: 'Terms', how: 'fetch', text: TERMS };
  assert.equal((await site(policy)).error, 'refused', 'it reads before it is turned on');
  granted = true;
  assert.equal((await b.panel({ type: 'policies-on', on: true })).on, true);
  assert.deepEqual(b.scripts.map((s) => s.js), [['agree.js']]);

  const links = [{ title: 'Terms', url: 'https://shop.example/terms' }, { title: 'Privacy', url: 'https://legal.parent.example/privacy' }];
  assert.deepEqual((await site({ type: 'policy-links', links })).due.map((l) => l.url), ['https://shop.example/terms']);
  await site(policy);
  assert.equal(b.badge.text, '1');
  assert.deepEqual((await site({ type: 'policy-links', links })).due, [], 'read twice in a day');
  const { list } = await b.panel({ type: 'policies' });
  assert.deepEqual(list.map((e) => [e.url, e.site, !!e.hash, e.flags.map((f) => f.id)]), [
    ['https://legal.parent.example/privacy', 'shop.example', false, []], ['https://shop.example/terms', 'shop.example', true, ['no-refunds']]]);
  assert.ok(!JSON.stringify([...b.local]).includes('handle personal information'), 'the text itself is stored');

  // a link seen on another site doesn't count as read: its own site asks for it, and doesn't learn that it was seen
  const parent = b.from({ url: 'https://legal.parent.example/', tab: { id: 7 }, frameId: 0 });
  assert.equal((await parent({ type: 'policy-links', links: ['privacy', 'terms'].map((n) => ({ title: n, url: `https://legal.parent.example/${n}` })) })).due.length, 2);

  assert.equal((await site({ ...policy, url: 'https://bank.example/terms' })).error, 'refused', 'a page speaks for another site');
  for (const s of [{ tab: { id: 9, incognito: true }, frameId: 0 }, { tab: { id: 9 }, frameId: 3 }]) assert.equal((await b.from({ url: 'https://shop.example/', ...s })(policy)).error, 'refused');
  await b.panel({ type: 'policies-seen' });
  assert.equal(b.badge.text, '');
  await site({ ...policy, text: `${TERMS} Your plan will automatically renew.` });
  assert.equal(b.badge.text, '1');
  assert.deepEqual((await b.panel({ type: 'policies' })).list.find((e) => e.hash).fresh, ['auto-renewal']);
  await b.panel({ type: 'policies-on', on: false });
  assert.deepEqual([b.scripts.length, b.badge.text], [0, '']);
  await b.panel({ type: 'policies-forget' });
  assert.deepEqual((await b.panel({ type: 'policies' })).list, []);
});

test('a policy is told from a page that needs JavaScript, and a fingerprint ignores spacing', async () => {
  assert.equal(readsLikePolicy(TERMS), true);
  assert.equal(readsLikePolicy('Please enable JavaScript to read our terms, privacy policy and cookies.'), false);
  assert.equal(readsLikePolicy('Best boats of the year. '.repeat(100)), false);
  assert.equal(await fingerprint('We  AGREE\n'), await fingerprint('we agree'));
});
