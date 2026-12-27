import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Expectations are transcribed from the fixtures, never from the graph.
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
const tex = String.raw;
const scan = load('texScan');
const model = load('objectModel', { './texScan': scan });
const hit = load('contextHit', { './texScan': scan });
const boxes = load('compiledBox', { '../../bridge/platform': load('../../bridge/platform') });
const { algorithmExcerpt, codeExcerpt, previewTable, plainTex, graphicPanels } = model;
const grid = x => previewTable(x, 8, 8);
const strings = t => t.rows.map(r => r.map(c => plainTex(c.text)));
let count = 0, failed = 0;
async function check(name, action) {
  count++;
  try { await action(); console.log('PASS', name); }
  catch (error) { failed++; console.error('FAIL', name, error.message); }
}

await check('multirow + regression + standard error + SI columns + nested notes', () => {
  const t = grid(tex`\begin{threeparttable}\begin{tabular}{lS[table-format=2.3]r}
  \toprule \multirow{2}{*}{Group} & \multicolumn{2}{c}{Treatment}\\
  \cmidrule(lr){2-3} & \makecell{Estimate\\(SE)} & \si{\milli\gram\per\litre} \\ \midrule
  \multirow{2}{*}{Early} & -0.075\sym{***} & \SI{2.31}{\milli\gram\per\litre}\\
  & (0.015) & 2.37\tnote{a}\\ \bottomrule
  \end{tabular}
  \begin{tablenotes}\item[a] Note with 900.0\end{tablenotes}\end{threeparttable}`);
  assert.deepEqual(strings(t), [['Group','Treatment'],['Estimate (SE)','mg/L'],['Early','-0.075***','2.31 mg/L'],['(0.015)','2.37[a]']]);
  assert.deepEqual(t.rows[3].map(c => c.column), [1,2]);
  assert.equal(t.headerRows, 2);
});
await check('longtable balanced captions and row spacing', () => {
  const t = grid(tex`\begin{longtable}{lr}
  \caption[Title {]}]{Effect of \textbf{a \emph{medium}} on response}\label{tab:effect}\\
  Group & Response \\ \midrule \endhead
  Acute & 0.008\\[2pt] \specialrule{1pt}{0pt}{2pt} Chronic & -0.006 \\
  \end{longtable}`);
  assert.deepEqual(strings(t), [['Group','Response'],['Acute','0.008'],['Chronic','-0.006']]);
});
await check('longtblr row font does not hide data', () => {
  const t = grid(tex`\begin{longtblr}[caption={档案},label={catalog}]{colspec={lrllX},rowhead=1,row{1}={font=\bfseries}}
  卷号 & 页码 & 文种 & 印记 & 保存状况\\ \midrule
  甲 & 1 & 借据 & 方印 & 卷角磨损\\ \end{longtblr}`);
  assert.deepEqual(strings(t), [['卷号','页码','文种','印记','保存状况'],['甲','1','借据','方印','卷角磨损']]);
});
await check('table notes stay attached without becoming cells', () => {
  const t = grid(tex`\begin{threeparttable}\begin{tabular}{lr}A & 17\tnote{c}\end{tabular}
  \begin{tablenotes}[flushleft]\footnotesize\item[c] Centered value\end{tablenotes}\end{threeparttable}`);
  assert.deepEqual(strings(t), [['A','17[c]']]);
  assert.equal(t.note, '[c] Centered value');
});
for (const [title, src] of [
  ['verbatim ampersand', tex`\begin{tabular}{lr}\verb|A&B| & 50\\\end{tabular}`],
  ['dynamic data', tex`\begin{tabular}{lrr}Run & X & Y\\A & \numbersFromFile{row} \\\end{tabular}`],
  ['span crosses column count', tex`\begin{tabular}{lr}\multicolumn{3}{c}{Total}\\A&12\end{tabular}`],
  ['hidden header span', tex`\begin{tblr}{colspec={lrr},cell{1}{1}={c=2}{c}}AB&&C\\1&2&3\end{tblr}`],
  ['nested alignment', tex`\begin{tabular}{lr}a & {\begin{aligned}x&=y\\b&=0\end{aligned}}\end{tabular}`],
  ['incomplete body', tex`\begin{tabular}{lr}Data&120\\B&50`],
  ['unbalanced cell', tex`\begin{tabular}{lr}A&45\\B&{2.65\end{tabular}`],
  ['nested multirow collision', tex`\begin{tabular}{lr}\multirow{2}{*}{T}&1\\\multirow{2}{*}{}&2\\&3\end{tabular}`],
  ['two table bodies', tex`\begin{table}\begin{tabular}{l}A\end{tabular}\begin{tabular}{l}B\end{tabular}\end{table}`],
  ['oversized cell without ellipsis', tex`\begin{tabular}{lr}F&` + '0'.repeat(245) + tex`7\end{tabular}`],
]) await check('decline unsafe grid: ' + title, () => assert.equal(grid(src), null));

await check('literal code including another end token, nested option and percent', () => {
  const code = tex`\begin{lstlisting}[caption={Fit [A] on B},language=Python]
def f():
    print(r"\end{minted}", x % 7)
\end{lstlisting}`;
  assert.deepEqual(codeExcerpt(code), ['def f():', tex`    print(r"\end{minted}", x % 7)`]);
});
await check('literal minted containing a documentation listing', () => {
  const code = tex`\begin{minted}[linenos]{latex}
\begin{lstlisting}
% hello
\end{lstlisting}
\end{minted}`;
  assert.deepEqual(codeExcerpt(code), [tex`\begin{lstlisting}`, '% hello', tex`\end{lstlisting}`]);
});
await check('Algorithm2e control structure and math spacing', () => {
  const source = tex`\begin{algorithm}[ht]
  \caption{A \textbf{nested \emph{loop}}}
  \KwIn{$x$}\For{$i=1,\ldots,n$}{\If{$x_i>0$}{$z\gets z\;+\;x_i$\;}\Return{$z$}\;}
  \KwOut{$z$}\end{algorithm}`;
  assert.deepEqual(algorithmExcerpt(source).map(x => [x.keyword, x.indent, plainTex(x.text)]), [
    ['KwIn', 0, '$x$'], ['For', 0, tex`$i=1,\ldots,n$`], ['If', 1, '$x_i>0$'],
    ['', 2, tex`$z\gets z\;+\;x_i$`], ['Return', 1, '$z$'], ['KwOut', 0, '$z$'],
  ]);
});
await check('Algorithm2e two explicit branches', () => {
  const rows = algorithmExcerpt(tex`\begin{algorithm}\eIf{$x>0$}{\KwRet{$x$}\;}{\KwRet{$0$}\;}\end{algorithm}`);
  assert.deepEqual(rows.map(r=>[r.indent,r.keyword,r.text]), [[0,'If','$x>0$'],[1,'Return','$x$'],[0,'Else',''],[1,'Return','$0$']]);
});
await check('explicit unknown algorithm is never rewritten as steps', () => {
  assert.deepEqual(algorithmExcerpt(tex`\begin{algorithm}\SetKw{KwStop}{stop}\KwStop{stop}\end{algorithm}`), []);
});
await check('algorithmicx function depth', () => {
  const rows = algorithmExcerpt(tex`\begin{algorithmic}[1]
  \Function{Fit}{$x$}
  \If{$x>0$}\State $y \gets x$\Else\State $y \gets 0$\EndIf
  \State \Return $y$
  \EndFunction
  \end{algorithmic}`);
  assert.deepEqual(rows.map(x => x.indent), [0,1,2,1,2,1,1,0]);
  assert.equal(rows[0].text, 'Fit($x$)');
});
await check('preserve page selection through beamer overlay options', () => {
  assert.deepEqual(graphicPanels(tex`\includegraphics<3->[width=.4\linewidth,page={5}]{run.pdf}`, ['run.pdf']), [{file:'run.pdf',page:5}]);
});
await check('dynamic selectors never default to page one', () => {
  assert.deepEqual(graphicPanels(tex`\includegraphics<3->[page=\pageno]{run.pdf}`, ['run.pdf']), []);
});
await check('trimmed asset must not appear uncropped', () => {
  assert.deepEqual(graphicPanels(tex`\includegraphics[clip,trim=0 0 3cm 0]{two-panels.pdf}`, ['two-panels.pdf']), []);
});
await check('ambiguous selections cannot be guessed', () => {
  assert.deepEqual(graphicPanels(tex`\includegraphics[page=2,page=5]{set.pdf}`, ['set.pdf']), []);
});
await check('direct hover respects column of adjacent subfigure', () => {
  const filePath = 'C:/lab/main.tex';
  const first = { kind:'figure', startLine:10, endLine:10, filePath, startColumn:1, endColumn:29 };
  const second = { ...first, startColumn:30, endColumn:64 };
  const trigger = { type:'direct', kind:'figure', from:42, to:61 };
  assert.equal(hit.resolveObjectHit({nodes:[first,second]},filePath,10,trigger), second);
});
await check('nested reference beats surrounding citation prenote', () => {
  const text = tex`\cite[compare \ref{fig:data}][pp.~12--14]{smith}`;
  assert.equal(hit.objectHit(text, text.indexOf('data')).key, 'fig:data');
  assert.equal(hit.objectHit(text, text.indexOf('smith')).key, 'smith');
});
await check('Chinese notes preserve volume, postnote, and key sequence', () => {
  const text = tex`\footnote{参见\parencite[原典][pp.~32--35]{smith,jones}，以及\volcite{3}[12]{source}。}`;
  assert.equal(plainTex(model.noteText(text)), '参见[原典, smith,jones, pp. 32--35]，以及[source, 3, 12]。');
  assert.equal(model.canCompose(tex`\textcites[32]{aa}[34]{bb}`), false);
});
await check('SI powers and unsupported expressions', () => {
  assert.equal(plainTex(tex`\qty{9.81}{\metre\per\second\squared}`), '9.81 m/s²');
  assert.equal(model.canCompose(tex`\qty{9.81}{\unknownunit}`), false);
  assert.equal(model.canCompose(tex`\ce{2 H2 + O2 -> 2 H2O}`), false);
  assert.equal(model.canCompose(tex`\num[round-mode=places]{2.316}`), false);
});
await check('same-line SyncTeX panel ambiguity never crops to the larger sibling', async () => {
  const filePath = 'C:/lab/main.tex';
  const node = {kind:'figure',env:'tikzpicture',snippet:tex`\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}`,filePath,startLine:7,endLine:7};
  const sidecar = `SyncTeX Version:1
Input:1:C:/lab/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,7:1000000,9800000:4000000,4500000,0
)
(1,7:9000000,9800000:5000000,4500000,0
)
}1
Postamble:
Count:4
Post scriptum:
`;
  const result = await boxes.locateTypesetBox(new TextEncoder().encode(sidecar), false, node, filePath, new AbortController().signal);
  assert.equal(result, undefined);
});
console.log({ count, failed });
process.exitCode = failed > 0 ? 1 : 0;
