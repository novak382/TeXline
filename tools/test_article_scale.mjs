import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';

const read = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
function load(source, deps = {}, scope = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  Function('exports', 'require', ...Object.keys(scope), outputText)(exports, name => {
    assert.ok(Object.hasOwn(deps, name), 'Missing test dependency ' + name);
    return deps[name];
  }, ...Object.values(scope));
  return exports;
}

// A fully in-memory book with a ring of cross-file theorem references.
const chapterCount = 100;
const dir = 'C:\\论文\\';
const root = dir + 'paper.tex';
const names = Array.from({ length: chapterCount }, (_, i) => 'leaf' + String(i + 1).padStart(3, '0') + '.tex');
const inputs = names => names.map(name => '\\input{' + name + '}').join('\n');
const paper = '\\documentclass{article}\n\\begin{document}\n' + inputs(names) + '\n\\end{document}';
const disk = new Map(names.map((name, i) => {
  const n = i + 1;
  const content = [
    '\\section{第 ' + n + ' 章}',
    '\\begin{theorem}[界 ' + n + ']\\label{thm:' + n + '}',
    '见 \\ref{thm:' + (n % chapterCount + 1) + '}',
    '\\end{theorem}',
    '\\begin{equation}\\label{eq:' + n + '} A=Q\\Lambda Q^\\top \\end{equation}',
    '正文\n\\clearpage\n'.repeat(5),
  ].join('\n');
  return [dir + name, { content, mtimeMs: 1 }];
}));
const reads = [], batches = [];
let peak = 0, pending = 0;
function stat(path) {
  const entry = disk.get(path);
  return entry ? { exists: true, mtimeMs: entry.mtimeMs, size: entry.content.length } : { exists: false };
}
const bridge = {
  isNative: true,
  async invoke(method, { path, paths }) {
    if (method === 'file.statMany') {
      batches.push(paths.length);
      if (paths.length > 96) throw new Error('Invalid file metadata request');
      return paths.map(stat);
    }
    if (method === 'file.stat') return stat(path);
    assert.equal(method, 'file.read');
    reads.push(path);
    peak = Math.max(peak, ++pending);
    await Promise.resolve();
    pending--;
    return { content: disk.get(path)?.content, stat: stat(path) };
  },
};
const platform = load(read('bridge/platform.ts'));
const i18n = { getCurrentLang: () => 'zh', t: key => key };
const article = load(read('features/article/articleManager.ts'), {
  '../paperMap/texScan': load(read('features/paperMap/texScan.ts')),
  '../../bridge/nativeBridge': { bridge }, '../../bridge/platform': platform, '../../ui/i18n': i18n,
});
const scan = article.analyzeArticleStructure;
function checkBook(book) {
  assert.deepEqual(book.files, [root, ...disk.keys()]);
  assert.equal(book.sections.filter(s => !s.isPreamble).length, chapterCount);
  assert.equal(book.theorems.length, chapterCount);
  book.theorems.forEach((obj, i) => {
    assert.equal(obj.label, 'thm:' + (i + 1));
    assert.equal(obj.sectionTitle, '第 ' + (i + 1) + ' 章');
    assert.equal(obj.refSites.length, 1);
    assert.equal(obj.refSites[0].filePath, dir + names.at(i - 1));
    assert.equal(obj.refSites[0].line, 3);
    assert.equal(article.findTheoremAtLine(book, dir + names[i], 3), obj);
  });
}

const [cold, shared] = await Promise.all([scan(root, paper), scan(root, paper)]);
assert.equal(shared, cold);
checkBook(cold);
assert.equal(reads.length, chapterCount);
assert.ok(peak >= 10 && peak <= 16);
assert.equal(batches.length, 0);
cold.theorems.at(-1).refSites[0].line = -1;
reads.length = 0;
checkBook(await scan(root, paper));
assert.equal(reads.length, 0);
assert.equal(batches.reduce((a, b) => a + b, 0), chapterCount);

// Exercise the editor's actual shared article/macro read cache and label lookup.
const main = read('main.ts');
const methods = main.slice(main.indexOf('  public async refreshArticleAndSymbols'), main.indexOf('  private insertFigureSnippet('));
const ghost = load(read('editor/ghostLabels.ts'), { '@codemirror/state': cmState, '@codemirror/view': cmView });
const hover = load(read('editor/hoverPeek.ts'), {
  '../features/collaboration/bibEntry': load(read('features/collaboration/bibEntry.ts')),
  '@codemirror/view': cmView, './mathPreview': {}, './ghostLabels': ghost, '../ui/i18n': i18n,
});
const { Editor } = load('export class Editor {\n' + methods + '\n}', {
  './features/article/articleManager': article,
  './editor/macroExtractor': load(read('editor/macroExtractor.ts'), {
    '../features/paperMap/texScan': load(read('features/paperMap/texScan.ts')),
    '../features/article/articleManager': article,
  }),
}, { bridge, resolveLabelInText: hover.resolveLabelInText, setDynamicKatexMacros: () => ({ changed: false }) });
const app = Object.assign(new Editor(), {
  paperRoot: () => root, openSource: () => undefined,
  activeBufferId: 1, docGeneration: 1, analysisEpoch: 0, currentFilePath: root, lang: 'zh',
  editor: { getDocVersion: () => 1, view: { state: { doc: { toString: () => paper } } } },
  settings: { completionMode: 'off' }, projectEntries: [], openBuffers: [],
  externalReadCache: new Map(), bibEntriesCache: new Map(), cancelScheduledArticleAnalysis() {}, renderSidebar() {},
});
batches.length = 0;
article.clearArticleParseCache();
await app.refreshArticleAndSymbols();
const tree = app.articleStruct;
checkBook(tree);
assert.equal(reads.length, chapterCount);
reads.length = 0;
await app.refreshArticleAndSymbols();
assert.equal(app.articleStruct, tree);
assert.deepEqual(batches, [96, 4]);
assert.equal(reads.length, 0);
const lastPath = dir + names.at(-1);
const last = disk.get(lastPath);
last.content = last.content.replace('界 100', '新 100');
last.mtimeMs++;
await app.refreshArticleAndSymbols();
checkBook(app.articleStruct);
assert.equal(app.articleStruct.theorems.at(-1).title, '新 100');
assert.deepEqual(reads, [lastPath]);
for (const label of ['thm:100', 'eq:100']) {
  reads.length = 0;
  assert.equal((await app.resolveLabelAcrossProject(label)).filePath, lastPath);
  assert.deepEqual(reads, [lastPath]);
}
app.openBuffers.push({ filePath: lastPath, stateSnap: { state: { doc: { toString: () => '' } } } });
reads.length = 0;
assert.equal(await app.resolveLabelAcrossProject('eq:100'), null);
assert.ok(reads.length <= 24 && !reads.includes(lastPath));

// Duplicates, cycles, nesting, missing paths and forbidden escapes.
const visited = [];
const chapters = new Map([
  [dir + 'a.tex', '\\include{b}\n\\input{paper}'],
  [dir + 'b.tex', '\\subfile{c}\n\\input{a}'],
  [dir + 'c.tex', '\\section{Nested}\n\\input{d4}'],
  ...Array.from({ length: 13 }, (_, i) => [dir + 'd' + (i + 4) + '.tex', '\\input{d' + (i + 5) + '}']),
]);
const nested = await scan(root, inputs([
  '../outside', './local', 'C:/other', '/other', 'unsafe\0name', 'a', 'A.tex', 'missing', 'missing',
]) + '\n\\begin{theorem}\\label{after}\\end{theorem}', async path => {
  visited.push(path);
  if (!chapters.has(path)) throw new Error('missing');
  return chapters.get(path);
});
assert.deepEqual(visited.sort(), [...chapters.keys(), dir + 'local.tex', dir + 'missing.tex'].sort());
assert.ok(nested.coverage.issues.some(issue => issue.reason === 'budget' && issue.target === 'd17'));
assert.deepEqual(nested.files, [root, ...chapters.keys()]);
assert.equal(nested.theorems[0].sectionTitle, 'Nested');

// Count missing probes against the limit, and stop after exhausting the text budget.
const wide = inputs(Array.from({ length: 2000 }, (_, i) => 'chapter' + i));
let probes = 0;
const bounded = await scan(root, wide, async () => ++probes % 2 ? '\\section{OK}' : null);
assert.equal(probes, 128);
assert.equal(bounded.files.length, 65);
assert.equal(bounded.sections.length, 64);
const large = '\\section{OK}\n' + 'x'.repeat(999_987);
probes = 0;
const limited = await scan(root, wide, async () => { probes++; return large; });
assert.equal(probes, 16);
assert.equal(limited.files.length, 9);
assert.equal(limited.sections.length, 8);
console.log('PASS article index: 100 chapters, 100 theorem links, peak reads ' + peak +
  ', warm read 0, edited read 1, nested paths and resource limits');
