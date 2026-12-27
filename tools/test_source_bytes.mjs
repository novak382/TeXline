import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');
const { history, undo, redo, isolateHistory } = require('@codemirror/commands');
const source = {};
const transpiled = ts.transpileModule(readFileSync('src/editor/sourceBytes.ts', 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
Function('exports', 'require', transpiled.outputText)(source, require);
const { sourceBreaks, sourceBytesExtension, sourceBytes, diskBreaks, syncDiskBreaks, agentSourceBytes } = source;

function buffer(raw) {
  const view = {
    state: EditorState.create({ doc: raw, extensions: [history(), sourceBytesExtension(raw)] }),
    dispatch: tr => { view.state = tr.state; },
    apply: transaction => view.dispatch(view.state.update(transaction)),
    save: () => sourceBytes(view.state.doc, view.state.field(sourceBreaks)),
  };
  return view;
}

const normalized = s => s.replace(/\r\n?/g, '\n');
const tag = '\uFEFF';
let checked = 0;
function verify(view, raw) {
  assert.deepEqual(Buffer.from(view.save(), 'utf8'), Buffer.from(raw, 'utf8'));
  assert.equal(view.state.doc.toString(), normalized(raw));
  checked++;
}
const lines = ['\\begin{table*}[t]', '% 分组 𝜆', '\\caption{\\textbf{结果}}', 'A & 12 \\\\[4pt]', 'Ω & 13 \\\\', '\\end{table*}', ''];
for (const sep of ['\n', '\r\n', '\r']) {
  const raw = lines.join(sep);
  const v = buffer(raw);
  assert.equal(v.state.field(sourceBreaks).mixed, undefined);
  verify(v, raw);
  const at = normalized(raw).indexOf('12');
  v.apply({ changes: { from: at, to: at + 2, insert: '120.5' } });
  verify(v, raw.replace('12', '120.5'));
  assert(undo(v)); verify(v, raw);
  assert(redo(v)); verify(v, raw.replace('12', '120.5'));
  v.apply({ changes: { from: 0, insert: 'start\n' } });
  verify(v, 'start' + sep + raw.replace('12', '120.5'));
}

// The expected bytes are built by editing unique placeholders in raw source,
// independently of line-number mapping and without parsing the TeX.
let seed = 260127;
const rand = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
for (let sample = 0; sample < 200; sample++) {
  const rows = [tag + 'α%', '\\begin{align}', 'a&=1', 'b&=2', 'c&=3', '\\end{align}', '\\footnote{页 🌱}', '尾'];
  const separators = rows.map(() => ['\r', '\r\n', '\n'][rand(3)]);
  const raw = rows.map((text, i) => text + separators[i]).join('');
  const v = buffer(raw);
  verify(v, raw);
  const edits = [[rows[1], '\\begin{aligned}'], [rows[3] + '\n' + rows[4], 'β&=22'], [rows[6], '\\footnote{页 \\emph{2}}']];
  const replacements = edits.map(([old, replacement]) => {
    const from = normalized(raw).indexOf(old);
    return { from, to: from + old.length, replacement };
  });
  const expected = raw.replace(rows[1], edits[0][1])
    .replace(rows[3] + separators[3] + rows[4], edits[1][1]).replace(rows[6], edits[2][1]);
  const agent = agentSourceBytes(v.state, replacements);
  assert.deepEqual(agent, { before: raw, after: expected });
  v.apply({ changes: replacements.map(e => ({ from: e.from, to: e.to, insert: e.replacement })) });
  verify(v, expected);
  assert(undo(v)); verify(v, raw); assert(redo(v)); verify(v, expected);
  v.apply({ changes: { from: 0, to: v.state.doc.length, insert: agent.before }, effects: diskBreaks(agent.before), annotations: isolateHistory.of('full') });
  verify(v, raw);
  assert(undo(v)); verify(v, expected); assert(redo(v)); verify(v, raw);
}
console.log('PASS UTF-8, supplementary characters, CRLF/LF/CR, multirange changes, agent undo/redo, seed 260127, 200 fixtures');

const mixed = 'a\r\nb\nc\rd\r\ne\nf\ng';
const v = buffer(mixed);
v.apply({ changes: { from: 0, to: 2, insert: '' }, userEvent: 'delete.backward' });
v.apply({ changes: { from: 0, to: 2, insert: '' }, userEvent: 'delete.backward' });
verify(v, 'c\rd\r\ne\nf\ng');
assert(undo(v)); verify(v, mixed);
assert(redo(v)); verify(v, 'c\rd\r\ne\nf\ng');
const external = '一行\r\n二行\r\n三行\r\n';
v.apply({ changes: { from: 0, to: v.state.doc.length, insert: external }, effects: diskBreaks(external), annotations: isolateHistory.of('full') });
verify(v, external);
assert(undo(v)); verify(v, 'c\rd\r\ne\nf\ng'); assert(redo(v)); verify(v, external);
v.apply(syncDiskBreaks(normalized(external))); verify(v, normalized(external));
const synced = buffer('a\r\nb\nc\r');
synced.apply({ changes: { from: 0, to: 1, insert: 'A' } });
synced.apply(syncDiskBreaks('A\nb\nc\n'));
assert(undo(synced)); verify(synced, 'a\nb\nc\n');
const syncedDeletion = buffer('a\r\nb\nc\r');
syncedDeletion.apply({ changes: { from: 0, to: 2 } });
syncedDeletion.apply(syncDiskBreaks('b\nc\n'));
assert(undo(syncedDeletion)); verify(syncedDeletion, 'a\nb\nc\n');
assert(redo(syncedDeletion)); verify(syncedDeletion, 'b\nc\n');
const collision = buffer('A\rB\nC');
collision.apply({ changes: { from: 2, to: 3 } });
verify(collision, 'A\r\r\nC'); assert(undo(collision)); verify(collision, 'A\rB\nC');
console.log('PASS merged deletion history, disk-only format change, independent tabs, empty line at CR/LF boundary');
for (const [origin, expected] of [
  ['A\rB\nC\r\nD', 'A\rX\nB\nC\r\nD'],
  ['A\rB\nC\r\nD', 'X\nA\rB\nC\r\nD'],
  ['A\rX\nB\nC\r\nD', 'A\rB\nC\r\nD'],
]) {
  const w = buffer(origin);
  w.apply({ changes: { from: 0, to: w.state.doc.length, insert: normalized(expected) } });
  verify(w, expected);
  assert.equal(source.formatLikeDisk(origin, normalized(expected)), expected);
  assert(undo(w)); verify(w, origin);
}
assert.equal(source.formatLikeDisk('a\r\nb\r\n', 'a\n新\nb\n'), 'a\r\n新\r\nb\r\n');
assert.equal(source.formatLikeDisk('a\rb\r', 'a\n新\nb\n'), 'a\r新\rb\r');
console.log('PASS full-document replacement preserves unchanged prefix/suffix separators');
const long = mixed.repeat(17000);
const large = buffer(long);
const start = performance.now();
const map = large.state.field(sourceBreaks);
for (let i = 0; i < 200; i++) large.apply({ changes: { from: 1, insert: '乙' } });
assert.equal(large.state.field(sourceBreaks), map);
verify(large, 'a' + '乙'.repeat(200) + long.slice(1));
console.log('PASS bytes=' + checked + ' snapshots, 102001 lines, 200 CM transactions + serialization ms=' + (performance.now() - start).toFixed(1));

// Exercise the actual local-agent host with a memory-only SHA-checked RPC
// transport and an actual CM history. No authorisation or network is involved.
{
  const host = {};
  const js = ts.transpileModule(readFileSync('src/core/localAgentHost.ts', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const raw = 'A\r\nx=1\n批准\rnext\r\n';
  const view = buffer(raw);
  const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
  let disk = tag + raw;
  const bridge = {
    async invoke(method, p) {
      assert.equal(method, 'file.write');
      if (p.expectedSha256 !== hash(disk)) return { ok: false, conflict: true };
      disk = (p.preserveBom ? tag : '') + p.content;
      return { ok: true, sha256: hash(disk) };
    },
  };
  const deps = {
    '../bridge/nativeBridge': { bridge },
    '../features/agent/localAgentBridge': {
      isLocalAgentDesktopTransport: () => false,
      LocalAgentBridgeController: class {
        constructor(adapter) { this.adapter = adapter; }
        syncWorkspaceToNative() {}
      },
    },
    '../ui/i18n': {},
  };
  Function('exports', 'require', js.outputText)(host, id => deps[id] ?? require(id));
  const file = 'C:/test/only.tex';
  const app = {
    currentFilePath: file, lastKnownSha256: hash(disk), lastKnownHasBom: true,
    settings: { localAgentAllowAutoWrite: true }, activeBufferId: '1', docGeneration: 1, isCompiling: true,
    isEditorDirty: () => false, getDocVersion: () => 1, getEditorText: () => view.state.doc.toString(),
    encodeAgentSource: edits => agentSourceBytes(view.state, edits),
    applyBatchEditsAtomic(edits) {
      view.apply({ changes: edits.map(p => ({ from: p.from, to: p.to, insert: p.replacement })) });
      return true;
    },
    restoreFileAtomic(content) {
      view.apply({ changes: { from: 0, to: view.state.doc.length, insert: content }, effects: diskBreaks(content) });
    },
    onAtomicWriteCommitted: (_, sha) => { app.lastKnownSha256 = sha; },
    markExternalRecheckPending() {},
  };
  const { adapter } = await host.mountLocalAgentBridge(app);
  const edits = [{ from: 2, to: 8, oldText: 'x=1\n批准', replacement: 'x=2' }];
  const applied = await adapter.applyPatchesAndDiff(edits);
  assert(applied.ok);
  const edited = 'A\r\nx=2\rnext\r\n';
  assert.equal(disk, tag + edited);
  assert.equal(applied.preContent, raw);
  verify(view, edited);
  assert((await adapter.revertAppliedTurn(file, applied.preContent, applied.sha256)).ok);
  verify(view, raw);
  assert.equal(disk, tag + raw);
  disk = 'external\n';
  assert.equal((await adapter.applyPatchesAndDiff(edits)).code, 409);
  assert.equal(disk, 'external\n');
  verify(view, raw);
  console.log('PASS localAgentHost apply, cross-line rollback, external SHA conflict (mock disk)');
}

// Optional, explicit output directory. Only compile our own synthetic text.
// Pass an unused directory in an isolated working copy. Keep logs on failure.
if (['--tex', '--check-tex'].includes(process.argv[2])) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const build = process.argv[2] === '--tex';
  const out = resolve(process.argv[3]);
  if (build) mkdirSync(out);
  const text = [
    '\\documentclass[twocolumn,UTF8,fontset=fandol]{ctexart}\r\n',
    '\\begin{document}\r参考表~\\ref{tab:main}。\n',
    '\\begin{table*}[t]\r\n\\centering\n',
    '\\caption{样本 \\textbf{A} 与 B}\r\\label{tab:main}\n',
    '\\begin{tabular}{lr}\r\nA & 12 \\\\[4pt]\nB & 13 \\\\\r',
    '\\end{tabular}\n\\end{table*}\r\n\\end{document}\n',
  ].join('');
  const sample = buffer(text), at = normalized(text).indexOf('12');
  async function compile(name, expected) {
    const cwd = resolve(out, name);
    if (build) mkdirSync(cwd);
    const file = resolve(cwd, 'main.tex');
    if (build) writeFileSync(file, Buffer.from(tag + sample.save()));
    verify(sample, expected);
    assert.deepEqual(readFileSync(file), Buffer.from(tag + expected));
    const run = (exe, args) => execFileSync(exe, args, { cwd, encoding: 'utf8', timeout: 80000, windowsHide: true });
    if (build) for (let pass = 0; pass < 2; pass++) run('xelatex', [
      '-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', '-synctex=1', 'main.tex',
    ]);
    const aux = readFileSync(resolve(cwd, 'main.aux'), 'utf8');
    assert.match(aux, /\\newlabel\{tab:main\}\{\{1\}\{\d+\}/);
    const log = readFileSync(resolve(cwd, 'main.log'), 'utf8');
    assert.doesNotMatch(log, /Warning: .*undefined|Missing character:|^!/m);
    const job = getDocument({
      data: new Uint8Array(readFileSync(resolve(cwd, 'main.pdf'))),
      useSystemFonts: false, isEvalSupported: false, cMapPacked: true,
      cMapUrl: resolve('public/pdfjs/cmaps') + sep,
      standardFontDataUrl: resolve('public/pdfjs/standard_fonts') + sep,
    });
    const pages = [];
    try {
      const result = await job.promise;
      for (let i = 1; i <= result.numPages; i++) {
        const page = await result.getPage(i);
        const content = await page.getTextContent();
        pages.push(content.items.map(item => item.str).join('').replace(/\s+/g, ' '));
        page.cleanup();
      }
    } finally { await job.destroy(); }
    const pdf = pages.join(' / ');
    if (build) writeFileSync(resolve(cwd, 'extracted.txt'), pdf, 'utf8');
    console.log(name, log.split(/\r?\n/)[0], pdf);
    return { aux, pdf };
  }
  const original = await compile('original', text);
  assert.match(original.pdf, /参考表 1。.*表 1: 样本 A 与 B.*A 12\s*B 13/);
  sample.apply({ changes: { from: at, to: at + 2, insert: '12.50' } });
  const revised = await compile('one-cell', text.replace('12', '12.50'));
  assert.deepEqual(revised, { aux: original.aux, pdf: original.pdf.replace('A 12', 'A 12.50') });
  assert(undo(sample));
  assert.deepEqual(await compile('undo', text), original);
  console.log('PASS', build ? '6 XeLaTeX runs' : 'verified existing outputs',
    'exact source bytes, aux label/page, extracted PDF text, no undefined references');
}
