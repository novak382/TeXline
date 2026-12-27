import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const src = ts.createSourceFile('pdfViewer.ts', fs.readFileSync('src/pdf/pdfViewer.ts', 'utf8'), ts.ScriptTarget.ES2022, true);
const cls = src.statements.find(s => ts.isClassDeclaration(s) && s.name?.text === 'PdfViewerController');
const methods = cls.members.filter(m => m.name &&
  ['MAX_PAGE_CACHE', 'getCachedPage', 'renderVectorLoupe', 'cancelLoupe'].includes(m.name.getText()));
assert.equal(methods.length, 4);
const code = ts.transpileModule('class PdfViewerController {' + methods.map(m => m.getText()).join('\n') + '}', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const offscreen = [];
let draws = 0, retired = 0, cancelled = 0;
const context = { fillRect() {}, drawImage(off) { assert.equal(off.width, 300); assert.equal(off.height, 200); ++draws; } };
const canvas = () => ({ width: 0, height: 0, clientWidth: 240, clientHeight: 160, getContext: () => context });
const document = { createElement(name) { assert.equal(name, 'canvas'); const el = canvas(); offscreen.push(el); return el; } };
const Viewer = Function('window', 'document', code + '\nreturn PdfViewerController')({ devicePixelRatio: 1.25 }, document);
const viewer = new Viewer(), target = canvas();
const page = () => ({
  getViewport({ scale }) { assert.equal(scale, 3.125); return { scale }; },
  render() { return { promise: Promise.resolve(), cancel() { ++cancelled; } }; },
  cleanup() { ++retired; },
});
const doc = { getPage: async () => page() };
Object.assign(viewer, {
  doc, pageCache: new Map(), loupeReqId: 0,
  getPageMetaAtPoint(x) { return x > 0 ? { pageNum: x, scale: 1, wrap: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } } : null; },
});
const render = x => viewer.renderVectorLoupe(x, 0, target);
let peak = 0;
for (let i = 1; i <= 500; ++i) {
  assert.equal((await render(i)).ok, true);
  peak = Math.max(peak, viewer.pageCache.size);
}
console.log({ pages: 500, peak, cap: Viewer.MAX_PAGE_CACHE, retired, offscreenAllocated: offscreen.filter(el => el.width || el.height).length });
assert.ok(peak <= Viewer.MAX_PAGE_CACHE, 'Vector loupe bypassed the PDF page cache budget');
assert.equal(retired, 500 - Viewer.MAX_PAGE_CACHE);
assert.equal(draws, 500);
assert.ok(offscreen.every(el => !el.width && !el.height));
let deliver;
doc.getPage = () => new Promise(resolve => { deliver = resolve; });
const stale = render(503);
viewer.cancelLoupe();
deliver(page());
assert.equal((await stale).ok, false);
assert.equal(viewer.pageCache.has(503), false);
assert.equal(draws, 500);
const replaced = render(504);
viewer.doc = { getPage: async () => page() };
deliver(page());
assert.equal((await replaced).ok, false);
assert.equal(viewer.pageCache.has(504), false);
assert.equal(draws, 500);
const wait = page();
let finish;
wait.render = () => ({ promise: new Promise(resolve => { finish = resolve; }), cancel() { ++cancelled; } });
viewer.pageCache.clear();
viewer.pageCache.set(12, wait);
const pending = render(12);
await Promise.resolve();
assert.equal((await render(13)).ok, true);
assert.equal(cancelled, 1);
finish();
assert.equal((await pending).ok, false);
assert.equal(draws, 501);
const broken = page();
broken.render = () => { throw Error('malformed page'); };
viewer.pageCache.set(14, broken);
assert.equal((await render(14)).ok, false);
assert.equal((await render(0)).ok, false);
assert.equal(draws, 501);
assert.ok(offscreen.every(el => !el.width && !el.height));
assert.equal(viewer.loupeTask, null);
assert.equal(target.width, 300);
assert.equal(target.height, 200);
console.log('PASS 500 pages, stale retrieval, document replacement, cancelled render, failed render and canvas release');
