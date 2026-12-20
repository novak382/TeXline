#!/usr/bin/env node
/**
 * TeXline v2.1 Aesthetics & Liquid Glass Audit Test Suite
 *
 * Verifies:
 * 1. Balanced CSS syntax & TeXline aesthetic redlines in theme.css + ipad.css
 * 2. Pruned backdrop-filter count (zero blur on static bars/containers, preserved on floating surfaces)
 * 3. Cross-author v2.1 CSS contract parity (editor-craft #8, workflow-ux #9, pdf-engine #11)
 * 4. Reduced-motion coverage (.reduce-motion + @media prefers-reduced-motion) for all v2.1 animations
 * 5. Live behavioral tests of src/ui/liquidGlass.ts:
 *    - Zero DOM scan / zero rAF churn on CodeMirror .cm-editor/.cm-content mutations
 *    - Targeted lens sync for floating surfaces & newly inserted .cm-tooltip / .tl-diag-quickfix
 *    - Bounded SVG <filter> cache (<= MAX_FILTER_CACHE) preventing long-session DOM leaks
 *    - WebKit (apple-webkit) bypass safety
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const themeCssPath = path.join(ROOT, 'src', 'styles', 'theme.css');
const ipadCssPath = path.join(ROOT, 'src', 'styles', 'ipad.css');
const liquidGlassPath = path.join(ROOT, 'src', 'ui', 'liquidGlass.ts');
const findBarPath = path.join(ROOT, 'src', 'ui', 'findBar.ts');
const welcomeViewPath = path.join(ROOT, 'src', 'ui', 'welcomeView.ts');
const embeddedPdfPanePath = path.join(ROOT, 'src', 'ui', 'embeddedPdfPane.ts');
const pdfWindowPath = path.join(ROOT, 'src', 'ui', 'pdfWindow.ts');
const domTsPath = path.join(ROOT, 'src', 'ui', 'dom.ts');
const iconsTsPath = path.join(ROOT, 'src', 'ui', 'icons.ts');

const themeCss = fs.readFileSync(themeCssPath, 'utf8');
const ipadCss = fs.readFileSync(ipadCssPath, 'utf8');
const liquidGlassSrc = fs.readFileSync(liquidGlassPath, 'utf8');
const findBarSrc = fs.readFileSync(findBarPath, 'utf8');
const welcomeViewSrc = fs.readFileSync(welcomeViewPath, 'utf8');
const embeddedPdfPaneSrc = fs.readFileSync(embeddedPdfPanePath, 'utf8');
const pdfWindowSrc = fs.readFileSync(pdfWindowPath, 'utf8');
const domTsSrc = fs.readFileSync(domTsPath, 'utf8');
const iconsTsSrc = fs.readFileSync(iconsTsPath, 'utf8');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

function stripCssCommentsAndStrings(css) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) throw new Error(`Unclosed CSS comment at offset ${i}`);
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  if (quote) throw new Error(`Unclosed CSS string (${quote})`);
  return out;
}

function assertBalancedCss(label, css) {
  const clean = stripCssCommentsAndStrings(css);
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === '{') braces++;
    else if (c === '}') { braces--; assert.ok(braces >= 0, `${label}: unexpected '}' at stripped index ${i}`); }
    else if (c === '(') parens++;
    else if (c === ')') { parens--; assert.ok(parens >= 0, `${label}: unexpected ')' at stripped index ${i}`); }
    else if (c === '[') brackets++;
    else if (c === ']') { brackets--; assert.ok(brackets >= 0, `${label}: unexpected ']' at stripped index ${i}`); }
  }
  assert.equal(braces, 0, `${label}: unbalanced braces (${braces})`);
  assert.equal(parens, 0, `${label}: unbalanced parens (${parens})`);
  assert.equal(brackets, 0, `${label}: unbalanced brackets (${brackets})`);
}

function extractRuleBodies(css, selectorSubstr) {
  const clean = stripCssCommentsAndStrings(css);
  const bodies = [];
  let idx = 0;
  while ((idx = clean.indexOf(selectorSubstr, idx)) !== -1) {
    const open = clean.indexOf('{', idx);
    if (open === -1) break;
    let depth = 1;
    let p = open + 1;
    while (p < clean.length && depth > 0) {
      if (clean[p] === '{') depth++;
      else if (clean[p] === '}') depth--;
      p++;
    }
    const selStart = Math.max(clean.lastIndexOf('}', idx), clean.lastIndexOf('{', idx)) + 1;
    const selector = clean.slice(selStart, open).trim();
    const body = clean.slice(open + 1, p - 1);
    bodies.push({ selector, body });
    idx = p;
  }
  return bodies;
}

console.log('Running TeXline v2.1 Aesthetics & Liquid Glass Audit...');

// 1. CSS syntax & non-negotiable redlines
test('theme.css and ipad.css have balanced braces, parens, brackets, strings, and comments', () => {
  assertBalancedCss('theme.css', themeCss);
  assertBalancedCss('ipad.css', ipadCss);
});

test('Zero Chinese periods (。) and zero .kbd-cap plastic keycaps in owned files', () => {
  for (const [label, src] of [
    ['theme.css', themeCss],
    ['ipad.css', ipadCss],
    ['liquidGlass.ts', liquidGlassSrc],
    ['findBar.ts', findBarSrc],
    ['welcomeView.ts', welcomeViewSrc],
    ['embeddedPdfPane.ts', embeddedPdfPaneSrc],
    ['pdfWindow.ts', pdfWindowSrc],
    ['dom.ts', domTsSrc],
    ['icons.ts', iconsTsSrc],
  ]) {
    assert.equal(src.includes('。'), false, `${label} must not contain Chinese period`);
    assert.equal(src.includes('.kbd-cap'), false, `${label} must not regress .kbd-cap`);
    assert.equal(src.includes('kbd-cap'), false, `${label} must not emit kbd-cap class`);
  }
});

test('Core TeXline palette, Focus mode paper, uniform monospace, and submenu invariants intact', () => {
  assert.match(themeCss, /--bg-canvas:\s*#ffffff;/);
  assert.match(themeCss, /--bg-chrome:\s*#f7f8fa;/);
  assert.match(themeCss, /--bg-focus:\s*#fcfaf6;/);
  assert.match(themeCss, /--bg-pdf-desk:\s*#edeff3;/);
  assert.match(themeCss, /--ink-primary:\s*#0d0f12;/);
  assert.match(themeCss, /--accent-cool:\s*#2563eb;/);
  assert.match(themeCss, /--editor-size:\s*14px;/);
  assert.match(themeCss, /--editor-lh:\s*1\.65;/);
  assert.match(themeCss, /--editor-font:\s*var\(--font-mono-geist\);/);
  assert.match(themeCss, /\.submenu-panel\s*\{[^}]*width:\s*max-content;/s);
  assert.match(themeCss, /\.submenu-panel\s+\.menu-item\s*>\s*span:first-child\s*\{\s*white-space:\s*nowrap;\s*\}/);
  assert.match(themeCss, /\.pdf-window-body\.tint-white\s+\.pdf-page-wrap::after\s*\{\s*content:\s*none;\s*display:\s*none;\s*\}/);
  assert.match(themeCss, /\.pdf-window-body\.tint-night\s+\.pdf-page-wrap\s+canvas\.pdf-onion-overlay\s*\{\s*filter:\s*none\s*!important;\s*\}/);
});

// 2. Pruned backdrop-filter audit
test('Pruned redundant backdrop-filter layers (<= 17 declarations, zero blur on flat static chrome)', () => {
  const matches = themeCss.match(/(?:-webkit-)?backdrop-filter\s*:/g) || [];
  assert.ok(matches.length <= 17, `Expected <= 17 backdrop-filter declarations (down from 44), found ${matches.length}`);
  assert.ok(matches.length >= 12, `Expected floating glass surfaces to keep backdrop-filter, found only ${matches.length}`);

  // Static header bar & narrow sidebar & split curtain handle must NOT carry backdrop-filter
  for (const r of extractRuleBodies(themeCss, '.chrome-top')) {
    assert.equal(/backdrop-filter\s*:/i.test(r.body), false, `Static chrome-top rule "${r.selector}" must not use backdrop-filter`);
  }
  for (const r of extractRuleBodies(themeCss, '.sidebar:not(.hidden)')) {
    assert.equal(/backdrop-filter\s*:/i.test(r.body), false, `Static sidebar rule "${r.selector}" must not use backdrop-filter`);
  }
  for (const r of extractRuleBodies(themeCss, '.pdf-split-handle')) {
    assert.equal(/backdrop-filter\s*:/i.test(r.body), false, `Split curtain handle "${r.selector}" must not use backdrop-filter`);
  }

  // Genuine floating surfaces MUST still have Liquid Glass & WebKit fallback
  for (const cls of [
    '.focus-capsule', '.popover', '.submenu-panel', '.pdf-float-dock',
    '.pdf-sel-pill', '.pdf-link-preview', '.palette-box', '.tl-diag-quickfix',
    '.settings-box', '.workbench-box', '.side-drawer',
  ]) {
    assert.ok(themeCss.includes(`:root.apple-webkit ${cls}`), `Missing WebKit fallback glass for ${cls}`);
  }
});

// 3. v2.1 Visual Upgrades & Cross-Author Contracts
test('2px Optical Compile Exposure Hairline covers all phases (pass1/bib/pass2/sync/success/warn/error) with zero layout shift', () => {
  for (const phase of ['pass1', 'bib', 'pass2', 'sync', 'success', 'warn', 'error']) {
    assert.ok(
      themeCss.includes(`:root[data-compile-phase="${phase}"] .shell:not(.focus-mode) > .chrome-top::after`),
      `Missing compile exposure rule for phase "${phase}"`,
    );
  }
  assert.match(themeCss, /\.shell:not\(\.focus-mode\)\s*>\s*\.chrome-top::after\s*\{[^}]*position:\s*absolute;[^}]*height:\s*2px;[^}]*pointer-events:\s*none;/s);
  assert.match(themeCss, /compileExposureSuccess\s+420ms\s+var\(--ease-out\)\s+forwards/);
});

test('Editorial two-layer PDF paper elevation adapts across all 5 paper modes + dark theme without canvas tint', () => {
  for (const tint of ['tint-white', 'tint-warm', 'tint-cool', 'tint-sage', 'tint-night']) {
    const rules = extractRuleBodies(themeCss, `.pdf-window-body.${tint}`);
    const hasShadow = rules.some((r) => r.selector === `.pdf-window-body.${tint}` && r.body.includes('--pdf-paper-shadow:') && r.body.includes('--pdf-paper-edge:'));
    assert.ok(hasShadow, `Missing --pdf-paper-shadow / --pdf-paper-edge on .pdf-window-body.${tint}`);
  }
  assert.match(themeCss, /\.pdf-page-wrap::before\s*\{[^}]*pointer-events:\s*none;[^}]*box-shadow:\s*var\(--pdf-paper-edge/s);
  assert.match(themeCss, /:root\.theme-dark\s+\.pdf-window-body:not\(\.tint-night\)\s*\{[^}]*--pdf-paper-shadow:/s);
  // Never tint actual PDF canvas pixels outside night mode invert
  const canvasRules = extractRuleBodies(themeCss, '.pdf-page-wrap canvas');
  for (const r of canvasRules) {
    if (!r.selector.includes('tint-night')) {
      assert.equal(/filter\s*:|background\s*:/i.test(r.body), false, `Unexpected canvas pixel filter/tint on "${r.selector}"`);
    }
  }
});

test('Archival proofreading inline diff styling uses calm tones + 2px left ink bar + dark mode', () => {
  assert.match(themeCss, /\.cm-tc-del\s*\{[^}]*border-left:\s*2px\s+solid/s);
  assert.match(themeCss, /\.cm-tc-ins\s*\{[^}]*border-left:\s*2px\s+solid/s);
  assert.match(themeCss, /\.sd-diff-del\s*\{[^}]*border-left:\s*2px\s+solid/s);
  assert.match(themeCss, /\.sd-diff-ins\s*\{[^}]*border-left:\s*2px\s+solid/s);
  assert.match(themeCss, /:root\.theme-dark\s+\.cm-tc-ins\.source-agent\s*\{/);
  // Ensure old harsh Tailwind emerald #059669 / rgba(16, 185, 129, ...) were replaced
  assert.equal(themeCss.includes('#059669'), false, 'Harsh neon emerald #059669 should be replaced with archival tone');
  assert.equal(themeCss.includes('rgba(16, 185, 129'), false, 'Harsh neon green rgba(16, 185, 129, ...) should be replaced');
});

test('Cross-author v2.1 Wave 1+2 CSS contracts match @editor-craft (#8/#29), @workflow-ux (#9/#31), and @pdf-engine (#11/#32)', () => {
  // @editor-craft #8 & #29
  const ghostBase = extractRuleBodies(themeCss, '.tl-ghost-label').find((r) => r.selector === '.tl-ghost-label');
  assert.ok(ghostBase, 'Missing .tl-ghost-label base rule');
  assert.match(ghostBase.body, /font-style:\s*normal;/);
  assert.match(ghostBase.body, /font-variant-numeric:\s*tabular-nums;/);
  assert.match(ghostBase.body, /font-family:\s*var\(--font-editorial-serif\);/);
  assert.equal(themeCss.includes('.tl-ghost-label[data-kind="theorem"]'), false, 'Ghost labels should stay uniformly crisp upright across all kinds');
  assert.match(themeCss, /\.shell\.focus-mode\s+\.tl-ghost-label\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(themeCss, /\.cm-focus-para-active[\s\S]*180ms\s+cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/);
  assert.ok(themeCss.includes('.cm-focus-para-dim'), 'Missing .cm-focus-para-dim');

  const unresolvedRef = extractRuleBodies(themeCss, '.tl-ref-unresolved').find((r) => r.selector === '.tl-ref-unresolved');
  assert.ok(unresolvedRef, 'Missing .tl-ref-unresolved base rule');
  assert.match(unresolvedRef.body, /text-decoration-style:\s*dotted;/);
  assert.match(unresolvedRef.body, /text-decoration-thickness:\s*1px;/);
  assert.match(themeCss, /\.shell\.focus-mode\s+\.tl-ref-unresolved\s*\{\s*text-decoration:\s*none\s*!important;\s*\}/);
  // Focus Mode purity (#64/#65): suppress diagnostic gutter dots, wavy underlines, and CM6 lint markers/ranges
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .cm-diag-gutter'), 'Focus mode must suppress .cm-diag-gutter');
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .tl-diag-dot'), 'Focus mode must suppress .tl-diag-dot');
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .cm-lint-marker'), 'Focus mode must suppress .cm-lint-marker');
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .cm-line.cm-diag-warn-line'), 'Focus mode must suppress .cm-diag-warn-line');
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .cm-line.cm-diag-error-line'), 'Focus mode must suppress .cm-diag-error-line');
  assert.ok(themeCss.includes('.shell.focus-mode #editor-host .cm-lintRange'), 'Focus mode must suppress .cm-lintRange');
  // Dual-window & single-window per-file PDF paper color restoration (#65)
  assert.match(pdfWindowSrc, /interface PdfSavedReadingState\s*\{[^}]*pdfPaperColor\?:\s*PdfPaperColor;/);
  assert.match(pdfWindowSrc, /applySavedReadingState\(st:\s*PdfSavedReadingState\)[\s\S]*?this\.applyPaperColor\(st\.pdfPaperColor\)/);
  assert.match(embeddedPdfPaneSrc, /interface EmbeddedPdfReadingState\s*\{[^}]*pdfPaperColor\?:\s*PdfPaperColor;/);

  // @workflow-ux #9 & #31 (single-row horizontal error capsule)
  const qfBase = extractRuleBodies(themeCss, '.tl-diag-quickfix').find((r) => r.selector === '.tl-diag-quickfix');
  assert.ok(qfBase, 'Missing .tl-diag-quickfix base rule');
  assert.match(qfBase.body, /flex-direction:\s*row;/);
  assert.match(qfBase.body, /height:\s*38px;/);
  assert.match(qfBase.body, /white-space:\s*nowrap;/);
  for (const cls of [
    '.tl-diag-quickfix',
    '.tl-diag-quickfix.visible',
    '.tl-diag-quickfix-badge',
    '.tl-diag-quickfix-title',
    '.tl-diag-quickfix-nav',
    '.tl-diag-quickfix-count',
    '.tl-diag-quickfix-sep',
    '.tl-diag-quickfix-icon-btn',
    '.tl-diag-quickfix-close',
    '.tl-diag-quickfix-actions',
    '.tl-diag-quickfix-btn',
    '.tl-diag-quickfix-btn.is-primary',
  ]) {
    assert.ok(themeCss.includes(cls), `Missing workflow-ux quick-fix capsule class ${cls}`);
  }
  assert.equal(themeCss.includes('.tl-diag-quickfix-head'), false, 'Obsolete multi-row .tl-diag-quickfix-head should be removed');
  assert.equal(themeCss.includes('.tl-diag-quickfix-hint'), false, 'Obsolete multi-row .tl-diag-quickfix-hint should be removed');
  assert.equal(themeCss.includes('.tl-diag-quickfix-raw'), false, 'Obsolete multi-row .tl-diag-quickfix-raw should be removed');
  assert.match(themeCss, /\.shell\.focus-mode\s+\.tl-diag-quickfix\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(themeCss, /\.shell\.single-window-mode\s+\.editor-pane:has\(>\s*\.diag-drawer\.visible\)\s+\.tl-diag-quickfix\s*\{[^}]*bottom:\s*calc\(min\(176px,\s*34%\)\s*\+\s*12px\);/s);
  assert.ok(ipadCss.includes('.tl-diag-quickfix'), 'ipad.css must style .tl-diag-quickfix for touch');
  assert.match(ipadCss, /#editor-pane:has\(>\s*\.diag-drawer\.visible\)\s+\.tl-diag-quickfix\s*\{\s*bottom:\s*calc\(min\(176px,\s*34%\)\s*\+\s*12px\)/);
  assert.match(ipadCss, /\.pad-immersive\s+:is\([^)]*\.tl-diag-quickfix[^)]*\)\s*\{\s*display:\s*none\s*!important\s*\}/);

  // @pdf-engine #11 & #32 (.pdf-zoom-stage + .pdf-zoom-hud)
  const zoomRules = extractRuleBodies(themeCss, '.pdf-zoom-stage');
  const baseZoom = zoomRules.find((r) => r.selector === '.pdf-zoom-stage');
  assert.ok(baseZoom, 'Missing .pdf-zoom-stage base rule');
  assert.match(baseZoom.body, /transform-origin:\s*0\s+0;/);
  assert.match(baseZoom.body, /position:\s*static;/);
  assert.match(baseZoom.body, /width:\s*max-content;/);
  assert.match(baseZoom.body, /min-width:\s*100%;/);
  assert.equal(/transition\s*:/i.test(baseZoom.body), false, '.pdf-zoom-stage must NOT transition transform');
  assert.equal(/will-change\s*:/i.test(baseZoom.body), false, 'will-change must ONLY be set on .pdf-zoom-stage.is-zooming');
  const activeZoom = zoomRules.find((r) => r.selector === '.pdf-zoom-stage.is-zooming');
  assert.ok(activeZoom && /will-change:\s*transform;/.test(activeZoom.body), 'Missing .pdf-zoom-stage.is-zooming { will-change: transform; }');

  const zoomHudBase = extractRuleBodies(themeCss, '.pdf-zoom-hud').find((r) => r.selector === '.pdf-zoom-hud');
  assert.ok(zoomHudBase, 'Missing .pdf-zoom-hud base rule');
  assert.match(zoomHudBase.body, /pointer-events:\s*none;/);
  assert.match(zoomHudBase.body, /font-variant-numeric:\s*tabular-nums;/);
  assert.equal(/backdrop-filter\s*:/i.test(zoomHudBase.body), false, '.pdf-zoom-hud must stay lightweight without GPU backdrop-filter during pinch zoom');
  assert.ok(themeCss.includes('.pdf-zoom-hud.visible'), 'Missing .pdf-zoom-hud.visible');
  assert.ok(ipadCss.includes('.pdf-zoom-hud'), 'ipad.css must add safe-area bottom offset for .pdf-zoom-hud');
});

test('All 6 appearance themes have coordinated contrast rules across v2.1 components', () => {
  for (const themeSel of [
    ':root.theme-dark .tl-ghost-label',
    ':root.theme-dark.palette-nord-frost .tl-ghost-label',
    ':root.theme-dark.palette-slate-ink .tl-ghost-label',
    ':root.theme-dark.palette-forest-night .tl-ghost-label',
    ':root.palette-paper-sepia .tl-ghost-label',
    ':root.theme-dark .tl-ref-unresolved',
    ':root.theme-dark.palette-nord-frost .tl-ref-unresolved',
    ':root.theme-dark.palette-slate-ink .tl-ref-unresolved',
    ':root.theme-dark.palette-forest-night .tl-ref-unresolved',
    ':root.palette-paper-sepia .tl-ref-unresolved',
    ':root.theme-dark .tl-diag-quickfix-btn.is-primary',
    ':root.theme-dark.palette-nord-frost .tl-diag-quickfix-btn.is-primary',
    ':root.theme-dark.palette-slate-ink .tl-diag-quickfix-btn.is-primary',
    ':root.theme-dark.palette-forest-night .tl-diag-quickfix-btn.is-primary',
    ':root.palette-paper-sepia .tl-diag-quickfix-btn.is-primary',
    ':root.theme-dark .pdf-zoom-hud',
    ':root.theme-dark.palette-nord-frost .pdf-zoom-hud',
    ':root.theme-dark.palette-slate-ink .pdf-zoom-hud',
    ':root.theme-dark.palette-forest-night .pdf-zoom-hud',
    ':root.palette-paper-sepia .pdf-zoom-hud',
    '.pdf-window-body.tint-night .pdf-zoom-hud',
    // Wave 4 6-theme micro-UI contrast polish (Hover Peek, Point-to-Cite, Review Nav, Preflight, Table Chips)
    ':root.theme-dark .tl-peek-aux-badge',
    ':root.theme-dark.palette-nord-frost .tl-peek-aux-badge',
    ':root.theme-dark.palette-slate-ink .tl-peek-aux-badge',
    ':root.theme-dark.palette-forest-night .tl-peek-aux-badge',
    ':root.palette-paper-sepia .tl-peek-aux-badge',
    ':root.theme-dark.palette-nord-frost .pdf-cite-picker-snippet',
    ':root.theme-dark.palette-slate-ink .pdf-cite-picker-snippet',
    ':root.theme-dark.palette-forest-night .pdf-cite-picker-snippet',
    ':root.palette-paper-sepia .pdf-cite-picker-snippet',
    ':root.palette-paper-sepia .sd-card.tl-review-hunk-active',
    ':root.theme-dark .tb-align-btn',
    ':root.theme-dark .tb-align-btn.is-siunitx',
    ':root.palette-paper-sepia .tb-align-btn.is-siunitx',
    ':root.theme-dark.palette-nord-frost .pf-readiness-badge.is-ready',
    ':root.theme-dark.palette-slate-ink .pf-readiness-badge.is-ready',
    ':root.theme-dark.palette-forest-night .pf-readiness-badge.is-ready',
    ':root.palette-paper-sepia .pf-readiness-badge.is-ready',
    ':root.palette-paper-sepia .pf-readiness-badge.is-warn',
  ]) {
    assert.ok(themeCss.includes(themeSel), `Missing 6-theme contrast rule: ${themeSel}`);
  }
});

test('Every new v2.1 animation/transition has both .reduce-motion and @media (prefers-reduced-motion: reduce)', () => {
  const reducedMediaIdx = themeCss.lastIndexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(reducedMediaIdx > 0, 'Missing v2.1 @media (prefers-reduced-motion: reduce) block');
  const reducedMediaSlice = themeCss.slice(reducedMediaIdx);

  for (const token of [
    'data-compile-phase="pass1"',
    'data-compile-phase="bib"',
    'data-compile-phase="pass2"',
    'data-compile-phase="success"',
    'data-compile-phase="error"',
    '.tl-ghost-label',
    '.cm-focus-para-active',
    '.cm-focus-para-dim',
    '.tl-diag-quickfix.visible',
    '.pdf-zoom-stage',
    '.pdf-zoom-hud',
    '.pdf-link-preview.visible',
    '.split-resizer::after',
    '.beamer-frame-row.is-reordered',
    '.welcome-recent-row',
    'data-compile-phase="sync"',
  ]) {
    assert.ok(reducedMediaSlice.includes(token), `@media (prefers-reduced-motion: reduce) missing guard for ${token}`);
  }
  assert.ok(themeCss.includes(':root.reduce-motion[data-compile-phase="pass1"]'), 'Missing :root.reduce-motion compile phase guard');
  assert.ok(themeCss.includes(':root.reduce-motion[data-compile-phase="sync"]'), 'Missing :root.reduce-motion sync compile phase guard');
  assert.ok(themeCss.includes(':root.reduce-motion .tl-diag-quickfix.visible'), 'Missing :root.reduce-motion .tl-diag-quickfix.visible guard');
  assert.ok(themeCss.includes(':root.reduce-motion .pdf-zoom-stage'), 'Missing :root.reduce-motion .pdf-zoom-stage guard');
  assert.ok(themeCss.includes(':root.reduce-motion .pdf-zoom-hud'), 'Missing :root.reduce-motion .pdf-zoom-hud guard');
  assert.ok(themeCss.includes(':root.reduce-motion #editor-host .cm-line.cm-focus-para-active'), 'Missing :root.reduce-motion spotlight guard');
  assert.ok(themeCss.includes(':root.reduce-motion .beamer-frame-row.is-reordered'), 'Missing :root.reduce-motion .beamer-frame-row.is-reordered guard');
  // Dedicated reduced-motion parity in ipad.css (closes lint_redlines_v21 reduced-motion-ipad WARN)
  assert.ok(ipadCss.includes('@media (prefers-reduced-motion: reduce)'), 'ipad.css must define @media (prefers-reduced-motion: reduce)');
  assert.ok(ipadCss.includes('.reduce-motion'), 'ipad.css must define .reduce-motion rules');
  assert.ok(ipadCss.includes('.platform-ipados .pdf-zoom-hud'), 'ipad.css reduced-motion must preserve .pdf-zoom-hud centering');
});

test('Wave 3 safe CSS containment, Find Bar / Welcome / iPad polish, and cross-track contracts (#49/#50/#51/#53)', () => {
  // Safe layout+style containment (never contain: paint on liquid-glass/tooltip parents)
  for (const sel of ['.pdf-page-wrap', '.sidebar-item', '.beamer-frame-row', '.hunk-card', '.git-hunk-card', '.pf-row']) {
    const rule = extractRuleBodies(themeCss, sel).find((r) => r.selector === sel);
    assert.ok(rule, `Missing rule for ${sel}`);
    assert.match(rule.body, /contain:\s*layout\s+style;/, `${sel} should apply safe contain: layout style;`);
    assert.equal(/contain:\s*[^;]*paint/i.test(rule.body), false, `${sel} must not use paint containment that could clip overlays`);
  }

  // Wave 3 cross-author class contracts (#49 editor-craft, #50 pdf-engine, #51 workflow-ux, #53 power-tools)
  for (const cls of [
    '.tl-peek-head-main', '.tl-peek-aux-badge',
    '.pdf-cite-picker-item.has-snippet', '.pdf-cite-picker-main', '.pdf-cite-picker-snippet',
    '.pdf-lp-actions', '.pdf-lp-pin', '.pdf-lp-pin[hidden]',
    '.sd-card.tl-review-hunk-active', '.sd-hunk-nav', '.sd-hunk-nav-pos',
    '.ld-commit-filter-row', '.ld-commit-meta', '.ld-commit-quick-btn',
    '.tb-paste-meta', '.tb-align-btn', '.tb-align-btn.is-siunitx',
    '.beamer-frame-row.is-reordered',
    '.pf-row.is-clickable', '.pf-cat-pill', '.pf-readiness-badge',
    '.pf-readiness-badge.is-ready', '.pf-readiness-badge.is-warn', '.pf-readiness-badge.is-blocked',
    '.pinned-ref-aux', '.pinned-ref-label', '.pinned-ref-actions',
    '.tl-find-sep', '.tl-find-count.is-empty', '.pdf-find-status.is-empty',
  ]) {
    assert.ok(themeCss.includes(cls), `Missing Wave 3 class contract ${cls}`);
  }

  // Find bar tabular counter + glass resync + embeddedPdfPane/pdfWindow spaced counters + Pin callback forwarding
  assert.ok(findBarSrc.includes('syncLiquidGlassElement'), 'findBar.ts should sync liquid glass on open/expand');
  assert.ok(findBarSrc.includes('tl-find-sep'), 'findBar.ts should render vertical hairline divider');
  assert.ok(findBarSrc.includes('is-empty'), 'findBar.ts should toggle is-empty on 0 matches');
  const zhLocale = fs.readFileSync(path.join(ROOT, 'src/ui/locales/zh-CN.ts'), 'utf8');
  const enLocale = fs.readFileSync(path.join(ROOT, 'src/ui/locales/en.ts'), 'utf8');
  assert.ok(embeddedPdfPaneSrc.includes('pdfPane.p') && zhLocale.includes('{currentIdx} / {matches}') && enLocale.includes('{currentIdx} / {matches}'), 'embeddedPdfPane.ts should render spaced tabular match counter');
  assert.ok(embeddedPdfPaneSrc.includes('onPinLinkDest'), 'embeddedPdfPane.ts should forward optional onPinLinkDest callback');
  assert.ok(pdfWindowSrc.includes('pdfWin.p') && pdfWindowSrc.includes('pdfPane.p'), 'pdfWindow.ts should render spaced tabular match counter');
  assert.ok(ipadCss.includes('.tl-find-icon-btn'), 'ipad.css should upgrade find bar touch targets');
  assert.ok(ipadCss.includes('.pdf-lp-pin'), 'ipad.css should upgrade PDF link preview touch targets');
});

// 4. Liquid Glass static + live runtime behavioral audit
test('liquidGlass.ts preserves Snell optics invariants and surgical mutation architecture', () => {
  assert.match(liquidGlassSrc, /P\s*=\s*2\.15/);
  assert.match(liquidGlassSrc, /ior\s*=\s*1\.50/);
  assert.match(liquidGlassSrc, /edgeMode:\s*'duplicate'/);
  assert.match(liquidGlassSrc, /apple-webkit/);
  assert.match(liquidGlassSrc, /export\s+const\s+MAX_FILTER_CACHE\s*=\s*\d+/);
  assert.match(liquidGlassSrc, /export\s+function\s+syncLiquidGlassElement\s*\(/);
  assert.match(liquidGlassSrc, /export\s+function\s+collectLiquidGlassMutationTargets\s*\(/);
  assert.ok(liquidGlassSrc.includes("'.tl-diag-quickfix'"), 'LIQUID_LENS_SELECTOR must include .tl-diag-quickfix');
  // Ensure old global attachAll-on-mutation pattern is completely gone
  assert.equal(/new\s+MutationObserver\s*\(\s*\(\)\s*=>/.test(liquidGlassSrc), false, 'MutationObserver must inspect MutationRecords instead of blind full-DOM rescan');
});

async function loadLiquidGlassWithStubs(webkitMode) {
  const stripped = stripTypeScriptTypes(liquidGlassSrc, { mode: 'strip' });
  const patched = stripped.replace(
    /import\s*\{\s*isWebKitEngine\s*\}\s*from\s*['"]\.\.\/bridge\/platform['"];?/,
    `const isWebKitEngine = () => ${webkitMode ? 'true' : 'false'};`,
  );
  const url = `data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`;
  return import(url);
}

function createFakeDom() {
  class FakeClassList {
    constructor(initial = []) { this.set = new Set(initial); }
    add(...cls) { for (const c of cls) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    contains(c) { return this.set.has(c); }
    toArray() { return Array.from(this.set); }
  }

  class FakeElement {
    constructor(tag, classes = [], opts = {}) {
      this.tagName = tag.toUpperCase();
      this.nodeType = 1;
      this.classList = new FakeClassList(classes);
      this.children = [];
      this.parentElement = null;
      this.isConnected = opts.connected ?? true;
      this.offsetWidth = opts.width ?? 220;
      this.offsetHeight = opts.height ?? 44;
      this.attrs = {};
      const props = new Map();
      this.style = {
        cssText: '',
        setProperty: (k, v) => props.set(k, v),
        getPropertyValue: (k) => props.get(k) || '',
        removeProperty: (k) => props.delete(k),
      };
    }
    get childElementCount() { return this.children.length; }
    setAttribute(k, v) { this.attrs[k] = v; }
    setAttributeNS(_ns, k, v) { this.attrs[k] = v; }
    appendChild(child) {
      child.parentElement = this;
      child.isConnected = this.isConnected;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    prepend(child) {
      child.parentElement = this;
      child.isConnected = this.isConnected;
      this.children.unshift(child);
    }
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
      }
      this.parentElement = null;
      this.isConnected = false;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    matches(selector) {
      const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
      for (const part of parts) {
        const classes = part.split('.').filter(Boolean);
        if (classes.length && classes.every((c) => this.classList.contains(c))) return true;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }

  let docQueryCount = 0;
  let rafCalls = 0;
  let cancelRafCalls = 0;
  const rafQueue = [];
  const mutationObservers = [];
  const resizeObservers = [];
  const docListeners = new Map();
  const winListeners = new Map();

  const addListener = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const removeListener = (map, type, fn) => {
    map.get(type)?.delete(fn);
  };

  const documentElement = new FakeElement('html', []);
  const body = new FakeElement('body', []);
  documentElement.appendChild(body);

  const fakeDoc = {
    documentElement,
    body,
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; },
              putImageData() {},
            };
          },
          toDataURL() { return 'data:image/png;base64,AA=='; },
        };
      }
      return new FakeElement(tag);
    },
    createElementNS(_ns, tag) { return new FakeElement(tag); },
    querySelectorAll(sel) {
      docQueryCount++;
      return body.querySelectorAll(sel);
    },
    addEventListener(type, fn) { addListener(docListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(docListeners, type, fn); },
  };

  const fakeWin = {
    __TEXLINE_APPEARANCE__: undefined,
    requestAnimationFrame(cb) {
      rafCalls++;
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() { cancelRafCalls++; },
    addEventListener(type, fn) { addListener(winListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(winListeners, type, fn); },
  };

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.observed = []; this.disconnectCount = 0; mutationObservers.push(this); }
    observe(target, opts) { this.observed.push({ target, opts }); }
    disconnect() { this.disconnectCount++; this.observed.length = 0; }
    trigger(records) { this.cb(records); }
  }

  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = new Set(); this.disconnectCount = 0; resizeObservers.push(this); }
    observe(t) { this.targets.add(t); }
    unobserve(t) { this.targets.delete(t); }
    disconnect() { this.disconnectCount++; this.targets.clear(); }
  }

  globalThis.window = fakeWin;
  globalThis.document = fakeDoc;
  globalThis.MutationObserver = FakeMutationObserver;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.getComputedStyle = () => ({ display: 'flex', visibility: 'visible', borderTopLeftRadius: '16px' });

  return {
    FakeElement,
    documentElement,
    body,
    mutationObservers,
    resizeObservers,
    docListeners,
    winListeners,
    dispatchWinEvent(type) {
      for (const fn of Array.from(winListeners.get(type) || [])) fn({ type });
    },
    getDocQueryCount: () => docQueryCount,
    resetDocQueryCount: () => { docQueryCount = 0; },
    getRafCalls: () => rafCalls,
    resetRafCalls: () => { rafCalls = 0; },
    getCancelRafCalls: () => cancelRafCalls,
    flushRafs() {
      while (rafQueue.length) rafQueue.shift()();
    },
  };
}

// Execute live runtime tests sequentially
const dom = createFakeDom();
const lg = await loadLiquidGlassWithStubs(false);

test('liquidGlass MutationObserver causes ZERO full-DOM scans and ZERO rAF churn during CodeMirror typing', () => {
  const shell = new dom.FakeElement('div', ['shell']);
  const cmEditor = new dom.FakeElement('div', ['cm-editor']);
  const cmScroller = new dom.FakeElement('div', ['cm-scroller']);
  const cmContent = new dom.FakeElement('div', ['cm-content']);
  const cmLine = new dom.FakeElement('div', ['cm-line', 'cm-activeLine']);
  const cmGutters = new dom.FakeElement('div', ['cm-gutters']);
  const pdfTextLayer = new dom.FakeElement('div', ['pdf-text-layer']);
  const popover = new dom.FakeElement('div', ['popover'], { width: 220, height: 140 });

  cmContent.appendChild(cmLine);
  cmScroller.append(cmGutters, cmContent);
  cmEditor.appendChild(cmScroller);
  shell.append(cmEditor, pdfTextLayer, popover);
  dom.body.appendChild(shell);

  lg.initLiquidGlassMotion();
  dom.flushRafs();
  assert.equal(dom.mutationObservers.length, 2, 'Expected body observer + root attribute observer');

  dom.resetDocQueryCount();
  dom.resetRafCalls();

  const bodyObs = dom.mutationObservers[0];
  const cmRecords = [];
  for (let i = 0; i < 200; i++) {
    cmRecords.push({ type: 'attributes', attributeName: 'class', target: cmLine });
    cmRecords.push({ type: 'attributes', attributeName: 'class', target: cmEditor });
    const span = new dom.FakeElement('span', ['tl-tok-macro']);
    cmRecords.push({ type: 'childList', target: cmContent, addedNodes: [span], removedNodes: [] });
    cmRecords.push({ type: 'childList', target: cmGutters, addedNodes: [new dom.FakeElement('div', ['cm-gutterElement'])], removedNodes: [] });
    cmRecords.push({ type: 'childList', target: pdfTextLayer, addedNodes: [new dom.FakeElement('span', [])], removedNodes: [] });
  }
  // Unrelated shell class toggle (e.g., maximized) must also do zero work
  shell.classList.add('maximized');
  cmRecords.push({ type: 'attributes', attributeName: 'class', target: shell });

  bodyObs.trigger(cmRecords);
  assert.equal(dom.getDocQueryCount(), 0, 'CodeMirror/PDF-text mutations must NEVER scan document.querySelectorAll');
  assert.equal(dom.getRafCalls(), 0, 'CodeMirror/PDF-text mutations must NEVER schedule a liquid-glass rAF');

  // Now test real glass mutations: popover class toggle + tooltip insertion + quick-fix card insertion
  const peekCard = new dom.FakeElement('div', ['tl-peek-card'], { width: 280, height: 96 });
  const cmTooltip = new dom.FakeElement('div', ['cm-tooltip']);
  cmTooltip.appendChild(peekCard);
  cmEditor.appendChild(cmTooltip);

  const quickFix = new dom.FakeElement('div', ['tl-diag-quickfix', 'visible'], { width: 340, height: 112 });
  shell.appendChild(quickFix);

  bodyObs.trigger([
    { type: 'attributes', attributeName: 'class', target: popover },
    { type: 'childList', target: cmEditor, addedNodes: [cmTooltip], removedNodes: [] },
    { type: 'childList', target: shell, addedNodes: [quickFix], removedNodes: [] },
  ]);
  assert.equal(dom.getDocQueryCount(), 0, 'Targeted glass mutations must NEVER call document.querySelectorAll');
  assert.equal(dom.getRafCalls(), 1, 'Batch of glass mutations should coalesce into 1 rAF');

  dom.flushRafs();
  assert.match(peekCard.style.getPropertyValue('--lg-lens-url'), /^url\(#tl-lg-lens-\d+\)$/);
  assert.match(quickFix.style.getPropertyValue('--lg-lens-url'), /^url\(#tl-lg-lens-\d+\)$/);

  // Theme dark toggle on <html> resyncs tracked elements without document.querySelectorAll
  dom.resetDocQueryCount();
  dom.resetRafCalls();
  dom.documentElement.classList.add('theme-dark');
  dom.mutationObservers[1].trigger([{ type: 'attributes', attributeName: 'class', target: dom.documentElement }]);
  assert.equal(dom.getDocQueryCount(), 0, 'Root theme toggle must resync tracked set without document.querySelectorAll');
  assert.equal(dom.getRafCalls(), 1, 'Root theme toggle should schedule 1 resync rAF');
  dom.flushRafs();
});

test('syncLiquidGlassElement and bounded MAX_FILTER_CACHE prevent SVG <filter> node leaks and clear evicted --lg-lens-url', () => {
  const total = lg.MAX_FILTER_CACHE + 24;
  for (let i = 0; i < total; i++) {
    const el = new dom.FakeElement('div', ['popover'], { width: 140 + i * 2, height: 60 + (i % 5) });
    dom.body.appendChild(el);
    lg.syncLiquidGlassElement(el);
    assert.match(el.style.getPropertyValue('--lg-lens-url'), /^url\(#tl-lg-lens-\d+\)$/);
    el.remove();
  }
  const svgHost = dom.body.children.find((c) => c.tagName === 'SVG');
  assert.ok(svgHost, 'SVG defs container should be mounted on document.body');
  const defs = svgHost.children.find((c) => c.tagName === 'DEFS');
  assert.ok(defs, 'SVG <defs> should exist');
  assert.ok(
    defs.children.length <= lg.MAX_FILTER_CACHE,
    `SVG <defs> leaked filters: ${defs.children.length} > MAX_FILTER_CACHE (${lg.MAX_FILTER_CACHE})`,
  );

  // Simultaneously connected live elements exceeding MAX_FILTER_CACHE: displaced element must clear --lg-lens-url
  const liveEls = [];
  for (let i = 0; i < lg.MAX_FILTER_CACHE + 3; i++) {
    const el = new dom.FakeElement('div', ['popover'], { width: 300 + i * 3, height: 70 + (i % 7) });
    dom.body.appendChild(el);
    lg.syncLiquidGlassElement(el);
    liveEls.push(el);
  }
  assert.ok(defs.children.length <= lg.MAX_FILTER_CACHE, 'Live eviction must stay <= MAX_FILTER_CACHE');
  const activeFilterIds = new Set(defs.children.map((f) => f.attrs.id));
  for (const el of liveEls) {
    const applied = el.style.getPropertyValue('--lg-lens-url');
    if (applied) {
      const m = applied.match(/^url\(#(.+)\)$/);
      assert.ok(m && activeFilterIds.has(m[1]), `Element references evicted filter ${applied}`);
    }
  }
  assert.equal(liveEls[0].style.getPropertyValue('--lg-lens-url'), '', 'Displaced oldest live element must remove --lg-lens-url for clean CSS blur fallback');
  for (const el of liveEls) el.remove();
});

test('destroyLiquidGlassRuntime disconnects all observers on pagehide and supports safe re-init', () => {
  assert.equal(typeof lg.destroyLiquidGlassRuntime, 'function', 'destroyLiquidGlassRuntime must be exported');
  const ro0 = dom.resizeObservers[0];
  const moBody0 = dom.mutationObservers[0];
  const moRoot0 = dom.mutationObservers[1];
  assert.ok(ro0 && moBody0 && moRoot0, 'Expected initial ResizeObserver + 2 MutationObservers');
  assert.equal(dom.winListeners.get('pagehide')?.size, 1, 'Expected pagehide teardown listener');
  assert.equal(dom.winListeners.get('beforeunload')?.size, 1, 'Expected beforeunload teardown listener');

  // Dispatching pagehide must disconnect all 3 observers and detach all listeners
  dom.dispatchWinEvent('pagehide');
  assert.equal(ro0.disconnectCount, 1, 'ResizeObserver must disconnect on pagehide');
  assert.equal(moBody0.disconnectCount, 1, 'body MutationObserver must disconnect on pagehide');
  assert.equal(moRoot0.disconnectCount, 1, 'root MutationObserver must disconnect on pagehide');
  assert.equal(dom.winListeners.get('pointermove')?.size || 0, 0, 'pointermove listener must be removed on teardown');
  assert.equal(dom.winListeners.get('pagehide')?.size || 0, 0, 'pagehide listener must be removed on teardown');
  assert.equal(dom.docListeners.get('animationend')?.size || 0, 0, 'animationend listener must be removed on teardown');

  // Calling destroyLiquidGlassRuntime a second time must be a safe no-op
  lg.destroyLiquidGlassRuntime();
  assert.equal(ro0.disconnectCount, 1, 'Repeated destroyLiquidGlassRuntime must be idempotent');

  // Re-init after teardown must cleanly mount fresh observers and re-observe connected surfaces
  const pop = new dom.FakeElement('div', ['popover'], { width: 210, height: 88 });
  dom.body.appendChild(pop);
  lg.initLiquidGlassMotion();
  dom.flushRafs();
  assert.equal(dom.resizeObservers.length, 2, 'Re-init must mount a fresh ResizeObserver');
  assert.equal(dom.mutationObservers.length, 4, 'Re-init must mount fresh body + root MutationObservers');
  assert.equal(dom.resizeObservers[1].targets.has(pop), true, 'Fresh ResizeObserver must re-observe connected floating surface');
  assert.match(pop.style.getPropertyValue('--lg-lens-url'), /^url\(#tl-lg-lens-\d+\)$/);
  pop.remove();
  lg.destroyLiquidGlassRuntime();
});

const webkitDom = createFakeDom();
const lgWebkit = await loadLiquidGlassWithStubs(true);
test('WebKit (macOS/iPadOS) sets html.apple-webkit and skips SVG filter / MutationObserver setup', () => {
  lgWebkit.initLiquidGlassMotion();
  assert.equal(webkitDom.documentElement.classList.contains('apple-webkit'), true);
  assert.equal(webkitDom.mutationObservers.length, 0, 'WebKit must not mount Chromium liquidGlass MutationObserver');
  const pop = new webkitDom.FakeElement('div', ['popover']);
  webkitDom.body.appendChild(pop);
  lgWebkit.syncLiquidGlassElement(pop);
  assert.equal(pop.style.getPropertyValue('--lg-lens-url'), '', 'WebKit must not attach SVG filter URLs');
});

console.log(`\nAll ${passed} aesthetics & liquid-glass checks passed.`);
