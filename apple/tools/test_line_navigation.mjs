import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const modules = new Map();
function load(name, base = new URL('../../src/', import.meta.url)) {
  const file = new URL(name + '.ts', base);
  if (!modules.has(file.href)) {
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    modules.set(file.href, exports);
    Function('exports', 'require', code)(exports, path => load(path, file));
  }
  return modules.get(file.href);
}

const { buildPaperGraph } = load('features/paperMap/graph');
const { peekLinks } = load('features/paperMap/contextLinks');
const rootPath = '/project/main.tex', chapter = '/project/实验.tex';
const refs = '见 \\eqref{eq:pass} 和 \\eqref{eq:pass}';
const app = 'Appendix \\eqref{eq:pass}';
const files = [
  { filePath: rootPath, text: [
    '\\documentclass{article}', '\\begin{document}', '\\section{Methods}',
    '   \\begin{equation} x=1\\label{eq:pass}\\end{equation}',
    '\\input{实验}', '\\section{Appendix}', app, '\\end{document}',
  ].join('\n') },
  { filePath: chapter, text: '\\section{比较}\n' + refs },
];
const graph = buildPaperGraph({ rootPath, files, lang: 'zh' });
const eq = graph.nodes.find(n => n.label === 'eq:pass');
const section = graph.nodes.find(n => n.title === '比较');
assert.ok(eq && section);
graph.edges.unshift(
  { origin: 'inferred', kind: 'related', from: section.id, to: eq.id, filePath: chapter, line: 1 },
  { origin: 'explicit', kind: 'ref', from: section.id, to: eq.id, filePath: chapter, line: 2, column: refs.indexOf('\\') + 1 },
);
const links = (id) => peekLinks(graph, id, 'zh', true);
const sites = links(eq.id);
assert.deepEqual(sites.map(s => [s.filePath, s.line, s.column]).sort(), [
  [chapter, 2, refs.indexOf('\\') + 1], [chapter, 2, refs.lastIndexOf('\\') + 1],
  [rootPath, 7, app.indexOf('\\') + 1],
].sort());
assert.equal(sites.filter(s => s.nodeId === section.id).length, 2);
assert.deepEqual(links(section.id).map(s => [s.nodeId, s.filePath, s.line, s.column]), [[eq.id, rootPath, 4, 4]]);
for (let line = 3; line < 2500; ++line) {
  graph.edges.push({ origin: 'explicit', kind: 'ref', from: section.id, to: eq.id, filePath: chapter, line, column: 2 });
}
assert.deepEqual(links(eq.id), sites);
const ambiguous = buildPaperGraph({ rootPath, files: [files[0], { ...files[1], text: files[1].text +
  '\n\\begin{equation} x=2\\label{eq:pass}\\end{equation}' }], lang: 'zh' });
assert.equal(peekLinks(ambiguous, section.id, 'zh', true).length, 0);
assert.equal(ambiguous.unresolved.filter(s => s.reason === 'ambiguous').length, 3);
console.log('PASS two references on one line, Chinese subfile, cross-file definition, ambiguity and branch budget');

const { syncPath, pdfSyncBeam, sourceSyncBeam } = load('ui/syncOptics');
const numbers = path => path.match(/-?[\d.]+/g).map(Number);
for (const [x, y, seam, tx, ty] of [
  [12.5, 12.75, 300, 624.5, 610], [15, 691, 76, 92, 34], [0, 1, 8, 12, 1],
]) {
  const path = syncPath(x, y, seam, tx, ty, 'forward');
  assert.equal(path.replace(/[^A-Z]/g, ''), 'MHCH');
  const [sx, sy, a, c1, cy1, c2, cy2, b, by, end] = numbers(path);
  assert.deepEqual([sx, sy, cy1, cy2, by, end], [x, y, y, ty, ty, tx]);
  assert.ok(sx < a && a <= c1 && c1 <= c2 && c2 <= b && b < tx);
  assert.deepEqual(numbers(syncPath(x, y, seam, tx, ty, 'inverse')),
    [tx, ty, b, c2, ty, c1, y, a, y, x]);
}
for (const seam of [-1, NaN, 201]) assert.equal(syncPath(10, 2, seam, 200, 23, 'forward'), '');

// Exercise the production mount / disposal path with deterministic layout
// and a controllable render queue. No timeouts or real manuscript needed.
class Element extends EventTarget {
  constructor(rect = {}) {
    super();
    this.rect = rect;
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.attrs = {};
    this.classList = { contains: name => name === this.className, add: name => { this.className += ' ' + name; }, toggle() {} };
    this.scrollTop = this.scrollLeft = 0;
    this.isConnected = true;
  }
  closest() { return null; }
  getBoundingClientRect() { return this.rect; }
  setAttribute(k, v) { this.attrs[k] = v; }
  querySelector(s) { return this.children.find(n => s.split(', ').some(c => n.className.includes(c.slice(1)))); }
  append(...nodes) {
    for (const n of nodes) {
      if (typeof n !== 'string') n.parentElement = this;
      this.children.push(n);
    }
  }
  replaceChildren() { this.children = []; }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  remove() {
    this.isConnected = false;
    this.parentElement.children = this.parentElement.children.filter(n => n !== this);
  }
  animate() { return this.animation = Object.assign(new EventTarget(), { cancel() {} }); }
}
let pending;
globalThis.window = Object.assign(new EventTarget(), { __TEXLINE_PAPER__: true, matchMedia: () => ({ matches: false }) });
globalThis.document = { createElementNS: () => new Element(), createElement: () => new Element() };
globalThis.getComputedStyle = () => ({ lineHeight: '21px' });
globalThis.requestAnimationFrame = fn => { pending = fn; return 1; };
globalThis.cancelAnimationFrame = () => { pending = undefined; };
const shell = new Element({ left: 10, top: 8 });
const pane = new Element({ left: 50, top: 40, width: 450, bottom: 700 });
const stage = new Element(), scroll = new Element({ left: 512, top: 40, height: 660, width: 400, right: 912, bottom: 700 });
scroll.parentElement = stage;
const anchor = new Element({ right: 650, top: 471, height: 2 });
anchor.className = 'pdf-synctex-highlight';
const rail = new Element({ left: 500, width: 12, top: 40, bottom: 700 });
const marker = new Element({ right: 98, top: 100 });
const doc = { lines: 150, line: () => ({ from: 40 }) };
const view = { state: { doc }, dom: { closest: () => pane, querySelector: () => marker },
  scrollDOM: pane, coordsAtPos: () => ({ left: 106, top: 100, bottom: 121 }) };
pane.closest = s => s.includes('single-window') ? shell : null;
shell.querySelector = s => s === '#split-resizer' ? rail : anchor;
for (const dir of ['forward', 'inverse']) for (const reason of ['scroll', 'resize', 'beforeinput', 'finish', 'pdf', 'source']) {
  anchor.dataset.syncDir = dir;
  const stopPdf = pdfSyncBeam(scroll, anchor, 38, dir);
  const stopSource = sourceSyncBeam(view, 137, dir);
  pending?.();
  assert.equal(shell.children.length, 1);
  assert.equal(pane.children.length, 0);
  assert.equal(stage.children[0].children.length, Number(dir === 'forward'));
  const joined = shell.children[0];
  assert.equal(joined.style.left, '83px');
  const path = joined.children[0].children[0];
  assert.equal(path.attrs.d, syncPath(2, 2, 413, 555, 358.5, dir));
  scroll.dispatchEvent(new Event('scroll'));
  assert.equal(shell.children.length, 1, 'ignore an already measured scroll');
  if (reason === 'scroll') { scroll.scrollTop++; scroll.dispatchEvent(new Event(reason)); }
  if (reason === 'resize') window.dispatchEvent(new Event(reason));
  if (reason === 'beforeinput') pane.dispatchEvent(new Event(reason));
  if (reason === 'finish') path.animation.dispatchEvent(new Event(reason));
  if (reason === 'pdf') stopPdf();
  if (reason === 'source') stopSource();
  assert.equal(shell.children.length + stage.children.length + pane.children.length, 0, dir + ' ' + reason);
  stopSource(); stopPdf();
}
const stop = sourceSyncBeam(view, 137, 'inverse');
view.state.doc = { lines: 1, line: () => assert.fail('measured obsolete document') };
pending();
stop();
assert.equal(shell.children.length + stage.children.length + pane.children.length, 0);
console.log('PASS reversible single-path SyncTeX, measured endpoints, stale inverse and both-pane teardown');

modules.set(new URL('../../src/ui/i18n.ts', import.meta.url).href, { tr: (_, id) => id });
const { ReviewMicroBar } = load('editor/reviewMicroBar');
Object.assign(document, { getElementById: () => null, addEventListener: () => {} });
const paper = new Element({ left: 20, top: 50, right: 950, bottom: 780, width: 930, height: 730 });
const draft = '报告 3.42 mm';
const range = { from: 3, to: 7, anchored: true, item: { oldText: '3.42', replacement: '3.52' } };
const model = {
  state: { doc: { lineAt: () => ({ to: draft.length }), length: draft.length, sliceString: (a,b) => draft.slice(a,b) } },
  coordsAtPos: index => ({ left: 40 + index*8, right: 40 + index*8, top: 100, bottom: 119 }),
  scrollDOM: paper,
};
const bar = new ReviewMicroBar(paper, model);
Object.assign(paper.firstElementChild, { offsetHeight: 90, offsetWidth: 314 });
bar.show('zh', { ...range, item: { ...range.item, oldText: '4.02' } }, 1, 1, {});
assert.equal(pending, undefined, 'do not attach to a stale review');
bar.show('zh', range, 1, 1, {});
pending();
assert.equal(paper.children.length, 2);
const leader = paper.lastElementChild;
assert.equal(leader.lastElementChild.attrs.d, 'M0 0 H32', 'underline the value, excluding unit');
assert.match(leader.firstElementChild.attrs.d, /^M32 0 H56 C/);
paper.dispatchEvent(new Event('scroll'));
pending();
assert.equal(paper.lastElementChild, leader, 'reuse the same SVG across scroll');
model.state.doc = {};
paper.dispatchEvent(new Event('scroll'));
pending();
assert.equal(paper.children.length, 1);
assert.equal(paper.firstElementChild.hidden, true);
console.log('PASS current review range, exact underline, no stale leader or duplicate SVG');
