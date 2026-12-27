import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';

function load(file, imports = {}) {
  const text = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const mod = {};
  Function('exports', 'require', compiled.outputText)(mod, name => {
    assert.ok(Object.hasOwn(imports, name), 'unexpected import ' + name);
    return imports[name];
  });
  return mod;
}

const scan = load('features/paperMap/texScan');
const hitModule = load('features/paperMap/contextHit', { './texScan': scan });
const { objectHit, resolveObjectHit } = hitModule;
const filePath = 'C:/draft/chapter.tex';
const tex = String.raw;
function hit(text, target) {
  assert.ok(text.includes(target));
  return objectHit(text, text.indexOf(target) + 1);
}

const multi = tex`See \parencite*[cf. {a] b}][pp. 3, 4]{first, second,third}.`;
for (const key of ['first', 'second', 'third']) {
  const found = hit(multi, key);
  assert.equal(found.type, 'citation');
  assert.equal(found.key, key);
  assert.equal(multi.slice(found.from, found.to).includes(key), true);
}
assert.ok(hit(multi, 'first').to < hit(multi, 'second').from);
assert.equal(hit(multi, 'parencite').key, 'first');
assert.equal(hit(tex`\textcites{a}[p.2]{beta}`, 'beta').key, 'beta');
assert.equal(hit(tex`\citep[fig. 3]{李2026}`, '李').key, '李2026');
assert.equal(hit(tex`\Cref*{alg:1, tab:2}`, 'tab:2').key, 'tab:2');
assert.equal(hit(tex`\hyperref[fig:label]{Figure}`, 'fig:label').key, 'fig:label');
assert.equal(hit(tex`\autocites[pp. 4-6]{one}[p. 3]{two}`, 'two').key, 'two');
assert.equal(hit(tex`\volcite{3}{book}`, 'book').key, 'book');
assert.equal(hit(tex`\crefrange{a}{bb}`, 'bb').key, 'bb');
assert.equal(hit(tex`\footnote{See \cite{book}.}`, 'book').key, 'book');
assert.equal(hit(tex`\footnote{Words only}`, 'Words'), undefined);
assert.equal(hit(tex`\footnote[7]{Words only}`, 'foot').kind, 'footnote');
assert.equal(hit(tex`\begin{figure*}`, 'figure').kind, 'figure');
assert.equal(hit(tex`\begin{algorithmic}`, 'algorithm').kind, 'algorithm');
assert.equal(hit(tex`\includegraphics[width=.9\linewidth]{图表/a.png}`, 'a.png').kind, 'figure');
assert.equal(hit(tex`\end{longtable}`, 'long').kind, 'table');
assert.equal(hit(tex`\begin{lstlisting}`, 'lst').kind, 'code');
assert.equal(hit(tex`\begin{quotation}`, 'quot').kind, 'quote');
assert.equal(hit(tex`\enquote{Words}`, 'enquote').kind, 'quote');
assert.equal(hit(tex`\endnote{Words}`, 'endnote').kind, 'footnote');
for (const text of [tex`\begin{align}`, tex`\captioning{foo}`, tex`\begin{document}`, tex`\cite{`,
  tex`\cite{}`, tex`\cite[broken{a}`, tex`\\ref{x}`, tex`\newcommand{\foo}`,
  tex`\href{https://example.org}{a}`, tex`\ref{` + 'x'.repeat(20000) + '}']) {
  assert.equal(objectHit(text, 3), undefined, text.slice(0, 50));
}

const base = { filePath, startLine: 10, endLine: 16 };
const fig = { ...base, id: 'fig', kind: 'figure', label: 'fig:test', labels: ['fig:test', 'alias'] };
const math = { ...base, id: 'eq', kind: 'equation', label: 'eq:test' };
const ref = { ...base, id: 'bib', kind: 'reference', filePath: 'refs.bib', key: 'second' };
const notes = [1, 13].map(startColumn => ({ ...base, startColumn, endLine: 10, kind: 'footnote' }));
const path = tex`c:\draft\chapter.tex`;
const graph = { rootPath: 'C:/draft/main.tex', nodes: [fig, math, ref, ...notes] };
const resolve = (text, token, project = graph) => resolveObjectHit(project, path, 10, hit(text, token));
assert.equal(resolve(tex`\begin{figure}`, 'fig'), fig);
assert.equal(resolve(tex`\ref{fig:test}`, 'fig'), fig);
assert.equal(resolve(tex`\label{alias}`, 'alias'), fig);
assert.equal(resolve(tex`\eqref{eq:test}`, 'eq'), undefined);
assert.equal(resolve(tex`\cite{SECOND}`, 'SECOND'), undefined);
assert.equal(resolve(multi, 'second'), ref);
assert.equal(resolve(multi, 'second', {nodes:[ref, { ...base, kind: 'code', startLine: 6, env: 'minted' }]}), null);
assert.equal(resolve(multi, 'second', {nodes:[ref, { ...ref }]}), null);
assert.equal(resolve(multi, 'second', {nodes:[], unresolved:[{ reason: 'ambiguous', key: 'second', kind: 'cite' }]}), null);
assert.equal(resolve(tex`\ref{alias}`, 'alias', {nodes:[fig, { ...math, label:'alias' }]}), null);
const noteText = tex`\footnote{a}\footnote{b}`;
assert.equal(resolveObjectHit(graph, path, 10, objectHit(noteText, 4)), notes[0]);
assert.equal(resolveObjectHit(graph, path, 10, objectHit(noteText, 16)), notes[1]);
assert.equal(resolveObjectHit(graph, 'other.tex', 10, objectHit(noteText, 4)), undefined);

const i18n = load('ui/i18n', {
  './locales/zh-CN': load('ui/locales/zh-CN'), './locales/en': load('ui/locales/en'),
});
const { buildPaperGraph } = load('features/paperMap/graph', {
  './texScan': scan, './nodeLabel': load('features/paperMap/nodeLabel', { '../../ui/i18n': i18n }),
  './bibScan': load('features/paperMap/bibScan', { './texScan': scan }),
});
const sourceLines = [
  tex`\begin{document}`, tex`\section{样地}`,
  tex`A\footnote{one} B\footnote{two}`, tex`\includegraphics{stand}`,
  tex`\begin{table}`, tex`\caption{Trees}\label{stand}`, tex`\end{table}`,
  tex`See \ref{stand} and \cite{one,two}.`, tex`\bibliography{refs}`, tex`\end{document}`,
];
const indexed = buildPaperGraph({
  files: [{ filePath, text: sourceLines.join('\n') }], lang: 'zh', rootPath: filePath,
  bibFiles: [{ filePath: 'C:/draft/refs.bib', text: '@book{one,title={A}}\n@book{two,title={B}}' }],
});
function indexedAt(line, word) {
  const source = sourceLines[line - 1];
  return resolveObjectHit(indexed, path, line, objectHit(source, source.lastIndexOf(word) + 1));
}
assert.equal(indexedAt(3, 'footnote').snippet, tex`\footnote{two}`);
assert.equal(indexedAt(4, 'stand').images[0], 'stand');
assert.equal(indexedAt(6, 'caption').kind, 'table');
assert.equal(indexedAt(8, 'stand').title, 'Trees');
assert.equal(indexedAt(8, 'two').title, 'B');

const huge = { nodes: [...Array.from({ length: 25000 }, (_, i) => ({ ...base, kind: 'label', label: 'k' + i })), fig] };
const stressStart = performance.now();
for (let i = 0; i < 100; i++) assert.equal(resolve(tex`\ref{alias}`, 'alias', huge), fig);
console.log('25k nodes, 100 lookups:', (performance.now() - stressStart).toFixed(1), 'ms');

// The real extension owns the request. Simulate a late graph and a changed
// buffer without touching any native window, project, or user data.
const runtime = {
  '../features/collaboration/bibEntry': load('features/collaboration/bibEntry'),
  '@codemirror/view': { hoverTooltip: source => source },
  './mathPreview': {}, './ghostLabels': load('editor/ghostLabels', {
    '@codemirror/state': cmState, '@codemirror/view': cmView,
  }),
  '../ui/i18n': {}, '../features/paperMap/contextHit': hitModule,
  '../features/paperMap/context': { makeObjectTooltip: (pos, end, node) => ({ pos, end, node }) },
};
const { createHoverPeekExtension, cancelObjectRequest } = load('editor/hoverPeek', runtime);
globalThis.window = new EventTarget();
globalThis.document = new EventTarget();
const view = {
  dom: Object.assign(new EventTarget(), { isConnected: true }),
  scrollDOM: new EventTarget(),
  state: { doc: {} },
};
const provider = { getPath: () => path, getLang: () => 'zh', getPaperGraph: () => { assert.fail('unexpected graph'); } };
const source = createHoverPeekExtension(provider);
function hover(text, col) {
  view.state.doc = { lineAt: () => ({ from: 0, number: 10, text }) };
  return source(view, col);
}
let calls = 0;
provider.getPaperGraph = async () => { calls++; return graph; };
assert.equal(await hover(tex`plain text \begin{figure}`, 4), null);
assert.equal(await hover(tex`% \begin{figure}`, 5), null);
assert.equal(await hover(tex`\verb|\ref{fig:test}|`, 8), null);
assert.equal(await hover(tex`\\cite{first}`, 5), null);
assert.equal(await hover(tex`\\ref{fig:test}`, 5), null);
assert.equal(await hover(tex`\begin{align}`, 4), null);
view.compositionStarted = true;
assert.equal(await hover(tex`\begin{figure}`, 5), null);
view.compositionStarted = false;
view.dom.dataset = { editCitation: '' };
assert.equal(await hover(multi, 4), null);
delete view.dom.dataset.editCitation;
assert.equal(calls, 0);
assert.equal((await hover(tex`\begin{figure}`, 5)).node, fig);
for (const stop of [
  () => cancelObjectRequest(view), () => { view.state.doc = {}; },
  () => window.dispatchEvent(new Event('blur')), () => view.dom.dispatchEvent(new Event('mouseleave')),
  () => document.dispatchEvent(new Event('keydown')), () => view.scrollDOM.dispatchEvent(new Event('scroll')),
]) {
  const start = Promise.withResolvers();
  const late = Promise.withResolvers();
  provider.getPaperGraph = signal => { start.resolve(signal); return late.promise; };
  const pending = hover(tex`\begin{figure}`, 5);
  const signal = await start.promise;
  stop();
  late.resolve(graph);
  assert.equal(await pending, null);
  assert.equal(signal.aborted, true);
}
console.log('PASS object hit-testing, ambiguous targets, scoped lazy loading, cancellation');
