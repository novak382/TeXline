/**
 * Independent adversarial probes. Run in a disposable project copy.
 * Inputs and expected edits below are author-specified literals. No parser
 * generates expected results. The default probes are entirely in memory.
 * --verify-tex additionally compiles only hand-authored synthetic fixtures
 * in a fresh temporary directory, without shell escape. Requires TeX Live.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const src = new URL('../src/', import.meta.url);
const absolute = path => new URL(path + '.ts', src).href;
const modules = new Map([
  [absolute('bridge/nativeBridge'), { bridge: { invoke() { throw Error('Unexpected native access'); } } }],
  [absolute('ui/dom'), {}],
  [absolute('ui/icons'), { renderMonoSvg: () => '' }],
  [absolute('pdf/pdfViewer'), {}],
]);
function compile(uri) {
  if (modules.has(uri)) return modules.get(uri);
  assert.ok(uri.startsWith(src.href), uri);
  const exports = {};
  modules.set(uri, exports);
  const { outputText } = ts.transpileModule(readFileSync(new URL(uri), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  Function('exports', 'require', outputText)(exports, path => path.startsWith('@codemirror/') ? require(path) : compile(new URL(path + '.ts', uri).href));
  return exports;
}
const load = component => compile(absolute('features/' + component));
const { buildPaperGraph } = load('paperMap/graph');
const { analyzeArticleStructure, clearArticleParseCache } = load('article/articleManager');
const { planBibRename, RenameBlocked } = load('collaboration/bibRenamePlan');
const formula = load('visual/formulaSource');
const figure = load('visual/figureSource');
const hasTable = existsSync(new URL(absolute('features/visual/tableSource')));
const table = load(hasTable ? 'visual/tableSource' : 'visual/tableEditor');
const tex = String.raw;
const root = 'C:/lab/main.tex';
const bib = 'C:/lab/ref.bib';
const path = name => 'C:/lab/' + name;
const file = ([filePath, text]) => ({ filePath, text });
const graph = (source, files = {}, opts = {}) => buildPaperGraph({
  lang: 'en', rootPath: root, files: Object.entries({ [root]: source, ...files }).map(file), ...opts,
});
const labelled = (g, k) => g.nodes.find(n => n.labels?.includes(k));
const refused = Symbol('safe refusal');
let passed = 0, blocked = 0, failed = 0;
async function probe(name, action) {
  try {
    if (await action() === refused) { blocked++; console.log('REFUSED', name); }
    else { passed++; console.log('PASS', name); }
  } catch (error) {
    failed++;
    console.error('FAIL', name, error.message?.slice(0, 640) || String(error));
  }
}
const biblio = '@article{old,title={A {literal} old},author={A},year={2020}}';
const renameExpected = (template, replacement) => template.replaceAll('«key»', replacement);
async function rename(body, childFiles = {}, db = biblio.replace('{old,', '{«key»,'), optional = false) {
  // Only marked placeholders correspond to running references. Other literal
  // occurrences of "old" (comments, larger keys, opaque examples) must survive.
  const inputs = { [root]: body, [bib]: db, ...childFiles };
  const result = {};
  for (const [name, source] of Object.entries(inputs)) result[name] = renameExpected(source, 'old');
  let plan;
  try {
    plan = await planBibRename(root, bib, 'old', async filePath => {
      if (!(filePath in result)) throw new RenameBlocked('unreadable');
      return { filePath, text: result[filePath] };
    });
  } catch (e) {
    if (optional && e instanceof RenameBlocked) return refused;
    throw e;
  }
  for (const { filePath, spans, text } of plan.targets) {
    assert.equal(text, result[filePath]);
    let end = text.length;
    for (const { from, to } of spans.slice().reverse()) {
      assert.ok(to <= end && from < to);
      assert.equal(text.slice(from, to), 'old');
      result[filePath] = result[filePath].slice(0, from) + 'new' + result[filePath].slice(to);
      end = from;
    }
  }
  for (const [name, source] of Object.entries(inputs)) {
    assert.equal(result[name], renameExpected(source, 'new'));
  }
}
for (const [caseName, body, optional = false] of [
  ['macro+live', tex`\newcommand{\prior}{\cite{«key»}}
\prior{} and \cite{«key»}`],
  ['macro only', tex`\DeclareRobustCommand{\prior}{\cite{«key»}}
\prior`],
  ['macro with braces in comments', tex`\newcommand{\prior}{% } do not end
  \cite{«key»} % } \cite{old}
}
\prior`],
  ['nested macro, optional argument', tex`\newcommand{\prior}[1][\cite{«key»}]{#1 and \cite{«key»}}
\prior`, true],
  ['xparse body', tex`\NewDocumentCommand{\prior}{m}{#1~\cite[see][p.~4]{«key»}}\prior{A}`, true],
  ['literal default via def', tex`\def\prior#1{\cite[see #1]{«key»}}\prior{A}`],
  ['string and detokenize', tex`\string\cite{old} \detokenize{\cite{old}} \cite{«key»}`, true],
  ['verbatim with example and normal citation', tex`\verb|\cite{old}|
\begin{lstlisting}
\cite{old}
\end{lstlisting}
\cite{«key»}`],
  ['false branch with endinput', tex`\iffalse\endinput\cite{old}\else\cite{«key»}\fi`, true],
  ['nested pre- and postnote', tex`\parencite[see {\cite{«key»}}][pp.~32--35]{old2, «key», old:2019}`],
  ['tail after endinput', tex`\endinput \cite{«key»}
\cite{old}`, true],
  ['multicite with mixed locators', tex`\volcites(see)(cf.)[ch.]{3}[6--9]{«key»}{4}[10]{old2}`, true],
  ['literal dynamic command name', tex`\csname cite\endcsname{«key»}`, true],
  ['literal backup alias', tex`\let\oldref\cite
\oldref{«key»}`, true],
  ['custom wrapper argument', tex`\newcommand{\prior}[1]{\cite{#1}}\prior{«key»}`, true],
  ['alias references', tex`\defcitealias{«key»}{Example}\citetalias{«key»}`],
  ['biblatex set', tex`\defbibentryset{sample}{«key»,other}\cite{sample}`, true],
]) await probe('R3 ' + caseName, () => rename(body, {}, undefined, optional));
await probe('R3 input through macro', () =>
  rename(tex`\newcommand{\loader}{\input{chapters/a}}\loader`, {
    [path('chapters/a.tex')]: tex`\cite{«key»}`,
  }, undefined, true));
await probe('R3 attached bibliography links', () =>
  rename(tex`\cite{box}`, {}, tex`@book{«key»,title={old},year=1960}
@inbook{box, title={A}, crossref={«key»}, xref="«key»", related={«key»,m}, xdata={x,«key»}, entryset={«key», a}, note={old}}`));
await probe('R3 dynamic key from unrelated macro cannot be rewritten partially', async () => {
  const source = tex`\def\keyId{old}\cite{\keyId} \cite{«key»}`;
  assert.equal(await rename(source, {}, undefined, true), refused);
  return refused;
});

await probe('R3 unknown condition with inactive endinput', () => rename(tex`\ifdefined\skipchapter\endinput
\fi
\cite{«key»}`, {}, undefined, true));
await probe('R3 unknown condition with inactive document end', () => rename(tex`\ifdefined\skipchapter\end{document}\fi
\cite{«key»}`, {}, undefined, true));
await probe('R3 shadowed custom command leaves unrelated literal alone', () => rename(tex`\newcommand{\CITE}[1]{\emph{#1}}
\CITE{old}, \cite{«key»}`, {}, undefined, true));
await probe('R3 nested false branch inside skipped macro', () => rename(tex`\iffalse
   \newcommand{\fake}{\cite{old}}
\else
   \cite{«key»}
\fi`, {}, undefined, true));
await probe('R3 literal include paths and duplicate filename in two directories', () => rename(tex`\import{a/}{part.tex}\import{b/}{part.tex}`, {
  [path('a/part.tex')]: tex`\input{data}`,
  [path('b/part.tex')]: tex`\input{data}`,
  [path('a/data.tex')]: tex`\cite{«key»}`,
  [path('b/data.tex')]: tex`\autocite{«key»}`,
}, undefined, true));


function canonical(s) { return s.replaceAll('\\', '/'); }
async function project(command, leaf, more = {}, opts = {}) {
  const body = tex`\documentclass{article}
\begin{document}
` + command + '\n' + tex`\end{document}`;
  const target = path(leaf);
  const sources = { [target]: tex`\section{Exposure}\label{sec:ex}`, ...more };
  clearArticleParseCache();
  const outline = await analyzeArticleStructure(root, body, async f => sources[canonical(f)] ?? null);
  const g = graph(body, sources, opts);
  const n = labelled(g, 'sec:ex');
  assert.equal(n?.filePath, target, JSON.stringify({ where: n?.filePath, target, truncated: g.truncated, outline: outline.files }));
  assert.equal(n.kind, 'section');
  assert.equal(n.startLine, 1);
  assert.equal(g.truncated, false);
  assert.ok(outline.files.some(file => canonical(file) === target), 'outline missing ' + target);
  assert.ok(outline.sections.some(s => s.title === 'Exposure' && canonical(s.filePath) === target));
}
for (const [command, leaf] of [
  [tex`\inputfrom{a/}{b.tex}`, 'a/b.tex'],
  [tex`\subinputfrom{a/}{b.tex}`, 'a/b.tex'],
  [tex`\includefrom{a/}{b.tex}`, 'a/b.tex'],
  [tex`\subincludefrom{a/}{b.tex}`, 'a/b.tex'],
  [tex`\subfileinclude{a/b}`, 'a/b.tex'],
  [tex`\input "Part with space/结果.tex" `, 'Part with space/结果.tex'],
  [tex`\input{a/draft.v2.tex}`, 'a/draft.v2.tex'],
  [tex`\import{a/}{draft.v2.tex}`, 'a/draft.v2.tex'],
  [tex`\input{./chapters/作者 文稿}`, 'chapters/作者 文稿.tex'],
  [tex`\input{a/b}% \input{ghost}`, 'a/b.tex'],
]) await probe('R5 ' + command, () => project(command, leaf));
await probe('R5 imported chapter using relative input', () => project(
  tex`\import{a/}{index.tex}`, 'a/sections/test.tex', {
    [path('a/index.tex')]: tex`\input{sections/test}`,
  }));
await probe('R5 nested imported chapter using subinputfrom', () => project(
  tex`\import{a/}{index.tex}`, 'a/sections/test.tex', {
    [path('a/index.tex')]: tex`\subinputfrom{sections/}{test.tex}`,
  }));
await probe('R5 soft include coverage', () => {
  const g = graph(tex`\inputfrom{missing/}{a} \ref{lost}`);
  assert.equal(g.truncated, true);
});
await probe('R5 dynamic inclusion is not a complete snapshot', () => {
  const g = graph(tex`\newcommand{\rootDir}{results}\input{\rootDir/file}`);
  assert.equal(g.truncated, true);
});
await probe('R5 dead and literal inclusions', () => {
  const g = graph(tex`\string\input{false}
\detokenize{\input{false}}\iffalse\input{false}\fi
\verb|\input{false}|
\input{ok}`, {
    [path('false.tex')]: tex`\section{Fake}\label{false}`,
    [path('ok.tex')]: tex`\section{Real}\label{real}`,
  });
  assert.ok(labelled(g, 'real'));
  assert.equal(labelled(g, 'false'), undefined);
});
await probe('R5 closed loop reports incomplete coverage', () => {
  const g = graph(tex`\input{index}`, { [path('index.tex')]: tex`\input{main}` });
  assert.equal(g.coverage?.complete, false);
  assert.ok(g.coverage.issues.some(issue => issue.reason === 'cycle'));
});
await probe('R5 duplicate child must not create a unique label target', () => {
  const g = graph(tex`\input{index}\input{index}\ref{dup}`, {
    [path('index.tex')]: tex`\begin{equation} a=b \label{dup} \end{equation}`,
  });
  assert.equal(g.edges.filter(e => e.key === 'dup' && e.origin === 'explicit').length, 0);
  assert.ok(g.truncated || g.unresolved.some(e => e.key === 'dup' && e.reason === 'ambiguous'));
});

const aux = (...entries) => new Map(entries.map(([key, numberText, pageText]) => [key, { numberText, pageText }]));
function twoTargets(source, a, b, first, second, kind, opts = {}) {
  const g = graph(source, {}, { aux: aux([a, '17', '2'], [b, '18', '3']), ...opts });
  const l = labelled(g, a);
  const r = labelled(g, b);
  assert.ok(l && r);
  assert.notEqual(l.id, r.id);
  assert.equal(l.kind, kind);
  assert.equal(r.kind, kind);
  assert.equal(l.number, '17');
  assert.equal(r.number, '18');
  assert.equal(l.page, '2');
  assert.equal(r.page, '3');
  assert.ok(l.startLine <= first && first <= l.endLine);
  assert.ok(r.startLine <= second && second <= r.endLine);
  const edges = g.edges.filter(e => e.origin === 'explicit');
  for (const [target, key] of [[l, a], [r, b]]) {
    assert.ok(edges.some(e => e.key === key && e.to === target.id && e.filePath === root && e.kind === 'ref'));
  }
}
for (const [env, body, second] of [
  ['align', tex`a &= 1 \label{eq:a} \\
b &= 2 \label{eq:b}`, 3],
  ['gather', tex`a = 1 \label{eq:a}\\*[3pt]
b = 2 \label{eq:b}`, 3],
  ['alignat', tex`{2}a &= 1&&+3\label{eq:a} \\% ignored \label{fake}\\
  \intertext{By \emph{linearity}}
  b &=2&&-3\label{eq:b}`, 4],
  ['align', tex`a &= \begin{aligned} a + 1 \\ - 2 \end{aligned}\label{eq:a}\\
\text{R\&D} &=4 \notag\\
b &= 2 \label{eq:b}`, 4],
]) await probe('R6 equation row ' + env + ' line ' + second, () => {
  const source = '\\begin{' + env + '}\n' + body + '\n\\end{' + env + '}\n\\eqref{eq:a},\\eqref{eq:b}';
  twoTargets(source, 'eq:a', 'eq:b', 2, second, 'equation');
});
await probe('R6 subequations parent and children', () => {
  const g = graph(tex`\begin{subequations}\label{family}
\begin{align}
x&=1\label{f:a}\\
y&=2\label{f:b}
\end{align}
\end{subequations}
\eqref{family}\eqref{f:a}\eqref{f:b}`, {}, { aux: aux(['family', '3', '7'], ['f:a', '3a', '7'], ['f:b', '3b', '7']) });
  assert.equal(labelled(g,'family')?.number, '3');
  assert.equal(labelled(g,'family')?.kind, 'equation');
  assert.equal(labelled(g,'f:a')?.number, '3a');
  assert.equal(labelled(g,'f:b')?.number, '3b');
});
await probe('R6 structured subfloat contains own title and label', () => twoTargets(tex`\begin{figure*}
\subfloat[Full A\label{fig:a}]{\includegraphics{a}}
\subfloat[Full B\label{fig:b}]{\includegraphics{b}}
\caption{All}\label{fig:all}
\end{figure*}
\ref{fig:a},\ref{fig:b}`, 'fig:a', 'fig:b', 2, 3, 'figure'));
await probe('R6 heading, label, body and captionof pair', () => {
  const g = graph(tex`\section{Measured}
\begin{minipage}{3cm}
\includegraphics{a}
\captionof{figure}[A]{Dose \emph{A}}\label{fig:x}
\end{minipage}
\ref{fig:x}`);
  const n = labelled(g, 'fig:x');
  assert.equal(g.nodes.filter(n => n.kind === 'figure').length, 1);
  assert.equal(n?.title, 'Dose A');
  assert.deepEqual(n?.images, ['a']);
});
await probe('R6 independent captionbox panels', () => twoTargets(tex`\begin{figure}
\subcaptionbox{Left\label{fig:a}}[3cm]{\includegraphics{a}}
\subcaptionbox{Right\label{fig:b}}[3cm]{\includegraphics{b}}
\caption{Both}\label{fig:all}
\end{figure}
\ref{fig:a},\ref{fig:b}`, 'fig:a', 'fig:b', 2, 3, 'figure'));
await probe('R6 shared literature is not a proof relation', () => {
  const g = graph(tex`\begin{lemma}\label{l} X \cite{old}\end{lemma}
\begin{proof}Y \cite{old}\end{proof}`, {}, { bibFiles: [{ filePath: bib, text: biblio }] });
  assert.ok(!g.edges.some(e => e.kind === 'proof' || e.origin === 'inferred'));
  assert.equal(g.edges.filter(e => e.kind === 'cite').length, 2);
});
await probe('R6 proof header comparing a figure', () => {
  const g = graph(tex`\begin{figure}\caption{A}\label{fig:a}\end{figure}
\begin{proof}[Compare Figure~\ref{fig:a}]
Done
\end{proof}`);
  assert.ok(g.edges.some(e => e.key === 'fig:a' && e.kind === 'ref'));
  assert.ok(!g.edges.some(e => e.kind === 'proof'));
});
await probe('R6 caption cite inside subpanel', () => {
  const g = graph(tex`\begin{figure}
\subfloat[Result~\cite{old}\label{fig:a}]{\includegraphics{a}}
\caption{All}\label{fig:all}
\end{figure}`, {}, { bibFiles: [{ filePath: bib, text: biblio }] });
  const child = labelled(g, 'fig:a');
  assert.equal(child?.parentId, labelled(g, 'fig:all')?.id);
  assert.ok(g.edges.some(e => e.key === 'old' && e.kind === 'cite' && e.from === child.id && e.line === 2));
});


await probe('R6 evidence columns on CRLF, with UTF16 astral and nested body', () => {
  const source = tex`\input{notes}
正文 🌱\eqref{eq:d} 及 \cref{fig:l,fig:r}`.replaceAll('\n', '\r\n');
  const lines = tex`\begin{align}
  p &= \text{🍏}\label{eq:c}\\ q&=2\label{eq:d}
\end{align}
\begin{figure*}
 \subfloat[Left\label{fig:l}]{\includegraphics{l}}\quad
 \subfloat[Right\label{fig:r}]{\includegraphics{r}}
 \caption{Total}\label{fig:all}
\end{figure*}`.split('\n');
  const g = graph(source, { [path('notes.tex')]: lines.join('\r\n') });
  for (const [target, cmd] of [['eq:d','eqref'], ['fig:l','cref'], ['fig:r','cref']]) {
    const node = labelled(g, target);
    const edge = g.edges.find(e => e.key === target && e.to === node.id);
    assert.ok(edge);
    assert.equal(edge.line, 2);
    assert.equal(edge.column, source.split('\r\n')[1].indexOf('\\' + cmd) + 1);
    assert.equal(edge.filePath, root);
    assert.equal(node.filePath, path('notes.tex'));
    const site = node.labelSites.find(s => s.key === target);
    const line = lines.findIndex(s => s.includes('\\label{' + target + '}'));
    assert.equal(site.line, line + 1);
    assert.equal(site.column, lines[line].indexOf('\\label{' + target + '}') + 1);
  }
});
await probe('R6 figure caption and label imported from another source file', () => {
  const source = tex`\begin{figure}
\input{panels}
\end{figure}
\ref{fig:ex}`;
  const g = graph(source, { [path('panels.tex')]: tex`\includegraphics{ex}
\caption{Experiment}
\label{fig:ex}` });
  const node = labelled(g, 'fig:ex');
  assert.equal(node?.title, 'Experiment');
  assert.equal(node.kind, 'figure');
  const site = node.labelSites.find(s => s.key === 'fig:ex');
  assert.equal(site.filePath ?? node.filePath, path('panels.tex'));
  assert.equal(site.line, 3);
  assert.equal(site.column, 1);
});
await probe('R6 two table counters within one outer float', () => {
  const raw = tex`\begin{table*}
\begin{minipage}{.45\linewidth}
\caption{Means}\label{tab:means}
\begin{tabular}{lr} A & 38 \end{tabular}
\end{minipage}\hfill
\begin{minipage}{.45\linewidth}
\caption{Medians}\label{tab:medians}
\begin{tabular}{lr} A & 35 \end{tabular}
\end{minipage}
\end{table*}
\ref{tab:means} \ref{tab:medians}`;
  const g = graph(raw, {}, { aux: aux(['tab:means', '1', '1'], ['tab:medians', '2', '1']) });
  assert.equal(labelled(g,'tab:means')?.title, 'Means');
  assert.equal(labelled(g,'tab:medians')?.title, 'Medians');
  assert.equal(labelled(g,'tab:means')?.number, '1');
  assert.equal(labelled(g,'tab:medians')?.number, '2');
});
await probe('R6 subtable identifies local reference origin', () => {
  const g = graph(tex`\begin{equation}R=1\label{eq:r}\end{equation}
\begin{table}
  \begin{subtable}{.4\linewidth}
    \caption{As in \eqref{eq:r}}\label{tab:l}
    \begin{tabular}{lr} A & 3 \end{tabular}
  \end{subtable}
  \caption{Summary}\label{tab:s}
\end{table}
\ref{tab:l}`);
  const left = labelled(g, 'tab:l');
  assert.equal(left?.parentId, labelled(g,'tab:s')?.id);
  assert.ok(g.edges.some(e => e.key === 'eq:r' && e.from === left.id && e.line === 4));
});
await probe('R6 multi-line caption does not relabel current subfigure', () => {
  const g = graph(tex`\begin{figure}
\subfloat[First\label{a}]{\includegraphics{x}}
\subfloat[Second\label{b}]{\includegraphics{y}}
\caption{Compare
   \ref{a} and \ref{b}}\label{all}
\end{figure}`);
  const parent = labelled(g, 'all');
  const edges = g.edges.filter(e => e.kind === 'ref');
  assert.equal(edges.length, 2);
  assert.ok(edges.every(e => e.from === parent.id && e.line === 5));
  assert.deepEqual(edges.map(e => e.column), [4, 16]);
});
await probe('R6 biblatex volume with textual prefix', () => {
  const g = graph(tex`\section{History}
\tvolcite[see]{2}[p.~13]{old}`, {}, { bibFiles: [{ filePath: bib, text: biblio }] });
  assert.ok(g.edges.some(e => e.key === 'old' && e.kind === 'cite' && e.line === 2));
  assert.ok(g.unresolved.every(e => e.key !== '2'));
});


const legacy = load('visual/tableEditor');
const tikz = load('visual/tikzWorkbench');
const tableText = tex`\begin{table*}[t]
\centering
\caption{Two samples}
\label{tab:main}
\begin{tabular}{lr}
A & 12 \\[4pt]
B & 13 \\
\end{tabular}
\end{table*}`;
const cases = [
  ['star and skip', tableText],
  ['nested caption and notes', tableText.replace('Two samples',tex`Effect of \textbf{A} on {B}`).replace('B & 13',tex`B\footnote{Result} & 13`)],
  ['merged group', tableText.replace('A & 12',tex`\multicolumn{2}{c}{Group}`)],
  ['comments and escaped separators', tableText.replace('A & 12',tex`R\&D  & 12 % \hline \label{bad} & \\
`).replaceAll('\n','\r\n')],
  ['custom row rule and SI units', tableText.replace('{lr}','{lS[table-format=2.1]}').replace('B &',tex`\cmidrule(lr){1-2} B &`)],
  ['literal macro and independent numeric field', tableText.replace('A & 12',tex`\groupName{Case \%} & 12`)],
  ['serialized makecell', tableText.replace('A & 12',tex`\makecell{Sample \\ Group} & 12`)],
  ['first column color', tableText.replace('B & 13',tex`\rowcolor{gray!10} B & \cellcolor{gray!20}13`)],
];
for (const [name, source] of cases) {
  await probe('R1 round trip ' + name, () => {
    const result = legacy.parseExistingTabular(source);
    assert.ok(result, name);
    const opts = { ...result, wrapTableEnv: false, escapeCells: false };
    assert.equal(legacy.generateLatexTable(opts), source);
    assert.equal(legacy.formatBooktabsLatex(opts), source);
    const entry = result.rows.at(-1);
    assert.equal(entry.at(-1), '13');
    entry[entry.length - 1] = '19';
    assert.equal(legacy.generateLatexTable(opts), source.replace('13', '19'));
  });
}
await probe('R1 short title, title, whitespace, untouched comments', () => {
  const raw = tableText.replace('\\caption{Two samples}', tex`\caption[ A \textbf{B} ]{ 两组 \textbf{比较} } % \label{fake}`);
  const next = tex`组间 \textbf{差异}`;
  const parsed = legacy.parseExistingTabular(raw);
  assert.ok(parsed);
  assert.equal(legacy.generateLatexTable({ ...parsed, caption: next, escapeCells: false, wrapTableEnv: true }),
    raw.replace(tex`两组 \textbf{比较}`, next));
});
await probe('R1 unsafe insertion not allowed to split cells', () => {
  const parsed = legacy.parseExistingTabular(tableText);
  assert.ok(parsed);
  parsed.rows[1][0] = tex`\end{tabular}& injected \begin{tabular}{ll}`;
  assert.throws(() => legacy.generateLatexTable({ ...parsed, escapeCells: false, wrapTableEnv: true }));
  return refused;
});
await probe('R1 existing unknown nested grid cannot be flattened', () => {
  const raw = tableText.replace('A & 12', tex`\begin{tabular}{cc} a&b\\ c&d \end{tabular} &12`);
  const parsed = legacy.parseExistingTabular(raw);
  if (!parsed) return refused;
  assert.equal(legacy.generateLatexTable({ ...parsed, escapeCells: false, wrapTableEnv: true }), raw);
});
await probe('R1 read-only custom column remains unchanged', () => {
  const raw = tableText.replace('{lr}','{Y{2.2cm}r}');
  const parsed = legacy.parseExistingTabular(raw);
  if (!parsed) return refused;
  assert.equal(legacy.generateLatexTable({ ...parsed, escapeCells: false, wrapTableEnv: true }), raw);
});
if (hasTable) {
  const { EditorState } = require('@codemirror/state');
  const { history, undo, redo } = require('@codemirror/commands');
  const doc = 'Preamble\n' + tableText + '\nEpilogue';
  const base = 'Preamble\n'.length;
  const target = tableText.indexOf('13');
  const patch = table.patchTableSource(table.parseTableSource(tableText), [
    { from: target, to: target + 2, insert: '8.17' },
  ]);
  function state(additional = []) {
    const view = {
      state: EditorState.create({ doc, extensions: [history(), ...additional] }),
      focus() {},
      dispatch(tx) { view.state = tx.state; },
    };
    return view;
  }
  await probe('R1 actual CodeMirror edit -> undo -> redo, stale rejection', () => {
    const view = state();
    assert.ok(legacy.applyTablePatch(view, base, tableText, patch));
    assert.equal(view.state.doc.toString(), doc.replace('13', '8.17'));
    assert.ok(undo(view));
    assert.equal(view.state.doc.toString(), doc);
    assert.ok(redo(view));
    assert.equal(view.state.doc.toString(), doc.replace('13', '8.17'));
    assert.equal(legacy.applyTablePatch(view, base, tableText, patch), false);
    assert.equal(view.state.doc.toString(), doc.replace('13','8.17'));
  });
  await probe('R1 transaction filter must not silently edit adjacent text', () => {
    const filter = EditorState.transactionFilter.of(tr => [tr, { changes: { from: 0, to: 1, insert: 'X' } }]);
    const view = state([filter]);
    assert.equal(legacy.applyTablePatch(view, base, tableText, patch), false);
    assert.equal(view.state.doc.toString(), doc);
    return refused;
  });
  await probe('R1 malformed plan must not touch a neighbor outside the table', () => {
    const view = state();
    const spill = tableText.length + 1;
    const malformed = { ...patch, changes: [...patch.changes, { from: spill, to: spill + 1, insert: 'X' }] };
    assert.equal(legacy.applyTablePatch(view, base, tableText, malformed), false);
    assert.equal(view.state.doc.toString(), doc);
    return refused;
  });
  await probe('R1 keep arguments from consuming an alignment separator', () => {
    const offset = tableText.indexOf('A &');
    const plan = table.patchTableSource(table.parseTableSource(tableText), [
      { from: offset, to: offset + 1, insert: tex`\textbf` },
    ]);
    assert.equal(plan, null);
    return refused;
  });
  await probe('R1 no phantom row first field when TeX consumes commented spacing', () => {
    const raw = tableText.replace('\\\\[4pt]', '\\\\% after separator\n[4pt]');
    const model = table.parseTableSource(raw);
    if (!table.canEditTable(model)) return refused;
    const cell = model.rows[1].cells[0];
    assert.equal(table.tableText(model, cell), 'B');
    const plan = table.patchTableSource(model, [{ from: cell.from, to: cell.to, insert: 'Z' }]);
    assert.equal(plan?.latex, raw.replace('B &', 'Z &'));
  });
}
await probe('R2 nested formula cell does not alter labels or spacing', () => {
  const raw = tex`\begin{align}
x &= \frac{1}{2} \label{eq:x}\\[.5em]
y &= 4 \tag*{Z}\label{eq:y}
\end{align}`;
  const parsed = formula.parseExistingFormulaEnv(raw);
  assert.ok(parsed);
  assert.equal(formula.buildFormulaLatex(parsed.env, parsed.rows, false), raw);
  parsed.rows[1][1] = '= 5';
  assert.equal(formula.buildFormulaLatex(parsed.env, parsed.rows, false), raw.replace('= 4', '= 5'));
});
await probe('R2 commented spacing belongs to the row separator', () => {
  const raw = tex`\begin{cases}
 A & B\\% do not delete
 [3pt] C & D
\end{cases}`;
  const parsed = formula.parseExistingFormulaEnv(raw);
  if (!parsed) return refused;
  parsed.rows[1][0] = 'Z';
  assert.equal(formula.buildFormulaLatex(parsed.env, parsed.rows, false), raw.replace('C &', 'Z &'));
});
await probe('R2 unsupported nested matrix cannot be flattened', () => {
  const raw = tex`\begin{align}a &= \begin{matrix}a&b\\c&d\end{matrix} \label{eq:main} \end{align}`;
  const parsed = formula.parseExistingFormulaEnv(raw);
  if (!parsed) return refused;
  assert.equal(formula.buildFormulaLatex(parsed.env, parsed.rows, false), raw);
});
const figureRaw = tex`\begin{figure*}[t] % keep
\begin{subfigure}{.7\linewidth}\includegraphics{first.png}\caption{\textbf{A}}\label{fig:one}\end{subfigure}
\begin{subfigure}{.25\linewidth}\includegraphics[width=\linewidth]{second.png}\caption{B}\label{fig:two}\end{subfigure}
\caption{Two groups}\label{fig:both}
\end{figure*}`;
await probe('R2 replace selected path with prior relative path cached', () => {
  const parsed = figure.parseExistingFigureEnv(figureRaw);
  assert.equal(parsed.readOnly, false);
  assert.equal(figure.buildMultiFigureLatex(parsed), figureRaw);
  parsed.entries[1].srcPath = '实验图/上层.png';
  assert.equal(figure.buildMultiFigureLatex(parsed), figureRaw.replace('second.png','实验图/上层.png'));
});
await probe('R2 keep caption, short title, width, labels', () => {
  const raw = figureRaw.replace('\\caption{B}', '\\caption[B]{B, \\emph{right}}').replaceAll('\n','\r\n');
  const parsed = figure.parseExistingFigureEnv(raw);
  assert.equal(figure.buildMultiFigureLatex(parsed), raw);
  parsed.entries[1].caption = tex`$B$ and \emph{right}`;
  assert.equal(figure.buildMultiFigureLatex(parsed), raw.replace('B, \\emph{right}', parsed.entries[1].caption));
});
await probe('R2 do not present trim with forced clip=false as an image crop', () => {
  const raw = figureRaw.replace('width=', 'clip=false,width=');
  const parsed = figure.parseExistingFigureEnv(raw);
  if (parsed.readOnly) return refused;
  parsed.entries[1].trim = '2 3 4 5';
  assert.throws(() => figure.buildMultiFigureLatex(parsed), figure.FigureEditError);
  return refused;
});
await probe('R2 TikZ and PGFPlots unknown instructions survive', () => {
  const raw = tex`\begin{tikzpicture}
  \coordinate (A) at (2,3); % keep
  \begin{axis}[samples=80]
  \addplot {sin(deg(x))};
  \end{axis}
\end{tikzpicture}`;
  const scene = tikz.parseExistingTikz(raw);
  if (!scene) return refused;
  assert.equal(tikz.generateTikzSource(scene), raw);
});


if (process.argv.includes('--verify-tex')) {
  await probe('R1/R2/R3/R5/R6 independent pdfLaTeX/BibTeX oracle', async () => {
    // Only these literals are compiled. Never compile supplied manuscripts.
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'TeXline-oracle-'));
    console.log('Synthetic source, logs, auxiliary files and PDFs retained at', dir);
    const chapter = path('chapters/estimates.tex');
    const panels = path('panels.tex');
    const display = tex`\begin{align}
a &= 1 \label{eq:a}\\[2pt]
b &= 2 \label{eq:b}
\end{align}`;
    const grid = tableText
      .replace('Two samples', tex`Sample \textbf{means} by group`)
      .replace('A & 12', 'Alpha & 12')
      .replace('B & 13', 'Beta & 13')
      .replace('\\\\[4pt]', '\\\\[4pt] % note & fake \\\\');
    const pair = figureRaw
      .replace('first.png', 'example-image-a.pdf').replace('second.png', 'example-image-b.pdf')
      .replace(tex`\includegraphics{`, tex`\includegraphics[width=\linewidth]{`);
    const baseline = {
      [root]: tex`\documentclass[twocolumn]{article}
\usepackage{amsmath,graphicx,subcaption,import}
\newcommand{\prior}{\cite{old}}
\begin{document}
\section{Reading}
Reference \prior{} and \cite{old}. See \eqref{eq:b},
Table~\ref{tab:main}, and Figure~\ref{fig:two}.
\inputfrom{chapters/}{estimates.tex}
\input{panels}
\bibliographystyle{plain}
\bibliography{ref}
\end{document}`,
      [chapter]: [tex`\section{Estimates}\label{sec:results}`, tex`\setcounter{equation}{16}`,
        display, grid, tex`\cite{old}`].join('\n'),
      [panels]: pair,
      [bib]: tex`@misc{old,
  title={{Synthetic fixture only}},
  note={old, a literal word to preserve}
}`,
    };
    function evaluate(stage, files) {
      const cwd = join(dir, stage);
      mkdirSync(join(cwd, 'chapters'), { recursive: true });
      for (const [filePath, source] of Object.entries(files)) {
        writeFileSync(join(cwd, filePath.slice(path('').length)), source.replaceAll('\n','\r\n'));
      }
      const execute = (name, args, log) => {
        const stdout = execFileSync(name, args, {
          cwd, windowsHide: true, timeout: 60_000, maxBuffer: 4_194_304,
          stdio: ['ignore','pipe','pipe'],
        });
        writeFileSync(join(cwd, log + '.txt'), stdout);
      };
      const options = ['-no-shell-escape', '-interaction=nonstopmode', '-file-line-error',
        '-halt-on-error', '-synctex=1', 'main.tex'];
      execute('pdflatex', options, 'pdflatex-1');
      execute('bibtex', ['main'], 'bibtex');
      execute('pdflatex', options, 'pdflatex-2');
      execute('pdflatex', options, 'pdflatex-3');
      execute('pdftotext', ['-layout','-enc','UTF-8','main.pdf','paper.txt'], 'pdf-extraction');
      const read = name => readFileSync(join(cwd, name), 'utf8');
      for (const [filePath, source] of Object.entries(files)) {
        assert.equal(read(filePath.slice(path('').length)), source.replaceAll('\n','\r\n'));
      }
      const output = read('main.log');
      assert.doesNotMatch(output, /undefined references|multiply defined|LaTeX Warning: (?:Citation|Reference)/);
      const auxText = read('main.aux');
      const numbers = new Map();
      for (const m of auxText.matchAll(/\\newlabel\{([^{}]+)\}\{\{([^{}]*)\}\{(\d+)\}/g)) {
        numbers.set(m[1], { numberText: m[2], pageText: m[3] });
      }
      const pdf = read('paper.txt').replace(/\s+/g, ' ');
      assert.match(pdf, /Estimates/);
      assert.match(pdf, /Alpha 12/);
      assert.match(pdf, stage === 'patched' ? /Beta 19/ : /Beta 13/);
      assert.match(pdf, stage === 'patched' ? /b\s*=\s*5\s*\(18\)/ : /b\s*=\s*2\s*\(18\)/);
      assert.match(pdf, stage === 'patched' ? /Revised groups/ : /Two groups/);
      assert.match(pdf, /Synthetic fixture only/);
      const key = stage === 'patched' ? 'new' : 'old';
      assert.deepEqual(Array.from(auxText.matchAll(/\\citation\{([^{}]*)\}/g), m => m[1]), [key, key, key]);
      assert.ok(read('main.bbl').includes('\\bibitem{' + key + '}'));
      assert.ok(read('main.bbl').includes('old, a literal word to preserve'));
      assert.equal(numbers.get('eq:a')?.numberText, '17');
      assert.equal(numbers.get('eq:b')?.numberText, '18');
      console.log(stage, 'real PDF + AUX + BBL verified', JSON.stringify([...numbers]));
      const index = graph(files[root], { [chapter]: files[chapter], [panels]: files[panels] }, {
        bibFiles: [{ filePath: bib, text: files[bib] }], aux: numbers,
      });
      for (const id of ['eq:a','eq:b','tab:main','fig:one','fig:two','fig:both','sec:results']) {
        const expected = numbers.get(id);
        assert.ok(expected, 'missing .aux key ' + id);
        assert.equal(labelled(index,id)?.number, expected.numberText, id);
        assert.equal(labelled(index,id)?.page, expected.pageText, id);
        assert.equal(labelled(index,id)?.filePath, id.startsWith('fig:') ? panels : chapter);
      }
      assert.equal(index.unresolved.length, 0);
      return { numbers, pdf: read('paper.txt') };
    }
    const initial = evaluate('original', baseline);
    assert.ok(hasTable, 'selective table editing unavailable');
    const edit = legacy.parseExistingTabular(grid);
    const expression = formula.parseExistingFormulaEnv(display);
    const photos = figure.parseExistingFigureEnv(pair);
    const rebuild = () => ({
      ...baseline,
      [chapter]: baseline[chapter]
        .replace(display, formula.buildFormulaLatex(expression.env, expression.rows, false))
        .replace(grid, legacy.generateLatexTable({ ...edit, wrapTableEnv: true, escapeCells: false })),
      [panels]: figure.buildMultiFigureLatex(photos),
    });
    assert.deepEqual(rebuild(), baseline);
    assert.deepEqual(evaluate('unchanged', rebuild()), initial);
    edit.rows[1][1] = '19';
    expression.rows[1][1] = '= 5';
    photos.mainCaption = 'Revised groups';
    const next = rebuild();
    const plan = await planBibRename(root, bib, 'old', async filePath => ({ filePath, text: next[filePath] }));
    for (const { filePath, spans } of plan.targets) {
      for (const { from, to } of spans.slice().reverse()) {
        next[filePath] = next[filePath].slice(0, from) + 'new' + next[filePath].slice(to);
      }
    }
    assert.deepEqual(next, {
      [root]: baseline[root].replaceAll('\\cite{old}', '\\cite{new}'),
      [chapter]: baseline[chapter].replace('b &= 2','b &= 5').replace('Beta & 13','Beta & 19')
        .replace('\\cite{old}', '\\cite{new}'),
      [panels]: pair.replace('Two groups','Revised groups'),
      [bib]: baseline[bib].replace('@misc{old,', '@misc{new,'),
    });
    assert.deepEqual(evaluate('patched', next).numbers, initial.numbers);
  });
}


await probe('R3 e-TeX inverted condition must not strand a live reference', () => rename(tex`\unless\iffalse\cite{«key»}\else\cite{old}\fi`,
  {}, undefined, true));
await probe('R3 a legal control word escaped by TeX character notation is unresolved', () => rename(tex`\ci^^74e{«key»}`, {}, undefined, true));
await probe('R5 ambiguous repeated descendants must not be certified unique', () => {
  const g = graph(tex`\input{index}\input{index}\ref{dup}`, {
    [path('index.tex')]: tex`\input{formula}`,
    [path('formula.tex')]: tex`\begin{equation}\label{dup}x=1\end{equation}`,
  });
  assert.ok(g.unresolved.some(e => e.key === 'dup' && e.reason === 'ambiguous'));
  assert.ok(!g.edges.some(e => e.key === 'dup' && e.origin === 'explicit'));
});
await probe('R5 e-TeX inverted condition must not select the opposite chapter', () => {
  const g = graph(tex`\unless\iftrue\input{discard}\else\input{actual}\fi`, {
    [path('discard.tex')]: tex`\section{Discard}\label{discard}`,
    [path('actual.tex')]: tex`\section{Actual}\label{actual}`,
  });
  if (g.coverage?.complete === false && !labelled(g, 'discard')) return refused;
  assert.ok(labelled(g, 'actual') && !labelled(g, 'discard'));
});
await probe('R5 a label in an excluded chapter is not definitely missing', () => {
  const raw = tex`\includeonly{first}
\begin{document}
\include{first}\include{second}
\end{document}`;
  const files = {
    [path('first.tex')]: tex`\section{First}\ref{later}`,
    [path('second.tex')]: tex`\section{Second}\label{later}`,
  };
  const full = graph(raw, files);
  assert.ok(full.edges.some(e => e.key === 'later' && e.origin === 'explicit'));
  const scoped = graph(raw, files, { scope: 'compile' });
  assert.ok(scoped.coverage.excludedFiles.includes(path('second.tex')));
  assert.equal(labelled(scoped, 'later'), undefined);
  assert.ok(scoped.unresolved.some(e => e.key === 'later' && (e.uncertain || e.reason === 'excluded')));
});


if (hasTable) {
  for (const separator of [tex`\\`,tex`\tabularnewline`]) {
    await probe('R1 ' + separator + ' star and spacing across comments', () => {
      const raw = tableText.replace('\\\\[4pt]\nB', separator + '% keep next\n  * [4pt] B');
      const model = table.parseTableSource(raw);
      if (!table.canEditTable(model)) return refused;
      const cell = model.rows[1].cells[0];
      assert.equal(table.tableText(model, cell), 'B');
      const patched = table.patchTableSource(model, [{ from: cell.from, to: cell.to, insert: 'Z' }]);
      assert.equal(patched?.latex, raw.replace('B &', 'Z &'));
    });
  }
}
if (existsSync(new URL(absolute('features/visual/visualTarget')))) {
  const { visualTarget } = load('visual/visualTarget');
  await probe('R2 adjacent objects choose the opening command under the cursor', () => {
    const second = tableText.replace('tab:main', 'tab:second');
    const hit = visualTarget(tableText + second, tableText.length);
    assert.equal(hit?.span.raw, second);
    assert.equal(hit.span.from, tableText.length);
  });
}

// Independent TeX Live 2023 test (amsmath.sty, math@cr@) confirms that
// spaces before [ make it literal. A TeX line comment removes its newline.
for (const [separator, firstVisible] of [
  [tex`\\*[4pt] `, 'y'],
  [tex`\\% preserve
 *[4pt] `, 'y'],
  [tex`\\% preserve
 * [4pt] `, '[4pt] y'],
  [tex`\\ [0,1] `, '[0,1] y'],
]) await probe('R6 AMS display break ' + JSON.stringify(separator), () => {
  const s = tex`\begin{align}
x &= 1\label{x}` + separator + tex`y &= 2\label{y}
\end{align}`;
  const n = labelled(graph(s), 'y');
  const lines = s.slice(0, s.indexOf(firstVisible + ' &= 2')).split('\n');
  assert.equal(n?.startLine, lines.length);
  assert.equal(n?.startColumn, lines.at(-1).length + 1);
  assert.equal(n?.row, 2);
  assert.ok(n?.snippet?.startsWith(firstVisible + ' &= 2'));
});
await probe('R2 bracket interval is a cell, not a length', () => {
  const s = tex`\begin{align}
x &= 1\label{x}\\ [0,1] &\to [2,3]\label{y}
\end{align}`;
  const parsed = formula.parseExistingFormulaEnv(s);
  if (!parsed) return refused;
  assert.equal(parsed.rows[1][0], '[0,1]');
  parsed.rows[1][0] = '[0,2]';
  assert.equal(formula.buildFormulaLatex(parsed.env, parsed.rows, false), s.replace('[0,1]', '[0,2]'));
});

if (!hasTable || !existsSync(new URL(absolute('features/visual/visualTarget')))) {
  console.error('NOT_RUN missing range-aware table or visual-target module');
  process.exitCode = 1;
}
console.log({ passed, blocked, failed });
if (failed) process.exitCode = 1;
