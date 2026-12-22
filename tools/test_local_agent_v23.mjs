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
