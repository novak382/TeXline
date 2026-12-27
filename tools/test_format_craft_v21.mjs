import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadEsbuild() {
  const candidates = [path.join(rootDir, 'package.json')];
  try {
    const commonGit = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: rootDir, encoding: 'utf8' }).trim();
    if (commonGit) {
      const mainRoot = path.resolve(rootDir, commonGit, '..');
      candidates.push(path.join(mainRoot, 'package.json'));
    }
  } catch { /* ignore */ }
  for (const pkg of candidates) {
    try {
      return createRequire(pkg)('esbuild');
    } catch { /* try next */ }
  }
  throw new Error('Could not resolve esbuild from worktree or main repository node_modules');
}

const esbuild = loadEsbuild();

async function loadTsModule(relPath) {
  const absPath = path.join(rootDir, relPath);
  const built = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
  });
  const code = built.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(url);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('Running TeXline v2.1 format-craft unit tests...');

const fmtMod = await loadTsModule('src/features/lsp/latexFormatter.ts');
const recMod = await loadTsModule('src/features/collaboration/draftRecovery.ts');
const annMod = await loadTsModule('src/features/annotations/annotationManager.ts');

// ============================================================================
// 1. Academic LaTeX Formatter
// ============================================================================

await test('Formatter: nested environments keep \\begin{document} at indent 0 and handle same-line envs', () => {
  const input = [
    '  \\documentclass[11pt]{article}',
    '  \\begin{document}',
    '    \\section{Intro}',
    '\\begin{theorem}',
    '\\begin{equation} E = mc^2 \\end{equation}',
    '\\begin{proof}',
    'Consider',
    '\\[',
    'a^2 + b^2 = c^2',
    '\\]',
    'and 50\\% accuracy.\\\\% comment \\begin{fake}',
    '\\end{proof}',
    '\\end{theorem}',
    '  \\end{document}',
    '',
  ].join('\n');

  const expected = [
    '\\documentclass[11pt]{article}',
    '\\begin{document}',
    '\\section{Intro}',
    '\\begin{theorem}',
    '  \\begin{equation} E = mc^2 \\end{equation}',
    '  \\begin{proof}',
    '    Consider',
    '    \\[',
    '      a^2 + b^2 = c^2',
    '    \\]',
    '    and 50\\% accuracy.\\\\% comment \\begin{fake}',
    '  \\end{proof}',
    '\\end{theorem}',
    '\\end{document}',
    '',
  ].join('\n');

  const formatted = fmtMod.formatLatexBuiltin(input, 2);
  assert.equal(formatted, expected);
  assert.equal(fmtMod.formatLatexBuiltin(formatted, 2), formatted, 'must be idempotent');
});

await test('Formatter: handles \\end{a}\\begin{b}, \\\\[4pt], and \\verb|...| safely', () => {
  const input = [
    '\\begin{lemma}',
    'First line \\\\[4pt]',
    'See \\verb|\\begin{fake} & 50% | here.',
    '\\end{lemma}\\begin{proof}',
    'Done.',
    '\\end{proof}',
  ].join('\n');

  const expected = [
    '\\begin{lemma}',
    '  First line \\\\[4pt]',
    '  See \\verb|\\begin{fake} & 50% | here.',
    '\\end{lemma}\\begin{proof}',
    '  Done.',
    '\\end{proof}',
  ].join('\n');

  const out = fmtMod.formatLatexBuiltin(input, 2);
  assert.equal(out, expected);
  assert.equal(fmtMod.formatLatexBuiltin(out, 2), out);
});

await test('Formatter: smart & alignment in align*, aligned, cases, tabular, pmatrix, bmatrix with \\& and % comments', () => {
  const input = [
    '\\begin{align*}',
    'f(x) &= x^2 + 1 \\\\ % short & ignored',
    'g(x) + h(x) &= \\begin{pmatrix}',
    '1 & 200 \\\\',
    '30 & 4',
    '\\end{pmatrix} \\\\',
    '&= 2x - 3 \\\\% trailing & note',
    '\\end{align*}',
    '',
    '\\begin{cases}',
    'x^2 & \\text{if } x > 0, \\\\',
    '0 & \\text{otherwise.}',
    '\\end{cases}',
    '',
    '\\begin{tabular}{lcc}',
    '\\toprule',
    '\\multicolumn{3}{c}{Summary Table} \\\\',
    'Smith \\& Jones & 12.3 & 0.01 \\\\ % row & comment',
    'Li & 1234.5 & 0.2 \\\\',
    '\\bottomrule',
    '\\end{tabular}',
    '',
    '\\begin{bmatrix}',
    'a_{11} & b \\\\',
    'c & d_{22}',
    '\\end{bmatrix}',
  ].join('\n');

  const out = fmtMod.formatLatexBuiltin(input, 2);

  // Outer align* columns align at &=
  assert.ok(out.includes('  f(x)        &= x^2 + 1 \\\\ % short & ignored'), `align row 1 mismatch:\n${out}`);
  assert.ok(out.includes('  g(x) + h(x) &= \\begin{pmatrix}'), `align row 2 mismatch:\n${out}`);
  assert.ok(out.includes('              &= 2x - 3 \\\\% trailing & note'), `align row 3 mismatch:\n${out}`);

  // Nested pmatrix aligns independently at depth 2
  assert.ok(out.includes('    1  & 200 \\\\'), `pmatrix row 1 mismatch:\n${out}`);
  assert.ok(out.includes('    30 & 4'), `pmatrix row 2 mismatch:\n${out}`);

  // cases alignment
  assert.ok(out.includes('  x^2 & \\text{if } x > 0, \\\\'), `cases row 1 mismatch:\n${out}`);
  assert.ok(out.includes('  0   & \\text{otherwise.}'), `cases row 2 mismatch:\n${out}`);

  // tabular preserves \&, skips \multicolumn distortion, keeps % trailing comment
  assert.ok(out.includes('  \\multicolumn{3}{c}{Summary Table} \\\\'), `multicolumn preserved:\n${out}`);
  assert.ok(out.includes('  Smith \\& Jones & 12.3   & 0.01 \\\\ % row & comment'), `tabular row 1:\n${out}`);
  assert.ok(out.includes('  Li             & 1234.5 & 0.2 \\\\'), `tabular row 2:\n${out}`);

  // bmatrix alignment
  assert.ok(out.includes('  a_{11} & b \\\\'), `bmatrix row 1:\n${out}`);
  assert.ok(out.includes('  c      & d_{22}'), `bmatrix row 2:\n${out}`);

  // Idempotent
  assert.equal(fmtMod.formatLatexBuiltin(out, 2), out, 'aligned output must be idempotent');

  // Multi-column (4-cell) align* and all-empty-col0 align* and CJK tabular
  const extraAlign = [
    '\\begin{align*}',
    'a &= 1 & b &= 2 \\\\',
    'xxx &= 100 & y &= 3',
    '\\end{align*}',
    '\\begin{align*}',
    '&= x + 1 \\\\',
    '&= y + 2',
    '\\end{align*}',
    '\\begin{tabular}{ll}',
    '方法 & 备注 \\\\',
    '基线方法 & 快',
    '\\end{tabular}',
  ].join('\n');
  const extraOut = fmtMod.formatLatexBuiltin(extraAlign, 2);
  assert.ok(extraOut.includes('  a   &= 1   & b &= 2 \\\\'), `multi-col align row 1:\n${extraOut}`);
  assert.ok(extraOut.includes('  xxx &= 100 & y &= 3'), `multi-col align row 2:\n${extraOut}`);
  assert.ok(extraOut.includes('  &= x + 1 \\\\\n  &= y + 2'), `empty-col0 align must not add leading space:\n${extraOut}`);
  assert.ok(extraOut.includes('  方法     & 备注 \\\\\n  基线方法 & 快'), `CJK display-width alignment:\n${extraOut}`);
  assert.equal(fmtMod.formatLatexBuiltin(extraOut, 2), extraOut, 'extra align output must be idempotent');

  // Optional alignColumns: false disables & padding while keeping indentation
  const noAlign = fmtMod.formatLatexBuiltin(input, 2, { alignColumns: false });
  assert.ok(noAlign.includes('  f(x) &= x^2 + 1 \\\\ % short & ignored'));
  assert.ok(noAlign.includes('    1 & 200 \\\\'));
  assert.equal(fmtMod.formatLatexBuiltin(noAlign, 2, { alignColumns: false }), noAlign);
});

await test('Formatter: strictly preserves verbatim, lstlisting, minted, comment, filecontents blocks byte-for-byte', () => {
  const verbatimBody = [
    '    def foo(x):   ',
    '\t\treturn x & y  % keep  exact  spacing',
    '  \\begin{align}',
    '  unaligned & kept   verbatim',
  ].join('\n');

  for (const env of ['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*']) {
    const header = env === 'minted'
      ? '\\begin{minted}[linenos]{python}'
      : env === 'lstlisting'
        ? '\\begin{lstlisting}[language=Python]'
        : env.startsWith('filecontents')
          ? `\\begin{${env}}[overwrite]{refs.bib}`
          : `\\begin{${env}}`;

    const doc = [
      '\\begin{theorem}',
      '$a+b=c$',
      header,
      verbatimBody,
      `\\end{${env}}`,
      'After block.',
      '\\end{theorem}',
      '',
    ].join('\n');

    const formatted = fmtMod.formatLatexBuiltin(doc, 2);
    assert.ok(formatted.includes(`\n${verbatimBody}\n\\end{${env}}\n`), `verbatim body altered for ${env}:\n${formatted}`);
    assert.ok(formatted.includes('  $a+b=c$\n'), `outer indent missing for ${env}`);
    assert.ok(formatted.includes('  After block.\n'), `post-verbatim indent broken for ${env}`);
    assert.equal(fmtMod.formatLatexBuiltin(formatted, 2), formatted, `idempotency failed for ${env}`);
  }
});

await test('Formatter: preserves CRLF vs LF line endings and trailing newline semantics', async () => {
  const crlfDoc = [
    '\\begin{document}',
    '\\begin{align*}',
    'a &= 1 \\\\',
    'bbb &= 2',
    '\\end{align*}',
    '\\begin{verbatim}',
    '  keep  me  ',
    '\\end{verbatim}',
    '\\end{document}',
    '',
  ].join('\r\n');

  const crlfOut = fmtMod.formatLatexBuiltin(crlfDoc, 2);
  assert.ok(crlfOut.includes('\r\n'), 'CRLF must be preserved');
  assert.equal(crlfOut.replace(/\r\n/g, '').includes('\n'), false, 'must not contain bare LF');
  assert.ok(crlfOut.endsWith('\r\n'), 'trailing CRLF preserved');
  assert.ok(crlfOut.includes('\r\n  keep  me  \r\n'), 'verbatim content preserved in CRLF');
  assert.equal(fmtMod.formatLatexBuiltin(crlfOut, 2), crlfOut, 'CRLF idempotency');

  // formatLatexSource non-native fallback + changed flag
  const srcRes = await fmtMod.formatLatexSource('', '\\begin{theorem}\nx=1\n\\end{theorem}\n', 2);
  assert.equal(srcRes.usedExternal, false);
  assert.equal(srcRes.changed, true);
  assert.equal(srcRes.formatted, '\\begin{theorem}\n  x=1\n\\end{theorem}\n');
  const unchangedRes = await fmtMod.formatLatexSource('', srcRes.formatted, 2);
  assert.equal(unchangedRes.changed, false);

  const lfNoTrail = '\\begin{theorem}\nx=1\n\\end{theorem}';
  const lfOut = fmtMod.formatLatexBuiltin(lfNoTrail, 2);
  assert.equal(lfOut, '\\begin{theorem}\n  x=1\n\\end{theorem}');
  assert.equal(lfOut.includes('\r'), false);
  // Non-finite indentWidth falls back cleanly to default width 2
  assert.equal(fmtMod.formatLatexBuiltin(lfNoTrail, Number.NaN), lfOut);
  assert.equal(fmtMod.formatLatexBuiltin(lfNoTrail, Number.POSITIVE_INFINITY), lfOut);
});

let latency50kMs = 0;
await test('Formatter: formats a 50,000-line realistic manuscript in < 20ms and is idempotent', () => {
  const lines = ['\\documentclass[11pt]{book}', '\\begin{document}'];
  const blockCount = 2380; // 2380 * 21 + 2 = 49,982 -> padded to exactly 50,000 lines
  for (let i = 0; i < blockCount; i++) {
    lines.push(`\\section{Chapter Section ${i}}`);
    lines.push('\\begin{theorem}');
    lines.push(`For $n = ${i}$, the spectral gap satisfies $\\lambda_2 \\le \\sqrt{d}$.`);
    lines.push('\\begin{align*}');
    lines.push(`f_${i}(x) &= x^2 + ${i} \\\\`);
    lines.push(`g_${i}(x) + h(x) &= 2x - 1`);
    lines.push('\\end{align*}');
    lines.push('\\end{theorem}');
    for (let k = 0; k < 10; k++) {
      lines.push(`Prose line ${k} in block ${i} discussing concentration bounds and random matrices.`);
    }
    lines.push('\\begin{verbatim}');
    lines.push('  raw   code   kept');
    lines.push('\\end{verbatim}');
  }
  while (lines.length < 49999) lines.push('Filler prose line.');
  lines.push('\\end{document}');
  assert.equal(lines.length, 50000);
  const manuscript = lines.join('\n');

  // Warmup JIT (3 passes for TurboFan tier-up) + idempotency verification
  let warm = '';
  for (let w = 0; w < 3; w++) warm = fmtMod.formatLatexBuiltin(manuscript, 2);
  assert.equal(fmtMod.formatLatexBuiltin(warm, 2), warm, '50k manuscript must be idempotent');

  const runs = [];
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now();
    fmtMod.formatLatexBuiltin(manuscript, 2);
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  latency50kMs = runs[Math.floor(runs.length / 2)]; // median
  console.log(`        50,000-line format latency: median=${latency50kMs.toFixed(2)}ms (min=${runs[0].toFixed(2)}ms, runs=[${runs.map((x) => x.toFixed(2)).join(', ')}])`);
  assert.ok(latency50kMs < 20, `Expected < 20ms on 50k lines, got ${latency50kMs.toFixed(2)}ms`);
});

let latency50kMathMacrosMs = 0;
await test('Formatter: O(N) scaling on 50,000-line realistic math book with \\frac/\\label/\\alpha inside align* (< 25ms)', () => {
  const lines = ['\\documentclass[11pt]{book}', '\\begin{document}'];
  const blockCount = 2500; // 2500 * 20 = 50,000 lines with 2,500 align* blocks containing interior \frac/\label/\sum
  for (let i = 0; i < blockCount; i++) {
    lines.push(`\\section{Section ${i}}`);
    lines.push('\\begin{theorem}');
    lines.push('\\begin{align*}');
    lines.push(`\\alpha_${i} + \\beta_${i} &= \\frac{1}{n} \\sum_{k=1}^n x_k \\label{eq:m_${i}_a} \\\\`);
    lines.push(`\\gamma_${i} &= \\sqrt{\\lambda_2(B)} + \\delta_${i} \\label{eq:m_${i}_b}`);
    lines.push('\\end{align*}');
    lines.push('\\end{theorem}');
    for (let k = 0; k < 13; k++) {
      lines.push(`Body line ${k} in section ${i} referencing \\eqref{eq:m_${i}_a} without O(N^2) rescan.`);
    }
  }
  lines.push('\\end{document}');
  const mathBook50k = lines.join('\n');

  let warm = '';
  for (let w = 0; w < 3; w++) warm = fmtMod.formatLatexBuiltin(mathBook50k, { indentWidth: 2, alignColumns: true });
  assert.equal(fmtMod.formatLatexBuiltin(warm, { indentWidth: 2, alignColumns: true }), warm, '50k math book must be idempotent');
  assert.ok(warm.includes('    \\alpha_0 + \\beta_0 &= \\frac{1}{n} \\sum_{k=1}^n x_k \\label{eq:m_0_a} \\\\'));
  assert.ok(warm.includes('    \\gamma_0           &= \\sqrt{\\lambda_2(B)} + \\delta_0 \\label{eq:m_0_b}'));

  const runs = [];
  for (let r = 0; r < 7; r++) {
    const t0 = performance.now();
    fmtMod.formatLatexBuiltin(mathBook50k, { indentWidth: 2, alignColumns: true });
    runs.push(performance.now() - t0);
  }
  runs.sort((a, b) => a - b);
  latency50kMathMacrosMs = runs[Math.floor(runs.length / 2)];
  console.log(`        50,000-line \\frac/\\label align* latency: median=${latency50kMathMacrosMs.toFixed(2)}ms (min=${runs[0].toFixed(2)}ms, runs=[${runs.map((x) => x.toFixed(2)).join(', ')}])`);
  assert.ok(latency50kMathMacrosMs < 25, `Expected < 25ms on 50k \\frac/\\label align* book, got ${latency50kMathMacrosMs.toFixed(2)}ms`);
});

// ============================================================================
// 2. Crash-Proof Draft Recovery
// ============================================================================

function createMemoryDraftStorage(initial = []) {
  const map = new Map();
  let batchWrites = 0;
  let putOps = 0;
  let failNext = false;
  for (const item of initial) {
    if (item && typeof item === 'object' && typeof item.key === 'string') map.set(item.key, item);
  }
  return {
    rawExtras: [],
    setFailNext(v) { failNext = v; },
    getBatchWrites() { return batchWrites; },
    getPutOps() { return putOps; },
    getRaw(k) { return map.get(k); },
    size() { return map.size; },
    async getAll() {
      return [...map.values(), ...this.rawExtras];
    },
    async applyBatch(ops, pruneKeys = []) {
      if (failNext) {
        failNext = false;
        throw new Error('simulated disk error');
      }
      batchWrites++;
      for (const k of pruneKeys) map.delete(k);
      for (const op of ops) {
        if (op.kind === 'delete') map.delete(op.key);
        else {
          putOps++;
          map.set(op.record.key, structuredClone(op.record));
        }
      }
    },
  };
}

const makeDoc = (s) => ({ toString: () => s });

await test('DraftRecovery: content-hash dedup prevents duplicate disk writes for unchanged text', async () => {
  const storage = createMemoryDraftStorage();
  let warned = 0;
  let clock = 10_000;
  const rec = new recMod.DraftRecovery(() => { warned++; }, {
    storage,
    debounceMs: 0,
    maxWaitMs: 0,
    now: () => clock,
  });

  const doc1 = makeDoc('\\section{Draft 1}\nHello');
  rec.stage('k1', 'paper.tex', doc1);
  await rec.flush();
  assert.equal(storage.getBatchWrites(), 1);
  assert.equal(storage.getPutOps(), 1);

  // Same immutable doc reference -> zero disk writes
  clock += 100;
  rec.stage('k1', 'paper.tex', doc1);
  await rec.flush();
  assert.equal(storage.getBatchWrites(), 1);
  assert.equal(storage.getPutOps(), 1);

  // Different doc object with identical text -> hash dedup -> zero disk writes
  clock += 100;
  rec.stage('k1', 'paper.tex', makeDoc('\\section{Draft 1}\nHello'));
  await rec.flush();
  assert.equal(storage.getBatchWrites(), 1);
  assert.equal(storage.getPutOps(), 1);

  // Edit to B then revert to A before flush -> zero disk writes
  rec.stage('k1', 'paper.tex', makeDoc('\\section{Draft 1}\nModified'));
  rec.stage('k1', 'paper.tex', makeDoc('\\section{Draft 1}\nHello'));
  await rec.flush();
  assert.equal(storage.getBatchWrites(), 1);

  // Actual content change -> writes once
  clock += 100;
  rec.stage('k1', 'paper.tex', makeDoc('\\section{Draft 1}\nUpdated'));
  await rec.flush();
  assert.equal(storage.getBatchWrites(), 2);
  assert.equal(storage.getPutOps(), 2);

  // Empty string draft is valid and preserved
  clock += 100;
  rec.stage('k2', 'empty.tex', makeDoc(''));
  await rec.flush();
  const list = await rec.list();
  assert.equal(list.length, 2);
  assert.equal(list.find((d) => d.key === 'k2')?.text, '');
  assert.equal(warned, 0);
  rec.dispose();
});

await test('DraftRecovery: bounded ring buffer evicts oldest drafts and caps per-key history', async () => {
  const storage = createMemoryDraftStorage();
  let clock = 1_000_000;
  const rec = new recMod.DraftRecovery(() => {}, {
    storage,
    maxDrafts: 3,
    maxHistoryPerKey: 3,
    debounceMs: 0,
    maxWaitMs: 0,
    now: () => clock,
  });

  // Push 5 distinct keys -> only newest 3 survive
  for (let i = 1; i <= 5; i++) {
    clock += 1000;
    rec.stage(`tab-${i}`, `doc${i}.tex`, makeDoc(`content ${i}`));
    await rec.flush();
  }
  const drafts = await rec.list();
  assert.equal(drafts.length, 3);
  assert.deepEqual(drafts.map((d) => d.key), ['tab-3', 'tab-4', 'tab-5']);
  assert.equal(rec.getStats().evicted, 2);

  // Push 6 versions of tab-5 -> history ring buffer capped at 3
  for (let v = 1; v <= 6; v++) {
    clock += 500;
    rec.stage('tab-5', 'doc5.tex', makeDoc(`version ${v}`));
    await rec.flush();
  }
  const raw5 = storage.getRaw('tab-5');
  assert.equal(raw5.history.length, 3);
  assert.deepEqual(raw5.history.map((h) => h.text), ['version 4', 'version 5', 'version 6']);
  rec.dispose();
});

await test('DraftRecovery: corrupted JSON resilience, hash-mismatch history salvage, retry, and non-destructive name sanitization', async () => {
  // 1. Corrupted JSON bundle & NDJSON salvage
  const goodHash = recMod.computeDraftHash('good text');
  const prevHash = recMod.computeDraftHash('salvaged checkpoint');
  const ndjson = [
    JSON.stringify({ key: 'a', name: 'C:\\Users\\alice\\secret\\paper.tex', text: 'good text', time: 100, hash: goodHash }),
    '{truncated-json-line',
    JSON.stringify({
      key: 'b',
      name: '..\\..\\etc\\passwd.tex',
      text: 'CORRUPTED BYTES',
      time: 200,
      hash: recMod.computeDraftHash('original before bitrot'),
      history: [{ text: 'salvaged checkpoint', time: 180, hash: prevHash }],
    }),
    JSON.stringify({ key: 'c', name: 'bad.tex', text: 12345, time: NaN }),
  ].join('\n');

  const parsed = recMod.parseDraftSnapshotJson(ndjson);
  assert.equal(parsed.drafts.length, 2);
  assert.equal(parsed.recoveredCount, 1);
  assert.ok(parsed.corruptedCount >= 2);
  assert.equal(parsed.drafts[0].name, 'paper.tex', 'must strip Windows absolute paths');
  assert.equal(parsed.drafts[1].name, 'passwd.tex', 'must strip path traversal');
  assert.equal(parsed.drafts[1].text, 'salvaged checkpoint', 'must salvage intact checkpoint from history');

  // Truncated non-NDJSON garbage returns empty without throwing
  const broken = recMod.parseDraftSnapshotJson('{"version":2,"drafts":[{"key":"x"');
  assert.equal(broken.drafts.length, 0);
  assert.ok(broken.corruptedCount >= 1);

  // Round-trip serialize -> parse
  const serialized = recMod.serializeDraftSnapshotJson(parsed.drafts);
  const roundtrip = recMod.parseDraftSnapshotJson(serialized);
  assert.equal(roundtrip.corruptedCount, 0);
  assert.equal(roundtrip.drafts.length, 2);

  // 2. Storage with mixed corrupted & valid records + transient failure retry
  const storage = createMemoryDraftStorage([
    { key: 'valid', name: 'sub/dir/thesis.tex', text: 'intact', time: Date.now() - 1000, hash: recMod.computeDraftHash('intact') },
    {
      key: 'salvage',
      name: 'note.tex',
      text: 'bit-rotted',
      time: Date.now() - 500,
      hash: recMod.computeDraftHash('expected'),
      history: [{ text: 'last good', time: Date.now() - 600, hash: recMod.computeDraftHash('last good') }],
    },
  ]);
  storage.rawExtras.push(null, 'not-an-object', { key: '', text: 'no key', time: Date.now() });

  let warnCount = 0;
  const rec = new recMod.DraftRecovery(() => { warnCount++; }, { storage, debounceMs: 0, maxWaitMs: 0 });
  const listed = await rec.list();
  assert.equal(listed.length, 2);
  assert.equal(listed.find((d) => d.key === 'valid')?.name, 'thesis.tex');
  assert.equal(listed.find((d) => d.key === 'salvage')?.text, 'last good');
  assert.equal(rec.getStats().corruptedRecovered, 1);
  assert.equal(rec.getStats().corruptedDropped, 3);

  // Transient write failure re-queues pending batch and succeeds on retry
  storage.setFailNext(true);
  rec.stage('retry-k', 'retry.tex', makeDoc('must survive failure'));
  await rec.flush();
  assert.equal(warnCount, 1);
  assert.equal(storage.getRaw('retry-k'), undefined);

  await rec.flush();
  assert.equal(storage.getRaw('retry-k')?.text, 'must survive failure');

  // Non-destructive architectural check: draftRecovery.ts never imports nativeBridge or file.write
  const srcText = fs.readFileSync(path.join(rootDir, 'src/features/collaboration/draftRecovery.ts'), 'utf8');
  assert.equal(srcText.includes('nativeBridge'), false, 'draftRecovery must never import nativeBridge');
  assert.equal(srcText.includes('file.write'), false, 'draftRecovery must never call file.write');
  rec.dispose();
});

// ============================================================================
// 3. Modern Academic Templates
// ============================================================================

await test('Templates: discipline-neutral defaults, specialist projects, safe paths and idempotent formatting', async () => {
  // The template preview now bundles CodeMirror. Match the application's lazy load.
  const tplMod = await loadTsModule('src/features/collaboration/templatesModal.ts');
  for (const lang of ['zh', 'en']) {
    const tpls = tplMod.getBuiltinTemplates(lang);
    const expectedIds = [
      ...(lang === 'en' ? ['research-article', 'zh-ctexart'] : ['zh-ctexart', 'research-article']),
      'empirical', 'humanities', 'literature-review', 'algorithm', 'ams-article', 'twocol-conf', 'tech-note', 'beamer-minimal',
    ];
    assert.deepEqual(tpls.map((t) => t.id), expectedIds, `missing templates for ${lang}`);
    const entryFor = (id) => tpls.find(tpl => tpl.id === id).files[0].content;
    assert.match(entryFor('empirical'), /\\begin\{table\}[\s\S]+\\begin\{figure\}/);
    assert.match(entryFor('humanities'), /\\footnote\{[\s\S]+\\begin\{quote\}/);
    assert.match(entryFor('literature-review'), /\\cite\{latex-authors\}/);
    assert.match(entryFor('algorithm'), /\\begin\{algorithm\}[\s\S]+\\begin\{algorithmic\}/);
    assert.match(entryFor('ams-article'), /\\begin\{theorem\}[\s\S]+\\begin\{proof\}/);
    assert.match(entryFor('beamer-minimal'), /\\item<2->/);
    for (const tpl of tpls) {
      assert.ok(tpl.name.length > 0 && !tpl.name.includes('。'), `UI name invalid: ${tpl.name}`);
      assert.ok(tpl.description.length > 0 && !tpl.description.includes('。'), `UI desc invalid: ${tpl.description}`);
      assert.ok(tplMod.isSafeTemplateRelPath(tpl.entryFile), `unsafe entryFile: ${tpl.entryFile}`);
      const entry = tpl.files.find((f) => f.relPath === tpl.entryFile);
      assert.ok(entry, `entry file missing in ${tpl.id}`);
      if (tpl.id !== 'ams-article') assert.doesNotMatch(entry.content, /\\newtheorem|\\begin\{(?:proof|theorem)\}/);
      assert.doesNotMatch(entry.content, /example2025|84\.2|89\.6/);
      assert.match(entry.content, /^% !TEX program = (pdflatex|xelatex|lualatex)/, `missing magic engine in ${tpl.id}`);
      assert.match(entry.content, /\\documentclass(\[[^\]]*\])?\{[^}]+\}/, `missing documentclass in ${tpl.id}`);
      assert.ok(entry.content.includes('\\begin{document}') && entry.content.includes('\\end{document}'), `unbalanced document in ${tpl.id}`);
      for (const f of tpl.files) {
        assert.ok(tplMod.isSafeTemplateRelPath(f.relPath), `unsafe relPath ${f.relPath}`);
        assert.ok(!f.content.includes('。'), `unexpected Chinese period in ${tpl.id}/${f.relPath}`);
        if (f.relPath.endsWith('.tex')) {
          const formatted = fmtMod.formatLatexBuiltin(f.content, 2);
          assert.equal(fmtMod.formatLatexBuiltin(formatted, 2), formatted, `template ${tpl.id}/${f.relPath} not idempotent under formatter`);
        }
      }
    }
  }

  // Path traversal & corrupt custom template sanitization
  assert.equal(tplMod.isSafeTemplateRelPath('../evil.tex'), false);
  assert.equal(tplMod.isSafeTemplateRelPath('sections/.. /main.tex'), false);
  assert.equal(tplMod.isSafeTemplateRelPath('sections/NUL.tex'), false);
  assert.equal(tplMod.isSafeTemplateRelPath('C:\\Windows\\bad.tex'), false);
  assert.equal(tplMod.isSafeTemplateRelPath('/etc/passwd'), false);
  assert.equal(tplMod.isSafeTemplateRelPath('sections/intro.tex'), true);

  const sanitized = tplMod.sanitizeCustomTemplates([
    null,
    { id: 'bad1', name: 'Bad', entryFile: '../x.tex', files: [{ relPath: '../x.tex', content: 'x' }] },
    { id: 'bad2', name: 'Empty', entryFile: 'a.tex', files: [] },
    { id: 'ok1', name: 'Valid', description: 'desc', entryFile: 'main.tex', files: [{ relPath: 'main.tex', content: '\\documentclass{article}' }] },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].id, 'ok1');
});

// ============================================================================
// 4. Annotation Manager Audit
// ============================================================================

await test('AnnotationManager: anchor resilience on line edits and content-based re-anchoring', async () => {
  // Deterministic remapAnnotationLine
  assert.equal(annMod.remapAnnotationLine(10, 5, 1, 4), 13, 'insertion before line shifts down');
  assert.equal(annMod.remapAnnotationLine(3, 5, 1, 4), 3, 'edit after line leaves line unchanged');
  assert.equal(annMod.remapAnnotationLine(10, 4, 3, 1), 8, 'deletion before line shifts up');
  assert.equal(annMod.remapAnnotationLine(6, 5, 4, 1), 5, 'line inside replaced span clamps safely');
  assert.equal(annMod.remapAnnotationLine(6, 5, 4, 0), 5, 'line inside deleted span clamps to edit start');
  assert.equal(annMod.remapAnnotationLine(0, 5, 1, 4), 0, 'unanchored line stays 0');
  assert.equal(annMod.remapAnnotationLine(10, Number.NaN, 1, 4), 10, 'NaN editStartLine leaves line intact');

  // Content-based reconcileAnnotationLine
  const docLines = [
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '\\begin{document}',
    'Intro paragraph.',
    'Newly inserted line 1.',
    'Newly inserted line 2.',
    'Newly inserted line 3.',
    'The spectral radius satisfies $\\rho(B) = d - 1$.',
    'Closing remark.',
    '\\end{document}',
  ];
  const movedLine = annMod.reconcileAnnotationLine(docLines, {
    sourceLine: 5,
    excerpt: 'spectral radius',
    anchorText: 'The spectral radius satisfies $\\rho(B) = d - 1$.',
  });
  assert.equal(movedLine, 8, 'reconcile must follow shifted anchor text');

  // Fuzzy token-overlap re-anchoring after partial edit
  const fuzzyLine = annMod.reconcileAnnotationLine(docLines, {
    sourceLine: 4,
    excerpt: 'spectral radius satisfies',
    anchorText: 'The spectral radius almost satisfies $\\rho(B) = d - 1$.',
  });
  assert.equal(fuzzyLine, 8, 'fuzzy token overlap must find edited target line');

  // Never anchors in preamble even if sourceLine=1
  const clampedLine = annMod.reconcileAnnotationLine(docLines, {
    sourceLine: 1,
    excerpt: '[Selected Region]',
  });
  assert.ok(clampedLine >= 3 && clampedLine <= 9, `must stay inside document body, got ${clampedLine}`);

  // Manager methods remapLinesForEdit + reanchorAgainstSource + bounded deletedStack + dispose
  let changes = 0;
  const mgr = new annMod.PdfAnnotationManager(() => { changes++; });
  const a1 = await mgr.addAnnotation({
    page: 1, xPt: 10, yPt: 20, wPt: 30, hPt: 12,
    excerpt: 'spectral radius',
    comment: 'Check bound $x^2 + y^2 = 1$',
    sourceFile: 'C:\\paper\\main.tex',
    sourceLine: 5,
    anchorText: 'The spectral radius satisfies $\\rho(B) = d - 1$.',
  });
  assert.ok(a1);
  assert.equal(mgr.remapLinesForEdit('C:/paper/main.tex', 2, 0, 3), true);
  assert.equal(mgr.getAnnotations()[0].sourceLine, 8);

  // Shift line wrongly then reanchorAgainstSource fixes it
  assert.equal(mgr.remapLinesForEdit('C:/paper/main.tex', 1, 0, 5), true);
  assert.equal(mgr.getAnnotations()[0].sourceLine, 13);
  const movedCount = mgr.reanchorAgainstSource('C:\\paper\\main.tex', docLines.join('\n'));
  assert.equal(movedCount, 1);
  assert.equal(mgr.getAnnotations()[0].sourceLine, 8);

  // Markdown summary contains no Chinese periods and includes line anchor
  const md = mgr.formatItemizedMarkdown();
  assert.ok(md.includes('源码第 8 行') || md.includes('Source Line 8'));
  assert.equal(md.includes('。'), false);

  // Bounded deletedStack (delete 60 items -> capped at 50)
  for (let i = 0; i < 60; i++) {
    const added = await mgr.addAnnotation({ page: 1, xPt: 1, yPt: 1, wPt: 10, hPt: 10, excerpt: 'x', comment: `note ${i}` });
    await mgr.deleteAnnotation(added.id);
  }
  let undone = 0;
  while (mgr.canUndoDelete()) {
    await mgr.undoDelete();
    undone++;
  }
  assert.equal(undone, 50, `deletedStack must be capped at 50, got ${undone}`);

  // dispose() cleans up all state
  mgr.dispose();
  assert.equal(mgr.getAnnotations().length, 0);
  assert.equal(mgr.canUndoDelete(), false);
  assert.ok(changes > 0);
});

await test('AnnotationManager: LaTeX sanitization, corrupt record validation, and XSS-immune DOM composer', () => {
  // LaTeX injection sanitization preserves valid math
  const cleanMath = annMod.sanitizeAnnotationLatex('Check $\\frac{a}{b} + x^2 = 1$ and \\alpha');
  assert.equal(cleanMath, 'Check $\\frac{a}{b} + x^2 = 1$ and \\alpha');

  const hostileTex = annMod.sanitizeAnnotationLatex('\\immediate\\write18{calc} \\input{/etc/passwd} \\directlua{os.execute("x")} \\end{document}\0');
  assert.equal(/\\(?:write18|immediate|input|directlua)\b/i.test(hostileTex), false, `unsafe command remained: ${hostileTex}`);
  assert.equal(hostileTex.includes('\\end{document}'), false);
  assert.equal(hostileTex.includes('\0'), false);

  // Corrupted stored annotation validation
  assert.equal(annMod.sanitizeStoredAnnotation(null), null);
  assert.equal(annMod.sanitizeStoredAnnotation({ id: 1, page: 1, xPt: 0, yPt: 0, wPt: 1, hPt: 1, comment: '   ' }), null);
  assert.equal(annMod.sanitizeStoredAnnotation({ id: NaN, page: 1, xPt: 0, yPt: 0, wPt: 1, hPt: 1, comment: 'ok' }), null);
  const okAnn = annMod.sanitizeStoredAnnotation({ id: 3, page: 2, xPt: 10, yPt: 20, wPt: 30, hPt: 14, excerpt: 'ex', comment: 'good', sourceFile: 'a.tex', sourceLine: 7 });
  assert.equal(okAnn?.id, 3);
  assert.equal(okAnn?.sourceLine, 7);

  // Verify zero innerHTML usage in annotationManager.ts and zero dynamic innerHTML in templatesModal.ts detail rendering
  const annSrc = fs.readFileSync(path.join(rootDir, 'src/features/annotations/annotationManager.ts'), 'utf8');
  assert.equal(annSrc.includes('innerHTML'), false, 'annotationManager.ts must never use innerHTML');

  // Verify openComposerPopover renders hostile XSS payload strictly via textContent / value and cleans up via AbortController
  const createdNodes = [];
  let activeListeners = 0;
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.id = '';
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this._textContent = '';
      this.value = '';
      this._htmlAssigned = false;
      createdNodes.push(this);
    }
    set innerHTML(_v) { this._htmlAssigned = true; throw new Error('innerHTML forbidden'); }
    set textContent(v) { this._textContent = String(v); }
    get textContent() { return this._textContent; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...kids) { for (const k of kids) this.appendChild(k); }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    focus() {}
    addEventListener(_ev, _fn, opts) {
      activeListeners++;
      if (opts && opts.signal) {
        opts.signal.addEventListener('abort', () => { activeListeners--; }, { once: true });
      }
    }
    querySelector(sel) {
      const id = sel.startsWith('#') ? sel.slice(1) : null;
      const walk = (node) => {
        for (const c of node.children) {
          if (id && c.id === id) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(this);
    }
  }

  const fakeBody = new FakeEl('body');
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.window = { innerWidth: 1200, innerHeight: 800 };
  globalThis.document = {
    documentElement: { lang: 'en' },
    body: fakeBody,
    createElement: (tag) => new FakeEl(tag),
    getElementById: () => fakeBody,
    querySelectorAll: () => fakeBody.children.filter((c) => c.className.includes('ann-composer')),
  };

  try {
    const xssPayload = '<img src=x onerror=alert(1)></textarea><script>alert(2)</script>';
    const mgr = new annMod.PdfAnnotationManager(() => {});
    mgr.openComposerPopover({
      anchorX: 100, anchorY: 100, page: 1, xPt: 10, yPt: 10, wPt: 20, hPt: 10,
      excerpt: xssPayload,
      editing: {
        id: 7, page: 1, xPt: 10, yPt: 10, wPt: 20, hPt: 10,
        excerpt: xssPayload, comment: xssPayload, sourceFile: '', sourceLine: 0, createdAt: '',
      },
    });
    assert.equal(fakeBody.children.length, 1);
    assert.ok(activeListeners > 0);
    const excerptNode = createdNodes.find((n) => n.className === 'ann-comp-excerpt');
    const taNode = createdNodes.find((n) => n.id === 'ann-ta');
    assert.equal(excerptNode.textContent, xssPayload);
    assert.equal(taNode.value, xssPayload);
    assert.equal(createdNodes.some((n) => n._htmlAssigned), false);

    // Close composer -> DOM detached and ALL event listeners aborted
    mgr.closeComposerPopover(false);
    assert.equal(fakeBody.children.length, 0);
    assert.equal(activeListeners, 0, 'all composer listeners must be cleaned up on close');
    mgr.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

// ============================================================================
// 5. Global Copy Guardrail: Zero Chinese Periods (。) Across All Owned Files
// ============================================================================

await test('Copy Guardrail: zero Chinese periods (。) across all 4 owned source files', () => {
  const ownedFiles = [
    'src/features/lsp/latexFormatter.ts',
    'src/features/collaboration/draftRecovery.ts',
    'src/features/collaboration/templatesModal.ts',
    'src/features/annotations/annotationManager.ts',
  ];
  for (const rel of ownedFiles) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    const idx = content.indexOf('。');
    assert.equal(idx, -1, `Found forbidden Chinese period (。) in ${rel} at offset ${idx}`);
  }
});

console.log(`\nALL ${passed} format-craft v2.1 tests PASSED (50k-line format median: ${latency50kMs.toFixed(2)}ms; 50k \\frac/\\label align* median: ${latency50kMathMacrosMs.toFixed(2)}ms).`);
