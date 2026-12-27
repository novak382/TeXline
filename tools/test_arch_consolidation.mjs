#!/usr/bin/env node
/**
 * TeXline Architecture Consolidation Unit Tests (Single Source of Truth + Static Gates)
 * Covers Stage 1 (Version SSoT + Settings Schema), expanded in Stage 2 & Stage 3.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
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

async function main() {
  console.log('\n=== TeXline Architecture Consolidation Tests ===');

  const schemaMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/core/settingsSchema.ts')));
  const { SETTINGS_SCHEMA, SETTINGS_KEYS, DEFAULT_SETTINGS, sanitizeSettings, getTabResetPatch, NATIVE_CHROME_SETTING_KEYS } = schemaMod;
  const cmdMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/core/commandRegistry.ts')));
  const { COMMAND_REGISTRY, COMMAND_BY_ID, MAC_MENU_ACTIONS, getShortcutSheetEntries, getCommandShortcut, dispatchGlobalKeydown } = cmdMod;

  await test('Stage 1.1: tools/sync_version.py --check passes against package.json', () => {
    // Some Windows runners prohibit libuv's named pipes. Keep checking the actual stdout.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texline-version-'));
    const file = path.join(dir, 'stdout');
    const fd = fs.openSync(file, 'w');
    let out;
    try {
      execFileSync('python', ['-X', 'utf8', path.join(ROOT, 'tools/sync_version.py'), '--check'], { stdio: ['ignore', fd, 'inherit'] });
      out = fs.readFileSync(file, 'utf8');
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(file);
      fs.rmdirSync(dir);
    }
    const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    assert.ok(out.includes(pkgVer), `Expected version ${pkgVer} in output: ${out}`);
  });

  await test('Stage 1.2: SETTINGS_SCHEMA defines all 62+ fields with valid defaults & chrome tags', () => {
    assert.ok(SETTINGS_KEYS.length >= 61, `Expected >= 61 settings, got ${SETTINGS_KEYS.length}`);
    assert.equal(DEFAULT_SETTINGS.language, 'zh');
    assert.equal(DEFAULT_SETTINGS.editorFontFamily, 'geist-mono');
    assert.equal(DEFAULT_SETTINGS.editorFontSize, 14);
    assert.equal(DEFAULT_SETTINGS.pdfPaperColor, 'white');
    assert.equal(DEFAULT_SETTINGS.liveMathMode, false);
    assert.equal(DEFAULT_SETTINGS.autoFoldPreamble, false);
    assert.ok(NATIVE_CHROME_SETTING_KEYS.includes('darkTheme'));
    assert.ok(NATIVE_CHROME_SETTING_KEYS.includes('themePalette'));
    assert.ok(NATIVE_CHROME_SETTING_KEYS.includes('focusPaperWarm'));
  });

  await test('Stage 1.2: sanitizeSettings recovers gracefully from null, wrong types, NaN, out-of-range, and corrupted nested objects', () => {
    assert.deepEqual(sanitizeSettings(null), DEFAULT_SETTINGS);
    assert.deepEqual(sanitizeSettings(['bad']), DEFAULT_SETTINGS);
    const messy = sanitizeSettings({
      language: 'klingon',
      editorFontSize: 999,
      editorLineHeight: NaN,
      indentWidth: 3.7,
      focusMaxWidth: 100,
      singleWindowSplitRatio: -5,
      darkTheme: 'yes',
      preferredEngine: 'rm -rf /',
      pdfPaperColor: 'neon-pink',
      authorName: 'A'.repeat(200),
      recentFiles: ['a.tex', 42, '', 'b.tex'],
      enabledExtensions: { wordCount: true, bad: 'nope' },
      customCommands: [{ id: 'c1', name: 'Lint', executable: 'chktex', args: ['-q', 99], scope: 'file' }, { bad: true }],
      remoteCompileConfig: { host: 'box.edu', port: 999999, engine: 'bad', syncMode: 'scp-upload' },
      syncProjectPolicies: { '/ws': { mode: 'auto-writeback', includeSynctex: true }, '/bad': null },
    });
    assert.equal(messy.language, 'zh');
    assert.equal(messy.editorFontSize, 22);
    assert.equal(messy.editorLineHeight, 1.65);
    assert.equal(messy.indentWidth, 4);
    assert.equal(messy.focusMaxWidth, 540);
    assert.equal(messy.singleWindowSplitRatio, 0.2);
    assert.equal(messy.darkTheme, false);
    assert.equal(messy.preferredEngine, 'auto');
    assert.equal(messy.pdfPaperColor, 'white');
    assert.equal(messy.authorName.length, 48);
    assert.deepEqual(messy.recentFiles, ['a.tex', 'b.tex']);
    assert.deepEqual(messy.enabledExtensions, { wordCount: true });
    assert.equal(messy.customCommands.length, 1);
    assert.deepEqual(messy.customCommands[0].args, ['-q']);
    assert.equal(messy.remoteCompileConfig.port, 65535);
    assert.equal(messy.remoteCompileConfig.engine, 'xelatex');
    assert.equal(messy.remoteCompileConfig.syncMode, 'scp-upload');
    assert.deepEqual(messy.syncProjectPolicies['/ws'], { mode: 'auto-writeback', includeSynctex: true });
    assert.equal('/bad' in messy.syncProjectPolicies, false);
  });

  await test('Stage 1.2: getTabResetPatch derives accurate per-tab defaults directly from schema', () => {
    const gen = getTabResetPatch('general');
    assert.equal(gen.language, 'zh');
    assert.equal(gen.reduceMotion, false);
    assert.equal('editorFontSize' in gen, false);
    const ai = getTabResetPatch('aiLink');
    assert.equal(ai.localAgentEnabled, false);
    assert.equal(ai.localAgentAllowAutoWrite, false);
    const ext = getTabResetPatch('extensions');
    assert.deepEqual(ext.enabledExtensions, {});
    assert.equal(ext.darkTheme, false);
  });

  await test('Stage 2: COMMAND_REGISTRY has unique IDs, zero modKeySig collisions, and 36 macOS menu actions', () => {
    assert.equal(COMMAND_BY_ID.size, COMMAND_REGISTRY.length, 'Duplicate command ID in COMMAND_REGISTRY');
    const seenSigs = new Set();
    for (const cmd of COMMAND_REGISTRY) {
      for (const sig of [cmd.modKeySig, ...(cmd.altModKeySigs || [])].filter(Boolean)) {
        assert.equal(seenSigs.has(sig), false, `Duplicate modKeySig "${sig}" on command "${cmd.id}"`);
        seenSigs.add(sig);
      }
    }
    assert.equal(MAC_MENU_ACTIONS.length, 36, `Expected 36 macOS menu actions, got ${MAC_MENU_ACTIONS.length}`);
    assert.equal(new Set(MAC_MENU_ACTIONS).size, 36, 'Duplicate macMenuAction in COMMAND_REGISTRY');
    const winSheet = getShortcutSheetEntries(false);
    const macSheet = getShortcutSheetEntries(true);
    assert.equal(winSheet.length, 26, `Expected 26 shortcuts-sheet rows, got ${winSheet.length}`);
    assert.equal(macSheet.length, 26);
    assert.equal(getCommandShortcut('reading.back', false), 'Alt+←');
    assert.equal(getCommandShortcut('reading.forward', true), '⌥→');
    assert.equal(getCommandShortcut('paper-map', false), 'Ctrl+Alt+G');
    assert.equal(getCommandShortcut('paper-map', true), '⌥⌘G');
    assert.equal(getCommandShortcut('compile', false), 'Ctrl+T');
    assert.equal(getCommandShortcut('compile', true), '⌘↩');
  });

  await test('Stage 2: dispatchGlobalKeydown routes shortcuts accurately and honors IME composing guard', () => {
    const calls = [];
    const mockHost = {
      focusMode: false,
      supportsIpadSharing: true,
      isModalVisible: () => false,
      isPaletteVisible: () => false,
      isEditorComposing: () => false,
      handleEscape: () => calls.push('escape'),
      toggleFocusMode: () => calls.push('focus'),
      cycleBuffer: (d) => calls.push(`tab:${d}`),
      toggleFocusBarVisible: () => calls.push('focusBar'),
      compileCurrentFile: () => calls.push('compile'),
      triggerForwardSync: () => calls.push('sync'),
      toggleCollabDrawer: () => calls.push('collab'),
      toggleAgentDrawer: () => calls.push('agent'),
      openIpadRemote: (q) => calls.push(`ipad:${q}`),
    };
    const mkEv = (props) => ({
      defaultPrevented: false, isComposing: false, keyCode: 0,
      ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
      key: '', code: '', preventDefault() { this.defaultPrevented = true; },
      ...props,
    });

    dispatchGlobalKeydown(mkEv({ ctrlKey: true, key: 't' }), mockHost);
    dispatchGlobalKeydown(mkEv({ ctrlKey: true, altKey: true, key: 'j', code: 'KeyJ' }), mockHost);
    dispatchGlobalKeydown(mkEv({ ctrlKey: true, key: "'" }), mockHost);
    dispatchGlobalKeydown(mkEv({ key: 'F11' }), mockHost);
    dispatchGlobalKeydown(mkEv({ ctrlKey: true, key: 'Tab' }), mockHost);
    dispatchGlobalKeydown(mkEv({ ctrlKey: true, shiftKey: true, key: 'Tab' }), mockHost);
    // IME composition must be ignored
    dispatchGlobalKeydown(mkEv({ ctrlKey: true, key: 't', isComposing: true }), mockHost);
    assert.deepEqual(calls, ['compile', 'sync', 'sync', 'focus', 'tab:1', 'tab:-1']);
  });

  await test('Stage 3A: tools/sync_themes.py --check passes and themes.json has all 6 palettes', () => {
    execFileSync('python', ['-X', 'utf8', path.join(ROOT, 'tools/sync_themes.py'), '--check'], { stdio: 'inherit' });
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/ui/themes.json'), 'utf8'));
    assert.equal(manifest.palettes.length, 6);
    assert.ok(manifest.focusWarm?.light && manifest.focusWarm?.dark);
  });

  await test('Stage 3B: tools/check_rpc_schema.py --check passes and protocol/contract_vectors.json is valid', () => {
    execFileSync('python', ['-X', 'utf8', path.join(ROOT, 'tools/check_rpc_schema.py'), '--check'], { stdio: 'inherit' });
    const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocol/rpc_schema.json'), 'utf8'));
    const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocol/contract_vectors.json'), 'utf8'));
    assert.ok(schema.methods.length >= 110);
    assert.ok(schema.events.length >= 35);
    assert.ok(vectors.vectors.length >= 7);
  });

  console.log(`\nSummary: PASS=${passed} FAIL=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
