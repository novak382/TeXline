// Run in an independent checkout. --compile uses only the synthetic fixtures
// below, in a new private temporary directory with shell escape disabled.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { EditorState } from '@codemirror/state';
import { history, undo, redo, undoDepth } from '@codemirror/commands';
import ts from 'typescript';

const cache = new Map();
const transpile = text => ts.transpileModule(text, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
function url(file) {
  if (cache.has(file.href)) return cache.get(file.href);
  const js = transpile(fs.readFileSync(file, 'utf8')).replace(
    /^((?:import|export) [^\n;]*\bfrom )(['"])([^'"]+)\2/gm, (_, prefix, q, name) => prefix + q +
      (name[0] === '.' ? url(new URL(name + '.ts', file)) : import.meta.resolve(name)) + q,
  );
  const target = 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
  cache.set(file.href, target);
  return target;
}
const visual = name => import(url(new URL('../src/features/visual/' + name + '.ts', import.meta.url)));
const { parseTableSource: parse, patchTableSource: patch, tableText, canEditTable } = await visual('tableSource');
const { parseExistingTabular, formatBooktabsLatex, generateLatexTable, parseSpreadsheetClipboard,
  applyTablePatch, tableIsActive } = await visual('tableEditor');
const tex = String.raw;
const original = tex`\begin{table*}[t]
\centering
\caption{Two samples}
\label{tab:main}
\begin{tabular}{lr}
A & 12 \\[4pt]
B & 13 \\
\end{tabular}
\end{table*}`;
const nested = original.replace('Two samples', tex`Effect of \textbf{A} on B`);
const merged = original.replace('A & 12', tex`\multicolumn{2}{c}{Group}`);

function change(raw, needle, insert) {
  const from = raw.indexOf(needle);
  assert.ok(from >= 0 && from === raw.lastIndexOf(needle), 'fixture must have one target');
  return { from, to: from + needle.length, insert };
}
function verify(raw, needle, insert) {
  const model = parse(raw);
  assert.ok(canEditTable(model), 'unsupported ' + raw);
  assert.equal(patch(model, []).latex, raw);
  const edit = change(raw, needle, insert);
  assert.deepEqual(patch(model, [{ ...edit, insert: needle }]), { latex: raw, changes: [] });
  const plan = patch(model, [edit]);
  assert.deepEqual(plan, { changes: [edit], latex: raw.replace(needle, () => insert) }, raw);
  return plan;
}
for (const raw of [original, nested, merged]) {
  const parsed = parseExistingTabular(raw);
  assert.ok(parsed);
  assert.equal(formatBooktabsLatex({ ...parsed, wrapTableEnv: false, escapeCells: false }), raw);
  assert.equal(generateLatexTable(parsed), raw);
  assert.equal(formatBooktabsLatex({ ...parsed, rows: parsed.rows.map(row => [...row]) }), raw);
  parsed.rows[1][1] = '14';
  assert.equal(formatBooktabsLatex({ rows: parsed.rows }), raw.replace('13', '14'));
  parsed.rows.push(['x', 'y']);
  assert.throws(() => generateLatexTable(parsed));
}
assert.equal(parseExistingTabular(nested).caption, tex`Effect of \textbf{A} on B`);
assert.deepEqual(parseExistingTabular(merged).rows[0], ['Group']);
assert.equal(parse(merged).rows[0].cells[0].colspan, 2);
verify(merged, 'Group', '分组');
verify(nested, tex`Effect of \textbf{A} on B`, tex`Effect of \textbf{C} on B`);
verify(original, '12', '');
const complex = tex`\begin{table}[b]
\begin{threeparttable}
\caption[Short {]}]{Long \emph{nested \textbf{title}}}
\label{tab:nested}
\begin{tabular}{@{}l S[table-format=2.2]@{}}
\toprule
\multicolumn{2}{c}{Estimate \& error}\\
\cmidrule(lr){1-2}
\makecell{Group\\(n=4)} & 12.35 \\*[.5ex] % & hidden \\
\addlinespace[1pt]
\rowcolor{blue!5} A\tnote{a} & \cellcolor{green!5} 87.62\\
\specialrule{.2pt}{1pt}{2pt}
B & 54.02\\
\cline{1-2}
\bottomrule
\end{tabular}
\begin{tablenotes}\item[a] Full data in \ref{app}. \end{tablenotes}
\end{threeparttable}
\end{table}`;
const cm = parse(complex);
assert.equal(cm.mode, 'limited');
assert.equal(cm.rows.length, 4);
assert.equal(tableText(cm, cm.rows[1].terminator), tex`\\*[.5ex]`);
assert.equal(tableText(cm, cm.rows[1].spacing), '[.5ex]');
assert.equal(tableText(cm, cm.columns), '@{}l S[table-format=2.2]@{}');
assert.equal(tableText(cm, cm.captions[0].short), 'Short {]}');
assert.equal(tableText(cm, cm.labels[0]), 'tab:nested');
assert.equal(cm.notes.length, 2);
assert.equal(cm.comments.length, 1);
assert.deepEqual(cm.rules.map(r => r.name), ['toprule', 'cmidrule', 'addlinespace', 'rowcolor', 'cellcolor', 'specialrule', 'cline', 'bottomrule']);
verify(complex, '87.62', '84.00');
verify(complex, 'Short {]}', '短标题');
console.log('PASS original 3 counterexamples + exact field edits, merged and nested headers, metadata, spacing, notes');

const wrap = (env, body, spec = '{lr}') => tex`\begin{${env}}${spec}
${body}
\end{${env}}`;
const basic = tex`A & 12\\ B & 13\\`;
const long = wrap('longtable', tex`\caption[Short]{Data}\label{tab:long}\\
\toprule X & Y\\\midrule\endhead
A & 12\\
B & 13\\\bottomrule`);
const cases = [
  original, nested, wrap('tabular', basic), wrap('tabular*', basic, tex`{\linewidth}[t]{@{\extracolsep{\fill}}lr}`),
  wrap('tabularx', basic, tex`{\linewidth}{lX}`), wrap('tabulary', basic, tex`{\linewidth}{LR}`),
  wrap('xltabular', basic, tex`{\linewidth}{lX}`), long,
  wrap('array', basic, '[b]{lr}'), wrap('tabular', tex`X & Y & 12\\`, '{p{3em}m{4em}b{5em}}'),
  wrap('tabular', basic, tex`{>{\bfseries}l S[round-mode=places,round-precision=1]}`),
  wrap('tabular', tex`$\alpha_1$ & 12 \\ x\footnote{\cite{y}} & \ref{sec:data}\\`),
  wrap('tabular', tex`\rotatebox{90}{Text} & 12 \\ \foo{unknown} & \textbf{21} \\`),
  wrap('tabular', tex`\makecell{one\\two} & 12 \\ \textbf{x \& y} & \% \\`),
  wrap('tabular', tex`A & 12 \tabularnewline[2pt] B & 14`),
  wrap('tabular', tex`A\% \& B & 12 % note with & \end{tabular}
  \\% hidden \\ &
  C & 23 \\`),
  tex`\begin{sidewaystable*}[t]\caption{Data}\resizebox{\linewidth}{!}{${wrap('tabular', basic)}}\end{sidewaystable*}`,
  tex`\begin{landscape}\begin{adjustbox}{width=\linewidth}${wrap('tabular', basic)}\end{adjustbox}\end{landscape}`,
  tex`\begin{ThreePartTable}\begin{TableNotes}\item[a] Note\end{TableNotes}
${long}\end{ThreePartTable}`,
];
for (const raw of cases) verify(raw, '12', '14');
for (const terminator of [tex`\\`, tex`\tabularnewline`]) {
  const raw = wrap('tabular', tex`A & 12 ${terminator}% keep this
   * [4pt]  B & 13 \\`);
  const model = parse(raw);
  assert.equal(tableText(model, model.rows[1].cells[0]), 'B');
  assert.equal(tableText(model, model.rows[0].spacing), '[4pt]');
  verify(raw, 'B', 'C');
}
verify(long.replace('\\label{tab:long}\\\\', '\\label{tab:long}\\\\% cap\n *[3pt]'), '12', '14');
const readOnly = [
  wrap('tblr', basic, '{colspec={lr}}'), wrap('longtblr', basic, '[caption={Long}]{colspec={lr}}'),
  tex`\newcolumntype{Y}{>{\raggedright\arraybackslash}X}${wrap('tabular', basic, '{Yr}')}`,
  wrap('tabular', tex`\multirow{2}{*}{A} & 12\\ & 13\\`),
  wrap('tabular', tex`\begin{minipage}{1in}A\end{minipage} & 12\\`),
  wrap('tabular', tex`${wrap('tabular', basic)} & 12\\`),
  wrap('tabular', 'Ragged' + tex`\\ A & 12\\`),
  wrap('tabular', basic) + wrap('tabular', basic),
  wrap('tabulary', basic, tex`{\textwidth}{LZ}`),
];
for (const raw of readOnly) {
  const model = parse(raw);
  assert.equal(model.mode, 'readonly', raw);
  assert.equal(patch(model, []).latex, raw);
  assert.equal(patch(model, [{from:0,to:1,insert:'x'}]), null);
  assert.equal(parseExistingTabular(raw), null);
}
assert.equal(parse(readOnly[3]).rows[0].cells[0].rowspan, 2);
const malformed = [
  original.slice(0, -1), wrap('tabular', tex`\verb|x&y| & 12\\`), wrap('tabular', tex`\ifdefined\A A\fi & 12\\`),
  wrap('tabular', tex`A & 12\\[3pt`), wrap('tabular', tex`\def\x{A} & 12\\`),
  wrap('tabular', tex`\multicolumn{9}{l}`), 'x'.repeat(262145), wrap('tabular', basic.repeat(700)),
  wrap('tabular', tex`\unknown[data & 12]`),
];
for (const raw of malformed) {
  const model = parse(raw);
  assert.equal(model.mode, 'source');
  assert.equal(patch(model, []).latex, raw);
  assert.equal(patch(model, [{ from: 0, to: 1, insert: 'blocked' }]), null);
}
console.log('PASS ' + cases.length + ' editable/limited, ' + readOnly.length + ' read-only, ' + malformed.length + ' source-only structures');

const target = parse(original);
const missingArgument = patch(target,[change(original,'A',tex`\textbf`)]);
console.log('Missing macro argument rejected:', missingArgument === null);
for (const value of [tex`0 & 1`, tex`50%`, tex`12 \\`, tex`12\label{wrong}`, '\n', '{', '}', '$12', tex`\end{tabular}`, tex`\catcode`, tex`\foo{x}`]) {
  assert.equal(patch(target, [change(original, '12', value)]), null, value);
}
assert.equal(patch(target, [change(original, 'lr', 'rr')]), null);
for (const bad of [tex`\SI{3}`, tex`\qty`, tex`\textbf{\emph}`, tex`$\alpha_$`]) {
  assert.equal(patch(target, [change(original, '12', bad)]), null, bad);
}
assert.equal(patch(target, [change(original, '12', 'Z'), change(original, '12', 'Y')]), null);
assert.equal(patch(cm, [change(complex, 'tab:nested', 'other')]), null);
assert.equal(patch(cm, [change(complex, tex`\makecell{Group\\(n=4)}`, 'Group')]), null);
assert.equal(parseSpreadsheetClipboard('A\tB\n' + original), null);
assert.deepEqual(parseSpreadsheetClipboard('A\tB\n1\t2'), [['A','B'], ['1','2']]);
assert.equal(parseSpreadsheetClipboard('', '<table><tr><td rowspan="2">x</td><td>y</td></tr></table>'), null);
assert.equal(parseSpreadsheetClipboard('a\tb\n'.repeat(1001)), null);
assert.equal(parseSpreadsheetClipboard('a\t'.repeat(150) + 'b'), null);
assert.equal(parseSpreadsheetClipboard('A\tB\n1\t"unclosed'), null);
console.log('PASS structural injections, duplicate ranges, locked fields, source and oversized spreadsheet imports');

const prefix = 'αβ\n', suffix = '\nAppendix';
function makeView(raw) {
  const dispatches = [];
  let state = EditorState.create({ doc: prefix + raw + suffix, extensions: [history()] });
  return {
    coordsAtPos() { return null; },
    get state() { return state; }, dispatches, focus() {},
    dispatch(tr) {
      dispatches.push(tr);
      state = tr.state;
    },
  };
}
for (const raw of [original, complex]) {
  const view = makeView(raw);
  const plan = patch(parse(raw), raw === original
    ? [change(raw, '13', '72'), change(raw, 'Two samples', '全部样本')]
    : [change(raw, '87.62', '84.00'), change(raw, 'Short {]}', 'Shorter')]);
  assert.ok(plan);
  const adjacent = makeView(raw);
  const spill = raw.length + 1;
  const invalidPlan = { ...plan, changes: [...plan.changes, { from: spill, to: spill + 1, insert: 'x' }] };
  assert.equal(applyTablePatch(adjacent, prefix.length, raw, invalidPlan), false);
  assert.equal(adjacent.dispatches.length, 0);
  const originalDoc = view.state.doc.toString();
  assert.equal(applyTablePatch(view, prefix.length, raw, patch(parse(raw), [])), true);
  assert.equal(view.dispatches.length, 0);
  assert.equal(applyTablePatch(view, prefix.length, raw, plan), true);
  assert.equal(view.dispatches.length, 1);
  const ranges = [];
  view.dispatches[0].changes.iterChanges((from, to) => ranges.push([from, to]));
  assert.deepEqual(ranges, plan.changes.map(c => [prefix.length + c.from, prefix.length + c.to]));
  const expected = prefix + plan.latex + suffix;
  assert.equal(view.state.doc.toString(), expected);
  assert.equal(applyTablePatch(view, prefix.length, raw, plan), false);
  assert.equal(undoDepth(view.state), 1);
  assert.equal(undo(view), true);
  assert.equal(view.state.doc.toString(), originalDoc);
  assert.equal(redo(view), true);
  assert.equal(view.state.doc.toString(), expected);
}
assert.equal(missingArgument, null);
for (const [before, after] of [
  ['% ', ''], ['\\begin{verbatim}\n', '\n\\end{verbatim}'], ['\\newcommand{\\sample}{','}'],
  ['\\iffalse\n', '\n\\fi'], ['\\begin{lstlisting}\n', '\n\\end{lstlisting}'], ['\\',''],
]) {
  const doc = EditorState.create({ doc: before + original + after }).doc;
  assert.equal(tableIsActive(doc, before.length, original), false, before);
}
assert.equal(tableIsActive(makeView(original).state.doc, prefix.length, original), true);

// Exercise the actual lazy main.ts callback with no native I/O or DOM.
const main = fs.readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const method = main.match(/public async openTableEditor\([\s\S]+?\n  \}/)?.[0];
assert.ok(method);
const guards = main.match(/private canEditSource\([\s\S]+?\n  \}[\s\S]+?private visualGuard\([\s\S]+?\n  \}/)?.[0];
assert.ok(guards);
const factory = transpile('class Harness { ' + guards + '\n' + method + ' }').replace(/await import\([^)]+\)/, 'await Promise.resolve(api)');
const Harness = new Function('api', 'tr', factory + '\nreturn Harness')({
  openTableWorkbench(opts) { captured = opts; }, applyTablePatch, tableIsActive,
}, (_, key) => key);
let captured;
const plan = verify(original, '12', '99');
for (const mutate of [
  host => host.activeBufferId++,
  host => host.docGeneration++,
  host => host.version++,
  host => host.currentFilePath = 'changed.tex',
  host => host.editor.view.composing = true,
  host => host.dirtyExtState = true,
  host => host.activeConflictBanner = {},
  host => host.editor.view = makeView(original),
  host => { const view = host.editor.view; view.dispatch(view.state.update({changes:{from:0, to:1, insert:'U'}})); },
]) {
  const host = Object.assign(new Harness(), {
    activeBufferId: 1, docGeneration: 3, version: 0, showToast() {}, applyOrInsert() { return () => assert.fail('unexpected insertion'); },
    editor: { view: makeView(original), isSuggestingMode: () => false, getDocVersion: () => host.version },
  });
  const span = { from: prefix.length, to: prefix.length + original.length, raw: original };
  captured = undefined;
  await host.openTableEditor(span);
  assert.ok(captured);
  mutate(host);
  const before = host.editor.view.state.doc;
  assert.equal(captured.onApply(plan.latex, plan), false);
  assert.equal(host.editor.view.state.doc, before);
}
console.log('PASS actual CM6 atomic transactions, undo/redo, main.ts stale guards, inactive code');

let seed = 0x7103b;
const pick = values => values[(seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % values.length];
const spaces = () => pick(['', ' ', '\t  ', '\n ', '\r\n  ']);
for (let n = 0; n < 240; n++) {
  const head = pick([tex`\textbf{\emph{测量\%}}`, tex`\makecell{A\\B}`, tex`$\alpha_1$`, tex`图 \& 表😀`, tex`\ref{eq:a}`, tex`\foo{x{f}}`]);
  const annotation = pick(['', '% & hidden \\foo{\\%}\r\n', '% } \\\\ & 🧬\n']);
  const body = spaces() + head + spaces() + '&' + spaces() + annotation + '1.203' + spaces()
    + pick([tex`\\`, tex`\\[3pt]`, tex`\\*[.8ex]`]) + '% \\end{tabular}\n';
  const raw = wrap('tabular', body);
  const next = verify(raw, '1.203', '9.105');
  assert.equal(verify(next.latex, '9.105', '1.203').latex, raw);
}
console.log('PASS 240 deterministic metamorphic cases, seed 0x7103b');
if (!process.argv.includes('--functional-only')) {
  const stress = wrap('tabular', (tex`A & B & C & D & E\\` + '\n').repeat(479) + tex`A & B & C & D & 12\\`, '{lcccr}');
  const elapsed = [];
  for (let i = 0; i < 32; i++) {
    const start = performance.now();
    const model = parse(stress);
    assert.equal(model.rows.length, 480);
    assert.equal(patch(model, [change(stress, '12', '13')]).latex, stress.replace('12','13'));
    elapsed.push(performance.now() - start);
  }
  const first = elapsed[0];
  elapsed.sort((a,b) => a-b);
  console.log('2400-cell synthetic parse + patch + reparse (ms), n=32', {
    first, p50: elapsed[15], p95: elapsed[30], max: elapsed[31],
  });

}

if (process.argv.includes('--compile')) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'TeXline-table-'));
  function execute(bin, args) {
    const run = spawnSync(bin, args, {
      cwd, encoding: 'utf8', timeout: 60000, windowsHide: true,
      env: { ...process.env, TEXMFVAR: cwd, TEXMFCONFIG: cwd, TEXMFOUTPUT: cwd },
    });
    if (run.error) throw run.error;
    if (run.status) throw new Error(bin + ': ' + run.stderr + '\n' + run.stdout.slice(-1800) + '\n' + cwd);
    return run.stdout;
  }
  async function compile(name, engine, preamble, raw) {
    const file = name + '.tex';
    fs.writeFileSync(path.join(cwd, file), preamble + '\n\\begin{document}\n' + raw + '\n\\end{document}\n');
    const flags = ['-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', '-file-line-error', '-synctex=1', file];
    execute(engine, flags);
    const log = execute(engine, flags);
    assert.doesNotMatch(log, /Undefined control sequence|There were undefined references|multiply defined|Missing character:/i);
    assert.ok(fs.statSync(path.join(cwd, name + '.synctex.gz')).size > 0);
    const aux = fs.readFileSync(path.join(cwd, name + '.aux'), 'utf8');
    const text = execute('pdftotext', ['-enc', 'UTF-8', '-layout', name + '.pdf', '-']).trim();
    const task = getDocument({
      data: new Uint8Array(fs.readFileSync(path.join(cwd, name + '.pdf'))),
      useSystemFonts: false, isEvalSupported: false, disableFontFace: true,
      cMapUrl: path.resolve('node_modules/pdfjs-dist/cmaps') + path.sep, cMapPacked: true,
      standardFontDataUrl: path.resolve('node_modules/pdfjs-dist/standard_fonts') + path.sep,
    });
    let extracted = '';
    try {
      const pdf = await task.promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        extracted += (await page.getTextContent()).items.map(item => item.str).join('');
        page.cleanup();
      }
    } finally { await task.destroy(); }
    return { aux, text, extracted: extracted.replace(/\s/g, '') };
  }
  const sample = tex`\begin{table}[ht]
\caption[Short]{Effect of \textbf{A} on B}\label{tab:main}
\begin{tabularx}{\linewidth}{Xr}
\toprule
\multicolumn{2}{c}{Group}\\
\cmidrule(lr){1-2}
A & 12 \\% preserve the starred break
   * [2pt]
B & 13 \\
\bottomrule
\end{tabularx}
\end{table}`;
  const samples = [
    ['float', 'pdflatex', tex`\documentclass[twocolumn]{article}`, nested],
    ['booktabs', 'pdflatex', tex`\documentclass{article}\usepackage{booktabs,tabularx}`, sample],
    ['long', 'pdflatex', tex`\documentclass{article}\usepackage{booktabs,longtable}`, long],
    ['ctex', 'xelatex', tex`\documentclass[fontset=fandol]{ctexart}\usepackage{booktabs,tabularx}`,
      sample.replace('Effect of \\textbf{A} on B', '生态系统\\textbf{实验}结果').replace('Group', '试验组')],
  ];
  const fail = [];
  for (const [id, engine, preamble, raw] of samples) {
    try {
      const before = await compile(id + '-a', engine, preamble, raw);
      const unchanged = await compile(id + '-b', engine, preamble, generateLatexTable(parseExistingTabular(raw)));
      assert.deepEqual(unchanged, before);
      const after = await compile(id + '-c', engine, preamble, verify(raw, '12', '37').latex);
      assert.match(before.aux, /\\newlabel\{tab:(?:main|long)\}/);
      assert.match(before.text, /\b12\b/);
      assert.match(before.text, /\b13\b/);
      assert.equal(after.aux, before.aux);
      assert.equal(after.text, before.text.replace(/\b12\b/, '37'));
      assert.equal(after.extracted, before.extracted.replace('12', '37'));
      if (id === 'ctex') assert.match(before.extracted, /生态系统实验结果.*试验组/);
      console.log('PASS', engine, id, 'unchanged aux + extracted text, 12 -> 37 only, SyncTeX present', JSON.stringify(after.extracted));
    } catch (err) {
      fail.push(id);
      console.error('FAIL', id, String(err));
    }
  }
  assert.deepEqual(fail, [], 'See ' + cwd);
  const file = path.join(cwd, 'bytes.tex');
  for (const encoding of ['utf8', 'utf16le']) {
    const raw = '\uFEFF' + complex.replaceAll('\n', '\r\n');
    fs.writeFileSync(file, raw, encoding);
    const bytes = fs.readFileSync(file);
    const source = bytes.toString(encoding);
    assert.deepEqual(Buffer.from(patch(parse(source), []).latex, encoding), bytes);
    const after = verify(source, '87.62', '84.00');
    fs.writeFileSync(file, after.latex, encoding);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(raw.replace('87.62','84.00'), encoding));
  }
  console.log('PASS standalone BOM/CRLF byte checks in UTF-8 and UTF-16LE via Node fs (not native save)');
  for (const name of fs.readdirSync(cwd)) {
    const file = path.join(cwd, name);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
  if (!fs.readdirSync(cwd).length) fs.rmdirSync(cwd);
}
