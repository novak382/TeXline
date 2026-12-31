import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

// Real graph, map controller and editor-side companion. Native messaging,
// timers, DOM rendering and the clipboard stay local to this test.
const calls = [], modules = new Map();
const frames = new Map(), timers = new Map();
let sequence = 0;
const schedule = (queue, fn) => { queue.set(++sequence, fn); return sequence; };
const flush = queue => { const jobs = [...queue.values()]; queue.clear(); return jobs.map(f => f()); };
const element = () => ({
  dataset: {}, children: [], style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
  append(...nodes) { this.children.push(...nodes); },
  replaceChildren(...nodes) { this.children = nodes; },
  get childElementCount() { return this.children.length; },
  get firstChild() { return this.children[0]; },
  setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, hasAttribute() { return false; },
  querySelector() {}, focus() {}, remove() {}, value: '',
});
const fakeWindow = { setTimeout: fn => schedule(timers, fn) };
modules.set('../../bridge/platform', { normalizePathForCompare: s => s.replace(/\\/g, '/').toLowerCase() });
modules.set('../../bridge/nativeBridge', { bridge: { on: () => () => {}, async invoke(method, request) {
  calls.push([method, JSON.parse(request.payload)]);
  return { ok: true };
} } });
for (const id of ['./interactions', './scene', './flight', './controller.css']) modules.set(id, {});
modules.set('../../ui/applePaper', { nativePaper:false });
function load(id) {
  if (id.startsWith('./locales/')) id = '../../ui' + id.slice(1);
  if (modules.has(id)) return modules.get(id);
  assert.match(id, /^(?:\.\/[A-Za-z]+|\.\.\/\.\.\/ui\/(?:i18n|locales\/(?:en|zh-CN)))$/);
  const src = readFileSync(new URL('../src/features/paperMap/' + id + '.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const exports = {};
  Function('exports', 'require', 'document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'clearTimeout',
    js)(exports, load, { createElement: element }, fakeWindow, fn => schedule(frames, fn),
    n => frames.delete(n), n => timers.delete(n));
  modules.set(id, exports);
  return exports;
}
const { buildPaperGraph } = load('./graph');
const { PaperMapController } = load('./controller');
const { Companion } = load('./companion');
const raw = String.raw;
const rootPath = raw`C:\论文\math.tex`, chapter = raw`C:\论文\ch01.tex`;
const graph = (text, rest = []) => buildPaperGraph({
  rootPath, lang: 'zh', files: [{ filePath: rootPath, text }, ...rest],
});
function view(g, cursor, companion = true) {
  const v = Object.create(PaperMapController.prototype);
  Object.assign(v, {
    host: { lang: 'en', companion, cursor: () => ({...cursor}),
      reveal: async (node, mode) => calls.push([mode, node]), measure() {}, dismissPreview() {} },
    graph: g, flight: { cancel() {}, capture() {} }, root: element(), board: element(), editor: element(),
    scale: element(), crumb: element(), shell: element(), panel: element(), results: element(), input: element(),
    pinned: false, frame: 0, level: 'source', closing: false, refreshTimer: 0, lastLine: -1,
    pending: undefined, resizeSelection() {}, draw() {}, dispose() {}, page: 0,
  });
  v.selected = v.atCursor();
  v.follow();
  return v;
}
let passed = 0, failed = 0;
async function check(title, run) {
  try { await run(); console.log('PASS', title); passed++; }
  catch (error) { console.error('FAIL', title, error.message); failed++; }
  frames.clear(); timers.clear(); calls.length = 0;
}
const src = raw`\section{方法}设 $\xi$ 满足 \begin{align}a&=1\label{a}\\[3pt]b&=2\label{b}\end{align} 完毕`;
const g = graph(src);
const cursor = (token, file = rootPath) => ({ file, line: 1, col: src.indexOf(token) });
for (const [token, label] of [['设', '方法'], ['a&', 'a'], ['{a}', 'a'], ['b&', 'b'], ['完毕', '方法']]) {
  await check('same-line ' + token, () => {
    const node = view(g, cursor(token)).selected;
    assert.equal(node.label || node.title, label);
  });
}
await check('endColumn is exclusive, child scope ends before row break', () => {
  const c = cursor('\\\\[3pt]');
  const n = view(g, c).selected;
  assert.equal(n.kind, 'equation'); assert.equal(n.env, 'align'); assert.equal(n.row, undefined);
});
await check('same-line follow back to a', () => {
  const c = cursor('b&'), v = view(g, c);
  c.col = src.indexOf('a&'); v.follow();
  assert.equal(v.selected.label, 'a');
});
await check('same-row zoom must reveal precise a even from b', () => {
  const c = cursor('b&'), v = view(g, c, false);
  v.selected = g.nodes.find(n => n.label === 'a');
  v.level = 'relations'; v.show('source');
  assert.equal(calls[0]?.[1]?.label, 'a');
});
await check('multi-line split and following footnote', () => {
  const doc = raw`\section{S}
\begin{align}
  a&= \begin{aligned}x\\y\end{aligned}\label{multi}\\
  b&= v \label{v}
\end{align} done \footnote{after}`;
  const v = view(graph(doc), { file: rootPath, line: 5, col: 4 });
  assert.equal(v.selected.kind, 'equation'); assert.equal(v.selected.row, undefined);
});
await check('same line number in distinct files', () => {
  const other = raw`\section{B}`;
  const c = {file:rootPath, line:1, col:1};
  const v = view(graph(raw`\section{A}\input{ch01}`, [{ filePath: chapter, text: other }]), c);
  c.file = chapter; v.follow(); assert.equal(v.selected.title, 'B');
});
await check('a figure label can be supplied in a child file spanning two lines', () => {
  const project = graph(raw`\begin{figure}\input{ch01}\end{figure}`, [
    {filePath: chapter, text:'\\label{\n  fig:child} trailing'}
  ]);
  const c = {file: chapter, line:2, col:8};
  const v = view(project,c);
  assert.equal(v.selected.kind, 'figure'); assert.equal(v.selected.label, 'fig:child');
  c.col = 16; v.follow();
  assert.notEqual(v.selected.label, 'fig:child');
});
await check('adjacent subfigure label, prose gap and listing stay distinct', () => {
  const source = raw`\section{S}\includegraphics{m}\captionof{figure}{M}\label{fig:m} gap \lstinputlisting{code.py} after`;
  const c = {file: rootPath, line:1, col:source.indexOf('fig:m')};
  const v = view(graph(source),c);
  assert.equal(v.selected.kind,'figure'); assert.equal(v.selected.label,'fig:m');
  for (const [token, kind] of [['gap','section'],['code.py','code'],['after','section']]) {
    c.col=source.indexOf(token); v.follow(); assert.equal(v.selected.kind,kind);
  }
});
await check('recycled IDs after inserting an earlier section', () => {
  const v = view(g, cursor('b&')); v.selected = g.nodes.find(n => n.label === 'b'); v.pinned = true;
  v.updateGraph(graph(raw`\section{前言}` + '\n' + src));
  assert.equal(v.selected.label, 'b'); assert.ok(v.pinned); assert.equal(v.selected.startLine, 2);
});
await check('deleting a pinned row and keeping its parent', () => {
  const v = view(g, cursor('b&')); v.selected = g.nodes.find(n => n.label === 'b'); v.pinned = true;
  v.updateGraph(graph(src.replace(raw`\label{b}`, '')));
  assert.notEqual(v.selected.label, 'b'); assert.equal(v.pinned, false);
});
await check('duplicate same-key replacement at same coordinate must release pin', () => {
  const v = view(g, cursor('b&')); v.selected = g.nodes.find(n => n.label === 'b'); v.pinned = true;
  v.updateGraph(graph(src + '\n' + raw`\begin{align}c&=3\label{b}\end{align}`));
  assert.equal(v.pinned, false);
});
await check('previously ambiguous survivor is not the deleted original', () => {
  const prev = graph(src + '\n' + raw`\begin{align}c&=3\label{b}\end{align}`);
  const v = view(prev, cursor('b&')); v.selected = prev.nodes.filter(n => n.label === 'b').at(-1); v.pinned = true;
  v.updateGraph(g);
  assert.equal(v.pinned, false);
});
await check('empty parent title cannot re-anchor to another display', () => {
  const v = view(g, cursor('b&')); v.selected = g.nodes.find(n => n.kind === 'equation' && !n.row); v.pinned = true;
  v.updateGraph(graph(raw`\section{附录}\begin{align}x&=0\end{align}`));
  assert.equal(v.pinned, false);
});
await check('bibliography PDF uses first explicit citation column', () => {
  const v = view(g, cursor('b&')); v.graph = { ...g, edges: [
    { kind:'cite', from:'a', to:'bib', filePath:rootPath, line:32, column:95, origin:'explicit' },
  ] };
  const bib = {id:'bib', filePath:'A.bib', startLine:92, startColumn:7};
  v.graph.nodes = [...v.graph.nodes, bib];
  v.activate('pdf', bib);
  assert.equal(calls[0][1].startColumn, 95);
});
await check('companion coalesces 2000 movements, sends final column (same line)', () => {
  let col = 7;
  const c = new Companion({ cursor: () => ({ file: rootPath, line: 1, col }) });
  c.ready = true; c.follow(); flush(frames);
  for (col = 8; col < 2008; col++) c.follow();
  flush(frames); c.follow(); flush(frames);
  assert.deepEqual(calls.map(e => e[1].cursor?.col), [7,2008]);
});
await check('queued companion cursor is canceled by a buffer switch, old edit cannot navigate', async () => {
  const c = new Companion({ cursor: () => cursor('a&'), reveal: async (...args) => calls.push(args), closed() {} });
  c.ready = true; c.locations.set('old',g.nodes[0]);
  c.follow(); c.invalidate(true); flush(frames);
  await c.receive({ type:'source', revision:0, id:'old' });
  assert.deepEqual(calls.map(e => e[1].type), ['dismiss']);
  c.dispose(); assert.equal(frames.size,0); assert.equal(timers.size,0);
});
await check('a delayed state from a dirty snapshot cannot resurrect its pin', async () => {
  const c = new Companion({ closed() {} }); c.ready = true; c.revision = 13;
  c.locations.set('prev', g.nodes[0]); c.invalidate();
  await c.receive({ type:'state', state:{ id:'prev', revision:13, level:'source', pinned:true } });
  assert.equal(c.state, undefined); assert.equal(c.locations.size,0); c.dispose();
});
await check('column changes while publishing a snapshot reach the map', async () => {
  let at = cursor('a&');
  const c = new Companion({ graph: async () => g, cursor: () => ({...at}), lang: () => 'en', build() {}, closed() {} });
  c.send = async data => {
    calls.push(data);
    if (data.type === 'snapshot') { at = cursor('b&'); c.follow(); }
    return true;
  };
  c.ready = true;
  await c.refresh();
  flush(frames);
  assert.deepEqual(calls.map(msg => msg.type), ['snapshot','cursor']);
  assert.deepEqual(calls.at(-1).cursor,at); c.dispose();
});
await check('repeated semantic zoom retains the chosen row', () => {
  const c = cursor('b&'), v = view(g,c,false);
  for (let i=0;i<100;i++) {
    for (const d of [-1,-1,1,1]) { v.step(d); assert.equal(v.selected.label,'b'); }
    assert.equal(v.level,'source');
  }
  assert.equal(calls.length,0);
});
await check('search all labels, including aliases on a single equation', () => {
  const n = { id:'alias', kind:'equation', filePath:rootPath, title:'', label:'Main',
    labels:['Main','Appendix-alias'], startLine:5, endLine:6 };
  const v = view({...g, nodes:[g.nodes[0],n]}, cursor('a&'));
  v.input.value = 'Appendix-alias'; v.matches(); assert.equal(v.results.children.length, 1);
});
await check('search 2021 results in source order without unbounded DOM', () => {
  const packed = graph(Array.from({length:2021}, (_,i) => '\\section{Field '+i+'}').join('\n'));
  const v = view(packed, cursor('a&'));
  const rows = [];
  v.select = n => rows.push(n.title);
  v.input.value = 'Field '; v.matches();
  for (let page=0;page<500;page++) {
    assert.ok(v.results.children.length <= 9);
    for (const b of v.results.children.filter(b => !b.dataset.pmSearchPage)) b.onclick();
    const next = v.results.children.find(b => b.dataset.pmSearchPage === 'next');
    if (!next) break; next.onclick();
  }
  assert.equal(rows.length,2021); assert.equal(new Set(rows).size,2021); assert.equal(rows.at(-1),'Field 2020');
  const c = {line:2000,file:rootPath,col:10}, fast = view(packed,c);
  const t = performance.now();
  for (let i=0;i<20000;i++) { c.col = 4 + (i % 8); fast.follow(); }
  console.log('same-line follow 20k changes, 2021 nodes', (performance.now()-t).toFixed(1), 'ms');
});
await check('abort refresh and release stale media and menu before debounce', async () => {
  const c = cursor('a&'), v = view(g,c,false);
  let media=0, menu=0, complete; const seen=[];
  v.scene = { dispose(){ media++; } };
  v.clearNodeEffects = () => menu++;
  v.host.refresh = signal => new Promise(resolve => { seen.push(signal); complete = resolve; });
  v.invalidate();
  assert.equal(media,1); assert.equal(menu,1);
  v.activate('source'); assert.equal(calls.length,0);
  const old = flush(timers); v.invalidate(); complete(graph(raw`\section{Stale}`));
  await Promise.all(old); assert.ok(seen[0].aborted); assert.notEqual(v.selected.title, 'Stale');
  const fresh = flush(timers); c.col = src.indexOf('b&'); complete(g); await Promise.all(fresh);
  assert.equal(v.selected.label,'b');
});
console.log({ passed,failed });
if (failed) process.exitCode=1;
