import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

// All reads are in-memory. --tex separately compiles a small trusted fixture
// and checks against the engine's recorder and auxiliary files.
const modules = new Map();
const bridge = { isNative: false };
function load(file) {
  if (modules.has(file.href)) return modules.get(file.href);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const result = {};
  modules.set(file.href, result);
  Function('exports', 'require', outputText)(result, spec =>
    spec === '../../bridge/nativeBridge' ? { bridge } : load(new URL(spec + '.ts', file)));
  return result;
}
const { magicRootPath, parseTexInclude } = load(new URL('../src/features/paperMap/texScan.ts', import.meta.url));
const { analyzeArticleStructure, clearArticleParseCache } = load(new URL('../src/features/article/articleManager.ts', import.meta.url));
const { buildPaperGraph } = load(new URL('../src/features/paperMap/graph.ts', import.meta.url));
const { loadPaperGraph } = load(new URL('../src/features/paperMap/load.ts', import.meta.url));
const { extractProjectMacros } = load(new URL('../src/editor/macroExtractor.ts', import.meta.url));
const { analyzeManuscriptPreflight } = load(new URL('../src/features/article/preflightAnalyzer.ts', import.meta.url));

const path = name => 'D:/论文/' + name;
const rootPath = path('root.tex');
const paper = (body, preamble = '') => '\\documentclass{book}\n' + preamble + '\n\\begin{document}\n' + body + '\n\\end{document}';
const sections = graph => graph.nodes.filter(n => n.kind === 'section').map(n => n.title);
const reasons = graph => graph.coverage.issues.map(issue => issue.reason);
const lines = (...values) => values.join('\n');
{
  // Preflight edits must address the original UTF-16 source, including every
  // CRLF, lone CR, surrogate pair, escaped delimiter and hidden example.
  const variants = [['\n'], ['\r\n'], ['\r'], ['\r\n', '\n', '\r']];
  for (const ends of variants) {
    const body = [
      '\\documentclass{article}', '\\begin{document}', '% $cos x$ "hidden"',
      '图📐 \\$5 and $sin x$ and "quote"', '\\verb|$tan x$| \\(max y\\)',
      '\\[', '\\text{sin x} + log z', '\\]', '\\end{document}',
    ];
    const texSource = body.map((line, i) => line + ends[i % ends.length]).join('');
    const result = analyzeManuscriptPreflight({ texSource });
    const edits = result.issues.flatMap(issue => issue.fix ? [issue.fix] : []);
    assert.deepEqual(edits.map(f => f.expectedOriginal), ['sin', '"quote"', 'max', 'log']);
    let proposed = texSource;
    for (const fix of edits.reverse()) {
      assert.equal(texSource.slice(fix.from, fix.to), fix.expectedOriginal);
      proposed = proposed.slice(0, fix.from) + fix.replacement + proposed.slice(fix.to);
    }
    assert.equal(proposed, texSource.replace('$sin x', '$\\sin x').replace('"quote"', "``quote''")
      .replace('max y', '\\max y').replace('log z', '\\log z'));
  }
  console.log('PASS preflight mixed-EOL fix spans, Unicode, hidden examples, quotes and math');
}
async function inspect(files, scope = 'project') {
  const table = new Map(Object.entries(files).map(([file, text]) => [path(file), text]));
  const probes = [], outlineProbes = [];
  const outline = await analyzeArticleStructure(rootPath, table.get(rootPath), async file => {
    const key = file.replaceAll('\\', '/');
    outlineProbes.push(key);
    return table.get(key) ?? null;
  }, { scope });
  const input = { rootPath, files: [...table].map(([filePath, text]) => ({ filePath, text })), lang: 'en', scope };
  const graph = buildPaperGraph(input);
  bridge.invoke = async (method, args) => {
    assert.equal(method, 'file.read');
    const file = args.path.replaceAll('\\', '/');
    probes.push(file);
    return { content: table.get(file) };
  };
  const loaded = await loadPaperGraph({
    rootPath, active: rootPath, lang: 'en', current: () => true, scope,
    readBuffer: p => p === rootPath ? table.get(p) : undefined, cached: () => undefined,
  });
  return { outline, graph, loaded, probes, outlineProbes };
}
function expected(c, titles, complete = true) {
  assert.deepEqual(c.outline.sections.filter(s => !s.isPreamble).map(s => s.title), titles);
  for (const graph of [c.graph, c.loaded]) {
    assert.deepEqual(sections(graph), titles);
    assert.equal(graph.coverage.complete, complete);
    if (complete) assert.equal(graph.truncated, false);
  }
}
const chapter = '\\section{First}';
for (const cmd of ['input', 'include', 'subfile', 'subfileinclude', 'import', 'subimport', 'inputfrom', 'subinputfrom', 'includefrom', 'subincludefrom']) {
  const pair = cmd.endsWith('from') || cmd.endsWith('import');
  const args = pair ? '{./chapters/} % keep\n {first.tex}' : '{./chapters/first}';
  const c = await inspect({ 'root.tex': paper('\\' + cmd + args), 'chapters/first.tex': chapter });
  expected(c, ['First']);
  assert.deepEqual(c.probes, [path('chapters/first.tex')]);
}
{
  const c = await inspect({
    'root.tex': paper(lines('\\input "Part with space/结果.tex"', '\\input files/old.v2', '\\input{./chapters/作者 文稿.tex}',
      '\\import*{alpha/}{intro/first.tex}', '\\subfile{S/chapter}')),
    'Part with space/结果.tex': '\\section{结果}',
    'files/old.v2.tex': '\\section{Dots}',
    'chapters/作者 文稿.tex': '\\section{中文路径}',
    'alpha/intro/first.tex': lines('\\input{sections/test}', '\\subinputfrom{beta}{second}'),
    'alpha/sections/test.tex': '\\section{Imported}',
    'alpha/beta/second.tex': '\\subimport{gamma/}{third}',
    'alpha/beta/gamma/third.tex': '\\section{Third}',
    'S/chapter.tex': '\\input{methods}',
    'S/methods.tex': '\\section{Subfile}',
    'sections/test.tex': '\\section{Wrong root}',
  });
  expected(c, ['结果', 'Dots', '中文路径', 'Imported', 'Third', 'Subfile']);
  assert.ok(!c.probes.includes(path('sections/test.tex')));
}
console.log('PASS 10 literal include forms, comments, quoted/bare, Chinese, spaces, dotted names and nested import search context');
{
  const files = {
    'root.tex': paper(lines('\\include{first}', '\\include{second}', '\\input{shared}', '\\includefrom{parts}{extra}'),
      '\\includeonly{first,parts/extra}'),
    'first.tex': '\\section{One}', 'second.tex': lines('\\section{Two}', '\\input{hidden}'),
    'shared.tex': '\\section{Shared}', 'parts/extra.tex': '\\section{Extra}', 'hidden.tex': '\\section{Hidden}',
  };
  const full = await inspect(files);
  expected(full, ['One', 'Two', 'Hidden', 'Shared', 'Extra']);
  for (const obj of [full.outline, full.graph, full.loaded]) {
    assert.deepEqual(obj.coverage.activeFiles.map(p => p.replaceAll('\\', '/')), [rootPath, path('first.tex'), path('shared.tex'), path('parts/extra.tex')]);
    assert.deepEqual(obj.coverage.excludedFiles.map(p => p.replaceAll('\\', '/')), [path('second.tex'), path('hidden.tex')]);
  }
  const current = await inspect(files, 'compile');
  expected(current, ['One', 'Shared', 'Extra']);
  assert.deepEqual(current.probes, [path('first.tex'), path('shared.tex'), path('parts/extra.tex')]);
  assert.deepEqual(current.outlineProbes, current.probes);
  files['root.tex'] = files['root.tex'].replace('{first,parts/extra}', '{first,extra}');
  expected(await inspect(files, 'compile'), ['One', 'Shared']);
  files['root.tex'] = files['root.tex'].replace('{first,extra}', '{}');
  expected(await inspect(files, 'compile'), ['Shared']);
}
{
  const source = lines('% \\input{comment}', '\\string\\input{string}', '\\verb|\\input{verb}|',
    '\\begin{minted}{tex}', '\\input{minted}', '\\end{minted}', '\\detokenize{\\input{data}}',
    '\\iffalse\\input{false}\\else\\input{true}\\fi', '\\iftrue\\input{yes}\\else\\input{no}\\fi',
    '\\begin{lstlisting}\\input{listing}\\end{lstlisting}', '\\endinput', '\\input{after}');
  const c = await inspect({ 'root.tex': paper(source), 'true.tex': '\\section{A}', 'yes.tex': '\\section{B}' });
  expected(c, ['A', 'B']);
  assert.deepEqual(c.probes, [path('true.tex'), path('yes.tex')]);
}
console.log('PASS project vs compile scopes, empty includeonly, no suppressed/quoted example I/O');
{
  const c = await inspect({
    'root.tex': paper(lines('\\input{index}\\input{index}\\ref{dup}', '\\input{missing}', '\\input{\\jobname-other}',
      '\\ifdraft\\input{draft}\\else\\input{final}\\fi', '\\ref{unknown}')),
    'index.tex': lines('\\section{Only once}', '\\begin{equation}E=1\\label{dup}\\end{equation}', '\\input{root}'),
    'draft.tex': '\\section{Draft}', 'final.tex': '\\section{Final}',
  });
  expected(c, ['Only once', 'Draft', 'Final'], false);
  for (const g of [c.graph, c.loaded]) {
    assert.deepEqual(g.coverage.conditionalFiles.map(p => p.replaceAll('\\', '/')), [path('draft.tex'), path('final.tex')]);
    for (const issue of ['unread', 'dynamic', 'cycle', 'conditional', 'repeated']) assert.ok(reasons(g).includes(issue), issue);
    assert.equal(g.unresolved.find(r => r.key === 'dup').reason, 'ambiguous');
    assert.equal(g.unresolved.find(r => r.key === 'unknown').uncertain, true);
    assert.equal(g.coverage.issues.find(i => i.reason === 'unread').line, 5);
    assert.equal(g.truncated, true);
  }
  assert.equal(c.probes.filter(p => p === path('index.tex')).length, 1);
}
{
  const c = await inspect({ 'root.tex': paper(lines('\\input{../outside}', '\\input{/etc/data}', '\\input{D:/private}',
    '\\input{other|shell}', '\\subinputfrom{../}{escape}', '\\input{\\dynamic}', '\\input bad\\macro', '\\input{NUL.txt}',
    '\\example{\\input{unknown}}', '\\newcommand{\\loader}{\\input{inside}}', '\\newcommand{\\withcomment}{% }', '  \\input{alsoinside}}')) });
  assert.deepEqual(c.probes, []);
  assert.deepEqual(c.outlineProbes, []);
  assert.equal(c.loaded.coverage.complete, false);
  for (const dir of ['../', '..', '.../', '/../', 'dir/../']) assert.equal(parseTexInclude('{' + dir + '}{a}', 'subinputfrom', 0).target, undefined);
}
{
  const huge = 'x'.repeat(70000) + '\\input{never}';
  const c = await inspect({ 'root.tex': paper(lines('\\detokenize{' + huge + '}', '\\newcommand{\\huge}{' + huge + '}',
    '\\input{ok}')), 'ok.tex': chapter });
  expected(c, ['First'], false);
  assert.deepEqual(c.probes, [path('ok.tex')]);
}
{
  const overflow = paper('\\input{\\jobname}\n'.repeat(1400));
  const g = (await inspect({ 'root.tex': overflow })).loaded;
  assert.equal(g.truncated, true);
  assert.equal(g.coverage.issues.length, 64);
  assert.ok(g.coverage.omittedIssues > 900);
  const wide = paper(Array.from({ length: 201 }, (_, i) => '\\input{unit' + i + '}').join('\n'));
  const c = await inspect({ 'root.tex': wide });
  assert.equal(c.probes.length, 128);
  assert.ok(reasons(c.loaded).includes('budget'));
}
console.log('PASS ambiguous duplicate labels, cycle detection, dynamic dependencies, unknown vs unread and bounded probes');
{
  const child = path('chapters/ch1.tex');
  const hint = '% !TeX root = "../root.tex"\r\n\\section{未保存}';
  assert.equal(magicRootPath(child, hint), rootPath);
  assert.equal(magicRootPath('C:\\项目\\parts\\first.tex', '\ufeff% !TEX root=..\\主 文稿.v2.tex'), 'C:\\项目\\主 文稿.v2.tex');
  for (const text of ['% !TeX root=../../../outside.tex', '% !TeX root=main.tex\n% !TeX root=other.tex',
      '% !TeX root=https://outside.tex', '% !TeX root=\\\\server\\x\\test.tex', '\\begin{document}\n% !TeX root=wrong.tex']) {
    assert.equal(magicRootPath(child, text), undefined);
  }
  const drafts = new Map([[rootPath, paper('\\input{chapters/ch1}\n\\bibliography{refs}')],
    [child, hint + '\n\\cite{a}'], [path('refs.bib'), '@book{a,title={First}}']]);
  let live = true, denied = false;
  const key = p => p.replaceAll('\\', '/');
  const opts = { active: child, rootPath, workspace: 'D:/论文', lang: 'zh', current: () => live,
    readBuffer: p => drafts.get(key(p)), cached: () => assert.fail('shared UI cache accessed') };
  bridge.invoke = async (method, args) => {
    assert.equal(method, 'file.read');
    assert.equal(args.approvedWorkspaceDir, opts.workspace);
    assert.equal(args.validateOnly, true);
    return { ok: !denied || key(args.path) !== child };
  };
  const first = await loadPaperGraph(opts);
  assert.ok(first.sourceRevision);
  assert.deepEqual(sections(first), ['未保存']);
  assert.equal(first.coverage.complete, true);
  assert.equal((await loadPaperGraph(opts)).sourceRevision, first.sourceRevision);
  drafts.set(child, drafts.get(child) + '\n% invisible change');
  const newer = await loadPaperGraph(opts);
  assert.notEqual(newer.sourceRevision, first.sourceRevision);
  drafts.set(path('refs.bib'), '@book{a,title={Next}}');
  const updated = await loadPaperGraph(opts);
  assert.notEqual(updated.sourceRevision, newer.sourceRevision);
  assert.equal(updated.nodes.find(n => n.kind === 'reference').title, 'Next');
  denied = true;
  await assert.rejects(loadPaperGraph(opts));
  live = false;
  await assert.rejects(loadPaperGraph(opts), { name: 'AbortError' });
  live = true;
  denied = false;
  const local = await loadPaperGraph({ ...opts, rootPath: child });
  assert.ok(reasons(local).includes('unlinked'));
  const unlinked = await loadPaperGraph({ ...opts, rootPath, readBuffer: p => key(p) === rootPath ? paper('\\section{Other}') : drafts.get(key(p)) });
  assert.ok(reasons(unlinked).includes('unlinked'));
  assert.equal(unlinked.nodes.some(n => n.kind === 'reference'), false);
}
clearArticleParseCache();
console.log('PASS root hints, unlinked sources, isolated unsaved child/bibliography snapshots, revisions, authorization and cancellation');
{
  const child = path('chapter.tex'), bib = path('library.bib'), pdf = path('output.pdf');
  const main = paper('\\input{chapter}\n\\bibliography{library}');
  const options = {
    active: rootPath, rootPath, workspace: 'D:/论文', lang: 'en', current: () => true,
    readBuffer: p => p === rootPath ? main : undefined, cached: () => undefined, compiledPdfPath: pdf,
    aux: new Map([['target', { numberText: '17', pageText: '2' }]]),
  };
  let changed = '', unavailable = false;
  const authorized = new Set();
  bridge.invoke = async (method, args) => {
    if (method === 'file.statMany') {
      if (unavailable) return [];
      const paths = args.paths.map(p => p.replaceAll('\\', '/'));
      assert.deepEqual(paths, [pdf, rootPath, child, bib]);
      assert.deepEqual([...authorized], [rootPath, child, bib]);
      return paths.map(p => ({ exists: true, mtimeMs: p === changed ? 56 : p === pdf ? 55 : 54 }));
    }
    assert.equal(method, 'file.read');
    assert.equal(args.approvedWorkspaceDir, options.workspace);
    const file = args.path.replaceAll('\\', '/');
    authorized.add(file);
    if (file === rootPath) return { ok: true };
    if (file === child) return { content: '\\begin{equation}E=1\\label{target}\\end{equation}' };
    if (file === bib) return { content: '@book{a,title={Title}}' };
    throw Error('Unexpected file');
  };
  async function number() {
    authorized.clear();
    const graph = await loadPaperGraph(options);
    assert.equal(graph.numberingStatus, changed || unavailable ? 'stale' : 'available');
    return graph.nodes.find(n => n.label === 'target').number;
  }
  assert.equal(await number(), '17');
  for (changed of [rootPath, child, bib]) assert.equal(await number(), undefined);
  changed = '';
  unavailable = true;
  assert.equal(await number(), undefined);
  console.log('PASS auxiliary numbering suppressed for newer root, child, bibliography or unavailable timestamps');
}
{
  const source = paper(lines('\\inputfrom{macros/}{first}', '\\include{notcompiled}',
    '\\newcommand{\\demo}{\\input{sample}}', '\\newcommand{\\loader}{\\subimport{extra}{foo}}'), '\\includeonly{}');
  const files = new Map([[path('macros/first.tex'), '\\input{defs}\n\\newcommand{\\Field}{F}'],
    [path('macros/defs.tex'), '\\newcommand{\\Angle}{A}'], [path('notcompiled.tex'), '\\newcommand{\\Never}{N}']]);
  for (const shared of [true, false]) {
    const probes = new Map();
    const read = name => {
      const key = name.replaceAll('\\', '/');
      if (!probes.has(key)) probes.set(key, Promise.resolve(files.get(key) ?? null));
      return probes.get(key);
    };
    const index = shared ? analyzeArticleStructure(rootPath, source, read) : undefined;
    const macros = await extractProjectMacros(source, rootPath, read, index);
    assert.deepEqual(macros, { '\\Field': 'F', '\\Angle': 'A' });
    assert.deepEqual([...probes.keys()].sort(), [...files.keys()].slice(0, shared ? 3 : 2).sort());
  }
  console.log('PASS shared analysis and standalone macro extraction, no hidden, conditional or excluded definitions');
}

if (process.argv.includes('--tex')) {
  const folder = mkdtempSync(join(tmpdir(), 'texline-dependencies-'));
  try {
    const files = {
      'root.tex': paper(lines('\\inputfrom{chapters/}{first.tex}', '\\include{selected}', '\\include{omitted}',
        '\\subfileinclude{parts/extra}', '\\includefrom{other/}{second}'),
        '\\usepackage{subfiles}\n\\includeonly{selected,parts/extra,other/second}'),
      'chapters/first.tex': lines('\\section{First}\\label{first}', '\\input{plain}', '\\subinputfrom{inner/}{part.v2.tex}'),
      'chapters/plain.tex': '\\section{Plain}\\label{plain}',
      'chapters/inner/part.v2.tex': '\\section{Nested}\\label{nested}',
      'selected.tex': '\\section{Selected}\\label{selected}',
      'omitted.tex': '\\section{Omitted}\\label{omitted}',
      'parts/extra.tex': lines('\\documentclass[../root.tex]{subfiles}', '\\begin{document}', '\\section{Extra}\\label{extra}', '\\end{document}'),
      'other/second.tex': '\\section{Second}\\label{second}',
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(folder, dirname(file)), { recursive: true });
      writeFileSync(join(folder, file), '\\typeout{TL-READ:' + file + '}\n' + text);
    }
    const args = ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-recorder', 'root.tex'];
    const compile = spawnSync('xelatex', args, { cwd: folder, encoding: 'utf8', timeout: 30000, windowsHide: true,
      env: { ...process.env, TEXMFHOME: join(folder, 'texmf'), TEXMFVAR: join(folder, 'var'),
        TEXMFCONFIG: join(folder, 'config'), TEXMFCACHE: join(folder, 'cache'), TEXMFOUTPUT: folder } });
    assert.equal(compile.status, 0, compile.error?.message ?? (compile.stdout + compile.stderr).slice(-2000));
    const fls = readFileSync(join(folder, 'root.fls'), 'utf8').replaceAll('\\', '/');
    const entries = fls.split(/\r?\n/).filter(line => line.startsWith('INPUT '));
    // The engine may open an excluded file to probe its existence. The recorder
    // proves access, while typeout and the aux files prove which content ran.
    const probed = Object.keys(files).filter(file => entries.some(line => line.endsWith('/' + file) || line === 'INPUT ' + file));
    const actual = [...compile.stdout.matchAll(/^TL-READ:([^\r\n]+)/gm)].map(m => m[1]);
    assert.deepEqual(actual, ['root.tex', 'chapters/first.tex', 'chapters/plain.tex', 'chapters/inner/part.v2.tex',
      'selected.tex', 'parts/extra.tex', 'other/second.tex']);
    for (const file of actual) assert.ok(probed.includes(file), 'no recorder evidence for ' + file);
    const aux = ['root.aux', 'selected.aux', 'parts/extra.aux', 'other/second.aux'].map(f => readFileSync(join(folder, f), 'utf8')).join('\n');
    const seen = [...aux.matchAll(/\\newlabel\{([^}]+)\}/g)].map(m => m[1]);
    assert.deepEqual(seen, ['first', 'plain', 'nested', 'selected', 'extra', 'second']);
    const result = await inspect(files, 'compile');
    expected(result, ['First', 'Plain', 'Nested', 'Selected', 'Extra', 'Second']);
    assert.deepEqual(result.loaded.coverage.files.map(p => p.replaceAll('\\', '/')), actual.map(path));
    assert.deepEqual(result.loaded.nodes.flatMap(n => n.labels ?? []), seen);
    console.log('PASS XeLaTeX -no-shell-escape: recorder', probed, 'executed', actual, 'aux labels', seen);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
