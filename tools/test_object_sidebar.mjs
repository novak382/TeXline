import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix as path } from 'node:path';
import ts from 'typescript';

const read = name => readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8');
function load(source, deps = {}, scope = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const result = {};
  Function('exports', 'require', ...Object.keys(scope), outputText)(result, name => {
    assert.ok(Object.hasOwn(deps, name), 'Unexpected dependency ' + name);
    return deps[name];
  }, ...Object.values(scope));
  return result;
}

const i18n = load(read('ui/i18n'), {
  './locales/zh-CN': load(read('ui/locales/zh-CN')), './locales/en': load(read('ui/locales/en')),
});
const { analyzeArticleStructure: scan } = load(read('features/article/articleManager'), {
  '../paperMap/texScan': load(read('features/paperMap/texScan')),
  '../../bridge/nativeBridge': { bridge: { isNative: false } },
  '../../bridge/platform': { dirnamePath: path.dirname, joinPlatformPath: path.join, normalizePathForCompare: x => x },
  '../../ui/i18n': i18n,
});
const mod = (name, deps) => load(read('features/paperMap/' + name), deps);
const texScan = mod('texScan'), nodeLabel = mod('nodeLabel', { '../../ui/i18n': i18n });
const { buildPaperGraph } = mod('graph', {
  './texScan': texScan, './nodeLabel': nodeLabel, './bibScan': mod('bibScan', { './texScan': texScan }),
});
const sidebar = mod('objectSidebar', { './nodeLabel': nodeLabel, './objectSidebar.css': {} });

const rootPath = '/project/main.tex';
const text = String.raw`\documentclass{book}
\newtheorem{case-study}{Case study}
\begin{document}
\chapter{园林}
\section [Short {]} title] %
  {园林的 \emph{图像}
   与文献\label{sec:history}}
\begin{figure}\caption{平面图}\label{fig:plan}\end{figure}
\import{parts/}{field}
\begin{case-study}[Survey]\label{study:1} Data \end{case-study}
\begin{equation}\label{eq:y} y=x \end{equation}
Source\footnote{档案室} and \cite{sample}
\bibliography{refs}
\end{document}`;
const chapter = String.raw`\subsection*{Observations}
\paragraph{Field work}
\begin{table}\caption{Sites}\label{tab:sites}\end{table}
\begin{algorithm}\caption{Sampling}\end{algorithm}
\begin{Verbatim}
\section{Do not index}
\end{Verbatim}`;
const files = [{ filePath: rootPath, text }, { filePath: '/project/parts/field.tex', text: chapter }];
const paper = await scan(rootPath, text, async p => files.find(f => f.filePath === p)?.text ?? null);
assert.deepEqual(paper.files, files.map(f => f.filePath));
assert.deepEqual(paper.sections.slice(1).map(s => [s.title, s.level, s.line]), [
  ['园林', 1, 4], ['园林的 图像 与文献', 2, 5], ['Observations', 3, 1], ['Field work', 3, 2],
]);
assert.deepEqual(paper.theorems.map(t => t.env), ['case-study']);
const adjacent = await scan(rootPath, String.raw`\begin{constructor}
\section{unfinished
\section{Recovered}
\input next
\subfileinclude{last}`, async p => '\\section{' + path.basename(p) + '}');
assert.equal(adjacent.theorems.length, 0);
assert.deepEqual(adjacent.sections.map(s => s.title), ['Recovered', 'next.tex', 'last.tex']);
const joined = await scan(rootPath, String.raw`\section{A}\input{one}\input{two}
\newcommand{\example}{\input{hidden}}
\verb|\input{hidden}| \lstinline!\input{hidden}! \import{supp}{intro}
\\input{hidden} % \input{hidden}
\iffalse
\section{Hidden}
\input{hidden}
\fi
\end{document}
\input{hidden}`, async p => p.endsWith('/intro.tex') ? '\\subimport{tables}{data}' : '');
assert.deepEqual(joined.files, [rootPath, '/project/one.tex', '/project/two.tex', '/project/supp/intro.tex', '/project/supp/tables/data.tex']);
assert.deepEqual(joined.sections.map(s => s.title), ['A']);
const proof = await scan(rootPath, String.raw`\begin{lemma}\label{l:a}\end{lemma}
\begin{lemma}\label{l:b}\end{lemma}
\begin{proof}[Proof of \autoref{l:a}]\end{proof}
\begin{lemma}\label{l:c}\end{lemma}
\begin{lemma}\label{l:c}\end{lemma}
\begin{proof}[Proof of \ref{l:c}]\end{proof}`);
assert.equal(proof.theorems[0].linkedProofLine, 3);
assert.ok(proof.theorems.slice(1).every(t => !t.linkedProofLine));
const graph = buildPaperGraph({ rootPath, files, lang: 'zh', bibFiles: [
  { filePath: '/project/refs.bib', text: '@misc{sample,title={Site records},author={Example Archive},year={2020}}' },
] });
const rows = sidebar.objectRows(graph, paper, 'zh');
assert.deepEqual(rows.map(r => r.displayKind), ['图', '表', '算法', '代码', 'Case study', '公式', '脚注', '文献']);
const theorem = rows[4], footnote = rows[6];
assert.equal(theorem.pinId, paper.theorems[0].id);
assert.equal(footnote.startColumn, 7);
assert.ok(rows.every(r => !('snippet' in r || 'mathTex' in r || 'images' in r || 'sourceExcerpt' in r)));
console.log('PASS multi-file outline, multilingual headings, object order, theorem isolation and inline positions');

// Run the actual virtualizer and asynchronous map lifecycle against in-memory
// snapshots. A delayed graph must not replace a more recent list or reopen it.
const main = read('main');
const methods = main.slice(main.indexOf('  private syncActiveOutlineRow()'), main.indexOf('  public showToast(')) +
  main.slice(main.indexOf('  private async revealPaperNode('), main.indexOf('  public async captureWorkspaceStateNow('));
const element = () => ({
  dataset: {}, style: {}, children: [], classList: { add() {}, remove() {} }, isConnected: true,
  setAttribute(k,v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
  querySelector() { return this.children.find(n => n['aria-current']) || null; },
  querySelectorAll() { return this.children.flatMap(n => n.dataset.sbIdx != null ? [n] : n.querySelectorAll()); },
  append(...nodes) { this.children.push(...nodes); }, appendChild(n) { this.append(...(n.fragment ? n.children : [n])); },
  replaceChildren(frag) { this.children = frag?.children || []; },
});
const { Harness } = load('export class Harness {' + methods + '}', { './features/paperMap/objectSidebar': sidebar }, {
  document: { createElement: element, createDocumentFragment: () => ({...element(), fragment: true}) },
  IS_IPADOS: false, tr: i18n.tr, mapKey: s => s.toLowerCase(),
});
let version = 0, builds = 0, delayed, pending;
const actions = [];
const app = Object.assign(new Harness(), {
  paperRoot: () => rootPath,
  lang: 'zh', articleStruct: paper, currentFilePath: rootPath, docGeneration: 1,
  sidebarListEl: Object.assign(element(), { clientHeight: 580, scrollTop: 0 }), sidebarSignature: [],
  sidebarFilterInput: { value: '' }, settings: { sidebarTab: 'sections', showOutline: true },
  expandedTheorems: new Set(), sbScrollTop: 0,
  isSidebarEffectivelyVisible() { return this.settings.showOutline; },
  editor: {
    getDocVersion: () => version,
    getCurrentLineCol: () => ({line: 8, col: 0}),
    jumpToLine: (line, pulse, focus) => actions.push([line, pulse, focus]),
    setCursorPosition: (line, col) => actions.push([line, col]),
  },
  openFileByPath: async () => false,
  openPaperMap: (id, level) => actions.push([id, level]),
  triggerForwardSync: opts => actions.push(opts),
  pinTheoremObject: t => actions.push(t.id),
  getPaperGraph(_, signal) {
    builds++;
    if (delayed) return new Promise(resolve => { pending = { signal, resolve }; });
    return graph;
  },
});
app.renderSidebar();
assert.equal(builds, 0);
app.settings.sidebarTab = 'theorems';
app.renderSidebar();
await app.sidebarObjects.ready;
assert.equal(app.getSidebarDomStats().totalItems, rows.length);
assert.equal(app.sidebarListEl.children[0]['aria-current'], 'location');
app.syncSidebarObjectLine(12, 7);
assert.equal(app.sidebarListEl.children[0]['aria-current'], undefined);
assert.equal(app.sidebarListEl.children[6]['aria-current'], 'location');
app.sidebarFilterInput.value = 'archive';
app.renderSidebar();
assert.deepEqual(app.sbVirtual.items.map(r => r.id), [rows.at(-1).id]);
app.sidebarFilterInput.value = '';
app.renderSidebar();
assert.equal(builds, 1);
await app.activateSidebarObject(theorem, 'pin');
await app.activateSidebarObject(rows[0], 'map');
await app.activateSidebarObject(rows[1], 'source'); // unopened child must not jump in root
await app.activateSidebarObject(footnote, 'source');
assert.deepEqual(actions, [theorem.pinId, [rows[0].id, 'relations'], [12, true, true], [12, 6]]);
actions.length = 0;
await app.revealPaperNode(footnote, 'near', rootPath);
await app.revealPaperNode(footnote, 'pdf', rootPath);
assert.deepEqual(actions, [[12, false, false], [12, 6], { line: 12, col: 6, focusPdf: true, source: 'manual', texPath: rootPath }]);

delayed = true;
version++;
app.renderSidebar();
const stale = app.sidebarObjects;
await new Promise(resolve => setImmediate(resolve));
delayed = false;
version++;
app.renderSidebar();
await app.sidebarObjects.ready;
assert.ok(pending.signal.aborted);
pending.resolve({ nodes: [] });
await stale.ready;
assert.equal(app.getSidebarDomStats().totalItems, rows.length);
app.settings.showOutline = false;
app.renderSidebar();
assert.equal(app.sidebarObjects, undefined);
assert.equal(app.sbVirtual, null);
assert.equal(app.sidebarListEl.children.length, 0);
assert.equal(builds, 3);

actions.length = 0;
app.openFileByPath = async path => { app.currentFilePath = path; return true; };
await app.revealPaperNode(rows[1], 'near', rootPath);
assert.deepEqual(actions, [[3, false, false], [rows[1].id, 'source']]);
assert.deepEqual(app.mapParent, { path: rows[1].filePath, root: rootPath });
actions.length = 0;
await app.revealPaperNode(rows[1], 'pdf', rootPath);
assert.equal(app.currentFilePath, rootPath);
assert.equal(actions[0].texPath, rows[1].filePath);
assert.equal(actions[0].line, rows[1].startLine);
assert.equal(actions[0].remembered, true);
await app.revealPaperNode(rows[1], 'near', rootPath);
await app.revealPaperNode(rows[0], 'source', rootPath);
assert.equal(app.mapParent, undefined);
app.currentFilePath = '';
await app.revealPaperNode({ ...footnote, filePath: 'untitled.tex' }, 'source', 'untitled.tex');
assert.equal(app.currentFilePath, '');
app.currentFilePath = rootPath;

const sampleFigure = graph.nodes.find(n => n.kind === 'figure');
graph.nodes = Array.from({ length: 8000 }, (_, i) => ({ ...sampleFigure, id: String(i), title: 'Figure ' + i }));
app.settings.showOutline = true;
const start = performance.now();
for (let i = 0; i < 10; ++i) {
  app.settings.sidebarTab = 'theorems';
  app.renderSidebar();
  await app.sidebarObjects.ready;
  const stats = app.getSidebarDomStats();
  assert.equal(stats.totalItems, 8000);
  assert.ok(stats.virtualized && stats.renderedButtons > 0 && stats.renderedButtons <= 32);
  app.settings.sidebarTab = 'sections';
  app.renderSidebar();
  assert.equal(app.sidebarObjects, undefined);
}
console.log('PASS lazy load, filter reuse, source/map/pin jumps, cancellation, 10 × 8000 rows, ≤32 live buttons, total', (performance.now() - start).toFixed(1), 'ms');

// Optional retention probe: node --expose-gc tools/test_object_sidebar.mjs
// Only measures the JS projection in this harness, not WebView process memory.
if (global.gc) {
  const probes = [];
  app.getPaperGraph = async () => {
    const next = { ...graph, nodes: graph.nodes.map((n, i) => ({ ...n, snippet: 'synthetic source segment'.repeat(12) + i })) };
    probes.push(new WeakRef(next), new WeakRef(next.nodes), new WeakRef(next.nodes[0]));
    return next;
  };
  const measure = async () => {
    for (let i = 0; i < 3; ++i) { await new Promise(resolve => setImmediate(resolve)); global.gc(); }
    return process.memoryUsage().heapUsed;
  };
  const initial = await measure();
  let first, last;
  for (let i = 0; i < 20; ++i) {
    app.settings.sidebarTab = 'theorems';
    app.settings.showOutline = true;
    app.renderSidebar();
    await app.sidebarObjects.ready;
    if (i === 0) first = await measure();
    if (i === 19) last = await measure();
    app.settings.showOutline = false;
    app.renderSidebar();
    if (i % 5 === 4) await measure();
  }
  const final = await measure(), retained = probes.filter(ref => ref.deref()).length;
  assert.equal(retained, 0);
  console.log('PASS JS retention', { cycles: 20, rows: 8000, initial, first, last, final, probes: probes.length, retained });
}
