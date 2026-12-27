import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

// Exercise the real TypeScript parser, query projection and dispatch path
// in memory, without booting a WebView or enabling the user's agent service.
const mock = {
  '../../bridge/nativeBridge': { bridge: { isNative: false } },
  '../article/preflightAnalyzer': {}, './agentActivity': {}, '../../pdf/opticalDiffModel': {},
};
const modules = new Map();
function load(file) {
  if (modules.has(file.href)) return modules.get(file.href);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  modules.set(file.href, exports);
  Function('exports', 'require', outputText)(exports, path => mock[path] ?? load(new URL(path + '.ts', file)));
  return exports;
}
const { buildPaperGraph } = load(new URL('../src/features/paperMap/graph.ts', import.meta.url));
const { loadPaperGraph, paperSnapshotKey } = load(new URL('../src/features/paperMap/load.ts', import.meta.url));
const { LocalAgentBridgeController } = load(new URL('../src/features/agent/localAgentBridge.ts', import.meta.url));
function toolSchema(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const line = source.split('\n').find(line => line.includes('{"name":"get_paper_map"'));
  return JSON.parse(line.trim().replace(/,$/, '')).inputSchema;
}
const schema = toolSchema('../native/src/local_agent_control.cpp');
assert.deepEqual(schema, toolSchema('../apple/macOS/LocalAgentControl.swift'));
assert.deepEqual(schema.properties.view.enum, ['outline', 'objects', 'references', 'structure', 'links', 'citations', 'unresolved']);
assert.equal(schema.additionalProperties, false);
assert.equal(schema.properties.key.maxLength, 512);
assert.equal(schema.properties.limit.maximum, 100);
assert.equal(schema.properties.snapshot_id.maxLength, 128);
assert.deepEqual(schema.properties.scope.enum, ['project', 'compile']);
const workspace = 'D:/纸稿';
const approvedKey = paperSnapshotKey(workspace);
assert.equal(approvedKey('D:\\纸稿\\Draft.tex'), approvedKey('D:/纸稿/Draft.tex'));
assert.notEqual(approvedKey('D:/纸稿/Draft.tex'), approvedKey('D:/纸稿/draft.tex'));
assert.notEqual(approvedKey('/Papers/Title.tex'), approvedKey('/papers/Title.tex'));
assert.notEqual(approvedKey('/Papers/Title.tex'), approvedKey('/Papers\\Title.tex'));
const rootPath = workspace + '/main.tex';
const drafts = new Map([
  ['main.tex', ['\\documentclass{article}', '\\begin{document}', '\\section{Survey}',
    '\\input{notes}', '\\input{blocked}', '\\input{data}', '\\bibliography{library}', '\\end{document}'].join('\n')],
  ['notes.tex', '\\section{Unsaved notes}\\cite{Wang}'],
  ['blocked.tex', '\\section{Denied draft}'],
  ['library.bib', '@article{Wang, title={Unsaved reference}, year={2026}}'],
]);
const leafName = path => path.split(/[\\/]/).pop();
const calls = [];
const bridge = mock['../../bridge/nativeBridge'].bridge;
bridge.invoke = async (method, args) => {
  calls.push({ method, ...args });
  const name = leafName(args.path);
  if (name === 'blocked.tex') throw Error('Access denied');
  if (name === 'data.tex') return { ok: true, content: '\\section{On disk}' };
  return { ok: true };
};
const snapshot = {
  rootPath, active: rootPath, workspace, lang: 'zh', current: () => true,
  readBuffer: file => drafts.get(leafName(file)),
  indexed: [workspace + '/unapproved.tex'], cached: () => '\\section{Unapproved cache}',
};
const loaded = await loadPaperGraph(snapshot);
assert.equal(loaded.truncated, true);
assert.ok(calls.length >= 5);
assert.ok(calls.every(c => c.method === 'file.read' && c.approvedWorkspaceDir === workspace));
assert.deepEqual(new Set(calls.filter(c => c.validateOnly).map(c => leafName(c.path))), new Set(drafts.keys()));
assert.deepEqual(calls.filter(c => !c.validateOnly).map(c => leafName(c.path)), ['data.tex']);
assert.doesNotMatch(JSON.stringify(loaded), /Unapproved cache|Denied draft/);
assert.deepEqual(loaded.nodes.filter(n => n.kind === 'section').map(n => n.title), ['Survey', 'Unsaved notes', 'On disk']);
assert.ok(loaded.nodes.some(n => n.kind === 'reference' && n.title === 'Unsaved reference'));
await assert.rejects(loadPaperGraph({ ...snapshot, active: workspace + '/blocked.tex' }));
await assert.rejects(loadPaperGraph({ ...snapshot, current: () => false }), { name: 'AbortError' });
await assert.rejects(loadPaperGraph({ ...snapshot, rootPath: 'untitled.tex' }));
await assert.rejects(loadPaperGraph({ ...snapshot, workspace: '' }));

const graph = buildPaperGraph({
  rootPath, lang: 'zh',
  files: [{ filePath: rootPath, text: [
    '\\documentclass{article}', '\\begin{document}', '\\section{样地}',
    '\\begin{figure}\\includegraphics{secret-image.png}\\caption{样地分布}\\label{fig:region}\\end{figure}',
    '\\section{方法}\\label{sec:ambiguous}', '\\section{结果}\\label{sec:ambiguous}',
    '\\ref{fig:region} \\ref{sec:ambiguous} \\ref{missing} \\cite{Wang}',
    '\\bibliography{library}', '\\end{document}',
  ].join('\n') }],
  bibFiles: [{ filePath: workspace + '/library.bib', text: [
    '@article{Wang, author={Wang, J.}, title={Sample}, year={2025}, crossref={Proc}}',
    '@book{Proc, title={Conference}, year={2024}}',
    '@book{unused, title={Do not publish}, year={2026}}',
  ].join('\n') }],
});
graph.edges.push({ from: 'n0', to: 'n1', kind: 'ref', key: 'inferred-only', origin: 'inferred',
  command: 'ref', filePath: rootPath, line: 42 });
let version = 0, reads = 0;
const host = {
  getWorkspaceDir: () => workspace, getActiveFilePath: () => rootPath,
  getActiveDocIdentity: () => ({ bufferId: 'b', docGen: 1, docVersion: version }),
  getPaperGraph: async ws => { assert.equal(ws, workspace); ++reads; return graph; },
};
const ctrl = new LocalAgentBridgeController(host);
const query = (args, workspaceDir = workspace) => ctrl.dispatchTool('get_paper_map', args, { workspaceDir });
for (const args of [{ file: rootPath }, { view: 'ai' }, { offset: -1 }, { offset: 0.5 }, { limit: 0 }, { limit: 101 },
  { key: null }, { node_id: '' }, { key: 'x'.repeat(513) }, { limit: '1' }]) {
  await assert.rejects(query(args), { code: 400 });
}
await assert.rejects(query({}, 'D:/another'), { code: 409 });
await assert.rejects(query({}, ''), { code: 403 });
assert.equal(reads, 0);

const outline = await query({});
assert.equal(outline.counts.sections, 3);
assert.equal(outline.counts.references, 2);
assert.equal(outline.counts.links, 3);
assert.equal(outline.counts.citations, 2);
assert.equal(outline.nodes.length, 4);
assert.equal(outline.inferred_included, false);
const objects = await query({ view: 'objects', key: 'fig:region' });
assert.equal(objects.nodes[0].kind, 'figure');
const links = await query({ view: 'links', node_id: objects.nodes[0].id });
assert.equal(links.total, 1);
assert.equal(links.edges[0].line, 7);
assert.equal(links.nodes.length, 2);
assert.deepEqual(links.edges.map(e => e.origin), ['explicit']);
const structure = await query({ view: 'structure', limit: 1 });
assert.equal(structure.next_offset, 1);
assert.equal(structure.edges[0].origin, 'structural');
const contains = await query({ view: 'structure', key: 'fig:region' });
assert.equal(contains.edges.length, 1);
assert.equal(contains.edges[0].to, objects.nodes[0].id);
const citations = await query({ view: 'citations' });
assert.deepEqual(citations.edges.map(e => e.kind), ['cite', 'crossref']);
assert.equal((await query({ view: 'citations', key: 'wang' })).total, 0);
assert.equal((await query({ view: 'references', key: 'Wang' })).nodes[0].bib.year, '2025');
const unresolved = await query({ view: 'unresolved' });
assert.deepEqual(unresolved.unresolved.map(e => e.reason), ['ambiguous', 'missing']);
assert.doesNotMatch(JSON.stringify([outline, objects, links, structure, citations, unresolved]),
  /secret-image|Do not publish|inferred-only|snippet|images|mathTex|D:\//);

const access = host.getPaperGraph;
for (const filePath of ['D:/纸稿-外/main.tex', 'D:/纸稿/../main.tex', 'D:/纸稿/main.tex:other.tex', 'D:/纸稿/key.txt']) {
  host.getPaperGraph = async () => ({ ...graph, nodes: [{ ...graph.nodes[0], filePath }] });
  await assert.rejects(query({}), { code: 403 });
}
host.getPaperGraph = async () => { ++version; return graph; };
await assert.rejects(query({}), { code: 409 });
host.getPaperGraph = async () => { ctrl.syncControlState({ paused: true }); return graph; };
await assert.rejects(query({}), { code: 409 });
ctrl.syncControlState({ paused: false });
host.getPaperGraph = async () => { throw Error('secret absolute path'); };
await assert.rejects(query({}), error => error.code === 409 && !error.message.includes('secret'));
const before = reads;
host.getPaperGraph = async ws => {
  await new Promise(resolve => setTimeout(resolve, 5));
  return access(ws);
};
await Promise.all(Array.from({ length: 12 }, () => query({})));
assert.equal(reads, before + 1);
host.getPaperGraph = access;
await query({});
assert.equal(reads, before + 2);

const leaf = citations.edges[0];
const many = Array.from({ length: 50_000 }, (_, i) => ({ ...leaf, filePath: rootPath, line: i + 1 }));
host.getPaperGraph = async () => ({ ...graph, edges: many, truncated: true });
const times = [];
for (let i = 0; i < 30; ++i) {
  const start = performance.now();
  const page = await query({ view: 'links', offset: 49_980, limit: 25 });
  times.push(performance.now() - start);
  assert.equal(page.total, many.length);
  assert.equal(page.truncated, true);
  assert.equal(page.next_offset, null);
  assert.equal(page.edges.length, 20);
  assert.equal(page.nodes.length, 2);
  assert.equal(page.edges[0].line, 49_981);
  assert.ok(JSON.stringify(page).length < 9000);
}
times.sort((a, b) => a - b);
console.log('PASS get_paper_map: 7 views, workspace isolation, stale reads, cancellation, no inferred links');
console.log('50,000-edge projection (30 runs, excludes parsing and native transport):',
  { medianMs: times[15].toFixed(2), p95Ms: times[28].toFixed(2) });

if (process.argv.includes('--stress')) {
  const sections = Array.from({ length: 1500 }, (_, i) =>
    '\\section{观测点 ' + i + '}\\label{site:' + i + '}\n' +
    ('\\ref{site:' + i + '}\\cite{Sample}\n').repeat(7));
  const text = ['\\documentclass{article}', '\\begin{document}', ...sections,
    '\\bibliography{library}', '\\end{document}'].join('\n');
  let parses = 0;
  host.getPaperGraph = async () => {
    ++parses;
    await new Promise(resolve => setImmediate(resolve));
    return buildPaperGraph({ rootPath, lang: 'zh', files: [{ filePath: rootPath, text }],
      bibFiles: [{ filePath: workspace + '/library.bib', text: '@book{Sample,title={Sample}}' }] });
  };
  const runBatch = async () => {
    const pages = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      query({ view: 'citations', limit: 25, offset: i * 25 })));
    assert.ok(pages.every(page => page.edges.length === 25 && page.total === 10500 &&
      page.counts.sections === 1500 && page.counts.links === 21000 && !page.truncated));
    assert.equal(ctrl.pendingPaperMap, undefined);
  };
  await runBatch();
  global.gc?.();
  const baseline = process.memoryUsage().heapUsed;
  const batches = [];
  for (let i = 0; i < 10; ++i) {
    const start = performance.now();
    await runBatch();
    batches.push(performance.now() - start);
  }
  assert.equal(parses, 11);
  global.gc?.();
  const retained = process.memoryUsage().heapUsed - baseline;
  batches.sort((a, b) => a - b);
  console.log('1,500 sections / 21,000 explicit links / 12 concurrent requests per batch (Node, in-memory parser + dispatch):',
    { requests: 120, parses: parses - 1, medianBatchMs: batches[5].toFixed(2),
      maxBatchMs: batches[9].toFixed(2), heapChangeAfterGcMiB: global.gc ? (retained / 1048576).toFixed(2) : 'unmeasured' });
}
ctrl.destroy();
