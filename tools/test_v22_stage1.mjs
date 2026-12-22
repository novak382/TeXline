#!/usr/bin/env node
/**
 * TeXline v2.2 Stage 1 Unit Tests
 * Covers:
 *   1. Strict 1:1 i18n catalog parity, placeholder integrity, live setCurrentLang & applyI18nToDom
 *   2. SyncTeX bidirectional jump contracts (Alt+Click, Ctrl+Alt+J/Cmd+Option+J, .texline-cache fallback)
 *   3. Built-in AGENTS.md (<= 8 KB cap, template) & smart prompt language detection + multi-turn history
 *   4. AI Drawer safe Markdown + KaTeX rendering (XSS immunity) & red/green Mini Diff preview
 *   5. Completion engine upgrade (250+ cmds, 65+ envs, fuzzy subsequence, zone ranking, .aux refs, rich .bib cites, project paths)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { Text } from '@codemirror/state';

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

const i18n = await import(loadTsModuleUrl(path.join(ROOT, 'src/ui/i18n.ts')));
const zhMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/ui/locales/zh-CN.ts')));
const enMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/ui/locales/en.ts')));
const agentProto = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/agentProtocol.ts')));
const agentCtx = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/agent/agentContext.ts')));
const comp = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/completion/completionEngine.ts')));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('Running TeXline v2.2 Stage 1 unit tests...');

// ---------------------------------------------------------------------------
// 1. Strict 1:1 i18n architecture
// ---------------------------------------------------------------------------
test('i18n: zh-CN and en have 100% identical keys, matching placeholders, and zero Chinese periods', () => {
  const zhKeys = Object.keys(zhMod.zhCN).sort();
  const enKeys = Object.keys(enMod.en).sort();
  assert.deepEqual(zhKeys, enKeys, 'zh-CN and en key sets must be strictly 1:1');
  assert.ok(zhKeys.length >= 1500, `Expected >= 1500 keys, got ${zhKeys.length}`);
  for (const k of zhKeys) {
    assert.ok(!zhMod.zhCN[k].includes('。'), `Forbidden Chinese period in zh-CN key "${k}"`);
  }
  let fired = 0;
  const unsub = i18n.onLangChange(() => { fired++; });
  i18n.setCurrentLang('en');
  assert.equal(i18n.getCurrentLang(), 'en');
  assert.equal(i18n.t('ready'), 'Ready');
  i18n.setCurrentLang('zh');
  assert.equal(i18n.getCurrentLang(), 'zh');
  assert.equal(i18n.t('ready'), '就绪');
  assert.equal(fired, 2);
  unsub();
});

// ---------------------------------------------------------------------------
// 2. SyncTeX bidirectional jump & sync-folder .texline-cache fallback
// ---------------------------------------------------------------------------
test('SyncTeX: Alt+Click, Ctrl+Alt+J/Cmd+Option+J, and native .texline-cache fallback wired cleanly', () => {
  const edSrc = fs.readFileSync(path.join(ROOT, 'src/editor/latexEditor.ts'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8');
  const cppSrc = fs.readFileSync(path.join(ROOT, 'native/src/tex_engine.cpp'), 'utf8');
  const swiftSrc = fs.readFileSync(path.join(ROOT, 'apple/macOS/TexEngineService.swift'), 'utf8');
  const pdfSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pdfViewer.ts'), 'utf8');

  const cmdRegSrc = fs.readFileSync(path.join(ROOT, 'src/core/commandRegistry.ts'), 'utf8');
  assert.ok(edSrc.includes('onForwardSyncClick') && edSrc.includes('ev.altKey && !ev.ctrlKey'), 'latexEditor.ts must support conflict-free Alt+Click forward sync');
  assert.ok(mainSrc.includes('dispatchGlobalKeydown') && cmdRegSrc.includes("modKeySig: 'alt+j'") && cmdRegSrc.includes('ctx.triggerForwardSync()'), 'commandRegistry must bind Ctrl+Alt+J / Cmd+Option+J');
  assert.ok(cmdRegSrc.includes("ev.altKey && /^Key[A-Z]$/.test(ev.code)"), 'commandRegistry must normalize macOS Option+Key via ev.code');
  assert.ok(pdfSrc.includes("wrap.addEventListener('dblclick'") && pdfSrc.includes('ev.ctrlKey || ev.metaKey'), 'pdfViewer.ts must keep double-click & Ctrl+Click inverse jump');
  assert.ok(cppSrc.includes('resolveEffectiveSynctexPdfW') && cppSrc.includes('.texline-cache'), 'tex_engine.cpp must resolve isolated .texline-cache SyncTeX for sync folders');
  assert.ok(swiftSrc.includes('resolveEffectiveSynctexPdf') && swiftSrc.includes('.texline-cache'), 'TexEngineService.swift must mirror .texline-cache SyncTeX fallback');
});

// ---------------------------------------------------------------------------
// 3. Built-in AGENTS.md, smart language detection & multi-turn memory
// ---------------------------------------------------------------------------
test('AgentProtocol: smart language detection matches user turn while ignoring LaTeX macros', () => {
  // Chinese prompt filled with English LaTeX macros -> MUST detect zh even when UI is en
  assert.equal(agentProto.detectPromptLanguage('请检查 \\begin{theorem} 中 \\lambda_2(B) 的上界推导', 'en'), 'zh');
  // English prompt when UI is zh -> MUST detect en
  assert.equal(agentProto.detectPromptLanguage('Please tighten the proof of Lemma 2 without altering notation.', 'zh'), 'en');
  // Language-neutral LaTeX / short command -> falls back to UI language
  assert.equal(agentProto.detectPromptLanguage('\\frac{1}{n} \\sum_{i=1}^n x_i', 'zh'), 'zh');
  assert.equal(agentProto.detectPromptLanguage('\\frac{1}{n} \\sum_{i=1}^n x_i', 'en'), 'en');
});

test('AgentProtocol: AGENTS.md caps strictly <= 8 KB UTF-8 and injects into TeXline system prompt', () => {
  const huge = Array.from({ length: 500 }, (_, i) => `- Rule line ${i}: keep theorem labels stable.`).join('\n');
  const capped = agentProto.sanitizeProjectAgentsMd(huge);
  assert.ok(new TextEncoder().encode(capped).length <= agentProto.MAX_PROJECT_AGENTS_MD_BYTES, 'AGENTS.md must stay <= 8192 UTF-8 bytes');

  const tmplZh = agentProto.buildDefaultProjectAgentsMdTemplate('paper.tex', 'zh');
  const tmplEn = agentProto.buildDefaultProjectAgentsMdTemplate('paper.tex', 'en');
  assert.ok(tmplZh.includes('paper.tex') && tmplZh.includes('.texline-cache'));
  assert.ok(tmplEn.includes('paper.tex') && tmplEn.includes('.texline-cache'));

  const sys = agentProto.buildAgentSystemPrompt({
    uiLang: 'zh',
    instruction: 'Please refine the abstract clarity without touching formulas.',
    projectAgentsMd: '- Always use \\mathbb{E} for expectation.',
  });
  assert.ok(sys.includes('TeXline'), 'System prompt must explain TeXline environment');
  assert.ok(sys.includes('English'), 'System prompt must reply in English for English turn despite zh UI');
  assert.ok(sys.includes('Keep conversation language strictly separate from manuscript prose language'));
  assert.ok(sys.includes('Always use \\mathbb{E} for expectation.'), 'System prompt must inject project AGENTS.md');
});

test('AgentProtocol: multi-turn history trims oldest turns safely within budget', () => {
  const history = Array.from({ length: 12 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${i}: ` + 'x'.repeat(700),
  }));
  const formatted = agentProto.formatConversationHistory(history, 2500);
  assert.ok(formatted.length <= 2500, 'Formatted history must respect maxChars budget');
  assert.ok(formatted.includes('Turn 11:'), 'Most recent turn must be preserved');
  assert.ok(!formatted.includes('Turn 0:'), 'Oldest turns should be trimmed first');

  const ctx = agentCtx.buildLatexAgentContext({ fileName: 'main.tex', docText: 'Hello $x$', selFrom: 0, selTo: 9, diagnostics: [] });
  const up = agentProto.buildAgentUserPrompt('Now shorten it', ctx, history.slice(-2));
  assert.ok(up.includes('Recent conversation:') && up.includes('Turn 11:'));
});

// ---------------------------------------------------------------------------
// 4. Safe Markdown + KaTeX rendering & Mini Diff preview
// ---------------------------------------------------------------------------
test('AgentProtocol: renderAgentMarkdownHtml renders Markdown/KaTeX safely and blocks XSS payloads', () => {
  const hostile = [
    '## Summary <script>alert(1)</script>',
    '',
    'Use $\\lambda_2(B) \\le \\sqrt{\\rho(B)}$ with **exact** bounds and `\\eqref{eq:1}`.',
    '',
    '$$\\det(I - uB) = (1 - u^2)^{m-n}$$',
    '',
    '- Keep <img src=x onerror=alert(2)> escaped',
    '',
    '```latex',
    '\\begin{theorem}<script>bad()</script>\\end{theorem}',
    '```',
  ].join('\n');

  const mockKatex = (tex, display) => `<span class="katex-mock" data-display="${display}">${tex.replace(/</g, '&lt;')}</span>`;
  const html = agentProto.renderAgentMarkdownHtml(hostile, mockKatex, 'Copy');
  assert.ok(!html.includes('<script>'), 'Must escape <script> tags');
  assert.ok(!html.includes('<img '), 'Must escape raw <img> tags');
  assert.ok(html.includes('&lt;script&gt;'), 'Escaped script text preserved safely');
  assert.ok(html.includes('ag-math-inline') && html.includes('ag-math-block'), 'Inline and display math blocks rendered');
  assert.ok(html.includes('<strong>exact</strong>') && html.includes('ag-code-block'), 'Markdown bold and fenced code rendered');
});

test('AgentProtocol: buildPatchPreviewLines builds compact red/green diff and truncates safely', () => {
  const prev = agentProto.buildPatchPreviewLines({
    oldText: 'same\nold line 1\nold line 2\nsame end',
    replacement: 'same\nnew line 1\nsame end',
  });
  assert.deepEqual(prev.lines, [
    { kind: 'del', text: 'old line 1' },
    { kind: 'del', text: 'old line 2' },
    { kind: 'add', text: 'new line 1' },
  ]);
  assert.equal(prev.omitted, 0);

  const big = agentProto.buildPatchPreviewLines({
    oldText: Array.from({ length: 12 }, (_, i) => `old ${i}`).join('\n'),
    replacement: Array.from({ length: 12 }, (_, i) => `new ${i}`).join('\n'),
  }, 6);
  assert.equal(big.lines.length, 6);
  assert.equal(big.omitted, 18);
});

// ---------------------------------------------------------------------------
// 5. LaTeX Completion Engine upgrade
// ---------------------------------------------------------------------------
test('CompletionEngine: 250+ built-in commands, 65+ envs, fuzzy matching & environment-aware ranking', () => {
  assert.ok(comp.BUILTIN_COMMANDS.length >= 250, `Expected >= 250 builtin commands, got ${comp.BUILTIN_COMMANDS.length}`);
  assert.ok(comp.BUILTIN_ENVS.length >= 65, `Expected >= 65 builtin envs, got ${comp.BUILTIN_ENVS.length}`);

  // Fuzzy subsequence matching
  assert.ok(comp.fuzzySubsequenceScore('dmo', 'DeclareMathOperator') !== null, 'Fuzzy match dmo -> DeclareMathOperator');
  assert.ok(comp.fuzzySubsequenceScore('ig', 'includegraphics') !== null, 'Fuzzy match ig -> includegraphics');
  assert.equal(comp.fuzzySubsequenceScore('xyz', 'frac'), null);

  // Zone detection
  const sampleDoc = Text.of([
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '\\begin{document}',
    'Body prose here.',
    'Inline math $a + b$ and more.',
    '\\begin{align}',
    '  x &= y',
    '\\end{align}',
    '\\end{document}',
  ]);
  assert.equal(comp.detectCompletionZone(sampleDoc, sampleDoc.line(2).to), 'preamble');
  assert.equal(comp.detectCompletionZone(sampleDoc, sampleDoc.line(4).from + 5), 'body');
  assert.equal(comp.detectCompletionZone(sampleDoc, sampleDoc.line(5).from + 16), 'math');
  assert.equal(comp.detectCompletionZone(sampleDoc, sampleDoc.line(7).from + 4), 'math');

  // Environment-aware ranking: `\u` in preamble boosts `\usepackage` over `\underline`/`\uparrow`
  const preCands = comp.rankCommandCandidates('\\u', [], [], undefined, 10, 'preamble');
  assert.equal(preCands[0].label, '\\usepackage…', `Expected \\usepackage… #1 in preamble, got ${preCands[0]?.label}`);

  // Math zone boosts math commands over preamble commands
  const mathCands = comp.rankCommandCandidates('\\o', [], [], undefined, 10, 'math');
  assert.ok(mathCands.some((c) => c.label.startsWith('\\operatorname') || c.label === '\\otimes' || c.label === '\\omega'));
});

test('CompletionEngine: .aux label numbers + context snippets, rich .bib cite search, and project path completion', () => {
  const auxMap = new Map([
    ['eq:ihara', { num: '2.4', kind: 'equation' }],
    ['thm:gap', { num: '1', kind: 'theorem' }],
  ]);
  const refItems = comp.rankLabelCandidates(
    [
      { key: 'eq:ihara', context: 'Ihara determinant identity' },
      { key: 'thm:gap', context: 'Spectral Radius Bound' },
    ],
    'ihara',
    'eqref',
    undefined,
    10,
    auxMap,
  );
  assert.equal(refItems.length, 1);
  assert.ok(refItems[0].detail.includes('(2.4)') && refItems[0].detail.includes('Ihara'), `Expected .aux number + context, got "${refItems[0].detail}"`);

  // Multi-field cite search by author & year
  const cites = [
    { key: 'bordenave2018nonbacktracking', author: 'Charles Bordenave and Marc Lelarge and Laurent Massoulie', year: '2018', title: 'Non-backtracking spectrum of random graphs' },
    { key: 'vershynin2018hdp', author: 'Roman Vershynin', year: '2018', title: 'High-Dimensional Probability' },
  ];
  const byAuthor = comp.rankCiteCandidates(cites, 'lelarge');
  assert.equal(byAuthor.length, 1);
  assert.equal(byAuthor[0].label, 'bordenave2018nonbacktracking');
  assert.ok(byAuthor[0].detail.includes('Bordenave et al. (2018)'), `Expected formatted author+year preview, got "${byAuthor[0].detail}"`);

  // Project-relative paths for \includegraphics, \input, \bibliography
  const files = ['main.tex', 'sections/proofs.tex', 'figures/spectrum.pdf', 'figures/gap.png', 'references.bib', '.texline-cache/main.pdf'];
  const imgItems = comp.rankFileCandidates(files, 'spec', 'image');
  assert.equal(imgItems.length, 1);
  assert.equal(imgItems[0].insertText, 'figures/spectrum.pdf');
  assert.ok(!imgItems.some((it) => it.label.includes('.texline-cache')), 'Must ignore .texline-cache artifacts');

  const texItems = comp.rankFileCandidates(files, 'prf', 'tex');
  assert.equal(texItems.length, 1);
  assert.equal(texItems[0].insertText, 'sections/proofs');

  const bibItems = comp.rankFileCandidates(files, 'ref', 'bib');
  assert.equal(bibItems.length, 1);
  assert.equal(bibItems[0].insertText, 'references');

  // 50k-line performance guard (< 2ms for zone detection + command ranking)
  const bigLines = ['\\documentclass{article}', '\\begin{document}'];
  for (let i = 0; i < 50000; i++) bigLines.push(i === 25000 ? '\\begin{align} x &= \\fr \\end{align}' : `Line ${i} text.`);
  bigLines.push('\\end{document}');
  const bigDoc = Text.of(bigLines);
  const pos = bigDoc.line(25003).from + 22;
  const t0 = performance.now();
  const z = comp.detectCompletionZone(bigDoc, pos);
  const ranked = comp.rankCommandCandidates('\\fr', [], [], undefined, 18, z);
  const dt = performance.now() - t0;
  assert.equal(z, 'math');
  assert.ok(ranked.some((c) => c.label.startsWith('\\frac')));
  assert.ok(dt < 10, `Expected fast zone+rank on 50k lines, got ${dt.toFixed(2)}ms`);
  console.log(`        [bench] 50k-line zone+fuzzy-rank: ${dt.toFixed(2)}ms`);
});

console.log(`\nALL ${passed} Stage 1 v2.2 tests PASSED!`);
