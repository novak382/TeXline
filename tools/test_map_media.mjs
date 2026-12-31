import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(file, imports = {}) {
  const source = readFileSync(new URL('../src/features/paperMap/' + file + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = {};
  Function('exports', 'require', outputText)(mod, path => {
    assert.ok(Object.hasOwn(imports, path), path);
    return imports[path];
  });
  return mod;
}
const model = load('objectModel', { './texScan': load('texScan') });
const { graphicPanels, previewTable, plainTex, columnWeights } = model;
const tex = String.raw;
const { objectHit } = load('contextHit', { './texScan': load('texScan') });
for (const command of ['figcaption','tblcaption','tablecaption','subcaptionbox','captionbox','subfloat','subtable','subfigure']) {
  assert.equal(objectHit('\\' + command + '{title}', 3).type, 'direct');
}
for (const command of ['sidenotetext','sidenote','footnote']) {
  const text = '\\' + command + '<2->[1][1em]{Original}';
  assert.equal(objectHit(text, 2).kind, 'footnote');
  assert.equal(model.noteText(text), 'Original');
}
for (const command of ['foreignblockcquote','hyphentextcquote','textcquote','foreignquote','enquote']) {
  const language = /^(?:foreign|hyphen)/.test(command) ? '{french}' : '';
  const key = command.endsWith('cquote') ? '[pp.~5]{study}' : '';
  const text = '\\' + command + language + key + '{Words}';
  assert.equal(objectHit(text, 2).kind, 'quote');
  if (key) assert.equal(objectHit(text, text.indexOf('study') + 1).key, 'study');
  assert.equal(objectHit(text, text.indexOf('Words')), undefined);
  assert.equal(model.noteText(text), 'Words');
}
assert.equal(model.noteText('\\epigraph{Words}{Author}'), 'Words — Author');
assert.equal(model.noteText('\\begin{displaycquote}[p.3]{study}Words\\end{displaycquote}'), 'Words');
assert.equal(objectHit('\\includegraphics<2->[width=.2\\linewidth]{plan.png}', 4).kind, 'figure');
const specimens = [
  ['tabular', ''], ['tabular*', '{8cm}'], ['tabularx', '{6cm}'], ['tabulary', '{8cm}'],
  ['xltabular', '{6cm}'], ['longtable', '[l]'], ['supertabular', ''], ['xtabular', ''],
  ['longtabu', ' spread 3cm '], ['tabu', ' to \\linewidth '], ['array', ''],
  ['tblr', ''], ['longtblr', '[caption={区域分析}]'], ['talltblr', ''],
  ['mpsupertabular', ''], ['mpxtabular', ''], ['NiceTabular', ''], ['NiceTabularX', '{6cm}'],
];
const raw = tex`\begin{threeparttable}
  \begin{tabularx}{\linewidth}{l*{2}{S[table-format=3.1]}}
  \toprule
  \multirow[t]{2}{*}{产地} & \multicolumn{2}{c}{样地}\\
  \cmidrule(lr){2-3} & 总株数 & 林冠覆盖率 (\%) \\ \midrule
  \multirow{2}[2]{*}[-1pt]{华北} & 120 & 61.0 \\[2pt]
  & 150 & 75.5 \\ \bottomrule
  \end{tabularx}
  \begin{tablenotes}not data\end{tablenotes}
\end{threeparttable}`;
const grid = previewTable(raw, 6, 6);
assert.equal(grid.headerRows, 2);
assert.deepEqual(grid.rows.map(row => row.map(c => [plainTex(c.text), c.column, c.columns, c.rows])), [
  [['产地', 0, 1, 2], ['样地', 1, 2, 1]],
  [['总株数', 1, 1, 1], ['林冠覆盖率 (%)', 2, 1, 1]],
  [['华北', 0, 1, 2], ['120', 1, 1, 1], ['61.0', 2, 1, 1]],
  [['150', 1, 1, 1], ['75.5', 2, 1, 1]],
]);
assert.ok(grid.rows[0][1].ruled && grid.rows[1][0].align === 'right');
assert.equal(columnWeights(grid).length, 3);
const cropped = previewTable(raw, 3, 2);
assert.ok(cropped.more && cropped.wide);
assert.equal(cropped.rows.at(-1)[0].rows, 1);
assert.equal(cropped.rows[0][1].columns, 1);
for (const [env, prefix] of specimens) {
  const spec = env.endsWith('tblr') ? '{colspec={Q[l] X[r]}}' : '{lr}';
  const source = '\\begin{' + env + '}' + prefix + spec + tex`
   \hline Factor& \thead{Mean\\(SD)}\\ \hline
   A\&B & 0.91 \\* \hline ` + '\\end{' + env + '}';
  const t = previewTable(source, 5, 2);
  assert.ok(t && t.rows.length === 2 && t.headerRows === 1, env);
  assert.equal(t.rows[0][1].text, 'Mean (SD)', env);
  assert.equal(t.rows[1][1].align, 'right', env);
}
const long = previewTable(tex`\begin{longtable}{lr}
\caption{Sampling}\label{tab:series}\\ Site & n \\ \endfirsthead
Continuation & n \\ \endhead
Continued & footer \\ \endfoot
Final & footer \\ \endlastfoot
Lake & 50 \\ Coast & 99 \end{longtable}`, 6, 3);
assert.deepEqual(long.rows.flat().map(c => c.text), ['Site', 'n', 'Lake', '50', 'Coast', '99']);
const ray = previewTable(tex`\begin{tblr}{colspec={lcr}}
\SetCell[r=2,c=2]{c}联合&&低\\&&高\\
迭代&3&4\end{tblr}`, 4, 3);
assert.equal(ray.rows[0][0].rows, 2);
assert.deepEqual(ray.rows[1].map(c => c.column), [2]);
assert.equal(ray.rows[0][0].align, 'center');
for (const bad of [
  tex`\begin{tabular}{lc}\multirow{2}{*}{A}&1\\Conflict&2\end{tabular}`,
  tex`\begin{tabular}{lc}\multirow{-2}{*}{A}&1\end{tabular}`,
  tex`\begin{tabular}{lc}\multicolumn{\count}{c}{A}&1\end{tabular}`,
  tex`\begin{tabular}{lc}\input{stats}\end{tabular}`,
  tex`\begin{tabular}{lc}\begin{tabular}{r}a&b\end{tabular}\end{tabular}`,
]) assert.equal(previewTable(bad, 4, 4), null);
assert.deepEqual(graphicPanels(tex`\includegraphics[page=1]{study.pdf}
\includegraphics[width=.2\linewidth, page={3}]{study.pdf}
\includegraphics[page=\n]{dynamic.pdf}
\includegraphics{hidden}\includesvg{站点}`, ['study.pdf', 'dynamic.pdf', '站点']), [
  { file: 'study.pdf', page: 1 }, { file: 'study.pdf', page: 3 }, { file: '站点.svg', page: 1 },
]);
assert.equal(graphicPanels('', Array.from({length: 200}, (_, i) => 'plot' + i)).length, 9);
assert.deepEqual(model.codeExcerpt('\\begin{tcblisting}{listing options={x}}1% or 2\\end{tcblisting}'), ['1% or 2']);
assert.equal(model.algorithmExcerpt('\\begin{algpseudocode}\\State Done\\end{algpseudocode}')[0].text, 'Done');
assert.deepEqual(graphicPanels('\\includegraphics[page=3]{./plan.pdf}', ['plan.pdf']), [{file:'plan.pdf',page:3}]);
console.log('PASS', specimens.length, 'table variants, row/column spans, page heads, safe rejection, multipage and SVG assets');

const i18n = { tr: (_, key) => key };
const media = load('objectMedia', {
  '../../bridge/nativeBridge': { bridge: {transport:'none'} }, '../../bridge/platform': {},
  '../../ui/i18n': i18n, './objectImages': load('objectImages'),
});
const { mountObjectContent, setCompiledFigureProvider } = load('objectContent', {
  '../../ui/applePaper': { nativePaper:false }, './objectContent.css': {}, './objectMedia': media, './objectModel': model, '../../ui/i18n': i18n,
  './nodeLabel': { nodeLabel: () => 'Fig. 1' },
});

class Element {
  children = [];
  style = { setProperty() {} };
  dataset = {};
  classList = { add() {} };
  constructor(tag) { this.tag = tag; }
  append(child) { this.children.push(child); if (child instanceof Element) child.parent = this; }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  querySelectorAll(tag) {
    return this.children.flatMap(item => item instanceof Element ?
      (item.tag === tag ? [item] : item.querySelectorAll(tag)) : []);
  }
  setAttribute(key, value) { this[key] = value; }
}
globalThis.window = { devicePixelRatio: 1 };
globalThis.document = { createElement: tag => new Element(tag) };
const tick = () => new Promise(resolve => setImmediate(resolve));
const host = new Element('main');
const opts = { lang: 'zh', mode: 'focus', width: 310, height: 160, signal: new AbortController().signal };
const difficult = { kind: 'figure', snippet: tex`\begin{tikzpicture}\draw (0,0) -- (2,1);\end{tikzpicture}` };
const clearGrid = mountObjectContent(host, {kind:'table', snippet:raw}, opts);
assert.deepEqual(host.querySelectorAll('th').map(th => [th.colSpan, th.rowSpan]), [[1,2],[2,1],[1,1],[1,1]]);
clearGrid();
let calls = 0;
const pending = [];
const unregister = setCompiledFigureProvider(async (node, options) => {
  calls++;
  const canvas = Object.assign(new Element('canvas'), { width: 320, height: 150 });
  await new Promise(resolve => pending.push({ resolve, options, canvas }));
  return canvas;
});
const a = mountObjectContent(host, difficult, opts);
const b = mountObjectContent(host, difficult, { ...opts, mode: 'satellite' });
for (let i = 0; i < 1000; i++) mountObjectContent(host, difficult, opts)();
assert.equal(calls, 2);
assert.equal(pending[1].options.mode, 'satellite');
a();
assert.ok(pending[0].options.signal.aborted);
pending.forEach(p => p.resolve());
await tick();
assert.equal(host.querySelectorAll('canvas').length, 1);
assert.equal(pending[0].canvas.width, 0);
assert.equal(pending[1].canvas.dataset.compiled, 'true');
b();
assert.equal(pending[1].canvas.width, 0);
assert.equal(calls, 2);
const old = mountObjectContent(host, difficult, opts);
unregister();
pending[2].resolve();
await tick();
assert.equal(pending[2].canvas.width, 0);
assert.equal(host.querySelectorAll('canvas').length, 0);
old();
const release = setCompiledFigureProvider(async () => { throw new Error('stale'); });
const failed = mountObjectContent(host, difficult, opts);
const tableFallback = mountObjectContent(host, {kind:'table', snippet:raw}, opts);
await tick();
assert.equal(host.querySelectorAll('canvas').length, 0);
assert.equal(host.querySelectorAll('th')[0].rowSpan, 2);
failed();
tableFallback();
release();
assert.equal(host.children.length, 0);
let primary = 0, transient = 0;
const releaseMap = setCompiledFigureProvider(async () => { primary++; });
const releaseHover = setCompiledFigureProvider(async () => { transient++; });
const simple = {kind:'table',snippet:tex`\begin{tabular}{lr}A&24\end{tabular}`};
const first = mountObjectContent(host, simple, { ...opts, mode:'peek' });
await tick();
releaseHover();
first();
const afterHover = mountObjectContent(host, simple, opts);
await tick();
assert.deepEqual([primary,transient], [1,1]);
assert.equal(host.querySelectorAll('table').length, 1);
afterHover();
releaseMap();
for (const [kind, snippet] of [
  ['algorithm',tex`\begin{algorithm}\Foo{99}\end{algorithm}`],
  ['table',tex`\begin{tabular}{lr}A&\macro{52}\end{tabular}`],
  ['figure',tex`\includegraphics[trim=1 2 3 4]{old.pdf}`],
]) {
  const clear = mountObjectContent(host, {kind, snippet}, opts);
  const source = host.querySelectorAll('pre');
  assert.equal(source.length,1);
  assert.equal(source[0].textContent,snippet);
  assert.equal(source[0]['aria-label'],'map.flow.source');
  clear();
}
const aborters = Array.from({length: 150}, () => new AbortController());
let running = 0;
const finished = [];
const accepted = aborters.map(ctrl => media.enqueue(ctrl.signal, () => {
  running++;
  return new Promise(resolve => finished.push(resolve));
}));
assert.equal(running,2);
assert.equal(accepted.filter(Boolean).length,50);
aborters.forEach(c => c.abort());
finished.forEach(f => f());
await tick();
assert.equal(running,2);
assert.equal(host.children.length,0);
console.log('PASS nested hover/map lifecycle, exact source fallback for uncertain previews and bounded waiting queue');
console.log('PASS rendered HTML spans, compiled canvas release, two concurrent renders, 1,000 aborted requests and stale PDF rejection');
