// Run in an isolated source copy. Only in-memory documents and synthetic paths.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { EditorState } from '@codemirror/state';

const read = name => readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8');
function load(source, globals = {}, deps = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  });
  const exports = {};
  Function('exports', 'require', ...Object.keys(globals), outputText)(exports, name => {
    assert.ok(Object.hasOwn(deps, name), name);
    return deps[name];
  }, ...Object.values(globals));
  return exports;
}

const { PendingGraphs } = load(read('features/paperMap/pendingGraph'));
const jobs = new PendingGraphs();
const a = new AbortController(), b = new AbortController();
let calls = 0, finish;
const task = signal => new Promise(resolve => { calls++; finish = () => resolve({ signal }); });
const first = jobs.read('A', a.signal, task);
const second = jobs.read('A', b.signal, task);
a.abort();
await assert.rejects(first, { name: 'AbortError' });
assert.equal(calls, 1);
finish();
assert.ok(await second);
assert.equal(jobs.flights.size, 0);
const cancelled = jobs.read('A', undefined, task);
jobs.clear();
finish();
await assert.rejects(cancelled, { name: 'AbortError' });
assert.equal(calls, 2);
const repeated = await Promise.all(Array.from({ length: 64 }, (_, i) =>
  jobs.read(String(i), undefined, async () => ({ i }))));
assert.deepEqual(repeated.map(x => x.i), Array.from({ length: 64 }, (_, i) => i));
assert.equal(jobs.flights.size, 0);

const scan = load(read('features/paperMap/texScan'));
const { rootDirective } = load(read('features/article/rootDirective'), {}, { '../paperMap/texScan': scan });
const heading = '% 注释\n   % !TEX Root  = "old file.tex"  \n\\begin{verbatim}\n% !TEX root = stub.tex';
const replacement = rootDirective(heading, '新 文稿.tex');
assert.equal(heading.slice(0, replacement.from) + replacement.text + heading.slice(replacement.to),
  heading.replace('old file.tex', '新 文稿.tex'));
assert.equal(rootDirective('% !TeX root=one.tex\n% !TeX root=two.tex', 'new.tex'), undefined);
assert.equal(rootDirective('body\n% !TeX root=example.tex', 'new.tex').from, 0);
assert.equal(rootDirective('', 'data%comment.tex'), undefined);
const { visualTarget } = load(read('features/visual/visualTarget'), {}, { '../paperMap/texScan': scan });
const target = String.raw`\begin{table*}[t]
\caption[Short]{实验 \textbf{甲}}
\begin{tabularx}{\textwidth}{lX}
p & ${'结果'.repeat(12000)} \\
\end{tabularx}
\end{table*}`;
const cases = ['% ' + target.split('\n')[0], String.raw`\verb|\begin{table}\end{table}|`,
  String.raw`\begin{minted}{latex}
${target}
\end{minted}`, String.raw`\newcommand{\fake}{${target}}`];
for (const sample of cases) assert.equal(visualTarget(sample, sample.indexOf('table')), null);
assert.equal(visualTarget(target, 15000).span.raw, target);
assert.equal(visualTarget(target + target, target.length).span.from, target.length);
assert.equal(visualTarget(target.slice(0, -3), 15000), null);
const code = read('main');
function method(start, end) {
  const i = code.indexOf('  private ' + start), j = code.indexOf(end, i + 1);
  assert.ok(i >= 0 && j > i);
  return code.slice(i, j) + '\n';
}
const mapKey = s => s.replaceAll('\\', '/').toLowerCase();
const { Harness } = load('export class Harness {\n' +
  method('siblingRoots', '  public async getPaperGraph') +
  method('canEditSource', '  private detectCursorVisualEnv') +
  method('applyOrInsert', '  public async openTableEditor') + '}',
  { mapKey, tr: (_, key) => key, magicRootPath: scan.magicRootPath });

const path = 'C:\\Lab\\子 目\\leaf.tex', root = 'C:\\Lab\\main.tex';
const state = doc => EditorState.create({ doc });
const child = state('% !TeX root = ../main.tex\n' + target);
const edits = [], notices = [];
const app = Object.assign(new Harness(), {
  currentFilePath: path, editor: { view: { state: child }, getDocVersion: () => 7,
    isSuggestingMode: () => false, replaceRangeAtomic: (...args) => edits.push(args) },
  docGeneration: 1, activeBufferId: 1, openBuffers: [], projectEntries: [],
  showToast: s => notices.push(s),
});
assert.equal(app.paperRoot(), path, 'comment alone must not authorize parent reads');
const master = { id: 2, filePath: root, stateSnap: { state: state('\\usepackage{natbib}') }, indexedChildren: new Set([mapKey(path)]) };
app.openBuffers.push(master);
assert.equal(app.paperRoot(), root);
const ctx = await app.citationContext();
assert.equal(ctx.tex, '\\usepackage{natbib}');
master.stateSnap.state = state('\\usepackage{biblatex}');
assert.equal(ctx.current(), false);
assert.equal((await app.citationContext()).tex, '\\usepackage{biblatex}');
app.openBuffers.push({ ...master, id: 3, filePath: 'C:\\Lab\\double.tex' });
assert.equal(app.paperRoot(), root);
app.editor.view.state = state(target);
assert.equal(app.paperRoot(), path, 'multiple roots require explicit choice');
app.mapParent = { path, root };
assert.equal(app.paperRoot(), root);
const open = () => app.applyOrInsert({ from: 0, to: target.length, raw: target });
const changed = target.replace('实验', '分析');
open()(target);
assert.equal(edits.length, 0);
open()(changed);
const at = target.indexOf('实验');
assert.deepEqual(edits.pop(), [at, at + 2, '分析']);
for (const change of [
  () => app.docGeneration++,
  () => app.activeBufferId++,
  () => app.currentFilePath += '.tex',
  () => app.editor.view.state = state(target),
  () => app.dirtyExtState = { sha256: 'new' },
]) {
  const apply = open();
  change();
  apply(changed);
  assert.equal(edits.length, 0);
}
assert.equal(notices.length, 5);
console.log('PASS 64 flight identities, shared cancellation, nested large float, master selection, stale and minimal edits');
