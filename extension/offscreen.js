// Chrome's offscreen page: the model needs a document (a service worker cannot load WebAssembly modules this way).
// It answers only the background, only to find values; the text it is given never leaves this page.
import { find } from './detector.js';

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target !== 'offscreen' || sender.id !== chrome.runtime.id || sender.url?.startsWith('http')) return;
  find(msg.text).then((found) => reply({ found }), (e) => reply({ error: e.message }));
  return true;
});
