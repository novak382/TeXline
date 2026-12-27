import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Synthetic snapshots only. Exercise the same parser as the app and MCP,
// without compiling the host, loading graphics or reading a user's project.
async function load(source) {
  const js = await build({
    entryPoints: [fileURLToPath(new URL(source, import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22',
  });
  return import('data:text/javascript;base64,' + Buffer.from(js.outputFiles[0].contents).toString('base64'));
}
const { buildPaperGraph } = await load('../src/features/paperMap/graph.ts');
const tex = String.raw;
const rootPath = '/sample/article.tex';
let runs = 0;
function scan(text, bib = '', aux) {
  const paper = buildPaperGraph({
    lang: 'zh', rootPath, aux, files: [{ filePath: rootPath, text }],
    bibFiles: bib ? [{ filePath: '/sample/catalogue.bib', text: bib }] : [],
  });
  assert.equal(paper.truncated, false);
  assert.deepEqual(paper.unresolved, []);
  const ids = new Set(paper.nodes.map(n => n.id));
  for (const n of paper.nodes) {
    if (n.parentId) assert.ok(ids.has(n.parentId));
    assert.ok(n.startLine >= 1 && n.endLine >= n.startLine);
  }
  for (const e of paper.edges) {
    assert.ok(ids.has(e.from) && ids.has(e.to));
    assert.equal(e.origin, e.kind === 'contains' ? 'structural' : 'explicit');
  }
  runs++;
  return {
    kind: kind => paper.nodes.filter(n => n.kind === kind),
    target: key => paper.nodes.find(n => n.labels?.includes(key) || key === n.key),
    edges: paper.edges.filter(e => e.origin === 'explicit'),
  };
}
function check(g, key, kind, title) {
  const n = g.target(key);
  assert.equal(n?.kind, kind, key);
  if (title) assert.equal(n.title, title, key);
  assert.ok(g.edges.some(e => e.to === n.id && e.key === key), key);
  return n;
}

// Float wrappers and their grids describe one physical object. Keep the
// original environment and complete source, including booktabs commands.
for (const [name, spec] of [
  ['tabular', '{lr}'], ['tabular*', '{\\linewidth}{lr}'], ['tabularx', '{\\linewidth}{Xr}'],
  ['tabulary', '{\\linewidth}{Lr}'], ['tblr', '{colspec={Xr}}'], ['talltblr', '{colspec={Xr}}'],
  ['NiceTabular', '{lr}'], ['tabu', '{lr}'], ['xtabular', '{lr}'], ['supertabular', '{lr}'],
]) {
  const grid = '\\begin{' + name + '}' + spec + tex`\toprule Site & Count \\ \midrule A & 12 \\ \bottomrule` +
    '\\end{' + name + '}';
  for (const outer of ['table*', 'wraptable', 'sidewaystable', 'SCtable', 'margintable']) {
    const fixture = '\\begin{' + outer + '}' + (outer === 'wraptable' ? '{r}{.5\\linewidth}' : '') +
      tex`\begin{threeparttable}` + grid + tex`\caption{物种丰度}\label{samples}\end{threeparttable}` +
      '\\end{' + outer + '}\\ref{samples}';
    const g = scan(fixture);
    const n = check(g, 'samples', 'table', '物种丰度');
    assert.equal(n.env, outer);
    assert.ok(n.snippet.includes(grid));
    assert.equal(g.kind('table').length, 1);
  }
}
for (const env of ['longtable', 'xltabular', 'longtabu']) {
  const g = scan('\\begin{' + env + '}' + (env === 'xltabular' ? '{\\linewidth}' : '') +
    tex`{lr}\caption{基线特征}\label{baseline}\\
年龄&例数\\\endfirsthead
\caption[]{基线特征（续）}\\ 年龄&例数\\\endhead
18--25 & 16 \\` + '\\end{' + env + '}\\ref{baseline}');
  check(g, 'baseline', 'table', '基线特征');
  assert.equal(g.kind('table').length, 1);
}
{
  const g = scan(tex`\begin{longtblr}[
    entry={short, label=ghost}, caption={Follow-up, 6 months}, label={tab:f}
  ]{colspec={Xr}} Visit & N \\ A & 8 \\\end{longtblr}
  \begin{table}\begin{tblr}[label=none]{colspec={lr}} A&9\\\end{tblr}
  \caption{Nested}\label{tab:n}\end{table}
  \Cref{tab:f,tab:n}`);
  assert.deepEqual(check(g, 'tab:f', 'table', 'Follow-up, 6 months').labels, ['tab:f']);
  assert.deepEqual(check(g, 'tab:n', 'table', 'Nested').labels, ['tab:n']);
  assert.equal(g.kind('table').length, 2);
}
{
  const g = scan(tex`\section{自然样地}
  \begin{figure*}
   \subcaptionbox{林冠\label{fig:a}}[.4\linewidth][c]{\includegraphics[page=2]{tree.pdf}}
   \subfloat[Plot][断面\label{fig:b}]{\includegraphics{layer.png}}
   \begin{minipage}{.2\linewidth}
   \includegraphics{site.png}
   \subcaption{样地}\label{fig:c}
   \end{minipage}
   \caption{森林结构}\label{fig:all}
  \end{figure*}
  \cref{fig:all,fig:a,fig:b,fig:c}`);
  const all = check(g, 'fig:all', 'figure', '森林结构');
  assert.equal(g.kind('figure').length, 4);
  assert.deepEqual(all.images, ['tree.pdf', 'layer.png', 'site.png']);
  for (const [id, title, name] of [['a', '林冠', 'tree.pdf'], ['b', '断面', 'layer.png'], ['c', '样地', 'site.png']]) {
    const child = check(g, 'fig:' + id, 'figure', title);
    assert.equal(child.parentId, all.id);
    assert.deepEqual(child.images, [name]);
    assert.ok(child.snippet.includes(name));
  }
  assert.equal(g.target('fig:c').startLine, 6);
}
{
  const panels = Array.from({ length: 12 }, (_, i) => '\\includegraphics{plot' + i + '.png}').join('');
  const g = scan('\\begin{figure}' + panels + '\\caption{Grid}\\label{plots}\\end{figure}\\ref{plots}');
  const n = check(g, 'plots', 'figure', 'Grid');
  assert.equal(n.images.length, 9);
  assert.ok(n.snippet.includes('plot11.png'));
}
{
  const g = scan(tex`\begin{frame}<1->[fragile,label=slide]{观察方法}
  \includegraphics<1->[page=2]{image.pdf}% graphic
  \captionof{figure}{叶片}\label{leaf}
  \captionof{table}{指标}\label{metric}
  \centering\begin{tabular}{cl}x&y\\\end{tabular}
  \end{frame}
  \cref{slide,leaf,metric}`);
  const slide = check(g, 'slide', 'section', '观察方法');
  const leaf = check(g, 'leaf', 'figure', '叶片');
  const metric = check(g, 'metric', 'table', '指标');
  assert.deepEqual(leaf.images, ['image.pdf']);
  assert.equal(leaf.parentId, slide.id);
  assert.equal(metric.parentId, slide.id);
  assert.match(metric.snippet, /begin\{tabular\}/);
  assert.equal(g.kind('table').length, 1);
  assert.equal(g.kind('figure').length, 1);
}
{
  const g = scan(tex`\begin{frame}<2->[<+->][t,label=slide]
  \frametitle<2->{Transport}
  \begin{table}
  \begin{minipage}{.4\linewidth}
  \begin{tabular}{lr}Route & Duration \\ A & 10 \\\end{tabular}
  \subcaption{Upstream}\label[subtable]{up}
  \end{minipage}
  \caption{Times}\label{times}
  \end{table}
  \end{frame}
  \Cref{slide,up,times}`);
  check(g, 'slide', 'section', 'Transport');
  const sub = check(g, 'up', 'table', 'Upstream');
  assert.match(sub.snippet, /Route & Duration/);
  assert.equal(sub.startLine, 5);
  assert.equal(sub.parentId, check(g, 'times', 'table', 'Times').id);
}
{
  const g = scan(tex`\captionof{figure}{岩层}\label{strata}\includesvg{strata}
  \begin{tabular}{lr}Core & \begin{tabular}{lr}A&3\end{tabular}\\\end{tabular}
  \captionof{table}{取样}\label{core}
  \includegraphics{other.png} Unrelated text.
  \captionof{figure}{另图}\label{other}
  \cref{strata,core,other}`);
  assert.deepEqual(check(g, 'strata', 'figure', '岩层').images, ['strata']);
  assert.match(check(g, 'core', 'table', '取样').snippet, /end\{tabular\}.*\n.*captionof/);
  assert.equal(check(g, 'other', 'figure', '另图').images, undefined);
  assert.equal(g.kind('table').length, 1);
  assert.equal(g.kind('figure').length, 3);
}
{
  const g = scan(tex`\DeclareFloatingEnvironment[name={反应示意}]{scheme}
  \begin{scheme}
    \schemestart \chemfig{H-O-H} \schemestop
    \caption{\ce{H2O} 的结构}\label{water}
  \end{scheme}
  \begin{reaction}2 H2 + O2 -> 2 H2O\label{rx}\end{reaction}
  \begin{figure}\begin{tikzpicture}\begin{axis}\addplot{x};\end{axis}\end{tikzpicture}
  \caption{Calibration}\label{cal}\end{figure}
  \begin{circuitikz}\draw (0,0) to[R] (1,0);\end{circuitikz}
  \captionof{figure}{Circuit}\label{ckt}
  \Cref{water,rx,cal,ckt}`);
  assert.equal(check(g, 'water', 'figure', 'H2O 的结构').displayKind, '反应示意');
  check(g, 'rx', 'equation');
  check(g, 'cal', 'figure', 'Calibration');
  check(g, 'ckt', 'figure', 'Circuit');
  assert.equal(g.kind('figure').length, 3);
}
{
  const g = scan(tex`\begin{algorithm}\caption{Sampling}\label{sampler}
  \begin{algorithmic}\State x\end{algorithmic}\end{algorithm}
  \begin{algorithm2e}\caption{Filter}\label{filter}\KwIn{x}\end{algorithm2e}
  \begin{listing}\begin{minted}{text}
  \cite{not-live} \begin{figure} \label{fake}
  \end{minted}
  \caption{Literal}\label{literal}\end{listing}
  \begin{lstlisting}[caption={Title, label=fake},label={code},style={x,label=ghost}]
  \ref{ghost}\end{lstlisting}
  \cref{sampler,filter,literal,code}`);
  check(g, 'sampler', 'algorithm', 'Sampling');
  check(g, 'filter', 'algorithm', 'Filter');
  check(g, 'literal', 'code', 'Literal');
  check(g, 'code', 'code', 'Title, label=fake');
  assert.equal(g.kind('code').length, 2);
  assert.equal(g.kind('algorithm').length, 2);
  assert.equal(g.kind('figure').length, 0);
  assert.equal(g.target('ghost'), undefined);
  assert.equal(g.target('fake'), undefined);
}
{
  const source = tex`\begin{figure}
    \caption{See Eq.~\eqref{eq:d}, Fig.~\ref{fig:a}, p.~\pageref{fig:a}}
    \label{fig:trace}
  \end{figure}
  \begin{equation}x=y\label{eq:d}\end{equation}
  \begin{figure}\caption{Data}\label{fig:a}\end{figure}
  \ref{fig:trace}`;
  const aux = new Map([
    ['eq:d', { numberText: '2.7', pageText: '4' }],
    ['fig:a', { numberText: 'S3', pageText: 'ix' }],
  ]);
  const g = scan(source, '', aux);
  const trace = check(g, 'fig:trace', 'figure', 'See Eq. (2.7), Fig. S3, p. ix');
  assert.deepEqual(g.edges.filter(e => e.from === trace.id).map(e => e.key), ['eq:d', 'fig:a', 'fig:a']);
  assert.match(trace.snippet, /\\eqref\{eq:d\}/);
  assert.doesNotMatch(scan(source).target('fig:trace').title, /2\.7/);
  const duplicate = buildPaperGraph({ rootPath, lang: 'zh', aux,
    files: [{ filePath: rootPath, text: source + tex`\begin{equation}a=b\label{eq:d}\end{equation}` }] });
  assert.equal(duplicate.unresolved[0]?.reason, 'ambiguous');
  assert.doesNotMatch(duplicate.nodes.find(n => n.label === 'fig:trace').title, /2\.7/);
}
{
  const long = '明清江南园林的造园理论及其社会史研究'.repeat(12);
  const g = scan(tex`\section{地方志}
  \textcquote[卷一][第三页]{local}{第一段}
  \foreignblockcquote{english}{garden}{Second}
  \begin{displaycquote}[p. 12]{garden}示例\end{displaycquote}
  \epigraph{开篇}{\cite{local}}
  \sidenote{见 \cite{garden}}
  \begin{thebibliography}{1}\bibitem{local} ` + long + tex`\end{thebibliography}`,
  '@book{garden,title={' + long + '},author={示例作者}}');
  assert.equal(g.kind('quote').length, 4);
  assert.equal(g.kind('footnote').length, 1);
  for (const k of ['garden', 'local']) check(g, k, 'reference', long);
  assert.deepEqual(g.edges.map(e => e.from), [...g.kind('quote'), ...g.kind('footnote')].map(n => n.id));
}
console.log('PASS', runs, 'cross-disciplinary snapshots with real parser, labels, captions and explicit links');

// Optional integration check. Run in an isolated copy with TeX Live available.
if (process.argv.includes('--tex')) {
  const { parseAuxLabels } = await load('../src/pdf/pointToCite.ts');
  const source = tex`\documentclass{article}
\usepackage{graphicx,booktabs,longtable,tabularx,threeparttable,subcaption,hyperref}
\begin{document}
\section{Field observations}\label{sec:field}
\begin{figure}[ht]
 \centering
 \subcaptionbox{Canopy\label{fig:a}}[.4\linewidth]{\rule{3cm}{1cm}}
 \subcaptionbox{Floor\label{fig:b}}[.4\linewidth]{\rule{3cm}{1cm}}
 \caption{Sites}\label{fig:all}
\end{figure}
\begin{table}[ht]
 \centering
 \begin{threeparttable}
 \caption{Observations}\label{tab:sites}
 \begin{tabular}{lr}\toprule Site & Count \\ \midrule North & 12 \\ South & 14 \\ \bottomrule\end{tabular}
 \end{threeparttable}
\end{table}
\begin{minipage}{.75\linewidth}
 \captionof{table}{Weather}\label{tab:weather}
 \begin{tabularx}{\linewidth}{Xr} Month & Rainfall \\ May & 2 \\\end{tabularx}
\end{minipage}
\clearpage
\begin{longtable}{lr}
 \caption{Harvest}\label{tab:yield}\\
 Crop & Mass\\\endfirsthead
 \caption[]{Harvest continued}\\ Crop & Mass\\\endhead
 Maize & 10\\
\end{longtable}
See Section~\ref{sec:field}, Figs.~\ref{fig:all}, \ref{fig:a} and \ref{fig:b},
and Tables~\ref{tab:sites}, \ref{tab:weather} and \ref{tab:yield}.
\end{document}`;
  const temp = realpathSync(tmpdir());
  const cwd = mkdtempSync(join(temp, 'texline-paper-domains-'));
  try {
    writeFileSync(join(cwd, 'sample.tex'), source);
    for (let pass = 1; pass <= 2; ++pass) {
      execFileSync('pdflatex', ['-no-shell-escape', '-file-line-error', '-halt-on-error',
        '-interaction=nonstopmode', 'sample.tex'], { cwd, windowsHide: true, timeout: 90000 });
    }
    assert.doesNotMatch(readFileSync(join(cwd, 'sample.log'), 'utf8'), /undefined references|multiply defined/i);
    const aux = parseAuxLabels([readFileSync(join(cwd, 'sample.aux'), 'utf8')]);
    const g = scan(source, '', aux);
    assert.equal(g.kind('figure').length, 3);
    assert.equal(g.kind('table').length, 3);
    for (const [key, kind, title] of [['sec:field', 'section', 'Field observations'],
      ['fig:all', 'figure', 'Sites'], ['fig:a', 'figure', 'Canopy'], ['fig:b', 'figure', 'Floor'],
      ['tab:sites', 'table', 'Observations'], ['tab:weather', 'table', 'Weather'], ['tab:yield', 'table', 'Harvest']]) {
      const node = check(g, key, kind, title);
      assert.ok(node.number && node.page);
      assert.equal(node.number, aux.get(key).numberText);
      assert.equal(node.page, aux.get(key).pageText);
      console.log('PASS', key, node.number, 'page', node.page, node.title);
    }
    assert.equal(g.target('tab:yield').page, '2');
  } finally {
    assert.equal(dirname(realpathSync(cwd)), temp);
    rmSync(cwd, { recursive: true, force: true });
  }
}
