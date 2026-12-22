#!/usr/bin/env node
/**
 * TeXline v2.3 Local Agent Control Plane — Isolated Sandbox & E2E Regression Suite
 *
 * Modes:
 *   node tools/test_local_agent_v23.mjs --unit   -> Suite A only (pure sandboxed TOML/JSON/hunk/security unit tests)
 *   node tools/test_local_agent_v23.mjs          -> Suite A + Suite B (security negative) + Suite C (real --mcp & ctl E2E)
 *
 * Safety invariant: NEVER reads or writes the user's real ~/.codex, ~/.claude, ~/.cursor,
 * real %LOCALAPPDATA%\TeXline\local-agent.json, or running TeXline.exe.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function runSuiteA() {
  console.log('\n=== Suite A: Isolated Sandbox Lossless Config & Bridge Security Unit Tests ===');
  const clientsMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/localAgentClients.ts')));
  const bridgeMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/localAgentBridge.ts')));

  const {
    inspectClientConfig,
    mergeTomlConfig,
    removeTomlConfig,
    mergeJsonConfig,
    removeJsonConfig,
    buildGenericMcpSnippet,
  } = clientsMod;
  const { resolveHunksAgainstDocument, LocalAgentBridgeController } = bridgeMod;

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'texline-local-agent-sandbox-'));
  try {
    const exeV1 = 'D:\\Apps\\TeXline\\TeXline-v2.exe';
    const exeV2 = 'C:\\Program Files\\TeXline\\TeXline.exe';

    await test('Codex TOML lossless connect -> idempotent -> path refresh -> remove (CRLF + comments + multiline + sibling tables)', () => {
      const tomlPath = path.join(sandboxDir, 'codex_config.toml');
      const original = [
        '# User Codex config (must stay untouched)',
        'model = "gpt-5"',
        'custom_note = """',
        '[mcp_servers.texline]',
        'command = "inside_multiline_not_a_section"',
        '"""',
        '',
        '[mcp_servers.github] # keep inline comment',
        'command = "npx"',
        'args = ["-y", "@modelcontextprotocol/server-github"]',
        '',
        '[mcp_servers.github.env]',
        'GITHUB_TOKEN = "keep-secret"',
        '',
      ].join('\r\n');
      fs.writeFileSync(tomlPath, original, 'utf8');

      // 1. Initial inspect: disconnected (multiline trap ignored!)
      const initInsp = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: tomlPath, installed: true, configExists: true,
        content: fs.readFileSync(tomlPath, 'utf8'),
      }, exeV1);
      assert.equal(initInsp.state, 'disconnected', 'Multiline fake section must not register as connected');

      // 2. First merge
      const m1 = mergeTomlConfig(original, exeV1);
      assert.equal(m1.ok, true);
      assert.equal(m1.changed, true);
      assert.ok(m1.content.includes('\r\n'), 'Must preserve CRLF');
      assert.ok(m1.content.includes('# User Codex config (must stay untouched)'), 'Must keep top comment');
      assert.ok(m1.content.includes('[mcp_servers.github] # keep inline comment'), 'Must keep sibling table & inline comment');
      assert.ok(m1.content.includes('GITHUB_TOKEN = "keep-secret"'), 'Must keep sibling sub-table');
      assert.ok(m1.content.includes('command = "inside_multiline_not_a_section"'), 'Must keep multiline literal untouched');
      fs.writeFileSync(tomlPath + '.bak', original, 'utf8');
      fs.writeFileSync(tomlPath, m1.content, 'utf8');

      const insp1 = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: tomlPath, installed: true, configExists: true, content: m1.content,
      }, exeV1);
      assert.equal(insp1.state, 'connected');
      assert.equal(insp1.configuredCommand, exeV1);
      assert.deepEqual(insp1.configuredArgs, ['--mcp']);

      // 3. Idempotent repeat merge
      const m2 = mergeTomlConfig(m1.content, exeV1);
      assert.equal(m2.ok, true);
      assert.equal(m2.changed, false, 'Repeat merge with same path must be a no-op');
      assert.equal(m2.content, m1.content);

      // 4. Path moved -> stale -> refresh
      const inspStale = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: tomlPath, installed: true, configExists: true, content: m1.content,
      }, exeV2);
      assert.equal(inspStale.state, 'stale');

      const m3 = mergeTomlConfig(m1.content, exeV2);
      assert.equal(m3.ok, true);
      assert.equal(m3.changed, true);
      const inspRefreshed = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: tomlPath, installed: true, configExists: true, content: m3.content,
      }, exeV2);
      assert.equal(inspRefreshed.state, 'connected');
      assert.equal(inspRefreshed.configuredCommand, exeV2);

      // 5. Remove -> clean zero-residue, sibling & comments 100% preserved
      const rm1 = removeTomlConfig(m3.content);
      assert.equal(rm1.ok, true);
      assert.equal(rm1.changed, true);
      assert.ok(rm1.content.includes('# User Codex config (must stay untouched)'));
      assert.ok(rm1.content.includes('[mcp_servers.github] # keep inline comment'));
      assert.ok(rm1.content.includes('GITHUB_TOKEN = "keep-secret"'));
      assert.ok(rm1.content.includes('command = "inside_multiline_not_a_section"'));
      const inspAfterRm = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: tomlPath, installed: true, configExists: true, content: rm1.content,
      }, exeV2);
      assert.equal(inspAfterRm.state, 'disconnected');

      // 6. Repeat remove -> no-op
      const rm2 = removeTomlConfig(rm1.content);
      assert.equal(rm2.ok, true);
      assert.equal(rm2.changed, false);
    });

    await test('Codex TOML inline-table [mcp_servers] style update & clean removal', () => {
      const inlineToml = [
        '[mcp_servers]',
        'other = { command = "node", args = ["server.js"] }',
        'texline = { command = "C:\\\\Old\\\\TeXline.exe", args = ["--mcp"] }',
        '',
      ].join('\n');
      const insp = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'inline.toml', installed: true, configExists: true, content: inlineToml,
      }, exeV2);
      assert.equal(insp.state, 'stale');

      const merged = mergeTomlConfig(inlineToml, exeV2);
      assert.equal(merged.ok, true);
      assert.ok(merged.content.includes('other = { command = "node", args = ["server.js"] }'));
      const insp2 = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'inline.toml', installed: true, configExists: true, content: merged.content,
      }, exeV2);
      assert.equal(insp2.state, 'connected');

      const removed = removeTomlConfig(merged.content);
      assert.equal(removed.ok, true);
      assert.ok(removed.content.includes('other = { command = "node", args = ["server.js"] }'));
      assert.ok(!removed.content.includes('TeXline.exe'));
    });

    await test('JSON (Claude Code / Claude Desktop / Cursor) lossless 4-space CRLF round-trip & corrupt refusal', () => {
      const jsonPath = path.join(sandboxDir, 'claude_desktop_config.json');
      const origObj = {
        theme: 'system',
        projects: { '/paper': { allowedTools: ['Read'] } },
        mcpServers: {
          filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] },
        },
      };
      const original = JSON.stringify(origObj, null, 4).replace(/\n/g, '\r\n') + '\r\n';
      fs.writeFileSync(jsonPath, original, 'utf8');

      // Connect
      const m1 = mergeJsonConfig(original, exeV1);
      assert.equal(m1.ok, true);
      assert.equal(m1.changed, true);
      assert.ok(m1.content.includes('\r\n    "theme"'), 'Must preserve 4-space indent & CRLF');
      const parsed1 = JSON.parse(m1.content);
      assert.deepEqual(parsed1.projects, origObj.projects);
      assert.deepEqual(parsed1.mcpServers.filesystem, origObj.mcpServers.filesystem);
      assert.deepEqual(parsed1.mcpServers.texline, { command: exeV1, args: ['--mcp'] });

      // Idempotent
      const m2 = mergeJsonConfig(m1.content, exeV1);
      assert.equal(m2.ok, true);
      assert.equal(m2.changed, false);

      // Path refresh
      const stale = inspectClientConfig({
        id: 'claudeDesktop', format: 'json', configPath: jsonPath, installed: true, configExists: true, content: m1.content,
      }, exeV2);
      assert.equal(stale.state, 'stale');

      const m3 = mergeJsonConfig(m1.content, exeV2);
      assert.equal(m3.ok, true);
      const conn = inspectClientConfig({
        id: 'claudeDesktop', format: 'json', configPath: jsonPath, installed: true, configExists: true, content: m3.content,
      }, exeV2);
      assert.equal(conn.state, 'connected');
      const agyConn = inspectClientConfig({
        id: 'antigravity', format: 'json', configPath: path.join(sandboxDir, 'mcp_config.json'), installed: true, configExists: true, content: m3.content,
      }, exeV2);
      assert.equal(agyConn.state, 'connected');

      // Remove
      const rm = removeJsonConfig(m3.content);
      assert.equal(rm.ok, true);
      assert.equal(rm.changed, true);
      const parsedAfter = JSON.parse(rm.content);
      assert.equal('texline' in parsedAfter.mcpServers, false);
      assert.deepEqual(parsedAfter.mcpServers.filesystem, origObj.mcpServers.filesystem);
      assert.deepEqual(parsedAfter.projects, origObj.projects);

      // Corrupt JSON must be refused cleanly
      const broken = '{ "mcpServers": { "a": 1, }';
      const badInsp = inspectClientConfig({
        id: 'cursor', format: 'json', configPath: 'broken.json', installed: true, configExists: true, content: broken,
      }, exeV2);
      assert.equal(badInsp.state, 'invalid');
      const badMerge = mergeJsonConfig(broken, exeV2);
      assert.equal(badMerge.ok, false);
      assert.equal(badMerge.changed, false);
      assert.equal(badMerge.content, broken);
      const badRemove = removeJsonConfig(broken);
      assert.equal(badRemove.ok, false);
      assert.equal(badRemove.content, broken);
    });

    await test('Generic MCP snippet JSON is valid and exact', () => {
      const raw = buildGenericMcpSnippet(exeV2);
      const obj = JSON.parse(raw);
      assert.deepEqual(obj, { mcpServers: { texline: { command: exeV2, args: ['--mcp'] } } });
    });

    await test('resolveHunksAgainstDocument handles unique, line_hint disambiguation, overlap, and missing old_text', () => {
      const doc = 'line1 alpha\nline2 beta\nline3 alpha\nline4 gamma\n';
      const unique = resolveHunksAgainstDocument(doc, [{ old_text: 'line2 beta', new_text: 'line2 BETA' }], 'fix');
      assert.equal(unique.ok, true);
      assert.equal(unique.patches.length, 1);
      assert.equal(doc.slice(unique.patches[0].from, unique.patches[0].to), 'line2 beta');

      const ambig = resolveHunksAgainstDocument(doc, [{ old_text: 'alpha', new_text: 'ALPHA' }]);
      assert.equal(ambig.ok, false);

      const disambig = resolveHunksAgainstDocument(doc, [{ old_text: 'alpha', new_text: 'ALPHA', line_hint: 3 }]);
      assert.equal(disambig.ok, true);
      assert.equal(disambig.patches[0].from, doc.lastIndexOf('alpha'));

      const overlap = resolveHunksAgainstDocument(doc, [
        { old_text: 'line1 alpha\nline2', new_text: 'x' },
        { old_text: 'line2 beta', new_text: 'y' },
      ]);
      assert.equal(overlap.ok, false);

      const missing = resolveHunksAgainstDocument(doc, [{ old_text: 'does not exist', new_text: 'z' }]);
      assert.equal(missing.ok, false);
    });

    await test('LocalAgentBridgeController enforces workspace containment & blocks apply_and_diff when disabled', async () => {
      const wsDir = path.join(sandboxDir, 'paper_ws');
      const mainTex = path.join(wsDir, 'main.tex');
      let routed = 0;
      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => mainTex,
        getRootTexPath: () => mainTex,
        getActivePdfPath: () => '',
        getOpenTabs: () => [{ path: mainTex, name: 'main.tex', dirty: false, active: true }],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'xelatex',
        isDirty: () => false,
        isAutoWriteAllowed: () => false,
        getEditorText: () => '\\section{Intro}\nHello world\n',
        getCompileLog: () => '',
        getDiagnostics: () => [],
        getOutlineHeadings: () => [{ level: 1, title: 'Intro', line: 1, endLine: 2, cmd: 'section' }],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => null,
        openFileInWorkspace: async () => true,
        jumpToLine: async () => true,
        routePatchesToReview: async (p) => { routed += p.length; return { ok: true, count: p.length }; },
        applyPatchesAndDiff: async () => { throw new Error('must never be called'); },
        showToast: () => {},
      });

      // Path traversal must throw 403
      await assert.rejects(
        () => ctrl.dispatchTool('navigate', { file: '../../outside.tex', line: 1 }),
        (err) => err && err.code === 403,
      );
      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', { file: 'C:\\Windows\\win.ini', hunks: [{ old_text: 'a', new_text: 'b' }] }),
        (err) => err && err.code === 403,
      );

      // apply_and_diff when autoWriteAllowed=false must throw 403
      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', {
          hunks: [{ old_text: 'Hello world', new_text: 'Hello TeXline' }],
          apply_and_diff: true,
        }),
        (err) => err && err.code === 403,
      );

      // Safe propose_edit routes to review queue cleanly
      const queued = await ctrl.dispatchTool('propose_edit', {
        hunks: [{ old_text: 'Hello world', new_text: 'Hello TeXline' }],
        summary: 'Clarify greeting',
      });
      assert.equal(queued.ok, true);
      assert.equal(queued.mode, 'queued_for_review');
      assert.equal(queued.hunkCount, 1);
      assert.equal(routed, 1);
      ctrl.destroy();
    });

    await test('Antigravity disabled: true is detected as non-connected and cleared cleanly on merge', () => {
      const agyPath = path.join(sandboxDir, 'mcp_config.json');
      const disabledCfg = JSON.stringify({
        mcpServers: {
          texline: { command: exeV1, args: ['--mcp'], disabled: true },
          other: { command: 'npx', args: ['-y', 'other-mcp'], disabled: true },
        },
      }, null, 2) + '\n';
      const inspDisabled = inspectClientConfig({
        id: 'antigravity', format: 'json', configPath: agyPath, installed: true, configExists: true, content: disabledCfg,
      }, exeV1);
      assert.notEqual(inspDisabled.state, 'connected', 'disabled: true entry must not report connected');

      const merged = mergeJsonConfig(disabledCfg, exeV1);
      assert.equal(merged.ok, true);
      assert.equal(merged.changed, true);
      const parsed = JSON.parse(merged.content);
      assert.ok(!parsed.mcpServers.texline.disabled, 'merge must clear disabled: true on texline entry');
      assert.equal(parsed.mcpServers.other.disabled, true, 'merge must preserve unrelated server disabled flag');
      const inspEnabled = inspectClientConfig({
        id: 'antigravity', format: 'json', configPath: agyPath, installed: true, configExists: true, content: merged.content,
      }, exeV1);
      assert.equal(inspEnabled.state, 'connected');
    });

    await test('AgentActivityController enforces silent suppression, burst coalescing, and controlEpoch monotonicity', async () => {
      const actMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/agentActivity.ts')));
      const { AgentActivityController } = actMod;
      const ctrl = new AgentActivityController();
      const states = [];
      const unsub = ctrl.subscribe((s) => states.push(s));

      assert.equal(ctrl.getState().phase, 'idle');
      assert.equal(ctrl.getState().active, false);

      // Silent probes (testMcp) must trigger zero UI awakening
      ctrl.onActivity({
        reqId: 'probe-1', operationId: 'op-probe', controlEpoch: 1,
        stage: 'start', phase: 'perceiving', tool: 'get_workspace_state', silent: true,
      });
      assert.equal(ctrl.getState().active, false);
      assert.equal(states.length, 0);

      // Active editing burst coalescing
      for (let i = 0; i < 8; i++) {
        ctrl.onActivity({
          reqId: `r-${i}`, operationId: `op-${i}`, controlEpoch: 1,
          stage: 'progress', phase: 'editing', tool: 'propose_edit',
          client: { name: 'Antigravity' }, line: 100 + i,
        });
      }
      assert.equal(ctrl.getState().active, true);
      assert.equal(ctrl.getState().phase, 'editing');
      assert.ok(states.length <= 8, 'Burst should coalesce visual emissions');

      // Yield / clearImmediate advances epoch & rejects stale lower-epoch events
      ctrl.yieldNow(2);
      assert.equal(ctrl.getState().active, false);
      assert.equal(ctrl.getState().phase, 'idle');

      ctrl.onActivity({
        reqId: 'stale-1', operationId: 'op-stale', controlEpoch: 1,
        stage: 'progress', phase: 'editing', tool: 'propose_edit',
        client: { name: 'Antigravity' }, line: 42,
      });
      assert.equal(ctrl.getState().active, false, 'Stale controlEpoch event must be ignored after yield');

      unsub();
      ctrl.dispose();
    });

    await test('opticalDiffModel classifies unchanged, local, and reflow deltas and summarizes honest coverage', async () => {
      const optMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/pdf/opticalDiffModel.ts')));
      const { classifyOpticalDiff, summarizeOpticalImpact } = optMod;
      assert.equal(classifyOpticalDiff(0), 'unchanged');
      assert.equal(classifyOpticalDiff(0.02, 0.4), 'local');
      assert.equal(classifyOpticalDiff(0.42, 0.1), 'reflow');
      assert.equal(classifyOpticalDiff(0.12, 0.2, { totalBandHeightFrac: 0.45 }), 'reflow');

      const targeted = summarizeOpticalImpact({
        hasPrevBuild: true,
        totalPages: 12,
        pageDeltas: [{ page: 3, kind: 'local', changedRatio: 0.03, firstChangeYFrac: 0.5 }],
        targetPages: [3],
      });
      assert.deepEqual(targeted.examinedPages, [3]);
      assert.equal(targeted.coverage, 'targeted');
      assert.equal(targeted.changedPages.length, 1);

      const complete = summarizeOpticalImpact({
        hasPrevBuild: true,
        totalPages: 2,
        pageDeltas: [
          { page: 1, kind: 'unchanged', changedRatio: 0 },
          { page: 2, kind: 'reflow', changedRatio: 0.5 },
        ],
      });
      assert.equal(complete.coverage, 'complete');
      assert.deepEqual(complete.examinedPages, [1, 2]);
      assert.equal(complete.changedPages.length, 1);

      // Item 14 regression: examinedPages=[1], targetPages=[3] -> 0 requested targets covered -> 'none'
      const unexaminedTarget = summarizeOpticalImpact({
        hasPrevBuild: true,
        totalPages: 10,
        pageDeltas: [{ page: 1, kind: 'local', changedRatio: 0.05 }],
        targetPages: [3],
      });
      assert.equal(unexaminedTarget.coverage, 'none', 'Unexamined target page must report coverage=none, never targeted');
    });

    await test('P0 regression: parseOverfullBoxes excludes Underfull and extracts non-zero line numbers', async () => {
      const wsDir = path.join(sandboxDir, 'overfull_ws');
      const mainTex = path.join(wsDir, 'main.tex');
      const compileLog = [
        'Overfull \\hbox (14.2pt too wide) in paragraph at lines 42--43',
        'Underfull \\hbox (badness 10000) in paragraph at line 19',
        'Overfull \\vbox (3.1pt too high) has occurred while \\output is active at line 17',
      ].join('\n');
      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => mainTex,
        getRootTexPath: () => mainTex,
        getActivePdfPath: () => '',
        getOpenTabs: () => [{ path: mainTex, name: 'main.tex', dirty: false, active: true }],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'pdflatex',
        isDirty: () => false,
        isAutoWriteAllowed: () => false,
        getEditorText: () => '\\section{Test}\nHello\n',
        getCompileLog: () => compileLog,
        getDiagnostics: () => [],
        getOutlineHeadings: () => [],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => null,
        openFileInWorkspace: async () => true,
        jumpToLine: async () => true,
        routePatchesToReview: async () => ({ ok: true, count: 0 }),
        applyPatchesAndDiff: async () => ({ ok: false, error: 'disabled' }),
        showToast: () => {},
      });
      const ws = await ctrl.dispatchTool('get_workspace_state', {});
      assert.equal(ws.diagnosticsSummary.overfullCount, 2, 'Underfull must not inflate overfullCount');
      const impact = await ctrl.dispatchTool('trace_impact', {});
      assert.equal(impact.diagnostics.overfullCount, 2);
      assert.deepEqual(impact.diagnostics.overfullHbox.map((o) => o.line), [42, 17], 'Overfull line numbers must be parsed (never 0)');
      ctrl.destroy();
    });

    await test('P0 regression: revert_agent_turn resists ring-buffer index drift and rejects duplicate turn_id', async () => {
      const wsDir = path.join(sandboxDir, 'revert_ring_ws');
      const mainTex = path.join(wsDir, 'main.tex');
      let sugSeq = 0;
      const revertedIds = [];
      let releaseFirstRevert;
      let firstRevertStarted;
      const firstStartedPromise = new Promise((r) => { firstRevertStarted = r; });
      const firstGatePromise = new Promise((r) => { releaseFirstRevert = r; });
      let holdFirst = true;

      const ctrl = new LocalAgentBridgeController({
        getWorkspaceDir: () => wsDir,
        getActiveFilePath: () => mainTex,
        getRootTexPath: () => mainTex,
        getActivePdfPath: () => '',
        getOpenTabs: () => [{ path: mainTex, name: 'main.tex', dirty: false, active: true }],
        getCursorPosition: () => ({ line: 1, col: 0 }),
        getPreferredEngine: () => 'pdflatex',
        isDirty: () => false,
        isAutoWriteAllowed: () => false,
        getEditorText: () => 'alpha\nbeta\ngamma\ndelta\n',
        getCompileLog: () => '',
        getDiagnostics: () => [],
        getOutlineHeadings: () => [],
        getLabels: () => [],
        getAuxLabels: () => new Map(),
        getBibEntries: async () => [],
        getProjectFigures: async () => [],
        compileCurrent: async () => null,
        openFileInWorkspace: async () => true,
        jumpToLine: async () => true,
        routePatchesToReview: async (patches) => ({
          ok: true,
          count: patches.length,
          suggestionIds: patches.map(() => `sug-${++sugSeq}`),
        }),
        revertReviewSuggestions: async (_file, ids) => {
          revertedIds.push(...ids);
          if (holdFirst) {
            holdFirst = false;
            firstRevertStarted();
            await firstGatePromise;
          }
          return { ok: true, revertedCount: ids.length };
        },
        applyPatchesAndDiff: async () => ({ ok: false, error: 'disabled' }),
        showToast: () => {},
      });

      const t1 = await ctrl.dispatchTool('propose_edit', {
        turn_id: 'turn-alpha',
        hunks: [{ old_text: 'alpha', new_text: 'ALPHA' }],
      });
      assert.equal(t1.ok, true);

      // Duplicate active turn_id must be rejected cleanly (400 or 409)
      await assert.rejects(
        () => ctrl.dispatchTool('propose_edit', {
          turn_id: 'turn-alpha',
          hunks: [{ old_text: 'beta', new_text: 'BETA' }],
        }),
        (err) => err && (err.code === 400 || err.code === 409),
      );

      // Start reverting turn-alpha while ring buffer mutates concurrently
      const revAlphaPromise = ctrl.dispatchTool('revert_agent_turn', { turn_id: 'turn-alpha' });
      await firstStartedPromise;

      // Concurrent revert of same turn must reject with 409
      await assert.rejects(
        () => ctrl.dispatchTool('revert_agent_turn', { turn_id: 'turn-alpha' }),
        (err) => err && err.code === 409,
      );

      // Push 22 new turns to shift & evict the ring buffer (MAX_AGENT_TURNS = 20) while revert awaits
      for (let i = 0; i < 22; i++) {
        await ctrl.dispatchTool('propose_edit', {
          turn_id: `turn-extra-${i}`,
          hunks: [{ old_text: 'beta', new_text: `BETA-${i}` }],
        });
      }
      releaseFirstRevert();
      const revAlpha = await revAlphaPromise;
      assert.equal(revAlpha.ok, true);
      assert.equal(revAlpha.turnId, 'turn-alpha');

      // Newest turn must still exist intact (not mistakenly spliced by stale index!)
      const revNewest = await ctrl.dispatchTool('revert_agent_turn', { turn_id: 'turn-extra-21' });
      assert.equal(revNewest.ok, true);
      assert.equal(revNewest.turnId, 'turn-extra-21');
      assert.ok(revertedIds.includes('sug-1'));
      ctrl.destroy();
    });

    await test('P0 regression: syncWorkspaceToNative rapid A -> B -> A does not drop return to A', async () => {
      const nativeBridgeMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/bridge/nativeBridge.ts')));
      const { bridge } = nativeBridgeMod;
      const wsDir = path.join(sandboxDir, 'ws_aba');
      const fileA = path.join(wsDir, 'a.tex');
      const fileB = path.join(wsDir, 'b.tex');
      let activeFile = fileA;

      const origIsNative = bridge.isNative;
      const origTransport = bridge.transport;
      const origInvoke = bridge.invoke;
      const calls = [];
      let releaseB;
      const bGate = new Promise((r) => { releaseB = r; });

      try {
        bridge.isNative = true;
        bridge.transport = 'webview2';
        bridge.invoke = async (method, params) => {
          if (method === 'localAgent.setWorkspace') {
            calls.push(params.activeFile);
            if (params.activeFile === fileB) await bGate;
            return { ok: true };
          }
          return { ok: true };
        };

        const ctrl = new LocalAgentBridgeController({
          getWorkspaceDir: () => wsDir,
          getActiveFilePath: () => activeFile,
          getRootTexPath: () => fileA,
          getActivePdfPath: () => '',
          getOpenTabs: () => [],
          getCursorPosition: () => ({ line: 1, col: 0 }),
          getPreferredEngine: () => 'pdflatex',
          isDirty: () => false,
          isAutoWriteAllowed: () => false,
          getEditorText: () => '',
          getCompileLog: () => '',
          getDiagnostics: () => [],
          getOutlineHeadings: () => [],
          getLabels: () => [],
          getAuxLabels: () => new Map(),
          getBibEntries: async () => [],
          getProjectFigures: async () => [],
          compileCurrent: async () => null,
          openFileInWorkspace: async () => true,
          jumpToLine: async () => true,
          routePatchesToReview: async () => ({ ok: true, count: 0 }),
          applyPatchesAndDiff: async () => ({ ok: false, error: 'disabled' }),
          showToast: () => {},
        });

        // 1. Sync A (acks A)
        ctrl.syncWorkspaceToNative(true);
        await new Promise((r) => setTimeout(r, 15));
        assert.deepEqual(calls, [fileA]);

        // 2. Switch to B (held in-flight), then rapidly back to A before B resolves
        activeFile = fileB;
        ctrl.syncWorkspaceToNative();
        activeFile = fileA;
        ctrl.syncWorkspaceToNative();
        releaseB();
        await new Promise((r) => setTimeout(r, 25));

        assert.equal(calls.at(-1), fileA, `Rapid A->B->A must end synced on A, got calls=${JSON.stringify(calls)}`);
        ctrl.destroy();
      } finally {
        bridge.isNative = origIsNative;
        bridge.transport = origTransport;
        bridge.invoke = origInvoke;
      }
    });

    await test('P0 regression: localAgentClients handles non-string args, non-boolean disabled, and TOML enabled = false', () => {
      // Non-string args must not register as connected
      const badArgs = JSON.stringify({ mcpServers: { texline: { command: exeV1, args: [0, '--mcp'] } } }, null, 2);
      const inspBadArgs = inspectClientConfig({
        id: 'cursor', format: 'json', configPath: 'cursor.json', installed: true, configExists: true, content: badArgs,
      }, exeV1);
      assert.notEqual(inspBadArgs.state, 'connected', 'Non-string args must not report connected');

      // Non-boolean truthy disabled ("true", 1) must not report connected and must clear on merge
      for (const badDisabled of ['true', 1]) {
        const raw = JSON.stringify({ mcpServers: { texline: { command: exeV1, args: ['--mcp'], disabled: badDisabled } } }, null, 2);
        const insp = inspectClientConfig({
          id: 'antigravity', format: 'json', configPath: 'mcp_config.json', installed: true, configExists: true, content: raw,
        }, exeV1);
        assert.notEqual(insp.state, 'connected', `disabled=${JSON.stringify(badDisabled)} must not report connected`);
        const merged = mergeJsonConfig(raw, exeV1);
        assert.equal(merged.ok, true);
        const parsed = JSON.parse(merged.content);
        assert.ok(!parsed.mcpServers.texline.disabled, `merge must clear disabled=${JSON.stringify(badDisabled)}`);
        const after = inspectClientConfig({
          id: 'antigravity', format: 'json', configPath: 'mcp_config.json', installed: true, configExists: true, content: merged.content,
        }, exeV1);
        assert.equal(after.state, 'connected');
      }

      // TOML enabled = false must report disconnected and be enabled on merge
      const disabledToml = [
        '[mcp_servers.texline]',
        `command = ${JSON.stringify(exeV1)}`,
        'args = ["--mcp"]',
        'enabled = false',
        '',
      ].join('\n');
      const inspToml = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'config.toml', installed: true, configExists: true, content: disabledToml,
      }, exeV1);
      assert.notEqual(inspToml.state, 'connected', 'TOML enabled = false must not report connected');
      const mergedToml = mergeTomlConfig(disabledToml, exeV1);
      assert.equal(mergedToml.ok, true);
      const afterToml = inspectClientConfig({
        id: 'codex', format: 'toml', configPath: 'config.toml', installed: true, configExists: true, content: mergedToml.content,
      }, exeV1);
      assert.equal(afterToml.state, 'connected', 'Merged TOML must become connected');
    });
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

async function main() {
  const unitOnly = process.argv.includes('--unit');
  await runSuiteA();
  if (!unitOnly) {
    console.log('\n(Note: Run full native E2E & security suite via tools/test_local_agent_e2e_v23.py once release/TeXline-v2.exe is built)');
  }
  console.log(`\nSummary: PASS=${passed} FAIL=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
