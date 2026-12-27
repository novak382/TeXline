import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

// Exercise the actual lazy graph code, with synthetic in-memory files only.
// The graph depends only on local parsing and the same labels as the UI.
const modules = new Map();
function load(name) {
  if (name.startsWith('./locales/')) name = '../../ui' + name.slice(1);
  if (modules.has(name)) return modules.get(name);
  assert.match(name, /^(?:\.\/(?:graph|texScan|bibScan|nodeLabel|load)|\.\.\/\.\.\/ui\/(?:i18n|locales\/(?:en|zh-CN)))$/);
  const source = readFileSync(new URL('../src/features/paperMap/' + name + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  Function('exports', 'require', outputText)(exports, load);
  modules.set(name, exports);
  return exports;
}
const { buildPaperGraph } = load('./graph');
const dir = 'C:\\论文\\';
const file = (path, text) => ({ filePath: dir + path, text });
const graph = (text, extra = [], options = {}) => buildPaperGraph({
  rootPath: dir + 'root.tex', lang: 'zh', files: [file('root.tex', text), ...extra], ...options,
});
const nodes = (g, kind) => g.nodes.filter(n => n.kind === kind);
const find = (g, key) => g.nodes.find(n => n.labels?.includes(key) || n.key === key);
const explicit = g => g.edges.filter(e => e.origin === 'explicit');
const raw = String.raw;

{
  const reads = [];
  const mockFiles = new Map([[dir + 'ok.bib', '@book{a, title={First}}'], [dir + 'bib\\b.bib', '@book{b, title={Second}}']]);
  modules.set('../../bridge/nativeBridge', { bridge: {
    async invoke(method, params) {
      reads.push(params.path);
      assert.equal(method, 'file.read');
      return { content: mockFiles.get(params.path) };
    },
  } });
  modules.set('../../bridge/platform', {
    normalizePathForCompare: s => s.toLowerCase(),
    dirnamePath: path => path.slice(0, path.lastIndexOf('\\')),
    joinPlatformPath: (root, name) => root + '\\' + name.replaceAll('/', '\\'),
  });
  const { loadPaperGraph } = load('./load');
  const draft = raw`\section{Test}\input{ignored}\bibliography{private}\cite{test}`;
  const s = {
    active: 'untitled.tex', rootPath: 'untitled.tex', lang: 'en', indexed: [dir + 'ignored.tex'],
    current: () => true, readBuffer: () => draft, cached() { assert.fail('unexpected file lookup'); },
  };
  const unsaved = await loadPaperGraph(s);
  assert.equal(nodes(unsaved, 'section').length, 1);
  await assert.rejects(loadPaperGraph({ ...s, workspace: dir }));
  await assert.rejects(loadPaperGraph({ ...s, current: () => false }), { name: 'AbortError' });
  assert.equal(reads.length, 0);
  const source = raw`\newcommand{\fake}{\bibliography{wrong}}
% \addbibresource{private}
\verb|\bibliography{ignored}|
\begin{lstlisting}\bibliography{not-this}\end{lstlisting}
\\bibliography{escaped}
\bibliography{ok,../unsafe,C:/outside}
\addglobalbibresource[option={a[b]}]{"./bib/b.bib"}
\cite{a,b}
\endinput
\bibliography{after}`;
  const active = dir + 'main.tex';
  const g = await loadPaperGraph({
    ...s, rootPath: active, active, indexed: [], readBuffer: p => p === active ? source : undefined,
    cached: () => undefined,
  });
  assert.deepEqual(reads, Array.from(mockFiles.keys()));
  assert.deepEqual(nodes(g, 'reference').map(n => n.title), ['First', 'Second']);
}

function integrity(g) {
  const ids = new Set(g.nodes.map(n => n.id));
  assert.equal(ids.size, g.nodes.length);
  assert.equal(g.nodes[0].kind, 'document');
  for (const n of g.nodes) {
    assert.ok(n.startLine >= 1 && n.startLine <= n.endLine, 'invalid extent for ' + n.id);
    assert.ok(!n.snippet || n.snippet.length <= 8192);
    assert.ok(!n.id.includes(dir));
    if (n.kind !== 'document') assert.ok(ids.has(n.parentId));
  }
  assert.equal(g.edges.filter(e => e.kind === 'contains').length, g.nodes.length - 1);
  for (const edge of g.edges) {
    assert.ok(ids.has(edge.from) && ids.has(edge.to));
    assert.ok(edge.line >= 1 && edge.filePath);
    assert.equal(edge.origin, edge.kind === 'contains' ? 'structural' : 'explicit');
    if (edge.origin === 'explicit') assert.ok(edge.command && edge.key);
  }
  for (const u of g.unresolved) assert.ok(ids.has(u.from));
}

{
  const source = raw`\documentclass{book}
\newtheorem{probe}[theorem]{Probe}
\newcommand{\fake}[1]{\ref{ignored}\label{fake}}
\title[Short]{Signals and \emph{waves}}
\begin{document}
\chapter*{Waves}\label{part}
\input{chapters/a}
\include{b}
\chapter{End}
\end{document}
\section{ignored}`;
  const first = raw`\section[Short]{Spectral
\textbf{analysis}}\label{sec:a}
\begin{probe}[First]\label{a}
\[ E = mc^2 \]
\end{probe}
\begin{proof}No explicit claim\end{proof}
\begin{proof}[Proof of \ref{a}] From \crefrange{a}{b} and \eqref{eq:b}.\end{proof}
\hyperref[part]{Start} and \Cref*{a,b}
\input{root}
\verb|\ref{ignored}| and \% followed by \ref{b} % \ref{ignored}
\iffalse \section{ignored} \ref{ignored}\fi`;
  const second = raw`\section{Next}
\begin{lemma}\label{b}\label{alias}
\begin{align*}
 x &= y \label{eq:b} \\
 y &= z
\end{align*}
\end{lemma}
\ref{lost}
\begin{theorem}\label{dup}\end{theorem}
\begin{theorem}\label{dup}\end{theorem}
\ref{dup}`;
  const files = [file('b.tex', second), file('chapters\\a.tex', first), file('unrelated.tex', raw`\ref{ignored}`)];
  const aux = new Map([['a', { numberText: '3.2', pageText: 'iv' }], ['dup', { numberText: '9' }]]);
  const g = graph(source, files, { aux, lang: 'en' });
  integrity(g);
  assert.equal(g.title, 'Signals and waves');
  assert.deepEqual(nodes(g, 'section').map(n => [n.title, n.level]), [
    ['Waves', 1], ['Spectral analysis', 2], ['Next', 2], ['End', 1],
  ]);
  assert.equal(find(g, 'sec:a').parentId, find(g, 'part').id);
  const a = find(g, 'a');
  assert.equal(a.displayKind, 'Probe');
  assert.equal(a.mathTex, 'E = mc^2');
  assert.equal(a.title, 'First');
  assert.equal(a.number, '3.2');
  assert.equal(a.page, 'iv');
  assert.equal(a.startLine, 3);
  assert.equal(a.endLine, 5);
  assert.equal(find(g, 'b').number, undefined);
  assert.equal(find(g, 'b'), find(g, 'alias'));
  assert.equal(find(g, 'dup').number, undefined);
  assert.match(find(g, 'eq:b').mathTex, /^\\begin\{aligned\}/);
  assert.doesNotMatch(find(g, 'eq:b').mathTex, /label/);
  assert.deepEqual(explicit(g).map(e => e.key), ['a', 'a', 'b', 'eq:b', 'part', 'a', 'b', 'b']);
  const [proof] = explicit(g).filter(e => e.kind === 'proof');
  assert.equal(proof.line, 7);
  assert.equal(proof.filePath, dir + 'chapters\\a.tex');
  assert.equal(proof.from, nodes(g, 'proof')[1].id);
  assert.equal(explicit(g).filter(e => e.command === 'Cref*').length, 2);
  assert.equal(explicit(g).filter(e => e.kind === 'proof').length, 1);
  assert.deepEqual(g.unresolved.map(e => [e.key, e.reason]), [['lost', 'missing'], ['dup', 'ambiguous']]);
  assert.equal(g.truncated, false);
  assert.deepEqual(graph(source, files, { aux, lang: 'en' }), g);
}

{
  const source = raw`\graphicspath{{fig/}{images/}{../outside/}{D:/unsafe/}{\macro/}}
\section{Sampling}
\begin{figure*}
\begin{subfigure}{.5\linewidth}
\includegraphics[width=\linewidth]{plot a.png}\caption{North}\label{north}
\end{subfigure}
\begin{minipage}{.5\linewidth}
\includegraphics{plot.b.pdf}\includegraphics{../private.png}
\includegraphics{https://example.org/test}\includegraphics{\macro}
\end{minipage}
\caption[Study]{Study sites in \emph{Alaska}}\label{fig:sites}
\end{figure*}
\begin{table}\caption{Results}\label{tab:a}
\begin{tabular}{cc}Region&Yield\\ A&17\end{tabular}
\end{table}
\begin{longtable}{cc}\caption{Appendix}\label{tab:b}\\\end{longtable}
\begin{algorithm*}\caption{Filter}\label{alg}
\begin{algorithmic}\State $x \gets 1$\end{algorithmic}
\end{algorithm*}
\begin{lstlisting}[language=Python,caption={Test, sample},label={code}]
print(r"\ref{not-a-real-link} %")
\end{lstlisting}
\begin{minted}{text}
\section{Fake heading}
\end{minted}
\begin{comment}\section{Not real}\end{comment}
\cref{fig:sites,tab:a,tab:b,alg,code}`;
  const g = graph(source);
  integrity(g);
  assert.deepEqual(g.graphicsPaths, ['fig/', 'images/']);
  const site = find(g, 'fig:sites');
  assert.equal(site.title, 'Study sites in Alaska');
  assert.equal(site.startLine, 3);
  assert.equal(site.endLine, 12);
  assert.deepEqual(site.images, ['plot a.png', 'plot.b.pdf']);
  assert.equal(find(g, 'north').parentId, site.id);
  assert.equal(nodes(g, 'section').length, 1);
  assert.equal(nodes(g, 'table').length, 2);
  assert.equal(nodes(g, 'algorithm').length, 1);
  assert.equal(nodes(g, 'code').length, 2);
  assert.equal(find(g, 'alg').title, 'Filter');
  assert.equal(find(g, 'code').title, 'Test, sample');
  assert.match(find(g, 'tab:a').snippet, /\\begin\{tabular\}/);
  assert.match(find(g, 'code').snippet, /not-a-real-link/);
  assert.equal(g.unresolved.length, 0);
  assert.equal(explicit(g).length, 5);
}

{
  const source = raw`\addbibresource[encoding=utf8]{catalogue.bib}
\section{借景}
参见\footnote{原载\textcite[卷一]{garden}，再版}\footnote[2]{又见\citep*{memoir}}
\begin{quotation}见\parencites[前言][p. 3]{garden}[卷二]{memoir,local}\end{quotation}
\cite{unknown,duplicate}\nocite{*}
\begin{thebibliography}{9}
\bibitem[甲]{local} 地方志，卷三
\end{thebibliography}`;
  const bib = raw`% @article{garden, title={ignored}}
@book{garden,
 author = {计成}, title = {园冶与{江南}园林}, publisher = "金陵", year = 1634,
 related={memoir},
 crossref = {series}
}
@incollection(memoir, title="浮生{六}记", date={1808-01}, booktitle={笔记}, doi={10.0000/test})
@book{series, title={文集}, crossref={garden}}
@article{unused, title={Other paper}}
@book{duplicate, title={一}}
@book{duplicate, title={二}}`;
  const g = graph(source, [], { bibFiles: [file('catalogue.bib', bib), file('unrelated.bib', bib)] });
  integrity(g);
  const [first, second] = nodes(g, 'footnote');
  assert.equal(first.startColumn, 3);
  assert.equal(first.endLine, first.startLine);
  assert.equal(second.startColumn, first.startColumn + first.snippet.length);
  assert.equal(second.snippet, raw`\footnote[2]{又见\citep*{memoir}}`);
  assert.equal(explicit(g)[0].from, first.id);
  assert.equal(explicit(g)[1].from, second.id);
  assert.equal(nodes(g, 'reference').length, 4);
  const garden = find(g, 'garden');
  assert.equal(garden.startLine, 2);
  assert.equal(garden.endLine, 6);
  assert.equal(garden.title, '园冶与江南园林');
  assert.equal(garden.bib.author, '计成');
  assert.equal(garden.bib.venue, '金陵');
  assert.equal(garden.bib.year, '1634');
  assert.equal(find(g, 'memoir').bib.year, '1808');
  assert.equal(find(g, 'memoir').bib.doi, '10.0000/test');
  assert.equal(find(g, 'local').title, '地方志，卷三');
  assert.equal(find(g, 'local').endLine, 7);
  assert.equal(explicit(g).filter(e => e.kind === 'cite').length, 5);
  assert.deepEqual(explicit(g).filter(e => e.kind !== 'cite').map(e => [e.key, e.kind, e.line]), [
    ['memoir', 'related', 4], ['series', 'crossref', 5], ['garden', 'crossref', 8],
  ]);
  assert.deepEqual(g.unresolved.map(e => [e.key, e.reason]), [['unknown', 'missing'], ['duplicate', 'ambiguous']]);
}

{
  const g = graph(raw`\DeclareFloatingEnvironment[name={Study protocol}]{protocol}
\begin{protocol}\caption{Blind trial}\label{p:trial}\end{protocol}
\begin{frame}[fragile]{Analysis}
\begin{equation}[a,b] \cap [b,c] = \{b\}\label{set}\end{equation}
\begin{verbatim}
[\ref{literal}]
\end{verbatim}
\lstinputlisting[caption={Process raw inputs},label=listing]{unread.py}
\inputminted{python}{unread.py}
\end{frame}
\newenvironment{demo}{\ref{fake}}{\ref{fake2}}
\newcommand{\demo}[1][\ref{fake3}]{\ref{fake4}}
\verb!\ref{fake5}! \eqref{set}
\begin{figure}\begin{tikzpicture}\end{tikzpicture}\caption{Model}\end{figure}
\begin{quote}Example\end{quote}
\section*{Next}\label{next}\ref{next}`);
  integrity(g);
  assert.equal(find(g, 'p:trial').displayKind, 'Study protocol');
  assert.equal(find(g, 'p:trial').title, 'Blind trial');
  assert.equal(find(g, 'set').mathTex, raw`[a,b] \cap [b,c] = \{b\}`);
  assert.equal(find(g, 'listing').title, 'Process raw inputs');
  assert.equal(find(g, 'listing').parentId, nodes(g, 'section')[0].id);
  assert.equal(nodes(g, 'section')[0].title, 'Analysis');
  assert.equal(nodes(g, 'figure').length, 1);
  assert.equal(nodes(g, 'quote')[0].title, 'Example');
  assert.equal(g.unresolved.length, 0);
}

{
  const g = graph(raw`\iftrue\section{Included}\else\ref{suppressed}\fi
\iffalse\iftrue\ref{suppressed}\fi\else\input first\fi
\import{book}{part}
\begin{figure}
\input{detail}
\caption{A composite}\label{composite}
\end{figure}`, [
    file('first.tex', raw`\label{start}`),
    file('book\\part.tex', raw`\subimport{inside/}{relative}`),
    file('book\\inside\\relative.tex', raw`\subsection{Second}\ref{start}`),
    file('inside\\relative.tex', raw`\section{Wrong}`),
    file('detail.tex', raw`\includegraphics{plot.pdf}`),
  ]);
  integrity(g);
  assert.equal(g.truncated, false);
  assert.deepEqual(nodes(g, 'section').map(n => n.title), ['Included', 'Second']);
  assert.equal(g.unresolved.length, 0);
  assert.deepEqual(find(g, 'composite').images, ['plot.pdf']);
  assert.equal(nodes(g, 'figure').length, 1);
  assert.equal(graph(raw`\input{missing}`).truncated, true);
  const commas = graph(raw`\section{One}\label{a,b}\ref{a,b}`);
  assert.equal(explicit(commas)[0].key, 'a,b');
  const caption = graph(raw`\captionof{figure}{
An illustration \cite{work}}\label{drawing}`);
  assert.equal(find(caption, 'drawing').endLine, 2);
  assert.equal(caption.unresolved[0].from, find(caption, 'drawing').id);
  const distinct = graph(raw`\input{Draft}`, [
    file('Draft.tex', raw`\section{Included}`), file('draft.tex', raw`\section{Unrelated}`),
  ]);
  assert.deepEqual(nodes(distinct, 'section').map(n => n.title), ['Included']);
}

{
  const g = graph(raw`\section{Half written
\begin{table}\caption{Data}\label{table}
\begin{tabular}{cc}
A & 1 \\
`);
  integrity(g);
  assert.equal(find(g, 'table').title, 'Data');
  assert.equal(find(g, 'table').endLine, 4);
  assert.equal(graph('').nodes.length, 1);
  const large = graph(raw`\section{A}`.repeat(10_000));
  assert.equal(large.truncated, true);
  assert.ok(large.nodes.length <= 8192);
  integrity(large);
  const dense = graph(raw`\ref{a}`.repeat(40_000));
  assert.ok(dense.truncated && dense.unresolved.length <= 24_576);
  const previews = graph(('\\begin{quote}' + 'x'.repeat(12_000) + '\\end{quote}\n').repeat(500));
  const bytes = previews.nodes.reduce((n, item) => n + (item.snippet?.length ?? 0), 0);
  assert.ok(bytes > 0 && bytes <= 2_000_000);
  assert.equal(nodes(previews, 'quote').length, 500);
  assert.ok(nodes(previews, 'quote').at(-1).summary, 'Late objects retain a compact text fallback');
}

{
  const entries = Array.from({ length: 25_000 }, (_, i) => '@book{R' + i + ', title={Record ' + i + '}}').join('\n');
  const start = performance.now();
  const g = graph(raw`\bibliography{books}\cite{R196,R24875}`, [], { bibFiles: [file('books.bib', entries)] });
  integrity(g);
  assert.deepEqual(nodes(g, 'reference').map(n => n.title), ['Record 196', 'Record 24875']);
  assert.equal(find(g, 'R24875').startLine, 24876);
  console.log('Paper Graph 25k BibTeX entries / 2 cited nodes in ' + (performance.now() - start).toFixed(1) + ' ms');
}

{
  const total = 100;
  const chapters = Array.from({ length: total }, (_, i) =>
    file('chapters\\part' + i + '.tex', [
      '\\chapter{第' + i + '章}',
      '\\begin{theorem}\\label{t:' + i + '}\\ref{t:' + ((i + 1) % total) + '}\\end{theorem}',
      '这是中文正文，测试不同章节包含大量文本的情况\n'.repeat(1000),
    ].join('\n')));
  const root = chapters.map((_, i) => '\\input{chapters/part' + i + '}').join('\n');
  const start = performance.now();
  const g = graph(root, chapters);
  const elapsed = performance.now() - start;
  integrity(g);
  assert.equal(g.truncated, false);
  assert.equal(g.unresolved.length, 0);
  assert.equal(explicit(g).length, total);
  console.log('Paper Graph 100 chapters / 100k lines / ' + g.nodes.length + ' nodes / ' +
    g.edges.length + ' edges in ' + elapsed.toFixed(1) + ' ms, ' + JSON.stringify(g).length + ' JSON units');
}

// Force a fresh 3 MiB-class snapshot containing just one short preview. It is
// released before measuring the graph, then the map is opened/closed again.
if (global.gc) {
  const gc = () => { global.gc(); global.gc(); return process.memoryUsage().heapUsed; };
  const sample = i => graph(raw`\section{Snapshot}\begin{figure}\caption{Example title in a temporary buffer}\label{fig:large-` +
    i + raw`}\end{figure}
\ref{fig:large-` + i + '}\n' + '合成中文文本\n'.repeat(220000));
  sample(0);
  gc();
  const baseline = gc();
  const held = Array.from({length: 6}, (_,i) => sample(i));
  const open = gc();
  assert.ok(held.every(g => g.nodes.length === 3 && explicit(g).length === 1));
  held.length = 0;
  const after = gc();
  console.log('Paper Graph heap delta / 6 snapshots: held ' + ((open - baseline) / 2**20).toFixed(2) +
    ' MiB, after close ' + ((after - baseline) / 2**20).toFixed(2) + ' MiB');
  assert.ok(open - baseline < 6 * 2**20, 'Small graphs retained their full source buffers');
}
console.log('Paper Graph tests passed');
