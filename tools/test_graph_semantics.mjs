import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Hand-labelled logical objects. The optional integration pass cross-checks
// TeX's physical pages against both the .aux data and text extracted from PDF.
async function load(module) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/' + module + '.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22',
  });
  return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
}
const { buildPaperGraph } = await load('features/paperMap/graph');
const tex = String.raw;
const rootPath = '/sample/paper.tex';
const sample = tex`\begin{align}
  a &= 1 \label{eq:a} \\
  b &= 2 \label{eq:b}
\end{align}
See \eqref{eq:a} and \eqref{eq:b}.`;
function scan(text, aux, bib) {
  const g = buildPaperGraph({ lang: 'en', rootPath, aux, files: [{ filePath: rootPath, text }],
    bibFiles: bib ? [{ filePath: '/sample/works.bib', text: bib }] : [] });
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const target = key => g.nodes.find(n => n.labels?.includes(key) || n.key === key);
  const explicit = g.edges.filter(e => e.origin === 'explicit');
  assert.equal(g.edges.filter(e => e.kind === 'contains').length, g.nodes.length - 1);
  for (const e of g.edges) {
    assert.ok(byId.has(e.from) && byId.has(e.to));
    if (e.kind === 'contains') assert.equal(e.from, byId.get(e.to)?.parentId);
  }
  return { ...g, target, explicit, byId, kind: kind => g.nodes.filter(n => n.kind === kind) };
}
let passes = 0;
function check(description, run) {
  try {
    run();
    console.log('PASS', description);
    ++passes;
  } catch (error) {
    console.error('FAIL', description, error.message, '\n', error.stack?.split('\n').find(x => x.includes(import.meta.url)));
    process.exitCode = 1;
  }
}

const scanCommands = await load('features/paperMap/texScan');
check('Dynamic and unfinished bibliography declarations cannot claim complete coverage', () => {
  for (const resource of [tex`\addbibresource{\jobname.bib}`, tex`\bibliography\mydatabase`, tex`\addbibresource{papers`]) {
    const g = scan(tex`\cite{x}
` + resource, null, '@article{x,title={Unrelated}}');
    assert.equal(g.truncated, true);
    assert.equal(g.coverage.complete, false);
    assert.ok(g.coverage.issues.some(i => i.reason === 'dynamic' && i.line === 2));
    assert.equal(g.explicit.length, 0);
    assert.equal(g.unresolved[0].uncertain, true);
  }
  const mixed = scan(tex`\bibliography{works,\choose{other,private,more}}\cite{x}`, null, '@article{x,title={Available}}');
  assert.equal(mixed.explicit.length, 1);
  assert.equal(mixed.coverage.complete, false);
  const { bibliographyNames } = scanCommands;
  assert.deepEqual([...bibliographyNames(tex`\bibliography{works,\choose{other,private,more}}`)], ['works.bib']);
  assert.deepEqual([...bibliographyNames(tex`\addbibresource{history,2026.bib}`)], ['history,2026.bib']);
});

check('Unbraced indirect arguments, incomplete range endpoints and citations are uncertain', () => {
  for (const cmd of [tex`\label\key`, tex`\eqref\key`, tex`\crefrange{one}\other`, tex`\parencite[p.~1]\key`,
    tex`\volcite{2}\key`, tex`\textcites{first}[p.~4]\key`]) {
    const g = scan(tex`\ref{later}
` + cmd);
    assert.equal(g.coverage.complete, false, cmd);
    assert.ok(g.coverage.issues.some(i => i.reason === 'dynamic' && i.line === 2), cmd);
    assert.equal(g.unresolved[0].uncertain, true);
  }
  const fine = scan(tex`\textcites{one}[p.~2]{two} and \parencites{three}. \hyperref{file}{category}{label}{text}`);
  assert.equal(fine.coverage.complete, true);
  assert.deepEqual(fine.unresolved.map(i => i.key), ['one','two','three']);
});

check('refsection files are local to the declared list and aliases do not imply a filename', () => {
  for (const c of ['\\begin{refsection}', '\\refsection', '\\newrefsection']) {
    const input = c + '[works.bib,alias]\\cite{x}';
    assert.deepEqual([...scanCommands.bibliographyNames(input)], ['works.bib']);
    const g = scan(input, null, '@article{x,title={Available}}');
    assert.equal(g.coverage.complete, false);
    assert.equal(g.explicit.length, 1);
  }
});

const records = new Map([['eq:a', { numberText: '17', pageText: '2' }], ['eq:b', { numberText: '18', pageText: '3' }]]);
function assertPair(g) {
  const a = g.target('eq:a'), b = g.target('eq:b');
  assert.deepEqual([a.number, a.page, b.number, b.page], ['17', '2', '18', '3']);
  assert.notEqual(a.id, b.id);
  assert.equal(a.parentId, b.parentId);
  assert.equal(g.byId.get(a.parentId).env, 'align');
  assert.deepEqual([a.row, b.row], [1, 2]);
  assert.deepEqual(g.explicit.map(e => [e.from, e.to]), [['n0', a.id], ['n0', b.id]]);
}
check('Separate cross-page align targets and command columns', () => {
  const g = scan(sample, records);
  assertPair(g);
  const a = g.target('eq:a'), b = g.target('eq:b');
  assert.deepEqual([a.startLine, a.startColumn, b.startLine, b.startColumn], [2, 3, 3, 3]);
  assert.deepEqual(g.explicit.map(e => e.column), [5, 22]);
  assert.equal(a.snippet, tex`a &= 1 \label{eq:a}`);
  assert.equal(b.snippet, tex`b &= 2 \label{eq:b}`);
  assert.doesNotMatch(a.mathTex, /b &=|label/);
  assert.doesNotMatch(b.mathTex, /a &=|label/);
  assert.equal(a.endColumn, a.startColumn + a.snippet.length);
});
check('Nested alignat, non-numbered lines, protected line breaks and intertext', () => {
  const g = scan(tex`\begin{alignat}{2}
  x&=\begin{aligned}u&=1\\v&=2\end{aligned}&&\label{x}\\*[3pt] % \\ \label{false}
  a&=\text{line\\break}&&\notag\\
  \intertext{Using \eqref{x}}
  b&=0&&\nonumber\\
  y&=x+\eqref{x}&&\tag{B.2}\label{y}
\end{alignat}`);
  const x = g.target('x'), y = g.target('y');
  assert.deepEqual([x.row, y.row, y.startLine, y.tag], [1, 4, 6, 'B.2']);
  assert.equal(y.number, undefined);
  assert.match(x.snippet, /^x&=.*v&=2/);
  assert.ok(!g.target('false'));
  assert.deepEqual(g.explicit.map(e => e.from), [x.parentId, y.id]);
  assert.equal(g.nodes.filter(n => n.row).length, 2);
});
check('Same-line gather rows and independent source tags', () => {
  const s = tex`\begin{gather}a=1\label{a}\\b=2\tag*{A}\label{b}\\c=3\tag{B}\end{gather}`;
  const g = scan(s);
  const rows = g.nodes.filter(n => n.row);
  assert.deepEqual(rows.map(n => [n.row, n.tag]), [[1, undefined], [2, 'A'], [3, 'B']]);
  assert.equal(g.target('b').startColumn, s.indexOf('b=2') + 1);
  for (const row of rows) assert.equal(row.snippet, s.slice(row.startColumn - 1, row.endColumn - 1));
});
check('Subequation parent, single-number multline and nested split', () => {
  const g = scan(tex`\begin{subequations}\label{family}
\begin{equation}\begin{split}a&=u\\&=v\end{split}\label{split}\end{equation}
\begin{multline}p+q+r\\+s+t=u\label{sum}\end{multline}
\begin{gather}x=1\label{x}\\ y=2\label{y}\end{gather}
\end{subequations}`);
  const family = g.target('family');
  assert.equal(family.env, 'subequations');
  assert.equal(family.mathTex, undefined);
  for (const key of ['split', 'sum']) {
    assert.equal(g.target(key).parentId, family.id);
    assert.equal(g.target(key).row, undefined);
  }
  assert.equal(g.byId.get(g.target('x').parentId).parentId, family.id);
  assert.notEqual(g.target('x').id, g.target('y').id);
});
check('Alias label coordinates and conflicting compiled metadata', () => {
  const g = scan(tex`\begin{equation}x\label{eq:a}\label{eq:b}\end{equation}`, records);
  const n = g.target('eq:a');
  assert.equal(n, g.target('eq:b'));
  assert.equal(n.number, undefined);
  assert.equal(n.page, undefined);
  assert.deepEqual(n.labelSites.map(x => [x.key, x.line, x.column, x.number, x.page]),
    [['eq:a', 1, 18, '17', '2'], ['eq:b', 1, 30, '18', '3']]);
});
check('Independent adjacent subfloat labels, external labels and nested captions', () => {
  const g = scan(tex`\begin{figure*}
\subfloat[North\label{n}]{\includegraphics{north.pdf}}
\subfloat[South]{\includegraphics{south.pdf}}\label{s}
\caption{Study \emph{sites}}\label{sites}\end{figure*}
\subref{n} and \subref{s}`);
  assert.deepEqual(g.kind('figure').map(n => n.title), ['Study sites', 'North', 'South']);
  assert.deepEqual(g.target('sites').images, ['north.pdf', 'south.pdf']);
  assert.equal(g.target('n').parentId, g.target('sites').id);
  assert.equal(g.target('s').parentId, g.target('sites').id);
  assert.deepEqual(g.explicit.map(e => e.to), [g.target('n').id, g.target('s').id]);
});
check('Several captionbox commands in one float retain separate labels', () => {
  const g = scan(tex`\begin{figure}
\captionbox{East\label{east}}{\includegraphics{east.pdf}}
\captionbox{West\label{west}}{\includegraphics{west.pdf}}
\end{figure}`);
  assert.notEqual(g.target('east').id, g.target('west').id);
  assert.deepEqual(g.target('east').images, ['east.pdf']);
  assert.deepEqual(g.target('west').images, ['west.pdf']);
});
check('Caption before content in a minipage remains local', () => {
  const g = scan(tex`\begin{figure}
\begin{minipage}{.45\linewidth}
\subcaption{Canopy}\label{a}\includegraphics{a.pdf}
\end{minipage}
\begin{minipage}{.45\linewidth}
\includegraphics{b.pdf}\subcaption{Understory}\label{b}
\end{minipage}
\caption{Stand}\label{all}\end{figure}`);
  assert.deepEqual(g.target('a').images, ['a.pdf']);
  assert.deepEqual(g.target('b').images, ['b.pdf']);
  assert.equal(g.target('b').parentId, g.target('all').id);
  assert.match(g.target('a').snippet, /includegraphics/);
});
check('Captionof, mixed table and figure, wraps, custom float, PGFPlots and longtable', () => {
  const g = scan(tex`\DeclareFloatingEnvironment[name={Protocol}]{experiment}
\begin{figure*}
\begin{minipage}{.4\linewidth}\begin{tabular}{lr}A&1\end{tabular}\captionof{table}{Data}\label{data}\end{minipage}
\begin{minipage}{.5\linewidth}\includegraphics{site.pdf}\captionof{figure}{Sites}\label{sites}\end{minipage}
\caption{Overview}\label{all}\end{figure*}
\begin{wrapfigure}{r}{4cm}\begin{tikzpicture}\begin{axis}\addplot{x};\end{axis}\end{tikzpicture}\caption{Plot}\label{p}\end{wrapfigure}
\begin{sidewaysfigure}\caption{Rotated}\label{r}\end{sidewaysfigure}
\begin{experiment}\caption{Lab}\label{lab}\end{experiment}
\begin{longtable}{lr}\caption{Time}\label{time}\\A&1\\\end{longtable}`);
  const all = g.target('all');
  assert.equal(all.title, 'Overview');
  assert.equal(g.target('sites').parentId, all.id);
  assert.deepEqual(g.target('sites').images, ['site.pdf']);
  assert.equal(g.target('data').parentId, all.id);
  assert.equal(g.target('data').kind, 'table');
  assert.match(g.target('data').snippet, /tabular/);
  assert.equal(g.target('p').env, 'wrapfigure');
  assert.equal(g.target('r').env, 'sidewaysfigure');
  assert.equal(g.target('lab').displayKind, 'Protocol');
  assert.equal(g.target('time').env, 'longtable');
});
check('A proof title mentioning a technique is not a proof-of declaration', () => {
  const g = scan(tex`\begin{lemma}\label{A} A \end{lemma}
\begin{theorem}\label{B} B \end{theorem}
\begin{proof}[Proof of Theorem~\ref{B}]By \ref{A}.\end{proof}
\begin{proof}[Alternative using \ref{A}]\end{proof}
\begin{proof}[引理~\ref{A} 的证明]\end{proof}
\begin{proof} \cite{a}\end{proof}
\begin{proof} \cite{a}\end{proof}`, undefined, '@book{a,title={A}}');
  assert.deepEqual(g.explicit.map(e => [e.kind, e.key]),
    [['proof', 'B'], ['ref', 'A'], ['ref', 'A'], ['proof', 'A'], ['cite', 'a'], ['cite', 'a']]);
  assert.equal(g.edges.some(e => e.origin === 'inferred'), false);
});
check('Duplicate row labels do not inherit numbers, references remain ambiguous', () => {
  const g = scan(tex`\begin{align}x &= 1\label{eq:a}\\ y &= 2\label{eq:a}\end{align}
\ref{eq:a}`, records);
  assert.deepEqual(g.nodes.filter(n => n.row).map(n => n.number), [undefined, undefined]);
  assert.equal(g.explicit.length, 0);
  assert.equal(g.unresolved[0].reason, 'ambiguous');
  assert.equal(g.unresolved[0].column, 1);
});
check('Bibliographic fields carry their own coordinates, no shared-citation links', () => {
  const g = scan(tex`\section{A}\cite{set}\section{B}\cite{set}`, undefined,
    '@set{set,\n  entryset={x,y}}\n@book{x,title={North}}\n@book{y,title={South}}');
  assert.deepEqual(g.explicit.map(e => e.key), ['set', 'set', 'x', 'y']);
  assert.ok(g.explicit.slice(2).every(e => e.from === g.target('set').id && e.line === 2 && e.column === 3));
});

check('Separate minipage captions and local references inside one figure', () => {
  const g = scan(tex`\begin{figure}
\begin{minipage}{.45\linewidth}
  \includegraphics{a.pdf}
  \caption{Site A}\label{a}
\end{minipage}
\begin{minipage}{.45\linewidth}
  \includegraphics{b.pdf}
  \caption{Site B compared with \ref{a}}\label{b}
\end{minipage}
\end{figure}`);
  const a = g.target('a'), b = g.target('b');
  assert.notEqual(a.id, b.id);
  assert.equal(a.parentId, b.parentId);
  assert.deepEqual(g.explicit.map(e => [e.from, e.to]), [[b.id, a.id]]);
  assert.deepEqual([a.startLine, a.startColumn, b.startLine, b.startColumn], [3, 3, 7, 3]);
});
check('Evidence from an included caption stays in the included file', () => {
  const child = '/sample/captions.tex';
  const g = buildPaperGraph({ lang: 'en', rootPath, files: [
    { filePath: rootPath, text: tex`\begin{figure}\input{captions}\end{figure}\ref{f}` },
    { filePath: child, text: tex`\caption{Stand}
  \label{f}` },
  ] });
  const fig = g.nodes.find(n => n.label === 'f');
  assert.equal(fig.filePath, rootPath);
  assert.deepEqual(fig.labelSites, [{ key: 'f', filePath: child, line: 2, column: 3, endLine: 2, endColumn: 12 }]);
  const multiline = scan(tex`\label
  {cross} remainder`).target('cross');
  assert.deepEqual(multiline.labelSites, [{ key: 'cross', line: 1, column: 1, endLine: 2, endColumn: 10 }]);
});
check('Non-numbered row cannot borrow a compiled number', () => {
  const g = scan(tex`\begin{align} x &= 0\notag\label{eq:a}\\ y &= 3\label{eq:b}\end{align}`, records);
  assert.equal(g.target('eq:a').number, undefined);
  assert.equal(g.target('eq:b').number, '18');
});
check('Proof heading pointing to a figure is merely a source reference', () => {
  const g = scan(tex`\begin{figure}\caption{A}\label{a}\end{figure}
\begin{proof}[Compare Figure~\ref{a}]Done\end{proof}
\begin{proof}[Proof of \ref{a}]Done\end{proof}`);
  assert.deepEqual(g.explicit.map(e => e.kind), ['ref', 'ref']);
});
check('Only live material before endinput contributes row objects', () => {
  const g = scan(tex`\begin{align} x &= 0\label{x}\\
\endinput
z &= 4\label{z}\end{align}`);
  assert.equal(g.nodes.some(n => n.snippet?.includes('z &= 4')), false);
});
check('Oversize alignment stops with bounded, addressable prefix', () => {
  const rows = Array.from({ length: 8500 }, (_, i) => 'x&=' + i + '\\label{r:' + i + '}');
  const g = scan('\\begin{align}\n' + rows.join('\\\\\n') + '\n\\end{align}');
  assert.equal(g.truncated, true);
  assert.ok(g.nodes.length <= 8192);
  assert.equal(g.target('r:0').row, 1);
  assert.equal(g.target('r:1999').row, 2000);
  assert.equal(g.target('r:8499'), undefined);
});
check('Volume citations target the work and preserve per-work locators', () => {
  const g = scan(tex`\tvolcite[see]{2}[p.~13]{old}
\ftvolcites[cf.]{1}[1--3]{old}{4}[8]{new}`, undefined, '@book{old,title={A}}\n@book{new,title={B}}');
  assert.deepEqual(g.explicit.map(e => e.key), ['old', 'old', 'new']);
  assert.deepEqual(g.unresolved, []);
});
check('A grid preceding its caption owns its footnote and local references', () => {
  const g = scan(tex`\begin{equation}x=1\label{eq}\end{equation}
\begin{table*}
\begin{minipage}{.45\linewidth}
\begin{tabular}{ll} x & \eqref{eq}\footnote{sample} \end{tabular}
\caption{Means}\label{means}
\end{minipage}
\begin{minipage}{.45\linewidth}
\caption{Medians}\label{medians}
\begin{tabular}{ll} y & \eqref{eq} \end{tabular}
\end{minipage}
\end{table*}`);
  const a = g.target('means'), b = g.target('medians');
  assert.deepEqual(g.explicit.map(e => [e.from, e.key]), [[a.id, 'eq'], [b.id, 'eq']]);
  assert.equal(g.kind('footnote')[0].parentId, a.id);
  assert.equal(g.kind('table').length, 3);
});
check('Unexpanded keys keep the source incomplete without fabricated links', () => {
  const g = scan(tex`\ref{\prefix:x}\cite{a,\pick{x,b,y}}\label{\generated}`, undefined,
    '@string{cat="book"}\n@article{a,title={Research},crossref=cat}\n@book{cat,title={Unrelated}}\n@book{b,title={Wrong}}');
  assert.deepEqual(g.explicit.map(e => e.key), ['a']);
  assert.deepEqual(g.unresolved, []);
  assert.equal(g.coverage.complete, false);
  assert.deepEqual(g.coverage.issues.map(issue => [issue.reason, issue.command]),
    [['dynamic', 'ref'], ['dynamic', 'cite'], ['dynamic', 'label'], ['dynamic', 'crossref']]);
});
check('A literal asterisk label is independent of nocite wildcard handling', () => {
  const g = scan(tex`\begin{equation}x=1\label{*}\end{equation}\eqref{*}\nocite{*}`);
  assert.deepEqual(g.explicit.map(e => e.command), ['eqref']);
  assert.deepEqual(g.unresolved, []);
});
check('REVTeX per-key notes and achemso merged keys, without changing ordinary star keys', () => {
  const bib = '@book{aa,title={First}}\n@book{bb,title={Second}}\n@book{*bb,title={Literal star}}';
  const rev = scan(tex`\documentclass[aps]{revtex4-2}
\begin{document}
\cite{[{A, B}]aa,*[see][p.~4]bb}
\end{document}`, undefined, bib);
  assert.deepEqual(rev.explicit.map(e => [e.key, e.line, e.column]), [['aa', 3, 1], ['bb', 3, 1]]);
  for (const intro of [tex`\documentclass{achemso}`, tex`\usepackage[merge]{natbib}`, tex`\usepackage{mciteplus}`]) {
    const g = scan(intro + tex`\begin{document}\cite{aa,*bb}\end{document}`, undefined, bib);
    assert.deepEqual(g.explicit.map(e => e.key), ['aa', 'bb']);
  }
  const plain = scan(tex`\documentclass{article}\begin{document}\cite{aa,*bb}\end{document}`, undefined, bib);
  assert.deepEqual(plain.explicit.map(e => e.key), ['aa', '*bb']);
});
check('Same-line source ends are exclusive for individual commands', () => {
  const s = tex`\label{here} text \lstinputlisting{a.py} text \includegraphics{b} text \inputminted{c}{a.c} end`;
  const g = scan(s);
  assert.deepEqual(g.nodes.slice(1).map(n => s.slice(n.startColumn - 1, n.endColumn - 1)),
    [tex`\label{here}`, tex`\lstinputlisting{a.py}`, tex`\includegraphics{b}`, tex`\inputminted{c}{a.c}`]);
});
check('Adjacent external labels extend the owning logical panel', () => {
  const g = scan(tex`\begin{figure}
\begin{minipage}[t]{.45\linewidth}
  \includegraphics{a.pdf}
  \caption{Site A}
  \label{a}
\end{minipage}
\end{figure}`);
  const a = g.target('a');
  assert.deepEqual([a.startLine, a.endLine, a.endColumn], [3, 5, 12]);
  assert.ok(a.snippet.endsWith(tex`\label{a}`));
});
check('Single-token alignat argument and onlinecite keys with nested commas', () => {
  const g = scan(tex`\documentclass[aps]{revtex4-2}
\begin{document}
\begin{alignat*}3
 x&=1 &&y&=2 &&z&=3 \tag{A}\label{a}
\end{alignat*}
\onlinecite{[][{, see also}]aa,bb}
\end{document}`, undefined, '@book{aa,title={First}}\n@book{bb,title={Second}}');
  assert.equal(g.truncated, false);
  assert.match(g.target('a').snippet, /^x&=1/);
  assert.match(g.byId.get(g.target('a').parentId).mathTex, /^\\begin\{aligned\}\s*x&=1/);
  assert.deepEqual(g.explicit.map(e => e.key), ['aa', 'bb']);
});
check('Last available slot cannot be consumed twice by a row and its child', () => {
  const g = scan(tex`\section{Block}`.repeat(8189) + tex`\begin{align}a &= 1\footnote{x}\label{a}\end{align}`);
  assert.ok(g.truncated);
  assert.ok(g.nodes.length <= 8192, 'node count ' + g.nodes.length);
});
check('AMS line breaks preserve literal intervals and consume only adjacent stars and gap brackets', () => {
  const g = scan(tex`\begin{align}
x &= 1\label{x}\\% keep the following row on this page
 * [4pt] y &= 2\label{y}\\ [0,1] &= I\label{interval}\\%
 *[6pt] z &= 3\label{z}\\  *[8pt] w &= 4\label{w}
\end{align}`);
  assert.equal(g.target('y').snippet, tex`[4pt] y &= 2\label{y}`);
  assert.equal(g.target('y').startColumn, 4);
  assert.equal(g.target('interval').snippet, tex`[0,1] &= I\label{interval}`);
  assert.equal(g.target('z').snippet, tex`z &= 3\label{z}`);
  assert.equal(g.target('w').snippet, tex`*[8pt] w &= 4\label{w}`);
});
if (process.argv.includes('--tex')) {
  const { parseAuxLabels } = await load('pdf/pointToCite');
  check('Real pdfLaTeX two-pass page break, .aux, PDF text and subfigures', () => {
    const source = tex`\documentclass{article}
\usepackage{amsmath,subcaption}
\begin{document}
\setcounter{page}{2}\setcounter{equation}{16}
\begin{align}
a &= 1 \label{eq:a}\displaybreak[4]\\
b &= 2 \label{eq:b}
\end{align}
See \eqref{eq:a} and \eqref{eq:b}.
\begin{figure}[ht]
\subcaptionbox{East\label{east}}{\rule{1cm}{1cm}}
\subcaptionbox{West\label{west}}{\rule{1cm}{1cm}}
\caption{Land}\label{land}
\end{figure}
\begin{table*}[ht]
\begin{minipage}{.45\linewidth}
\caption{Means}\label{means}
\begin{tabular}{lr} A & 38 \end{tabular}
\end{minipage}\hfill
\begin{minipage}{.45\linewidth}
\caption{Medians}\label{medians}
\begin{tabular}{lr} A & 35 \end{tabular}
\end{minipage}
\end{table*}
\begin{subequations}\label{family}
\begin{alignat}{2}
x &= a+b &&\label{family:a}\\*[3pt]
  &= c   &&\notag\\
\intertext{Equivalently,}
y &= v   &&\label{family:b}
\end{alignat}
\begin{equation}\begin{split}z&=x+y\\&=c+v\end{split}\label{family:c}\end{equation}
\end{subequations}
\begin{multline}
z = x+y\\ = c+v\label{multline}
\end{multline}
\begin{gather}
a=b \tag{A.1}\label{custom:a}\\
c=d \tag{A.2}\label{custom:b}
\end{gather}
\begin{align*}
x &= 1\\% keep the following row on this page
 * [4pt] y &= 2\tag{Y}\label{literal}\\ [0,1] &= I\tag{I}\label{interval}\\%
 *[6pt] z &= 3\tag{Z}\label{gap}
\end{align*}
\end{document}`;
    const root = realpathSync(tmpdir());
    const cwd = mkdtempSync(join(root, 'texline-graph-evidence-'));
    try {
      writeFileSync(join(cwd, 'proof.tex'), source);
      const run = (name, args) => execFileSync(name, args, { encoding: 'utf8', cwd, timeout: 90000, windowsHide: true });
      for (let pass = 1; pass <= 2; ++pass) run('pdflatex', [
        '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-no-shell-escape', 'proof.tex']);
      assert.doesNotMatch(readFileSync(join(cwd, 'proof.log'), 'utf8'), /undefined references|multiply defined/i);
      const aux = readFileSync(join(cwd, 'proof.aux'), 'utf8');
      const pdf = run('pdftotext', ['-layout', 'proof.pdf', '-']).split('\f');
      console.log('TeX emitted', aux.split(/\r?\n/).filter(s => s.startsWith('\\newlabel')));
      console.log('PDF text', pdf.map(p => p.trim().replace(/\s+/g, ' ')));
      assert.match(aux, /\\newlabel\{eq:a\}\{\{17\}\{2\}/);
      assert.match(aux, /\\newlabel\{eq:b\}\{\{18\}\{3\}/);
      assert.match(pdf[0], /a\s*=\s*1\s+\(17\)/);
      assert.match(pdf[1], /b\s*=\s*2\s+\(18\)/);
      const g = scan(source, parseAuxLabels([aux]));
      assertPair(g);
      assert.deepEqual([g.target('east').number, g.target('west').number, g.target('land').number], ['1a', '1b', '1']);
      const expectations = [
        ['means', '1'], ['medians', '2'], ['family', '19'], ['family:a', '19a', 1], ['family:b', '19b', 3],
        ['family:c', '19c'], ['multline', '20'], ['custom:a', 'A.1', 1], ['custom:b', 'A.2', 2],
      ];
      for (const [key, number, row] of expectations) {
        const rawNumber = key.startsWith('custom:') ? '{' + number + '}' : number;
        assert.ok(aux.includes('\\newlabel{' + key + '}{{' + rawNumber + '}{'), key);
        assert.equal(g.target(key).number, number);
        assert.equal(g.target(key).row, row);
        if (key.startsWith('custom:')) {
          assert.equal(g.target(key).tag, number);
          assert.ok(pdf.join(' ').includes('(' + number + ')'));
        }
      }
      assert.match(g.target('means').snippet, /A & 38/);
      assert.match(g.target('medians').snippet, /A & 35/);
      assert.match(pdf.join(' '), /Table 1:\s+Means/);
      assert.match(pdf.join(' '), /Table 2:\s+Medians/);
      assert.match(pdf.join(' '), /\[4pt\]\s*y\s*=\s*2/);
      assert.match(pdf.join(' '), /\[0,\s*1\]\s*=\s*I/);
      assert.doesNotMatch(pdf.join(' '), /\[6pt\]/);
      assert.match(g.target('literal').snippet, /^\[4pt\] y/);
      assert.match(g.target('interval').snippet, /^\[0,1\]/);
      assert.match(g.target('gap').snippet, /^z &=/);
      assert.equal(g.truncated, false);
    } finally {
      assert.equal(dirname(realpathSync(cwd)), root);
      assert.match(basename(cwd), /^texline-graph-evidence-/);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
console.log('Graph semantics checks passed', passes);
