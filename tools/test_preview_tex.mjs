// Compile the embedded, author-controlled fixture only. Pass a fresh directory
// inside an isolated test copy. No user-supplied TeX, npm hooks or shell escape.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const root = process.argv[2] && resolve(process.argv[2]);
if (!root) throw new Error('Pass a new temporary output directory');
mkdirSync(root);
function load(name, deps = {}) {
  const source = readFileSync(new URL('../src/features/paperMap/' + name + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = {};
  Function('exports', 'require', outputText)(mod, spec => {
    assert.ok(Object.hasOwn(deps, spec), 'unexpected import ' + spec);
    return deps[spec];
  });
  return mod;
}
const scan = load('texScan');
const model = load('objectModel', { './texScan': scan });
const { locateTypesetBox } = load('compiledBox', { '../../bridge/platform': load('../../bridge/platform') });
const { buildPaperGraph } = load('graph', {
  './texScan': scan, './nodeLabel': load('nodeLabel', { '../../ui/i18n': { tr: (_, k) => k } }),
  './bibScan': load('bibScan', { './texScan': scan }),
});
const raw = String.raw`\documentclass{article}
\usepackage{booktabs,threeparttable,multirow,makecell,siunitx,algorithm2e,listings,pgfplots}
\pgfplotsset{compat=1.17}
\newcommand{\sym}[1]{\textsuperscript{#1}}
\newcommand{\numbersFromFile}{903 & 817}
\begin{document}
\section{Treatment}
OutsideA
\begin{table}[ht]
\centering
\begin{threeparttable}
\caption{Response}\label{tab:treatment}
\begin{tabular}{lrr}
\toprule
\multirow{2}{*}{Group} & \multicolumn{2}{c}{Treatment}\\
\cmidrule(lr){2-3}
& \makecell{Estimate\\(SE)} & \si{\milli\gram\per\litre} \\ \midrule
\multirow{2}{*}{Early} & -0.075\sym{***} & \SI{2.31}{\milli\gram\per\litre}\\
& (0.015) & 2.37\tnote{a}\\
\bottomrule
\end{tabular}
\begin{tablenotes}\item[a] Secondary outcome\end{tablenotes}
\end{threeparttable}
\end{table}
OutsideB
\clearpage
\section{Field study}
OutsideC
\begin{figure}[ht]
\centering
\begin{tikzpicture}
\begin{axis}[width=6cm,height=4cm,xlabel={Distance},ylabel={Flux}]
\addplot coordinates {(0,1) (1,3) (2,4)};
\node at (axis cs:1.1,1.8){Marker17};
\end{axis}
\end{tikzpicture}
\caption{Sites}\label{fig:sites}
\end{figure}
OutsideD
\clearpage
\section{Model}
\begin{algorithm}[H]
\caption{Select \textbf{a \emph{sample}}}\label{alg:test}
\KwIn{$x$}\For{$i=1,\ldots,n$}{\If{$x_i>0$}{$z\gets z\;+\;x_i$\;}\Return{$z$}\;}
\KwOut{$z$}
\end{algorithm}
\begin{lstlisting}[language=Python,caption={Remainder [trial]},label=lst:test,basicstyle=\ttfamily]
def value(x):
    return x % 7
\end{lstlisting}
\clearpage
\section{Dynamic}
\begin{table}[ht]
\centering
\caption{Macro data}\label{tab:dynamic}
\begin{tabular}{lrr}
Group & March & April\\ \midrule
North & \numbersFromFile \\
\end{tabular}
\end{table}
\end{document}
`;
const filePath = join(root, 'main.tex');
writeFileSync(filePath, raw, 'utf8');
function run(exe, ...args) {
  return execFileSync(exe, args.map(String), { cwd:root, windowsHide:true, timeout:90000, encoding:'utf8' });
}
const compile = ['-no-shell-escape','-synctex=1','-halt-on-error','-file-line-error','-interaction=nonstopmode','main.tex'];
console.log(run('pdflatex', '--version').split('\n')[0]);
for (let i = 1; i <= 2; ++i) writeFileSync(join(root,'run-' + i + '.txt'), run('pdflatex', ...compile));
assert.equal(readFileSync(filePath,'utf8'), raw);
const log = readFileSync(join(root,'main.log'),'utf8');
assert.doesNotMatch(log, /(?:undefined references|multiply defined|Overfull \\[hv]box|Missing character)/i);
const graph = buildPaperGraph({files:[{filePath, text:raw}], rootPath:filePath, lang:'en'});
const aux = readFileSync(join(root,'main.aux'),'utf8');
const sync = readFileSync(join(root,'main.synctex.gz'));
function extract(page, box) {
  const crop = box ? ['-x',Math.floor(box.x),'-y',Math.floor(box.y),'-W',Math.ceil(box.width),'-H',Math.ceil(box.height)] : [];
  return run('pdftotext', '-layout','-enc','UTF-8','-r',72,'-f',page,'-l',page,...crop,'main.pdf','-');
}
for (const [label, kind, page, words] of [
  ['tab:treatment','table',1,['0.075','2.31','0.015','2.37','Secondary outcome']],
  ['fig:sites','figure',2,['Marker17','Distance','Flux']],
  ['alg:test','algorithm',3,['Select','sample']],
  ['lst:test','code',3,['value','return','7']],
  ['tab:dynamic','table',4,['903','817']],
]) {
  const node = graph.nodes.find(n => n.label === label);
  assert.equal(node?.kind, kind, label);
  const record = aux.split('\n').find(s => s.startsWith('\\newlabel{' + label + '}'));
  assert.ok(record?.includes('}{' + page + '}'), record);
  assert.ok(raw.includes(node.snippet), label);
  const body = extract(page);
  for (const word of words) assert.ok(body.includes(word), word + ' missing from page ' + page);
  console.log(label, kind, 'page', page, 'lines', node.startLine, node.endLine);
  if (kind === 'table' || kind === 'figure') {
    const box = await locateTypesetBox(sync,true,node,filePath,new AbortController().signal);
    assert.equal(box?.page,page,'SyncTeX: ' + label);
    const cropped = extract(page,box);
    console.log('crop',box, cropped.trim());
    for (const word of words) assert.ok(cropped.includes(word), word + ' missing from crop ' + label);
    assert.doesNotMatch(cropped,/Outside[A-D]/);
  }
  if (label === 'tab:treatment') {
    const table = model.previewTable(node.snippet,8,8);
    assert.deepEqual(table.rows.slice(2).map(r => r.map(c => [c.column, model.plainTex(c.text)])),
      [[[0,'Early'],[1,'-0.075***'],[2,'2.31 mg/L']],[[1,'(0.015)'],[2,'2.37[a]']]]);
  } else if (label === 'tab:dynamic') assert.equal(model.previewTable(node.snippet,8,8),null);
  else if (kind === 'algorithm') assert.deepEqual(model.algorithmExcerpt(node.snippet).map(row=>row.indent), [0,0,1,2,1,0]);
  else if (kind === 'code') assert.deepEqual(model.codeExcerpt(node.snippet), ['def value(x):','    return x % 7']);
}
console.log('PASS manually annotated fixture: 4 pages, 5 labels, 3 SyncTeX crops, actual PDF text and 4 structural checks');
