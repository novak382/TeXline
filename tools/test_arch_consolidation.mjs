#!/usr/bin/env node
/**
 * TeXline Architecture Consolidation Unit Tests (Single Source of Truth + Static Gates)
 * Covers Stage 1 (Version SSoT + Settings Schema), expanded in Stage 2 & Stage 3.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

  await test('Stage 1.1: tools/sync_version.py --check passes against package.json', () => {
    const out = execFileSync('python', ['-X', 'utf8', path.join(ROOT, 'tools/sync_version.py'), '--check'], { encoding: 'utf8' });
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

  console.log(`\nSummary: PASS=${passed} FAIL=${failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
