// A stand-in for office.js, for the task-pane test only: one document, paragraphs, annotations and getFileAsync.
window.__doc = { paragraphs: ['To: Dr. Maria Thibodeaux, CFO, Egret Energy Partners LLC', 'Maria, wire the retainer to acct 4471920385.'], annotations: [], created: null };
const sync = async () => {};
window.Office = {
  onReady: (f) => setTimeout(f, 0),
  context: {
    requirements: { isSetSupported: () => true },
    document: { getFileAsync: (type, opts, cb) => cb({ status: 'succeeded', value: { sliceCount: 1, getSliceAsync: (i, c) => c({ status: 'succeeded', value: { data: [...window.__docx] } }), closeAsync: () => {} } }) },
  },
  FileType: { Compressed: 'compressed' }, AsyncResultStatus: { Succeeded: 'succeeded' },
};
let nextId = 1;
const para = (text) => ({ text, getAnnotations: () => ({ load() {}, items: window.__doc.annotations.filter((a) => a.text === text).map((a) => ({ id: a.id, delete: () => { a.deleted = true; } })) }),
  insertAnnotations: ({ critiques }) => { const ids = critiques.map((c) => { const id = `a${nextId++}`; window.__doc.annotations.push({ id, text, ...c }); return id; }); return { value: ids }; } });
window.Word = {
  run: async (f) => f({ sync, document: { body: { load() {}, get text() { return window.__doc.paragraphs.join('\r'); }, paragraphs: { load() {}, get items() { return window.__doc.paragraphs.map(para); } } }, onAnnotationHovered: { add() {} } },
    application: { createDocument: (b64) => ({ open: () => { window.__doc.created = b64; } }) } }),
};
