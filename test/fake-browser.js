// extension/background.js as it ships (bundled with its modules), run in Node with a stand-in for the browser.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const event = (list = []) => ({ addListener: (f) => list.push(f) });

/**
 * `managed`: what the firm's policy storage answers. `page(msg)`: what the tab's content script answers. `granted`:
 * whether the browser gave access to every site. Returns { ask, panel, local, session, badge, scripts, rejected }:
 * ask() speaks as the content script of tab 7, panel() as the extension's own page about tab 7.
 */
export async function background({ managed = async () => ({}), firefox = false, page = () => null, granted = () => false, permissions = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-obf-bg-')), file = join(dir, 'background.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('../extension/background.js', import.meta.url))], outfile: file, bundle: true, format: 'esm', platform: 'browser', loader: { '.json': 'json' },
    define: { FIREFOX: String(firefox), AGREE_SITES: '["https://*/*"]' }, external: ['onnxruntime-node'], logLevel: 'error' });
  const local = new Map(), session = new Map(), rejected = [], listeners = [], scripts = [], badge = { text: '' };
  const store = (m) => ({
    get: async (k) => structuredClone(k == null ? Object.fromEntries(m) : Object.fromEntries([].concat(k).filter((x) => m.has(x)).map((x) => [x, m.get(x)]))),
    set: async (o) => { for (const [k, v] of Object.entries(o)) m.set(k, JSON.parse(JSON.stringify(v))); },
    remove: async (k) => { for (const x of [].concat(k)) m.delete(x); },
  });
  const onRejection = (e) => rejected.push(String(e));
  process.on('unhandledRejection', onRejection);
  const scheme = firefox ? 'moz-extension' : 'chrome-extension';
  globalThis.chrome = {
    runtime: { id: 'ext', getURL: (p) => `${scheme}://ext/${p}`, getManifest: () => ({ version: '0' }), onMessage: event(listeners) },
    storage: { session: store(session), local: store(local), managed: { get: managed }, onChanged: event() },
    tabs: { onRemoved: event(), sendMessage: async (tabId, msg) => page(msg) },
    permissions: { contains: async () => granted(), onAdded: event(), onRemoved: event(), ...permissions },
    scripting: { getRegisteredContentScripts: async () => [...scripts], registerContentScripts: async (l) => { scripts.push(...l); }, unregisterContentScripts: async () => { scripts.length = 0; } },
    action: { setBadgeText: async ({ text }) => { badge.text = text; } },
  };
  await import(pathToFileURL(file));
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', onRejection);
  rmSync(dir, { recursive: true, force: true });
  const from = (sender) => (msg) => new Promise((res) => listeners[0](msg, { id: 'ext', ...sender }, res));
  return { local, session, badge, scripts, rejected, from,
    ask: from({ url: 'https://chatgpt.com/c/1', tab: { id: 7 }, frameId: 0 }),
    panel: (msg) => from({ url: `${scheme}://ext/panel.html` })({ tabId: 7, ...msg }) };
}
