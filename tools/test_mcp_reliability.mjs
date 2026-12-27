// Independent expected source positions in an isolated, synthetic manuscript.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const bridge = { isNative: false };
const stubs = {
  '../../bridge/nativeBridge': { bridge }, '../bridge/nativeBridge': { bridge },
  '../article/preflightAnalyzer': {}, './agentActivity': {}, '../../pdf/opticalDiffModel': {},
  '../ui/i18n': { tr: (_, key) => key },
};
const modules = new Map();
function load(file) {
  if (modules.has(file.href)) return modules.get(file.href);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const obj = {};
  modules.set(file.href, obj);
  Function('exports', 'require', outputText)(obj, path => stubs[path] ?? load(new URL(path + '.ts', file)));
  return obj;
}
const { LocalAgentBridgeController, resolveHunksAgainstDocument } = load(new URL('../src/features/agent/localAgentBridge.ts', import.meta.url));
const { buildPaperGraph } = load(new URL('../src/features/paperMap/graph.ts', import.meta.url));
const workspace = 'D:/科研 projects';
const main = workspace + '/main.tex';
const child = workspace + '/章节/lemma.tex';
const proposal = { turn_id: 'lemma', hunks: [{ old_text: 'Main', new_text: 'Revised' }] };

function fixture(t) {
  const s = {
    active: main, version: 9, text: '\\section{Main}\n\\input{章节/lemma}\n\\ref{lem:a}',
    childText: '\\section{子章}\n\\begin{lemma}\\label{lem:a}正文\\end{lemma}\n\\ref{lem:a} \\ref{lem:a}',
    routed: 0, stale: false,
  };
  const host = {
    getWorkspaceDir: () => workspace, getActiveFilePath: () => s.active, getRootTexPath: () => main,
    getActiveDocIdentity: () => ({ bufferId: 'b1', docGen: 3, docVersion: s.version, filePath: s.active }),
    getOpenTabs: () => [main, child, 'C:/private/OtherPaper.tex'].map(path =>
      ({ path, active: path === s.active, dirty: path === child, name: path.split('/').at(-1) })),
    getActivePdfPath: () => workspace + '/main.pdf', getPdfState: () => ({ stale: s.stale }),
    getCursorPosition: () => ({ line: 1, col: 0 }), getPreferredEngine: () => 'pdflatex',
    getCompileLog: () => '', getDiagnostics: () => [], isDirty: () => false, isAutoWriteAllowed: () => false,
    isCompiling: () => false, getEditorText: () => s.text, getAuxLabels: () => new Map(),
    getLabels: () => [], getOutlineHeadings: () => [{ title: 'StaleLeftBehind', line: 8, level: 1, endLine: 9 }],
    getBibEntries: async () => [{ key: 'UnauthorizedCachedBib' }],
    routePatchesToReview: async () => ({ ok: true, count: ++s.routed }),
    jumpToLine: async () => false, compileCurrent: async () => ({ ok: true }),
    getPaperGraph: async () => ({
      ...buildPaperGraph({ lang: 'zh', rootPath: main, files: [
        {filePath: main, text: s.text}, {filePath: child, text: s.childText},
      ] }),
      sourceRevision: 'fixture' + s.childText.length, truncated: true,
      coverage: { scope: 'project', complete: false, files: [main, child], activeFiles: [main], excludedFiles: [child],
        issues: [{ reason: 'dynamic', filePath: child, command: 'input', line: 2 },
          { reason: 'unread', filePath: main, line: 4, target: '../OtherPaper.tex' }], omittedIssues: 0 },
    }),
  };
  const ctrl = new LocalAgentBridgeController(host);
  t.after(() => ctrl.destroy());
  const call = (tool, args = {}, operationId = 'req') => ctrl.dispatchTool(tool, args, { workspaceDir: workspace, operationId });
  return { s, host, ctrl, call, map: (args, id) => call('get_paper_map', args, id) };
}

test('workspace hides unrelated tabs, exposes active document version', async t => {
  const { call } = fixture(t);
  const ws = await call('get_workspace_state');
  assert.doesNotMatch(JSON.stringify(ws), /OtherPaper/);
  assert.ok(ws.document_version);
});

test('get_structure discards stale outline and unrelated bibliography cache', async t => {
  const { call } = fixture(t);
  const st = await call('get_structure');
  assert.doesNotMatch(JSON.stringify(st), /StaleLeftBehind|UnauthorizedCachedBib/);
  assert.equal(st.outline[0].title, 'Main');
  assert.equal(st.file, main);
  assert.equal(st.document_version, (await call('get_workspace_state')).document_version);
});

test('get_structure never combines old outline with new active path', async t => {
  const { s, call } = fixture(t);
  const pending = call('get_structure');
  s.active = child;
  await assert.rejects(pending, { code: 409 });
});

test('coverage preserves uncertainty, excludes paths outside authority', async t => {
  const { map } = fixture(t);
  const p = await map({});
  assert.doesNotMatch(JSON.stringify(p), /D:|OtherPaper/);
  assert.deepEqual(p.coverage.files, ['main.tex', '章节/lemma.tex']);
  assert.deepEqual(p.coverage.excluded_files, ['章节/lemma.tex']);
  assert.deepEqual(p.coverage.issues.map(i => i.reason), ['dynamic', 'unread']);
  assert.equal(p.coverage.complete, false);
});

test('one row pages retain distinct same-line uses and block changed child snapshot', async t => {
  const { s, map } = fixture(t);
  const query = { view: 'links', key: 'lem:a', limit: 1 };
  const first = await map(query);
  assert.ok(first.snapshot_id);
  const rows = [...first.edges];
  for (let offset = first.next_offset; offset !== null;) {
    const next = await map({ ...query, snapshot_id: first.snapshot_id, offset });
    rows.push(...next.edges);
    offset = next.next_offset;
  }
  assert.deepEqual(rows.map(e => [e.file, e.line, e.column]).sort(),
    [['main.tex', 3, 1], ['章节/lemma.tex', 3, 1], ['章节/lemma.tex', 3, 13]].sort());
  s.childText = '\n' + s.childText;
  await assert.rejects(map({ ...query, snapshot_id: first.snapshot_id, offset: 1 }), { code: 409 });
});

test('real loader sees only approved dirty buffers, invalidates continuation on a BibTeX-only edit', async t => {
  const { loadPaperGraph } = load(new URL('../src/features/paperMap/load.ts', import.meta.url));
  const { s, host, map } = fixture(t);
  const drafts = new Map([
    [main, '\\documentclass{article}\n\\begin{document}\n\\inputfrom{章节/}{lemma.tex}\n\\bibliography{survey}\n\\end{document}'],
    [child, '\\section{未保存的附录}\n论证 \\cite{book}.'],
    [workspace + '/survey.bib', '@book{book,title={First draft},year={2025}}'],
  ]);
  const original = bridge.invoke;
  t.after(() => { bridge.invoke = original; });
  const paths = [];
  bridge.invoke = async (method, args) => {
    paths.push(args.path.replaceAll('\\', '/'));
    assert.equal(method, 'file.read');
    assert.equal(args.approvedWorkspaceDir, workspace);
    assert.equal(args.validateOnly, true);
    return {ok: true};
  };
  host.getPaperGraph = (workspace, signal, scope) => loadPaperGraph({
    rootPath: main, active: s.active, lang: 'zh', workspace, scope, current: () => !signal.aborted,
    readBuffer: path => drafts.get(path.replaceAll('\\', '/')), cached: () => { throw Error('Unexpected cache'); },
  });
  const first = await map({ view: 'outline' });
  assert.ok(first.nodes.some(n => n.title === '未保存的附录'));
  assert.deepEqual(new Set(paths), new Set(drafts.keys()));
  const references = await map({ view: 'references', snapshot_id: first.snapshot_id });
  assert.equal(references.nodes[0].title, 'First draft');
  // Same number of characters and no change to the active document version.
  drafts.set(workspace + '/survey.bib', '@book{book,title={Final draft},year={2025}}');
  await assert.rejects(map({ view: 'references', snapshot_id: first.snapshot_id }), { code: 409 });
  assert.equal((await map({ view: 'references' })).nodes[0].title, 'Final draft');
  assert.equal(s.version, 9);
});

test('a late drawer cannot enqueue an edit against a reopened document', async t => {
  const { mountLocalAgentBridge } = load(new URL('../src/core/localAgentHost.ts', import.meta.url));
  let queued = false;
  const app = {
    currentFilePath: main, activeBufferId: 'b7', docGeneration: 4, getDocVersion: () => 0,
    resolveApprovedWorkspaceDir: () => workspace, getEditorText: () => '\\section{Main}',
    ensureCollabDrawer: async () => {
      ++app.docGeneration;
      return { addBatchSuggestions: () => { queued = true; return {ok:true, count:1}; } };
    },
  };
  const ctrl = await mountLocalAgentBridge(app);
  t.after(() => ctrl.destroy());
  await assert.rejects(ctrl.dispatchTool('propose_edit', proposal, { workspaceDir: workspace }), {code: 409});
  assert.equal(queued, false);
});

test('a stale line hint cannot silently select the nearest paragraph', () => {
  const hunk = [{old_text: 'Lemma', new_text: 'Proof', line_hint: 2}];
  assert.equal(resolveHunksAgainstDocument('Lemma\nOther\n\nLemma', hunk).ok, false);
  assert.equal(resolveHunksAgainstDocument('Other\nChanged\nLemma', hunk).ok, false);
  assert.equal(resolveHunksAgainstDocument('Other\nLemma\nLemma', hunk).ok, true);
});

test('document version blocks stale edits even after identical text returns', async t => {
  const { s, call } = fixture(t);
  const first = await call('get_workspace_state');
  s.version++;
  await assert.rejects(call('propose_edit', { ...proposal, document_version: first.document_version ?? 'stale' }), {code: 409});
  assert.equal(s.routed, 0);
  const current = await call('get_workspace_state');
  assert.equal((await call('propose_edit', { ...proposal, document_version: current.document_version })).ok, true);
  assert.equal(s.routed, 1);
});

test('duplicate concurrent turns cannot create two review batches', async t => {
  const { s, call } = fixture(t);
  const result = await Promise.allSettled([call('propose_edit', proposal), call('propose_edit', proposal)]);
  assert.equal(s.routed, 1);
  assert.equal(result.filter(r => r.reason?.code === 409).length, 1);
});

test('navigation rejects a stale target and reports failed PDF sync honestly', async t => {
  const { s, call, host } = fixture(t);
  const result = await call('navigate', { line: 2, sync_pdf: true, focus_pdf: true });
  assert.equal(result.syncedPdf, false);
  assert.equal(result.focusedPdf, false);
  await assert.rejects(call('navigate', { line: 103 }), { code: 409 });
  host.jumpToLine = async () => { s.version++; return true; };
  await assert.rejects(call('navigate', { line: 1 }), { code: 409 });
});

test('reject stale PDF before loading or rendering bytes', async t => {
  const { s, call } = fixture(t);
  s.stale = true;
  await assert.rejects(call('inspect_pdf_region', { line: 2 }), { code: 409 });
  await assert.rejects(call('render_pdf_page', { page: 1 }), { code: 409 });
});

test('compile must not report a superseded success', async t => {
  const { host, s, call } = fixture(t);
  host.getOpenTabs = () => [];
  host.compileCurrent = async () => { s.version++; return { ok: true }; };
  await assert.rejects(call('compile'), { code: 409 });
});

test('no-op and invalid Unicode hunks never reach the editor', async t => {
  const { call, s } = fixture(t);
  const result = await call('propose_edit', { hunks: [{ old_text: 'Main', new_text: 'Main' }] });
  assert.equal(result.diskModified, false);
  assert.equal(result.hunkCount, 0);
  for (const new_text of ['\ud800', '\udfff', 'abc\u0000def']) {
    await assert.rejects(call('propose_edit', { hunks: [{ old_text: 'Main', new_text }] }), { code: 400 });
  }
  assert.equal(s.routed, 0);
});

test('cross-file label belongs to its own source and cannot escape workspace', async t => {
  const { call, map, s, host } = fixture(t);
  s.childText = '\\caption{Panel}\\label{fig:b}';
  s.text = '\\begin{figure}\\input{章节/lemma}\\end{figure}';
  const objects = await map({ view: 'objects', key: 'fig:b' });
  const [n] = objects.nodes;
  assert.equal(n.file, 'main.tex');
  assert.equal(n.label_sites[0].file, '章节/lemma.tex');
  assert.deepEqual((await call('get_structure')).labels, []);
  s.active = child;
  assert.equal((await call('get_structure')).labels[0].column, 16);
  const graph = await host.getPaperGraph();
  graph.nodes.find(node => node.id === n.id).labelSites[0].filePath = 'D:/private/hidden.tex';
  host.getPaperGraph = async () => graph;
  await assert.rejects(map({ view: 'objects', key: 'fig:b' }), { code: 403 });
});

test('auto-write, compile exception, map refresh, concurrent external changes and atomic rollback', async t => {
  const { mountLocalAgentBridge } = load(new URL('../src/core/localAgentHost.ts', import.meta.url));
  const original = '\\section{Main}\r\n% mixed line endings\n\\label{sec:test}\r';
  let disk = original, source = disk.replace(/\r\n?/g, '\n'), version = 4, conflict = false, writes = 0;
  const app = {
    settings: { localAgentAllowAutoWrite: true }, currentFilePath: main, activeBufferId: 'b7',
    docGeneration: 5, lastKnownSha256: 'v0', lastKnownHasBom: true,
    resolveApprovedWorkspaceDir: () => workspace, isEditorDirty: () => false, getDocVersion: () => version,
    getEditorText: () => source, getOpenTabs: () => [], getPaperGraph: async () => ({
      ...buildPaperGraph({ lang: 'zh', rootPath: main, files: [{filePath: main, text: source}] }),
      sourceRevision: 'fixture' + version,
    }),
    encodeAgentSource: () => ({ before: disk, after: disk.replace('Main', 'Revised') }),
    applyBatchEditsAtomic: ([edit]) => {
      source = source.slice(0, edit.from) + edit.replacement + source.slice(edit.to);
      version++;
      return true;
    },
    restoreFileAtomic: restored => { source = restored.replace(/\r\n?/g, '\n'); version++; },
    onAtomicWriteCommitted: (path, sha) => { assert.equal(path, main); app.lastKnownSha256 = sha; },
    markExternalRecheckPending: () => { conflict = true; },
    compileAgentSafe: async () => { throw new Error('Synthetic compiler failure after successful write'); },
  };
  const oldInvoke = bridge.invoke;
  bridge.invoke = async (method, request) => {
    assert.equal(method, 'file.write');
    assert.equal(request.path, main);
    assert.equal(request.preserveBom, true);
    if (request.expectedSha256 !== 'v' + writes) return { ok: false, conflict: true };
    disk = request.content;
    return { ok: true, sha256: 'v' + ++writes };
  };
  const ctrl = await mountLocalAgentBridge(app);
  t.after(() => { bridge.invoke = oldInvoke; ctrl.destroy(); });
  const call = (tool, args = {}) => ctrl.dispatchTool(tool, args, { workspaceDir: workspace });
  const map = () => call('get_paper_map');
  const start = await map();
  const edit = { ...proposal, document_version: start.document_version, apply_and_diff: true };
  const result = await call('propose_edit', edit);
  assert.equal(result.diskModified, true);
  assert.equal(result.compiled, false);
  assert.doesNotMatch(JSON.stringify(result), /mixed line endings/);
  assert.equal(disk, original.replace('Main', 'Revised'));
  const changed = await map();
  assert.equal(changed.nodes[1].title, 'Revised');
  assert.notEqual(changed.snapshot_id, start.snapshot_id);
  ++writes;
  const rollback = () => call('revert_agent_turn', { turn_id: result.turnId });
  await assert.rejects(rollback(), { code: 409 });
  assert.equal(conflict, true);
  assert.equal(disk, original.replace('Main', 'Revised'));
  --writes;
  assert.equal((await rollback()).diskModified, true);
  assert.equal(disk, original);
  assert.deepEqual((await map()).nodes, start.nodes);
  await assert.rejects(call('propose_edit', edit), { code: 409 });
});

test('cancel one map reader without cancelling a second reader, abort the last', async t => {
  const { ctrl, host, map } = fixture(t);
  const build = host.getPaperGraph;
  let resolve, signal, builds = 0;
  host.getPaperGraph = (_, sig) => { builds++; signal = sig; return new Promise(r => { resolve = r; }); };
  const first = map({}, 'first'), second = map({}, 'second');
  await new Promise(r => setImmediate(r));
  ctrl.handleActivitySignal({ stage: 'cancelled', operationId: 'first' });
  assert.notEqual(signal?.aborted, true);
  resolve(await build());
  await assert.rejects(first, { code: 409 });
  assert.ok((await second).nodes.length);
  assert.equal(builds, 1);
  const third = map({}, 'third');
  await new Promise(r => setImmediate(r));
  ctrl.handleActivitySignal({ stage: 'cancelled', operationId: 'third' });
  const aborted = signal?.aborted;
  resolve(await build());
  await assert.rejects(third, { code: 409 });
  assert.equal(aborted, true);
});
