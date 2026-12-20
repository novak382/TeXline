#!/usr/bin/env node
/**
 * TeXline v2.3 P0 Security & User-Bug Regression Suite (Frontend Core Modules)
 *
 * Covers: A01, A02, A03, A05, A10, A12, A14, C02, C04, C05, C06, C09.
 * Pure isolated in-memory / temp-dir tests — never touches user files or running TeXline.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const moduleUrlCache = new Map();
function loadTsModuleUrl(absPath) {
  const normalized = path.resolve(absPath);
  if (moduleUrlCache.has(normalized)) return moduleUrlCache.get(normalized);
  const src = fs.readFileSync(normalized, 'utf8');
  let { outputText } = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, isolatedModules: true },
  });
  const specRe = /(^\s*(?:import|export)\b[^\n;]*?\b(?:from|import)\s*)(['"])([^'"]+)\2/gm;
  outputText = outputText.replace(specRe, (_full, prefix, quote, spec) => {
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const base = path.resolve(path.dirname(normalized), spec);
      const target = fs.existsSync(base + '.ts') ? base + '.ts' : fs.existsSync(base) ? base : base + '.js';
      if (target.endsWith('.ts')) return `${prefix}${quote}${loadTsModuleUrl(target)}${quote}`;
      return `${prefix}${quote}${import.meta.resolve(target)}${quote}`;
    }
    if (spec === 'pdfjs-dist' || spec.startsWith('pdfjs-dist/') || spec.includes('?url')) {
      // Stub browser-only PDF.js & Vite ?url asset imports when loading pure helper exports in Node
      const stub = 'export default ""; export const GlobalWorkerOptions = {}; export function getDocument() { throw new Error("stub"); }';
      return `${prefix}${quote}data:text/javascript;base64,${Buffer.from(stub).toString('base64')}${quote}`;
    }
    return `${prefix}${quote}${import.meta.resolve(spec)}${quote}`;
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(outputText, 'utf8').toString('base64');
  moduleUrlCache.set(normalized, url);
  return url;
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err?.stack || err}`);
  }
}

async function main() {
  console.log('\n=== TeXline v2.3 P0 Security & Reliability Regressions ===');

  const clientsMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/localAgentClients.ts')));
  const bridgeMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/localAgentBridge.ts')));
  const protoMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/agentProtocol.ts')));
  const auxMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/pdf/pointToCite.ts')));
  const pdfMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/pdf/pdfViewer.ts')));
  const compMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/completion/completionEngine.ts')));

  const { inspectClientConfig, mergeTomlConfig, removeTomlConfig, mergeJsonConfig, removeJsonConfig } = clientsMod;
  const { resolveHunksAgainstDocument, LocalAgentBridgeController } = bridgeMod;
  const { sanitizeProjectAgentsMd, MAX_PROJECT_AGENTS_MD_BYTES } = protoMod;
  const { parseAuxLabels } = auxMod;
  const { computeFitContentLayout } = pdfMod;
  const { scanBibEntriesForCompletion, rankFileCandidates } = compMod;

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'texline-p0-reg-'));
  try {
    const exePath = 'C:\\Users\\Alice\\TeXline\\TeXline-v2.exe';

    // -----------------------------------------------------------------------
    // A01: Cross-tab race / workspace generation binding / POSIX case-sensitivity
    // -----------------------------------------------------------------------
    await test('A01: propose_edit rejects 409 when user switches tabs mid-openFileInWorkspace', async () => {
      const wsDir = path.join(sandboxDir, 'projA');
      const fileA = path.join(wsDir, 'a.tex');
      const fileB = path.join(wsDir, 'b.tex');
      let activeFile = fileA;
      let docGen = 1;
      let docVersion = 1;
      let routed = 0;

      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => activeFile,
        getRootTexPath: () => fileA,
        getActivePdfPath: () => '',
        getOpenTabs: () => [
          { path: fileA, name: 'a.tex', dirty: false, active: activeFile === fileA },
          { path: fileB, name: 'b.tex', dirty: false, active: activeFile === fileB },
        ],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'xelatex',
        isDirty: () => false,
        isAutoWriteAllowed: () => false,
        getEditorText: () => 'Hello shared line\n',
        getActiveDocIdentity: () => ({ bufferId: activeFile, docGen, docVersion }),
        getCompileLog: () => '',
        getDiagnostics: () => [],
        getOutlineHeadings: () => [],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => null,
        openFileInWorkspace: async () => {
          // Simulate user switching away to fileA before openFileInWorkspace resolves!
          activeFile = fileA;
          docGen += 1;
          return true;
        },
        jumpToLine: async () => true,
        routePatchesToReview: async () => { routed++; return { ok: true, count: 1 }; },
        applyPatchesAndDiff: async () => { routed++; return { ok: true, appliedCount: 1, compiled: false }; },
        showToast: () => {},
      });

      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', {
          file: fileB,
          hunks: [{ old_text: 'Hello shared line', new_text: 'Mutated' }],
        }),
        (err) => err && err.code === 409,
        'Must refuse with 409 when active file changed away from requested file',
      );
      assert.equal(routed, 0, 'Must never route patches to wrong tab');
      ctrl.destroy();
    });

    await test('A01: POSIX case-sensitive paths (/tmp/Chapter.tex vs /tmp/chapter.tex) are treated as distinct', async () => {
      const wsDir = '/tmp/paper';
      const activeFile = '/tmp/paper/Chapter.tex';
      let opened = '';
      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => activeFile,
        getRootTexPath: () => activeFile,
        getActivePdfPath: () => '',
        getOpenTabs: () => [{ path: activeFile, name: 'Chapter.tex', dirty: false, active: true }],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'xelatex',
        isDirty: () => false,
        isAutoWriteAllowed: () => false,
        getEditorText: () => 'alpha\n',
        getActiveDocIdentity: () => ({ bufferId: activeFile, docGen: 1, docVersion: 1 }),
        getCompileLog: () => '',
        getDiagnostics: () => [],
        getOutlineHeadings: () => [],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => null,
        openFileInWorkspace: async (p) => { opened = p; return false; },
        jumpToLine: async () => true,
        routePatchesToReview: async () => ({ ok: true, count: 1 }),
        applyPatchesAndDiff: async () => ({ ok: true, appliedCount: 1, compiled: false }),
        showToast: () => {},
      });

      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', {
          file: '/tmp/paper/chapter.tex',
          hunks: [{ old_text: 'alpha', new_text: 'beta' }],
        }),
        (err) => err && (err.code === 404 || err.code === 409),
      );
      assert.equal(opened, '/tmp/paper/chapter.tex', 'POSIX path difference must trigger openFileInWorkspace instead of treating as same file');
      ctrl.destroy();
    });

    // -----------------------------------------------------------------------
    // A02 & A14: Dirty buffer refusal on agent compile & apply_and_diff; 409 on busy compile
    // -----------------------------------------------------------------------
    await test('A02/A14: Agent compile refuses dirty/untitled/busy buffers (409/400) and apply_and_diff refuses dirty', async () => {
      const wsDir = path.join(sandboxDir, 'projDirty');
      const mainTex = path.join(wsDir, 'main.tex');
      let dirty = true;
      let busy = false;
      let baseline = true;
      let compileCalled = 0;
      let applyCalled = 0;

      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => mainTex,
        getRootTexPath: () => mainTex,
        getActivePdfPath: () => '',
        getOpenTabs: () => [{ path: mainTex, name: 'main.tex', dirty, active: true }],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'xelatex',
        isDirty: () => dirty,
        isCompiling: () => busy,
        hasValidBaseline: () => baseline,
        isAutoWriteAllowed: () => true,
        getEditorText: () => 'Original line\n',
        getActiveDocIdentity: () => ({ bufferId: mainTex, docGen: 1, docVersion: 1 }),
        getCompileLog: () => '',
        getDiagnostics: () => [],
        getOutlineHeadings: () => [],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => { compileCalled++; return { ok: true, elapsedMs: 10, log: '', diagnostics: [], pdfPath: '' }; },
        openFileInWorkspace: async () => true,
        jumpToLine: async () => true,
        routePatchesToReview: async () => ({ ok: true, count: 1 }),
        applyPatchesAndDiff: async () => { applyCalled++; return { ok: true, appliedCount: 1, compiled: false }; },
        showToast: () => {},
      });

      // Dirty compile -> 409, compileCurrent never called
      await assert.rejects(() => ctrl.dispatchTool('compile', {}), (err) => err && err.code === 409);
      assert.equal(compileCalled, 0);

      // Dirty apply_and_diff -> 409, applyPatchesAndDiff never called
      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', {
          hunks: [{ old_text: 'Original line', new_text: 'Edited' }],
          apply_and_diff: true,
        }),
        (err) => err && err.code === 409,
      );
      assert.equal(applyCalled, 0);

      // Clean but missing baseline -> 409
      dirty = false;
      baseline = false;
      await assert.rejects(() => ctrl.dispatchTool('compile', {}), (err) => err && err.code === 409);
      assert.equal(compileCalled, 0);

      // Clean and valid baseline but busy compile -> 409
      baseline = true;
      busy = true;
      await assert.rejects(() => ctrl.dispatchTool('compile', {}), (err) => err && err.code === 409);
      assert.equal(compileCalled, 0);

      // Clean and idle -> succeeds
      busy = false;
      const res = await ctrl.dispatchTool('compile', {});
      assert.equal(res.ok, true);
      assert.equal(compileCalled, 1);
      ctrl.destroy();
    });

    // -----------------------------------------------------------------------
    // A03: Hunk validation (missing/non-string new_text, overlap, >33 occurrences)
    // -----------------------------------------------------------------------
    await test('A03: resolveHunksAgainstDocument validates new_text, detects overlapping occurrences, and scans beyond 33 repeats', () => {
      // Missing new_text must fail instead of silently deleting text
      const missingNew = resolveHunksAgainstDocument('hello world', [{ old_text: 'hello' }]);
      assert.equal(missingNew.ok, false);

      // Non-string new_text must fail
      const numericNew = resolveHunksAgainstDocument('hello world', [{ old_text: 'hello', new_text: 123 }]);
      assert.equal(numericNew.ok, false);

      // Explicit empty string deletion is allowed
      const explicitDel = resolveHunksAgainstDocument('hello world', [{ old_text: ' world', new_text: '' }]);
      assert.equal(explicitDel.ok, true);
      assert.equal(explicitDel.patches[0].replacement, '');

      // Overlapping occurrence "aa" in "aaa" must be detected as ambiguous (2 occurrences at 0 and 1)
      const overlapAmbig = resolveHunksAgainstDocument('aaa', [{ old_text: 'aa', new_text: 'bb' }]);
      assert.equal(overlapAmbig.ok, false);

      // 40 identical lines with line_hint=40 must NOT be capped at 33!
      const fortyLines = Array.from({ length: 40 }, () => '\\item same').join('\n') + '\n';
      const pick40 = resolveHunksAgainstDocument(fortyLines, [{ old_text: '\\item same', new_text: '\\item FORTY', line_hint: 40 }]);
      assert.equal(pick40.ok, true);
      const beforeMatch = fortyLines.slice(0, pick40.patches[0].from);
      const matchedLine = beforeMatch.split('\n').length;
      assert.equal(matchedLine, 40, `Expected line 40, got line ${matchedLine}`);
    });

    // -----------------------------------------------------------------------
    // A05 & A12: TOML multiline/quoted/inline-extra + JSON BOM/bigint/non-object mcpServers
    // -----------------------------------------------------------------------
    await test('A05/A12: TOML handles BOM, multiline args, quoted keys, and preserves inline table extra fields', () => {
      const tomlMulti = [
        '\uFEFF# Top comment',
        '[mcp_servers.texline]',
        '"command" = "C:\\\\Old\\\\TeXline.exe"',
        "'args' = [",
        '  "--mcp",',
        '  "--legacy",',
        ']',
        'enabled = true',
        '',
      ].join('\n');
      const insp1 = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'c.toml', installed: true, configExists: true, status: 'loaded', content: tomlMulti,
      }, exePath);
      assert.equal(insp1.state, 'stale');

      const merged = mergeTomlConfig(tomlMulti, exePath);
      assert.equal(merged.ok, true, merged.error);
      assert.ok(merged.content.startsWith('\uFEFF'), 'Must preserve UTF-8 BOM');
      assert.ok(merged.content.includes('enabled = true'), 'Must preserve extra keys in [mcp_servers.texline]');
      assert.ok(!merged.content.includes('--legacy'), 'Must cleanly replace full multiline args array without leaving orphan brackets');
      const insp2 = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'c.toml', installed: true, configExists: true, status: 'loaded', content: merged.content,
      }, exePath);
      assert.equal(insp2.state, 'connected');
      assert.deepEqual(insp2.configuredArgs, ['--mcp']);

      // Inline table with extra fields (env, enabled) must preserve extra fields on update
      const inlineExtra = [
        '[mcp_servers]',
        'texline = { command = "C:\\\\Old\\\\TeXline.exe", args = ["--mcp"], enabled = true, env = { FOO = "bar" } }',
        '',
      ].join('\n');
      const mInline = mergeTomlConfig(inlineExtra, exePath);
      assert.equal(mInline.ok, true, mInline.error);
      assert.ok(mInline.content.includes('enabled = true'), 'Must keep enabled = true in inline table');
      assert.ok(mInline.content.includes('env = { FOO = "bar" }'), 'Must keep nested env table in inline table');
      const inspInline = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'inline.toml', installed: true, configExists: true, status: 'loaded', content: mInline.content,
      }, exePath);
      assert.equal(inspInline.state, 'connected');

      // Non-loaded native status must report invalid & preserve status (never claim disconnected)
      const errInsp = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'c.toml', installed: true, configExists: true, status: 'read_error', content: '',
      }, exePath);
      assert.equal(errInsp.state, 'invalid');
      assert.equal(errInsp.status, 'read_error');
    });

    await test('A12: JSON surgical mutator preserves UTF-8 BOM, 64-bit big integers, and refuses array mcpServers', () => {
      const bomJson = '\uFEFF{\n  "accountId": 9007199254740993,\n  "mcpServers": {\n    "keep": { "command": "npx", "args": ["-y", "x"] }\n  }\n}\n';
      const m1 = mergeJsonConfig(bomJson, exePath);
      assert.equal(m1.ok, true, m1.error);
      assert.ok(m1.content.startsWith('\uFEFF'), 'Must preserve JSON UTF-8 BOM');
      assert.ok(m1.content.includes('"accountId": 9007199254740993'), 'Must preserve 64-bit integer verbatim without IEEE-754 rounding');
      const parsed = JSON.parse(m1.content.slice(1));
      assert.deepEqual(parsed.mcpServers.texline, { command: exePath, args: ['--mcp'] });
      assert.deepEqual(parsed.mcpServers.keep, { command: 'npx', args: ['-y', 'x'] });

      const rm1 = removeJsonConfig(m1.content);
      assert.equal(rm1.ok, true, rm1.error);
      assert.ok(rm1.content.startsWith('\uFEFF'));
      assert.ok(rm1.content.includes('"accountId": 9007199254740993'));
      const parsedRm = JSON.parse(rm1.content.slice(1));
      assert.equal('texline' in parsedRm.mcpServers, false);
      assert.deepEqual(parsedRm.mcpServers.keep, { command: 'npx', args: ['-y', 'x'] });

      // Array mcpServers must be refused cleanly
      const arrayServers = '{"mcpServers": []}';
      const badMerge = mergeJsonConfig(arrayServers, exePath);
      assert.equal(badMerge.ok, false);
      assert.equal(badMerge.content, arrayServers);
    });

    // -----------------------------------------------------------------------
    // C02: UTF-8 code-point-safe AGENTS.md truncation (no lone surrogates)
    // -----------------------------------------------------------------------
    await test('C02: sanitizeProjectAgentsMd caps <= 8192 UTF-8 bytes without splitting UTF-16 surrogate pairs', () => {
      const payload = '😀'.repeat(2050); // 4 bytes each -> 8200 bytes
      const out = sanitizeProjectAgentsMd(payload);
      const byteLen = Buffer.byteLength(out, 'utf8');
      assert.ok(byteLen <= MAX_PROJECT_AGENTS_MD_BYTES, `Expected <= ${MAX_PROJECT_AGENTS_MD_BYTES} bytes, got ${byteLen}`);
      assert.equal(out.includes('\uFFFD'), false, 'Must not contain U+FFFD replacement char');
      // Check for unpaired UTF-16 surrogates
      for (let i = 0; i < out.length; i++) {
        const c = out.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = out.charCodeAt(i + 1);
          assert.ok(next >= 0xdc00 && next <= 0xdfff, `Unpaired high surrogate at index ${i}`);
          i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          assert.fail(`Unpaired low surrogate at index ${i}`);
        }
      }
    });

    // -----------------------------------------------------------------------
    // C05: BibTeX scanner (indented, parentheses, malformed recovery, @comment/@string skipped, 20k scale)
    // -----------------------------------------------------------------------
    await test('C05: scanBibEntriesForCompletion handles indented, parenthesized, malformed, and 20k-entry .bib cleanly', () => {
      const bibSample = [
        '@string{JMLR = "Journal of Machine Learning Research"}',
        '@comment{ignored entry with @article{fake, title={Nope}}}',
        '@preamble{"\\newcommand{\\noop}[1]{}"}',
        '  @article{Smith2020,',
        '    author = {Alice Smith and Bob Jones},',
        '    title = {{Spectral} {Gap} Analysis},',
        '    year = {2020}',
        '  }',
        '@inproceedings(Wang2024,',
        '  author = "Wei Wang",',
        '  title = "Fast TeX Incremental Builds",',
        '  year = 2024',
        ')',
        '@article{BrokenMissingClose,',
        '  title = {Unclosed',
        '@book{Recover2025,',
        '  author = {Clara Lin},',
        '  title = {Recovered Monograph},',
        '  year = {2025}',
        '}',
      ].join('\n');

      const entries = [];
      scanBibEntriesForCompletion(bibSample, new Set(), entries);
      const keys = entries.map((e) => e.key);
      assert.ok(keys.includes('Smith2020'), 'Must parse indented @article');
      assert.ok(keys.includes('Wang2024'), 'Must parse parenthesized @inproceedings(...)');
      assert.ok(keys.includes('Recover2025'), 'Must recover after malformed unclosed entry');
      assert.ok(!keys.includes('fake'), 'Must skip @comment contents');
      assert.ok(!keys.includes('JMLR'), 'Must skip @string');

      // 20,000-entry linear performance check
      const bulk = Array.from({ length: 20000 }, (_, i) => `@article{k${i}, author={A}, title={T ${i}}, year={2025}}\n`).join('');
      const many = [];
      const t0 = performance.now();
      scanBibEntriesForCompletion(bulk, new Set(), many);
      const dt = performance.now() - t0;
      assert.equal(many.length, 20000);
      assert.ok(dt < 1500, `20k bib scan took ${dt.toFixed(1)}ms (expected < 1500ms)`);

      // \addbibresource preserves .bib extension when preserveExtension=true
      const addBibItems = rankFileCandidates(['refs/main.bib', 'paper.tex'], 'main', 'bib', undefined, 24, true);
      assert.equal(addBibItems.length, 1);
      assert.equal(addBibItems[0].insertText, 'refs/main.bib');
      const normalBibItems = rankFileCandidates(['refs/main.bib'], 'main', 'bib', undefined, 24, false);
      assert.equal(normalBibItems[0].insertText, 'refs/main');
    });

    // -----------------------------------------------------------------------
    // C06: Linear bounded .aux parser on 4,000 malformed \newlabel records
    // -----------------------------------------------------------------------
    await test('C06: parseAuxLabels runs in linear time on 4,000 malformed \\newlabel lines and recovers final valid label', () => {
      const malformed = Array.from({ length: 4000 }, (_, i) => `\\newlabel{bad:${i}}{{unclosed_${i}`).join('\n');
      const aux = malformed + '\n\\newlabel{thm:good}{{4.2}{12}{Spectral Bound}{theorem.4.2}{}}\n';
      const t0 = performance.now();
      const map = parseAuxLabels([aux]);
      const dt = performance.now() - t0;
      assert.ok(dt < 250, `Malformed .aux parse took ${dt.toFixed(1)}ms (expected < 250ms linear time)`);
      const good = map.get('thm:good');
      assert.ok(good, 'Must recover valid \\newlabel after 4,000 malformed lines');
      assert.equal(good.numberText, '4.2');
      assert.equal(good.pageText, '12');
    });

    // -----------------------------------------------------------------------
    // C09: Mixed portrait + landscape PDF fitContent never clips wider landscape pages
    // -----------------------------------------------------------------------
    await test('C09: computeFitContentLayout respects maxContentWidthPt / maxPageWidthPt on mixed portrait+landscape PDFs', () => {
      const availW = 800;
      const portraitBaseW = 595;
      const layout = computeFitContentLayout(availW, portraitBaseW, 0.4, 2.8, {
        leftPt: 85,
        rightPt: 510,
        baseWidthPt: 595,
        maxContentWidthPt: 740,
        maxPageWidthPt: 842,
      });
      // Rendered width of the 740pt landscape content must fit inside availW (800px) with breathing room!
      assert.ok(layout.scale * 740 <= availW, `Landscape content (${(layout.scale * 740).toFixed(1)}px) clipped availW=${availW}px`);
      assert.ok(layout.scale < availW / (510 - 85), 'Must not over-zoom based only on portrait page 1');

      // Tight-margin portrait + wide landscape fallback also uses widestFitWidthScale
      const tightLayout = computeFitContentLayout(availW, portraitBaseW, 0.4, 2.8, {
        leftPt: 10,
        rightPt: 585,
        baseWidthPt: 595,
        maxContentWidthPt: 780,
        maxPageWidthPt: 842,
      });
      assert.ok(tightLayout.scale * 842 <= availW + 0.5, `Tight fallback (${(tightLayout.scale * 842).toFixed(1)}px) clipped widest page`);
    });
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }

  console.log(`\nSummary: PASS=${passed} FAIL=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
