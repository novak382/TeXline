import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { performance } from 'node:perf_hooks';
import { EditorState, Transaction } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';

const source = file => fs.readFileSync(new URL('../src/features/visual/' + file, import.meta.url), 'utf8');
const load = text => import('data:text/javascript;base64,' + Buffer.from(ts.transpileModule(text, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText).toString('base64'));
const {
  FORMULA_ENVS, parseExistingFormulaEnv: parse, planFormula: plan, buildFormulaLatex: build,
} = await load(source('formulaSource.ts'));
const raw = String.raw;
let cases = 0;
function roundtrip(src, before, after) {
  const parsed = parse(src);
  assert.ok(parsed, src);
  const {env, rows} = parsed;
  assert.equal(build(env, rows, false), src);
  assert.equal(build(env, rows, true), src);
  assert.deepEqual(plan(env, rows, false).changes, []);
  const r = rows.findIndex(row => row.includes(before));
  assert.notEqual(r, -1, JSON.stringify(rows));
  const c = rows[r].indexOf(before);
  rows[r][c] = after;
  const at = src.indexOf(before);
  const expected = src.slice(0, at) + after + src.slice(at + before.length);
  assert.equal(build(env, rows, true), expected);
  const clone = rows.map(row => [...row]);
  const patched = plan(env, clone, false, parsed.rows);
  assert.equal(patched.latex, expected);
  assert.deepEqual(patched.changes, [{ from: at, to: at + before.length, insert: after }]);
  rows[r][c] = before;
  assert.equal(build(env, rows, false), src);
  cases++;
}

for (const env of FORMULA_ENVS) {
  const option = env === 'aligned' ? '[t]' : '';
  roundtrip(raw`\begin{${env}}${option}
  x_1   & \mathrm{C} \\[3pt]
  x_2   & \text{D \& E}
\end{${env}}`, 'x_2', raw`\sqrt{x_2}`);
}
roundtrip(raw`\begin{equation} \label{eq:k}
  \left( \begin{matrix}
     C_{11}  &\frac{3}{4} \\*[.5ex] % ignored & \\
     % keep this line
     \substack{x\\y} & \text{R\&D}\%
  \end{matrix} \right)
\end{equation}`.replaceAll('\n','\r\n'), raw`\frac{3}{4}`, 'y');
roundtrip(raw`\begin{align}
 F(x) &= \alpha \label{eq:alpha}\\[2pt]
 G(x) &= \beta  \tag*{A} \label{eq:g} % keep
\end{align}`, raw`= \beta`, raw`= \gamma`);
roundtrip(raw`\begin{aligned}[b]\label{a} y & = z\\ q \nonumber\\*[1pt]\end{aligned}`, 'q', 'q_i');
roundtrip(raw`\begin{cases} t& t>0 \\ [3pt] F_0& \text{otherwise} \end{cases}`, 'F_0', '0');
roundtrip(raw`\[\begin{pmatrix}  a_0 & b  \\[3pt] & d_0  \end{pmatrix}\]`, 'a_0', 'a');
roundtrip(raw`\begin{pmatrix}a& b\\c&d_\alpha\\\end{pmatrix}`, raw`d_\alpha`, 'q');
roundtrip(raw`\begin{matrix} \text{单元 🧪}& \{a\} \\ AB& \text{test} \end{matrix}`, 'AB', 'CD');
roundtrip(raw`\begin{aligned}
  \frac{
  1}{3} & z_3
\end{aligned}`, 'z_3', 'v');

const base = raw`\begin{pmatrix}  a& b \\[3pt] c & d \end{pmatrix}`;
for (const unsupported of [
  base.repeat(2),
  '% ' + base,
  '\\' + base,
  base.replace(' b ', raw` \verb|a&b| `),
  base.replace(' b ', raw` \begin{matrix}a\\b\end{matrix} `),
  base.replace(' b ', raw` \intertext{u} `),
  base.replace(' b ', raw` \frac{u `),
  base.replace('[3pt]', '[3pt'),
  base.replace(' b ', ' x %\\end{pmatrix}\ny '),
  base.replace(' b ', ' x %a\ny '),
  base.replace(' b ', ' x\\multicolumn{2}{c}{a} '),
  base.replace(' b ', ' x' + '&d'.repeat(24)),
  base.replace(' b ', ' x' + raw`\\x`.repeat(500)),
  base.replace(' b ', ' x'.repeat(130000)),
]) {
  assert.equal(parse(unsupported), null);
  cases++;
}

for (const invalid of [raw`x&y`, raw`x\\y`, raw`x%y`,raw`x\label{a}`,raw`x\end{pmatrix}`,'a\\',raw`\text{a`,'[1]']) {
  const {env, rows} = parse(raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`);
  rows[1][0] = invalid;
  assert.equal(plan(env, rows, false), null, invalid);
  assert.throws(() => build(env, rows, false));
  cases++;
}

const grid = parse(raw`\begin{pmatrix}a&  b\\ c  & d\end{pmatrix}`);
const extend = grid.rows.map(r => [...r,'z']);
extend.push(['m','n','r']);
const expanded = build(grid.env, extend, false, grid.rows);
assert.deepEqual(parse(expanded).rows, extend);
const shrink = build(grid.env, [['a']], false, grid.rows);
assert.deepEqual(parse(shrink).rows, [['a']]);
const clone = parse(base);
for (const decorated of [
  base, base.replace('d ', 'd \\label{eq:x} % trailing\n'),
  base.replace('d ', 'd \\\\[6pt] % trailing\n'),
  base.replace('d ', 'd \\\\*[3pt]  '),
]) {
  const original = parse(decorated);
  const rows = [...original.rows, ['e', 'f']];
  const result = plan(original.env, rows, false, original.rows);
  assert.ok(result, decorated);
  assert.deepEqual(parse(result.latex).rows, rows);
  assert.equal(result.changes.length, 1);
  const {from, to, insert} = result.changes[0];
  assert.equal(from,to);
  assert.equal(result.latex.slice(0,from) + result.latex.slice(from + insert.length), decorated);
  cases++;
}
assert.equal(build('bmatrix', clone.rows, false), base.replaceAll('pmatrix', 'bmatrix'));
assert.equal(plan('align', clone.rows, false), null);
assert.equal(plan(clone.env, [['a']], false, clone.rows), null);
assert.ok(build('pmatrix', [['a', 'b']], true).startsWith(raw`\[`));
assert.ok(build('align*', [], true).startsWith(raw`\begin{align*}`));
assert.ok(plan(clone.env, clone.rows, true).preview.includes(raw`\\[3pt]`));
cases += 8;

const editor = source('formulaEditor.ts');
const activeCheck = editor.match(/export function formulaIsActive[^]*?\n\}/)[0];
const {formulaIsActive} = await load(source('../paperMap/texScan.ts') + '\n' + activeCheck);
const entry = fs.readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
  .match(/public async openFormulaEditor[^]*?\n  \}/)[0];
assert.match(entry, /!formulaIsActive\(doc, from, to\)/);
assert.match(entry, /this\.editor\.view\.state\.doc === doc/);
for (const [prefix, suffix, active] of [
  ['', '', true], ['\\[', '\\]', true],
  ['% ', '', false], ['\\\\', '', true], ['\\', '', false],
  ['\\begin{verbatim}', '\\end{verbatim}', false],
  ['\\newcommand{\\Y}{', '}', false], ['\\iffalse ', '\\fi', false],
]) {
  const {doc} = EditorState.create({ doc: prefix + base + suffix });
  assert.equal(formulaIsActive(doc, prefix.length, prefix.length + base.length), active, prefix);
  cases++;
}

// Exercise the production transaction against CodeMirror's real history field
// without opening a window or writing the user's documents.
const method = source('formulaEditor.ts').match(/export function applyFormulaChanges[^]*?\n\}/)[0];
const compiled = ts.transpileModule(method, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext}}).outputText;
const {applyFormulaChanges} = await import('data:text/javascript;base64,' + Buffer.from(
  `import { Transaction } from '${import.meta.resolve('@codemirror/state')}';\n` +
  `import { isolateHistory } from '${import.meta.resolve('@codemirror/commands')}';\n` + compiled).toString('base64'));
const doc = '测试\n' + base + '\nTail';
let commits = 0;
const fakeView = {
  state: EditorState.create({ doc, extensions: [history()] }),
  dispatch(arg) {
    const txn = arg instanceof Transaction ? arg : fakeView.state.update(arg);
    fakeView.state = txn.state;
    commits++;
  },
  focus() {},
};
applyFormulaChanges(fakeView, 3, []);
assert.equal(commits, 0);
clone.rows[0][0] = 'm';
clone.rows[1][1] = 'n';
const patch = plan(clone.env, clone.rows, true);
assert.equal(patch.changes.length, 2);
applyFormulaChanges(fakeView, 3, patch.changes);
assert.equal(commits, 1);
assert.equal(fakeView.state.doc.toString(), '测试\n' + patch.latex + '\nTail');
assert.ok(undo(fakeView));
assert.equal(fakeView.state.doc.toString(), doc);
assert.ok(redo(fakeView));
assert.equal(fakeView.state.doc.toString(), '测试\n' + patch.latex + '\nTail');
cases += 8;
const large = raw`\begin{matrix}` + Array(400).fill('x & y & z & t').join(raw`\\[3pt]`) + raw`\end{matrix}`;
const times = [];
for (let i = 0; i < 40; i++) {
  const start = performance.now();
  const big = parse(large);
  big.rows[350][3] = 'w';
  const patch = plan(big.env, big.rows, true);
  assert.equal(patch.changes.length, 1);
  assert.equal(patch.latex.length, large.length);
  times.push(performance.now() - start);
}
times.sort((a,b) => a - b);
console.log(`Formula integrity: ${cases} checks passed. 400 × 4, 40 parse+patch: median ${times[20].toFixed(2)} ms, p95 ${times[37].toFixed(2)} ms`);
