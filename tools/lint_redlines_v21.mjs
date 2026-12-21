#!/usr/bin/env node
/**
 * TeXline v2.1 Static Redline & Runtime Hazard Gate
 *
 * Enforces non-negotiable product, aesthetic, fidelity, and runtime safety invariants:
 *   1. Zero Chinese periods (。) in src/ui/i18n.ts, CSS, and UI/feature modules
 *   2. Zero forbidden `.kbd-cap` plastic keycap classes in CSS/UI
 *   3. Pruned `backdrop-filter` count in src/styles/theme.css (<= 20) & zero blur on static chrome
 *   4. `prefers-reduced-motion` + `.reduce-motion` parity for v2.1 animations
 *   5. 100% authentic TeX PDF font fidelity (`useSystemFonts: false`) in src/pdf/pdfViewer.ts
 *   6. Runtime hazard scan across src/:
 *      - Unbounded caches (Map/Set caches missing eviction/clear/cap)
 *      - Leaked `setInterval` (missing clearInterval) or `MutationObserver`/`ResizeObserver` (missing disconnect)
 *      - Raw unescaped `innerHTML` interpolations (FAIL in v2.1 modules, WARN in legacy modules)
 *
 * Exits non-zero on any hard FAIL; prints exact file:line citations for every WARN and FAIL.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Reporting helpers
// ---------------------------------------------------------------------------

const findings = [];
let passCount = 0;
let warnCount = 0;
let failCount = 0;

function record(level, check, location, detail) {
  findings.push({ level, check, location, detail });
  if (level === 'PASS') passCount++;
  else if (level === 'WARN') warnCount++;
  else if (level === 'FAIL') failCount++;
}

function relPath(absPath) {
  return path.relative(ROOT, absPath).replace(/\\/g, '/');
}

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out.sort();
}

function offsetToLine(src, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Strips JS/TS comments while preserving exact line count so line numbers match source files.
 */
function stripJsCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let mode = 'code'; // code | single | double | template | lineComment | blockComment
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (mode === 'lineComment') {
      if (ch === '\n') {
        out += '\n';
        mode = 'code';
      } else {
        out += ' ';
      }
      i++;
      continue;
    }
    if (mode === 'blockComment') {
      if (ch === '*' && next === '/') {
        out += '  ';
        i += 2;
        mode = 'code';
      } else {
        out += ch === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    if (mode === 'single' || mode === 'double' || mode === 'template') {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if ((mode === 'single' && ch === "'") || (mode === 'double' && ch === '"') || (mode === 'template' && ch === '`')) {
        mode = 'code';
      }
      i++;
      continue;
    }
    // code mode
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      mode = 'lineComment';
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      mode = 'blockComment';
      continue;
    }
    if (ch === "'") { mode = 'single'; out += ch; i++; continue; }
    if (ch === '"') { mode = 'double'; out += ch; i++; continue; }
    if (ch === '`') { mode = 'template'; out += ch; i++; continue; }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Strips CSS block comments while preserving exact line count.
 */
function stripCssCommentsPreserveLines(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

// ---------------------------------------------------------------------------
// 1. Forbidden Chinese period (。) gate
// ---------------------------------------------------------------------------

function checkChinesePeriods() {
  // 1a. Hard gate on src/ui/i18n.ts
  const i18nPath = path.join(ROOT, 'src/ui/i18n.ts');
  const i18nRaw = fs.readFileSync(i18nPath, 'utf8');
  const i18nNoComments = stripJsCommentsPreserveLines(i18nRaw);
  const i18nLines = i18nNoComments.split('\n');
  let i18nViolations = 0;
  for (let i = 0; i < i18nLines.length; i++) {
    if (i18nLines[i].includes('。')) {
      i18nViolations++;
      record('FAIL', 'i18n-no-zh-period', `src/ui/i18n.ts:${i + 1}`, `Forbidden Chinese period "。" in UI string: ${i18nLines[i].trim().slice(0, 90)}`);
    }
  }
  if (i18nViolations === 0) {
    record('PASS', 'i18n-no-zh-period', 'src/ui/i18n.ts', 'Zero forbidden Chinese periods (。) in i18n dictionary and hints');
  }

  // 1b. Scan all src/**/*.ts and src/styles/*.css (excluding known .tex prose templates & verifySuite fixtures)
  const TEX_PROSE_EXEMPT = new Set([
    'src/features/collaboration/templatesModal.ts',
    'src/features/beamer/beamerParser.ts',
    'src/verifySuite.ts',
  ]);
  const allSrcFiles = walkFiles(path.join(ROOT, 'src'), ['.ts', '.css']);
  let otherViolations = 0;

  for (const abs of allSrcFiles) {
    const rel = relPath(abs);
    if (rel === 'src/ui/i18n.ts' || TEX_PROSE_EXEMPT.has(rel)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = rel.endsWith('.css') ? stripCssCommentsPreserveLines(raw) : stripJsCommentsPreserveLines(raw);
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      // Allow explicit regex sanitizer literals matching '。' (e.g. /。+/g or /[.…。\s]+$/u)
      const sanitizedLine = lines[i].replace(/\/(?:\\.|[^/\n\\])*。+(?:\\.|[^/\n\\])*\/[gimsuyd]*/g, '');
      if (sanitizedLine.includes('。')) {
        otherViolations++;
        record('FAIL', 'ui-no-zh-period', `${rel}:${i + 1}`, `Forbidden Chinese period "。" in UI/source code: ${lines[i].trim().slice(0, 90)}`);
      }
    }
  }
  if (otherViolations === 0) {
    record('PASS', 'ui-no-zh-period', 'src/**/*.{ts,css}', `Zero forbidden Chinese periods (。) across ${allSrcFiles.length - TEX_PROSE_EXEMPT.size - 1} checked files`);
  }
}

// ---------------------------------------------------------------------------
// 2. Forbidden .kbd-cap plastic keycap gate
// ---------------------------------------------------------------------------

function checkForbiddenKbdCap() {
  const files = walkFiles(path.join(ROOT, 'src'), ['.css', '.ts']);
  let hits = 0;
  for (const abs of files) {
    const rel = relPath(abs);
    if (rel === 'src/verifySuite.ts') continue; // verifySuite asserts kbdCapCount === 0
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = rel.endsWith('.css') ? stripCssCommentsPreserveLines(raw) : stripJsCommentsPreserveLines(raw);
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (/\bkbd-cap\b/.test(lines[i])) {
        hits++;
        record('FAIL', 'no-kbd-cap', `${rel}:${i + 1}`, `Forbidden ".kbd-cap" usage: ${lines[i].trim().slice(0, 90)}`);
      }
    }
  }
  if (hits === 0) {
    record('PASS', 'no-kbd-cap', 'src/**/*.{css,ts}', 'Zero forbidden .kbd-cap plastic keycap usages found');
  }
}

// ---------------------------------------------------------------------------
// 3. theme.css backdrop-filter budget (<= 20) & static chrome purity
// ---------------------------------------------------------------------------

function checkBackdropFilterBudget() {
  const themePath = path.join(ROOT, 'src/styles/theme.css');
  const raw = fs.readFileSync(themePath, 'utf8');
  const clean = stripCssCommentsPreserveLines(raw);

  // Verify balanced braces in theme.css
  let braceDepth = 0;
  let quote = null;
  let syntaxErr = null;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') braceDepth++;
    else if (c === '}') {
      braceDepth--;
      if (braceDepth < 0) { syntaxErr = `Unexpected '}' at src/styles/theme.css:${offsetToLine(clean, i)}`; break; }
    }
  }
  if (syntaxErr || braceDepth !== 0) {
    record('FAIL', 'css-syntax', 'src/styles/theme.css', syntaxErr || `Unbalanced braces (depth=${braceDepth})`);
  } else {
    record('PASS', 'css-syntax', 'src/styles/theme.css', 'Balanced CSS braces and strings verified');
  }

  const re = /(?:-webkit-)?backdrop-filter\s*:[^;{}]+/gi;
  const matches = [];
  let m;
  while ((m = re.exec(clean)) !== null) {
    matches.push({ text: m[0].trim(), line: offsetToLine(clean, m.index) });
  }

  const MAX_BACKDROP = 20;
  if (matches.length > MAX_BACKDROP) {
    const last = matches[matches.length - 1];
    record('FAIL', 'backdrop-filter-budget', `src/styles/theme.css:${last.line}`, `Found ${matches.length} backdrop-filter declarations (hard limit <= ${MAX_BACKDROP})`);
  } else {
    record('PASS', 'backdrop-filter-budget', 'src/styles/theme.css', `${matches.length} backdrop-filter declarations (budget <= ${MAX_BACKDROP})`);
  }

  // Ensure static chrome surfaces never carry backdrop-filter
  const bannedStaticSelectors = ['.chrome-top', '.sidebar:not(.hidden)', '.pdf-split-handle'];
  let staticViolations = 0;
  for (const selToken of bannedStaticSelectors) {
    let idx = 0;
    while ((idx = clean.indexOf(selToken, idx)) !== -1) {
      const open = clean.indexOf('{', idx);
      if (open === -1) break;
      const selStart = Math.max(clean.lastIndexOf('}', idx), clean.lastIndexOf('{', idx)) + 1;
      const fullSel = clean.slice(selStart, open).trim();
      let depth = 1;
      let p = open + 1;
      while (p < clean.length && depth > 0) {
        if (clean[p] === '{') depth++;
        else if (clean[p] === '}') depth--;
        p++;
      }
      const body = clean.slice(open + 1, p - 1);
      if (/backdrop-filter\s*:(?!\s*none)/i.test(body)) {
        staticViolations++;
        record('FAIL', 'static-chrome-no-blur', `src/styles/theme.css:${offsetToLine(clean, open)}`, `Static selector "${fullSel}" must not use backdrop-filter`);
      }
      idx = p;
    }
  }
  if (staticViolations === 0) {
    record('PASS', 'static-chrome-no-blur', 'src/styles/theme.css', 'Zero backdrop-filter rules on static chrome (.chrome-top, .sidebar, .pdf-split-handle)');
  }
}

// ---------------------------------------------------------------------------
// 4. prefers-reduced-motion & .reduce-motion coverage
// ---------------------------------------------------------------------------

function checkReducedMotionCoverage() {
  const themePath = path.join(ROOT, 'src/styles/theme.css');
  const raw = fs.readFileSync(themePath, 'utf8');
  const clean = stripCssCommentsPreserveLines(raw);

  const mediaRe = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g;
  const mediaBlocks = [];
  let m;
  while ((m = mediaRe.exec(clean)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 1;
    let p = open + 1;
    while (p < clean.length && depth > 0) {
      if (clean[p] === '{') depth++;
      else if (clean[p] === '}') depth--;
      p++;
    }
    mediaBlocks.push(clean.slice(open + 1, p - 1));
  }

  if (mediaBlocks.length === 0) {
    record('FAIL', 'reduced-motion-media', 'src/styles/theme.css:1', 'Missing @media (prefers-reduced-motion: reduce) block');
    return;
  }

  const allMediaText = mediaBlocks.join('\n');
  const requiredMediaTokens = [
    'data-compile-phase="pass1"',
    'data-compile-phase="bib"',
    'data-compile-phase="pass2"',
    'data-compile-phase="success"',
    'data-compile-phase="error"',
    '.tl-ghost-label',
    '.cm-focus-para-active',
    '.cm-focus-para-dim',
    '.tl-diag-quickfix',
    '.pdf-zoom-stage',
  ];

  let missingMedia = 0;
  for (const tok of requiredMediaTokens) {
    if (!allMediaText.includes(tok)) {
      missingMedia++;
      record('FAIL', 'reduced-motion-media', 'src/styles/theme.css', `@media (prefers-reduced-motion: reduce) missing guard for "${tok}"`);
    }
  }
  if (missingMedia === 0) {
    record('PASS', 'reduced-motion-media', 'src/styles/theme.css', `@media (prefers-reduced-motion: reduce) covers all ${requiredMediaTokens.length} required v2.1 motion surfaces (${mediaBlocks.length} blocks)`);
  }

  const requiredClassTokens = [
    ':root.reduce-motion[data-compile-phase="pass1"]',
    ':root.reduce-motion .tl-diag-quickfix',
    ':root.reduce-motion .pdf-zoom-stage',
    '.reduce-motion',
  ];
  let missingClass = 0;
  for (const tok of requiredClassTokens) {
    if (!clean.includes(tok)) {
      missingClass++;
      record('FAIL', 'reduced-motion-class', 'src/styles/theme.css', `Missing .reduce-motion class guard for "${tok}"`);
    }
  }
  if (missingClass === 0) {
    record('PASS', 'reduced-motion-class', 'src/styles/theme.css', 'Full .reduce-motion class parity verified for v2.1 animations');
  }

  // Optional check on ipad.css (balanced braces + reduced-motion parity)
  const ipadPath = path.join(ROOT, 'src/styles/ipad.css');
  if (fs.existsSync(ipadPath)) {
    const ipadCss = stripCssCommentsPreserveLines(fs.readFileSync(ipadPath, 'utf8'));
    let ipadDepth = 0;
    let ipadQuote = null;
    let ipadErr = null;
    for (let i = 0; i < ipadCss.length; i++) {
      const c = ipadCss[i];
      if (ipadQuote) {
        if (c === '\\') { i++; continue; }
        if (c === ipadQuote) ipadQuote = null;
        continue;
      }
      if (c === '"' || c === "'") { ipadQuote = c; continue; }
      if (c === '{') ipadDepth++;
      else if (c === '}') {
        ipadDepth--;
        if (ipadDepth < 0) { ipadErr = `Unexpected '}' at src/styles/ipad.css:${offsetToLine(ipadCss, i)}`; break; }
      }
    }
    if (ipadErr || ipadDepth !== 0) {
      record('FAIL', 'css-syntax-ipad', 'src/styles/ipad.css', ipadErr || `Unbalanced braces (depth=${ipadDepth})`);
    } else {
      record('PASS', 'css-syntax-ipad', 'src/styles/ipad.css', 'Balanced CSS braces and strings verified');
    }

    if (ipadCss.includes('prefers-reduced-motion') || ipadCss.includes('reduce-motion')) {
      record('PASS', 'reduced-motion-ipad', 'src/styles/ipad.css', 'ipad.css includes reduced-motion rules');
    } else {
      record('WARN', 'reduced-motion-ipad', 'src/styles/ipad.css:1', 'ipad.css has no dedicated reduced-motion rules (relies on theme.css)');
    }
  }
}

// ---------------------------------------------------------------------------
// 5. PDF Authentic TeX Font Fidelity (useSystemFonts: false)
// ---------------------------------------------------------------------------

function checkPdfFidelityInvariant() {
  const viewerPath = path.join(ROOT, 'src/pdf/pdfViewer.ts');
  const raw = fs.readFileSync(viewerPath, 'utf8');
  const clean = stripJsCommentsPreserveLines(raw);

  // Ban useSystemFonts: true anywhere in src/
  let badSysFont = 0;
  for (const abs of walkFiles(path.join(ROOT, 'src'), ['.ts'])) {
    const txt = stripJsCommentsPreserveLines(fs.readFileSync(abs, 'utf8'));
    const reTrue = /useSystemFonts\s*:\s*true\b/g;
    let tm;
    while ((tm = reTrue.exec(txt)) !== null) {
      badSysFont++;
      record('FAIL', 'pdf-font-fidelity', `${relPath(abs)}:${offsetToLine(txt, tm.index)}`, 'Forbidden `useSystemFonts: true` breaks authentic TeX PDF font fidelity');
    }
  }

  // Every pdfjsLib.getDocument(...) call in src/pdf/pdfViewer.ts MUST specify useSystemFonts: false
  const getDocRe = /pdfjsLib\.getDocument\s*\(\s*\{/g;
  let dm;
  let checkedCalls = 0;
  let missingInCalls = 0;
  while ((dm = getDocRe.exec(clean)) !== null) {
    checkedCalls++;
    const open = dm.index + dm[0].length - 1;
    let depth = 1;
    let p = open + 1;
    while (p < clean.length && depth > 0) {
      if (clean[p] === '{') depth++;
      else if (clean[p] === '}') depth--;
      p++;
    }
    const body = clean.slice(open, p);
    const lineNo = offsetToLine(clean, dm.index);
    if (!/\buseSystemFonts\s*:\s*false\b/.test(body)) {
      missingInCalls++;
      record('FAIL', 'pdf-font-fidelity', `src/pdf/pdfViewer.ts:${lineNo}`, 'pdfjsLib.getDocument() call is missing `useSystemFonts: false`');
    }
    if (!/\bdisableFontFace\s*:\s*false\b/.test(body)) {
      missingInCalls++;
      record('FAIL', 'pdf-font-fidelity', `src/pdf/pdfViewer.ts:${lineNo}`, 'pdfjsLib.getDocument() call is missing `disableFontFace: false`');
    }
    if (!/\bcMapPacked\s*:\s*true\b/.test(body)) {
      missingInCalls++;
      record('FAIL', 'pdf-font-fidelity', `src/pdf/pdfViewer.ts:${lineNo}`, 'pdfjsLib.getDocument() call is missing `cMapPacked: true`');
    }
  }

  if (checkedCalls === 0) {
    record('FAIL', 'pdf-font-fidelity', 'src/pdf/pdfViewer.ts:1', 'No pdfjsLib.getDocument() calls found in pdfViewer.ts');
  } else if (badSysFont === 0 && missingInCalls === 0) {
    record('PASS', 'pdf-font-fidelity', 'src/pdf/pdfViewer.ts', `All ${checkedCalls} pdfjsLib.getDocument() calls enforce useSystemFonts: false, disableFontFace: false, cMapPacked: true`);
  }
}

// ---------------------------------------------------------------------------
// 6. Runtime Hazards: Unbounded Caches
// ---------------------------------------------------------------------------

function checkUnboundedCaches() {
  const files = walkFiles(path.join(ROOT, 'src'), ['.ts']);
  let unboundedFails = 0;
  let checkedCaches = 0;

  for (const abs of files) {
    const rel = relPath(abs);
    if (rel === 'src/verifySuite.ts') continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = stripJsCommentsPreserveLines(raw);

    // Match module-level or class-field cache Map/Set declarations
    const cacheRe = /\b(?:const|let|private|public|protected|readonly)\s+([A-Za-z0-9_]*[Cc]ache[A-Za-z0-9_]*)\s*(?::[^=]+)?=\s*new\s+(Map|Set)\b/g;
    let m;
    while ((m = cacheRe.exec(clean)) !== null) {
      checkedCaches++;
      const name = m[1];
      const kind = m[2];
      const lineNo = offsetToLine(clean, m.index);
      const writes = new RegExp(`\\b${name}\\.(?:set|add)\\s*\\(`).test(clean);
      if (!writes) continue;

      const hasDelete = new RegExp(`\\b${name}\\.delete\\s*\\(`).test(clean);
      const hasClear = new RegExp(`\\b${name}\\.clear\\s*\\(`).test(clean);
      const hasCap =
        new RegExp(`\\b${name}\\.size\\s*(?:>=|>|<|<=)`).test(clean) ||
        /\bMAX_[A-Z0-9_]*(?:CACHE|FILTER|ENTRIES|ITEMS|SIZE)\b/.test(clean) ||
        /\b(?:maxCache|cacheLimit|maxEntries)\b/i.test(clean);

      if (!hasDelete && !hasClear && !hasCap) {
        unboundedFails++;
        record('FAIL', 'unbounded-cache', `${rel}:${lineNo}`, `${kind} cache "${name}" is written to but has no eviction (.delete/.clear) or size cap`);
      } else if (!hasCap && !hasDelete) {
        record('WARN', 'unbounded-cache', `${rel}:${lineNo}`, `${kind} cache "${name}" has .clear() but no explicit upper size bound`);
      }
    }
  }

  if (unboundedFails === 0) {
    record('PASS', 'unbounded-cache', 'src/**/*.ts', `All ${checkedCaches} detected Map/Set caches implement eviction/clear bounds`);
  }
}

// ---------------------------------------------------------------------------
// 7. Runtime Hazards: Leaked setInterval / MutationObserver / ResizeObserver
// ---------------------------------------------------------------------------

function checkObserverAndIntervalLeaks() {
  const files = walkFiles(path.join(ROOT, 'src'), ['.ts']);
  let leakFails = 0;

  // Audited app-lifetime singletons that intentionally persist until window teardown.
  const AUDITED_APP_SINGLETON_OBSERVERS = new Set([
    'src/ui/liquidGlass.ts', // guarded by module singleton `initialized`
    'src/main.ts',           // single root app shell lifecycle
  ]);

  for (const abs of files) {
    const rel = relPath(abs);
    if (rel === 'src/verifySuite.ts') continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = stripJsCommentsPreserveLines(raw);

    // setInterval without clearInterval
    const intervalRe = /\bsetInterval\s*\(/g;
    let im;
    while ((im = intervalRe.exec(clean)) !== null) {
      if (!/\bclearInterval\s*\(/.test(clean)) {
        leakFails++;
        record('FAIL', 'leaked-interval', `${rel}:${offsetToLine(clean, im.index)}`, 'setInterval() called without a matching clearInterval() in this module');
      }
    }

    // MutationObserver without disconnect()
    const mutRe = /\bnew\s+MutationObserver\s*\(/g;
    let mm;
    while ((mm = mutRe.exec(clean)) !== null) {
      if (!/\.disconnect\s*\(/.test(clean)) {
        const lineNo = offsetToLine(clean, mm.index);
        if (AUDITED_APP_SINGLETON_OBSERVERS.has(rel)) {
          record('WARN', 'singleton-observer', `${rel}:${lineNo}`, 'App-lifetime singleton MutationObserver without explicit disconnect() (audited singleton)');
        } else {
          leakFails++;
          record('FAIL', 'leaked-observer', `${rel}:${lineNo}`, 'MutationObserver created without disconnect()');
        }
      }
    }

    // ResizeObserver without disconnect()
    const roRe = /\bnew\s+ResizeObserver\s*\(/g;
    let rm;
    while ((rm = roRe.exec(clean)) !== null) {
      if (!/\.disconnect\s*\(/.test(clean)) {
        const lineNo = offsetToLine(clean, rm.index);
        if (AUDITED_APP_SINGLETON_OBSERVERS.has(rel)) {
          record('WARN', 'singleton-observer', `${rel}:${lineNo}`, 'App-lifetime singleton ResizeObserver without explicit disconnect() (audited singleton)');
        } else {
          leakFails++;
          record('FAIL', 'leaked-observer', `${rel}:${lineNo}`, 'ResizeObserver created without disconnect()');
        }
      }
    }
  }

  if (leakFails === 0) {
    record('PASS', 'observer-interval-hygiene', 'src/**/*.ts', 'Zero leaked setInterval / non-singleton MutationObserver / ResizeObserver instances');
  }
}

// ---------------------------------------------------------------------------
// 8. Runtime Hazards: Unescaped innerHTML interpolations
// ---------------------------------------------------------------------------

/**
 * Extracts balanced `${...}` expressions from a template literal body, handling
 * nested objects, nested template literals, and strings cleanly.
 */
function extractTemplateInterpolations(tpl) {
  const exprs = [];
  let i = 0;
  while (i < tpl.length) {
    if (tpl[i] === '\\') { i += 2; continue; }
    if (tpl[i] === '$' && tpl[i + 1] === '{') {
      const start = i + 2;
      let p = start;
      let depth = 1;
      let str = null;
      while (p < tpl.length && depth > 0) {
        const c = tpl[p];
        if (str) {
          if (c === '\\') { p += 2; continue; }
          if (c === str) str = null;
          p++;
          continue;
        }
        if (c === "'" || c === '"' || c === '`') { str = c; p++; continue; }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        p++;
      }
      exprs.push(tpl.slice(start, p - 1).trim());
      i = p;
      continue;
    }
    i++;
  }
  return exprs;
}

/**
 * Splits a top-level ternary expression `cond ? thenBranch : elseBranch` so we inspect
 * only output branches rather than boolean guards like `res.title ? \`${escHtml(res.title)}\` : ''`.
 */
function extractOutputExpressions(expr) {
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let quote = null;
  let qPos = -1;
  let colonPos = -1;
  let nestedTernary = 0;

  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(') depthParen++;
    else if (c === ')') depthParen--;
    else if (c === '{') depthBrace++;
    else if (c === '}') depthBrace--;
    else if (c === '[') depthBracket++;
    else if (c === ']') depthBracket--;
    else if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      if (c === '?' && expr[i + 1] !== '.' && expr[i + 1] !== '?') {
        if (qPos < 0) qPos = i;
        else nestedTernary++;
      } else if (c === ':' && qPos >= 0) {
        if (nestedTernary === 0) { colonPos = i; break; }
        nestedTernary--;
      }
    }
  }

  if (qPos >= 0 && colonPos > qPos) {
    const thenBranch = expr.slice(qPos + 1, colonPos).trim();
    const elseBranch = expr.slice(colonPos + 1).trim();
    return [...extractOutputExpressions(thenBranch), ...extractOutputExpressions(elseBranch)];
  }
  return [expr];
}

/**
 * Heuristic check for whether a template interpolation expression inside `.innerHTML = \`...\``
 * directly interpolates raw unescaped user/external data.
 */
function findUnsafeInnerHtmlVars(expr) {
  const hits = new Set();
  const SUSPECT_DATA_RE = /\b(?:this\.info\.docClass|existing\.key|pa\.customDash|pa\.expr|diag\.message|diag\.file|info\.title|info\.hint|info\.rawMessage|res\.title|res\.bibtex|res\.authors|res\.error|cand\.key|cand\.displayLabel|entry\.key|entry\.title|e\.key|e\.fields\.[a-zA-Z]+|it\.title|it\.detail|it\.rawBib|opts\.fileName|rawMessage|userText|userInput|docClass|emptyMessage)\b/g;

  for (const branch of extractOutputExpressions(expr)) {
    // If branch is a nested template literal, recurse into its own `${...}` interpolations
    if (branch.startsWith('`') && branch.endsWith('`')) {
      for (const inner of extractTemplateInterpolations(branch.slice(1, -1))) {
        for (const v of findUnsafeInnerHtmlVars(inner)) hits.add(v);
      }
      continue;
    }

    // Strip safe escaping calls (escHtml, encodeURIComponent, explicit .replace(/</g, ...))
    const withoutEscaped = branch
      .replace(/\bescHtml\s*\((?:[^()]|\([^()]*\))*\)/g, '""')
      .replace(/\bencodeURIComponent\s*\((?:[^()]|\([^()]*\))*\)/g, '""')
      .replace(/[A-Za-z0-9_$.]+\.replace\s*\(\s*\/<[^/]*\/[a-z]*[^)]*\)/g, '""');

    let m;
    SUSPECT_DATA_RE.lastIndex = 0;
    while ((m = SUSPECT_DATA_RE.exec(withoutEscaped)) !== null) {
      hits.add(m[0]);
    }
  }
  return [...hits];
}

function checkInnerHtmlSafety() {
  // Brand-new / hardened v2.1 Wave 1–3 modules where any unescaped user text in innerHTML is a hard FAIL.
  const V21_STRICT_MODULES = new Set([
    'src/ui/diagQuickFix.ts',
    'src/ui/liquidGlass.ts',
    'src/ui/findBar.ts',
    'src/ui/welcomeView.ts',
    'src/editor/ghostLabels.ts',
    'src/editor/envRenameSync.ts',
    'src/editor/manuscriptDecorations.ts',
    'src/editor/mathCraft.ts',
    'src/editor/hoverPeek.ts',
    'src/editor/delimiterCycle.ts',
    'src/editor/macroExtractor.ts',
    'src/features/completion/completionEngine.ts',
    'src/features/collaboration/bibLookup.ts',
    'src/features/collaboration/bibModal.ts',
    'src/features/collaboration/workspaceMemory.ts',
    'src/features/collaboration/draftRecovery.ts',
    'src/features/collaboration/templatesModal.ts',
    'src/features/collaboration/latexdiffModal.ts',
    'src/features/collaboration/collabDrawer.ts',
    'src/features/annotations/annotationManager.ts',
    'src/features/extensions/labelRefactor.ts',
    'src/features/extensions/wordCount.ts',
    'src/features/extensions/submissionBundle.ts',
    'src/features/lsp/latexFormatter.ts',
    'src/features/beamer/beamerParser.ts',
    'src/features/beamer/beamerMode.ts',
    'src/features/article/preflightAnalyzer.ts',
    'src/features/article/preflightModal.ts',
    'src/features/article/pinnedRefPanel.ts',
    'src/features/visual/tableEditor.ts',
    'src/features/visual/tikzWorkbench.ts',
    'src/pdf/opticalDiffWorker.ts',
    'src/pdf/pdfOpticalStage.ts',
    'src/pdf/pointToCite.ts',
    'src/pdf/pointToCiteUi.ts',
    'src/pdf/pdfLinkPreview.ts',
    'src/pdf/pdfViewer.ts',
  ]);

  const files = walkFiles(path.join(ROOT, 'src'), ['.ts']);
  let v21Fails = 0;
  let legacyWarns = 0;

  for (const abs of files) {
    const rel = relPath(abs);
    if (rel === 'src/verifySuite.ts') continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = stripJsCommentsPreserveLines(raw);

    // Locate `.innerHTML = ` assignments using template literals (supports nested backticks via scanner)
    const assignRe = /\.innerHTML\s*=\s*`/g;
    let m;
    while ((m = assignRe.exec(clean)) !== null) {
      const start = m.index + m[0].length;
      let p = start;
      let exprDepth = 0;
      let inSubQuote = null;
      while (p < clean.length) {
        const c = clean[p];
        if (c === '\\') { p += 2; continue; }
        if (exprDepth > 0) {
          if (inSubQuote) {
            if (c === inSubQuote) inSubQuote = null;
            p++;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') { inSubQuote = c; p++; continue; }
          if (c === '{') exprDepth++;
          else if (c === '}') exprDepth--;
          p++;
          continue;
        }
        if (c === '$' && clean[p + 1] === '{') {
          exprDepth = 1;
          p += 2;
          continue;
        }
        if (c === '`') break;
        p++;
      }

      const tplBody = clean.slice(start, p);
      const lineNo = offsetToLine(clean, m.index);
      const exprs = extractTemplateInterpolations(tplBody);
      const unsafeVars = new Set();
      for (const expr of exprs) {
        for (const v of findUnsafeInnerHtmlVars(expr)) unsafeVars.add(v);
      }

      if (unsafeVars.size > 0) {
        const varList = [...unsafeVars].join(', ');
        if (V21_STRICT_MODULES.has(rel)) {
          v21Fails++;
          record('FAIL', 'innerhtml-xss-v21', `${rel}:${lineNo}`, `Unescaped dynamic text in v2.1 innerHTML: ${varList} (wrap with escHtml() or use textContent)`);
        } else {
          legacyWarns++;
          record('WARN', 'innerhtml-xss-legacy', `${rel}:${lineNo}`, `Unescaped dynamic text in legacy innerHTML: ${varList} (recommend escHtml() or textContent)`);
        }
      }
    }
  }

  if (v21Fails === 0) {
    record('PASS', 'innerhtml-xss-v21', 'v2.1 modules', `Zero raw unescaped user text in innerHTML across all checked v2.1 modules (${legacyWarns} legacy WARN findings)`);
  }
}

// ---------------------------------------------------------------------------
// 9. Strict 1:1 i18n Catalog Parity, Placeholder Integrity & Zero Bare Bilingual Ternaries
// ---------------------------------------------------------------------------

function parseLocaleObject(absPath) {
  const raw = fs.readFileSync(absPath, 'utf8');
  const clean = stripJsCommentsPreserveLines(raw);
  const startMatch = /export\s+const\s+\w+(?:\s*:\s*[^=]+)?\s*=\s*\{/.exec(clean);
  if (!startMatch) return null;
  const openIdx = startMatch.index + startMatch[0].length - 1;
  let depth = 1;
  let p = openIdx + 1;
  let quote = null;
  while (p < clean.length && depth > 0) {
    const c = clean[p];
    if (quote) {
      if (c === '\\') { p += 2; continue; }
      if (c === quote) quote = null;
      p++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; p++; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    p++;
  }
  const body = clean.slice(openIdx + 1, p - 1);
  const entries = new Map();
  const entryRe = /(?:^|,|\n)\s*(?:"([^"\\]+)"|'([^'\\]+)'|([A-Za-z_$][A-Za-z0-9_$]*))\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
  let m;
  while ((m = entryRe.exec(body)) !== null) {
    const key = m[1] || m[2] || m[3];
    const lit = m[4];
    let val = '';
    if (lit.startsWith('"')) {
      val = JSON.parse(lit);
    } else {
      val = lit.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\').replace(/\\n/g, '\n');
    }
    entries.set(key, { val, line: offsetToLine(clean, openIdx + 1 + m.index) });
  }
  return entries;
}

function extractPlaceholders(str) {
  const set = new Set();
  // First capture double-braced LaTeX-wrapped placeholders like `\begin{{name}}` -> `name`
  for (const m of str.matchAll(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g)) set.add(m[1]);
  // Strip LaTeX commands `\cmd{...}` and scripts `^{...}`/`_{...}` before scanning single `{var}` slots
  const stripped = str
    .replace(/\\[a-zA-Z@]+\*?\{[^{}]*\}/g, '')
    .replace(/[\^_]\{[^{}]*\}/g, '');
  for (const m of stripped.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)) set.add(m[1]);
  return [...set].sort();
}

function checkI18nCatalogParityAndPurity() {
  const localesDir = path.join(ROOT, 'src/ui/locales');
  const zhPath = path.join(localesDir, 'zh-CN.ts');
  if (!fs.existsSync(zhPath)) {
    record('FAIL', 'i18n-catalog', 'src/ui/locales/zh-CN.ts', 'Missing master zh-CN locale catalog');
    return;
  }
  const zhMap = parseLocaleObject(zhPath);
  if (!zhMap || zhMap.size === 0) {
    record('FAIL', 'i18n-catalog', 'src/ui/locales/zh-CN.ts', 'Failed to parse zh-CN locale catalog');
    return;
  }

  // Check zero Chinese periods in zh-CN.ts
  let zhPeriods = 0;
  for (const [k, { val, line }] of zhMap.entries()) {
    if (val.includes('。')) {
      zhPeriods++;
      record('FAIL', 'i18n-zh-no-period', `src/ui/locales/zh-CN.ts:${line}`, `Forbidden Chinese period "。" in key "${k}"`);
    }
  }

  const localeFiles = walkFiles(localesDir, ['.ts']).filter((f) => path.basename(f) !== 'zh-CN.ts');
  if (localeFiles.length === 0) {
    record('FAIL', 'i18n-catalog', 'src/ui/locales/', 'No secondary locale files found (expected at least en.ts)');
    return;
  }

  let parityErrors = 0;
  let placeholderErrors = 0;
  for (const locPath of localeFiles) {
    const rel = relPath(locPath);
    const locMap = parseLocaleObject(locPath);
    if (!locMap) {
      parityErrors++;
      record('FAIL', 'i18n-key-parity', rel, 'Failed to parse locale catalog');
      continue;
    }
    for (const key of zhMap.keys()) {
      if (!locMap.has(key)) {
        parityErrors++;
        record('FAIL', 'i18n-key-parity', rel, `Missing locale key "${key}" present in zh-CN.ts`);
      }
    }
    for (const [key, { line }] of locMap.entries()) {
      if (!zhMap.has(key)) {
        parityErrors++;
        record('FAIL', 'i18n-key-parity', `${rel}:${line}`, `Extra locale key "${key}" not present in zh-CN.ts`);
        continue;
      }
      const zhPh = extractPlaceholders(zhMap.get(key).val);
      const locPh = extractPlaceholders(locMap.get(key).val);
      if (zhPh.join(',') !== locPh.join(',')) {
        placeholderErrors++;
        record('FAIL', 'i18n-placeholder-parity', `${rel}:${line}`, `Placeholder mismatch for "${key}": zh-CN={${zhPh.join(',')}} vs ${path.basename(rel)}={${locPh.join(',')}}`);
      }
    }
  }
  if (parityErrors === 0 && placeholderErrors === 0 && zhPeriods === 0) {
    record('PASS', 'i18n-1to1-catalog', 'src/ui/locales/*.ts', `Strict 1:1 key & placeholder parity across ${localeFiles.length + 1} locales (${zhMap.size} keys, 0 zh periods)`);
  }

  // Scan business UI modules for legacy L(), isEnUi(), *Zh/*En pair properties, and bare CJK bilingual ternaries
  const BARE_I18N_EXEMPT = new Set([
    'src/ui/i18n.ts',
    'src/verifySuite.ts',
    'src/features/collaboration/templatesModal.ts', // contains .tex document prose templates
    'src/features/beamer/beamerParser.ts',          // contains .tex slide sample templates
  ]);
  let inlineViolations = 0;
  const legacyHelperRe = /\b(?:isEnUi\s*\(|L\s*\(\s*['"`])/;
  const pairPropRe = /\b(?:nameEn|tabEn|titleEn|detailEn|descEn|labelEn|scopeLabelEn)\b/;
  const bareTernaryRe = /\b(?:en|isEn|(?:this\.)?(?:lang|l)\s*===\s*['"]en['"])\s*\?\s*['"`][^'"`\n]*['"`]\s*:\s*['"`][^'"`\n]*[\u4e00-\u9fff][^'"`\n]*['"`]|\b(?:zh|isZh|(?:this\.)?(?:lang|l)\s*===\s*['"]zh['"])\s*\?\s*['"`][^'"`\n]*[\u4e00-\u9fff][^'"`\n]*['"`]\s*:\s*['"`][^'"`\n]*['"`]/;

  for (const abs of walkFiles(path.join(ROOT, 'src'), ['.ts'])) {
    const rel = relPath(abs);
    if (BARE_I18N_EXEMPT.has(rel) || rel.startsWith('src/ui/locales/')) continue;
    const clean = stripJsCommentsPreserveLines(fs.readFileSync(abs, 'utf8'));
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (legacyHelperRe.test(ln)) {
        inlineViolations++;
        record('FAIL', 'i18n-no-inline-bilingual', `${rel}:${i + 1}`, `Forbidden legacy L()/isEnUi() call: ${ln.trim().slice(0, 90)}`);
      } else if (pairPropRe.test(ln)) {
        inlineViolations++;
        record('FAIL', 'i18n-no-inline-bilingual', `${rel}:${i + 1}`, `Forbidden inline bilingual pair property: ${ln.trim().slice(0, 90)}`);
      } else if (bareTernaryRe.test(ln)) {
        inlineViolations++;
        record('FAIL', 'i18n-no-inline-bilingual', `${rel}:${i + 1}`, `Forbidden bare bilingual UI ternary: ${ln.trim().slice(0, 90)}`);
      }
    }
  }
  if (inlineViolations === 0) {
    record('PASS', 'i18n-no-inline-bilingual', 'src/**/*.ts', 'Zero legacy L()/isEnUi() calls, pair properties, or bare bilingual UI ternaries in business modules');
  }
}

// ---------------------------------------------------------------------------
// 10. Single-Source Version Gate (package.json -> frontend, Win32, Apple)
// ---------------------------------------------------------------------------

function checkVersionSingleSource() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const ver = String(pkg.version || '').trim();
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(ver);
  if (!m) {
    record('FAIL', 'version-single-source', 'package.json', `Invalid semver "${ver}"`);
    return;
  }

  let violations = 0;
  const generatedChecks = [
    ['native/src/version_gen.h', `#define TEXLINE_VERSION_STR "${ver}"`],
    ['native/src/app.manifest', `version="${ver}.0"`],
    ['apple/Config/Version.xcconfig', `MARKETING_VERSION = ${ver}`],
    ['apple/Shared/AppVersion.swift', `static let fallback = "${ver}"`],
  ];
  for (const [rel, needle] of generatedChecks) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs) || !fs.readFileSync(abs, 'utf8').includes(needle)) {
      violations++;
      record('FAIL', 'version-single-source', rel, `Out of sync with package.json (${ver}); run python -X utf8 tools/sync_version.py`);
    }
  }

  const GENERATED_EXEMPT = new Set([
    'native/src/version_gen.h',
    'apple/Shared/AppVersion.swift',
    'src/verifySuite.ts', // mock external CLI version fixture
  ]);
  const hardcodedVerRe = /(?:TeXline[\s/]+|["']version["']\s*[:=,]\s*(?:\.string\()?\s*["']|\bversion\s*:\s*['"]|MARKETING_VERSION\s*:\s*["']|FILEVERSION\s+|PRODUCTVERSION\s+|"FileVersion",\s*"|"ProductVersion",\s*")(\d+\.\d+\.\d+(?:\.\d+)?|\d+,\d+,\d+,\d+)/;

  const files = [
    ...walkFiles(path.join(ROOT, 'src'), ['.ts']),
    ...walkFiles(path.join(ROOT, 'native/src'), ['.cpp', '.h', '.rc']),
    ...walkFiles(path.join(ROOT, 'apple/macOS'), ['.swift']),
    ...walkFiles(path.join(ROOT, 'apple/iPadOS'), ['.swift']),
    ...walkFiles(path.join(ROOT, 'apple/Shared'), ['.swift']),
    path.join(ROOT, 'apple/project.yml'),
    path.join(ROOT, 'apple/companion/server.mjs'),
  ].filter((p) => fs.existsSync(p));

  for (const abs of files) {
    const rel = relPath(abs);
    if (GENERATED_EXEMPT.has(rel)) continue;
    const raw = fs.readFileSync(abs, 'utf8');
    const clean = rel.endsWith('.yml') ? raw : stripJsCommentsPreserveLines(raw);
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const hm = hardcodedVerRe.exec(lines[i]);
      if (hm) {
        violations++;
        record('FAIL', 'version-single-source', `${rel}:${i + 1}`, `Hardcoded version literal "${hm[1]}" found; consume package.json single source instead`);
      }
    }
  }

  if (violations === 0) {
    record('PASS', 'version-single-source', 'package.json -> src/native/apple', `Single-source version ${ver} verified across frontend, Win32, Apple, and Companion (0 hardcoded version literals)`);
  }
}

// ---------------------------------------------------------------------------
// 11. Command Registry Single-Source Gate
// ---------------------------------------------------------------------------

function checkCommandRegistryIntegrity() {
  const regPath = path.join(ROOT, 'src/core/commandRegistry.ts');
  const regSrc = fs.readFileSync(regPath, 'utf8');
  const ids = [...regSrc.matchAll(/^\s+id:\s*'([^']+)'/gm)].map((m) => m[1]);
  const dupIds = ids.filter((id, idx) => ids.indexOf(id) !== idx);
  const sigs = [
    ...[...regSrc.matchAll(/modKeySig:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
    ...[...regSrc.matchAll(/altModKeySigs:\s*\[([^\]]+)\]/g)].flatMap((m) => [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1])),
  ];
  const dupSigs = sigs.filter((s, idx) => sigs.indexOf(s) !== idx);
  const settingsSrc = fs.readFileSync(path.join(ROOT, 'src/ui/settingsModal.ts'), 'utf8');
  const hardcodedShortcutTable = /\['menuCompile',\s*'Ctrl\+T'\]/.test(settingsSrc);

  let bad = 0;
  if (dupIds.length) { bad++; record('FAIL', 'command-registry', 'src/core/commandRegistry.ts', `Duplicate command IDs: ${dupIds.join(', ')}`); }
  if (dupSigs.length) { bad++; record('FAIL', 'command-registry', 'src/core/commandRegistry.ts', `Duplicate modKeySig bindings: ${dupSigs.join(', ')}`); }
  if (hardcodedShortcutTable) { bad++; record('FAIL', 'command-registry', 'src/ui/settingsModal.ts', 'Hardcoded shortcut table found; drive Settings -> Shortcuts from commandRegistry.ts'); }
  if (bad === 0) {
    record('PASS', 'command-registry', 'src/core/commandRegistry.ts', `${ids.length} unique commands, ${sigs.length} conflict-free modKey bindings, 0 hardcoded shortcut tables in settingsModal.ts`);
  }
}

// ---------------------------------------------------------------------------
// 12. Theme Palette Single-Source & Zero Raw #hex Gate
// ---------------------------------------------------------------------------

function checkThemeTokensSingleSource() {
  const manifestPath = path.join(ROOT, 'src/ui/themes.json');
  const cssPath = path.join(ROOT, 'src/styles/theme.css');
  const winHeaderPath = path.join(ROOT, 'native/src/theme_gen.h');
  const appleSwiftPath = path.join(ROOT, 'apple/Shared/ThemePaletteGen.swift');

  if (!fs.existsSync(manifestPath)) {
    record('FAIL', 'theme-single-source', 'src/ui/themes.json', 'Missing canonical theme manifest src/ui/themes.json');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const palettes = Array.isArray(manifest.palettes) ? manifest.palettes : [];
  let violations = 0;

  if (palettes.length < 6) {
    violations++;
    record('FAIL', 'theme-single-source', 'src/ui/themes.json', `Expected >= 6 palettes, found ${palettes.length}`);
  }

  for (const [rel, abs] of [
    ['native/src/theme_gen.h', winHeaderPath],
    ['apple/Shared/ThemePaletteGen.swift', appleSwiftPath],
  ]) {
    if (!fs.existsSync(abs)) {
      violations++;
      record('FAIL', 'theme-single-source', rel, 'Missing generated theme header; run python -X utf8 tools/sync_themes.py');
      continue;
    }
    const content = fs.readFileSync(abs, 'utf8');
    for (const pal of palettes) {
      if (!content.includes(`"${pal.id}"`)) {
        violations++;
        record('FAIL', 'theme-single-source', rel, `Missing palette "${pal.id}" in generated file`);
      }
    }
  }

  const cssRaw = fs.readFileSync(cssPath, 'utf8');
  const startMarker = '/* @generated:themes-start (source: src/ui/themes.json) */';
  const endMarker = '/* @generated:themes-end */';
  const sIdx = cssRaw.indexOf(startMarker);
  const eIdx = cssRaw.indexOf(endMarker);
  if (sIdx < 0 || eIdx < sIdx) {
    violations++;
    record('FAIL', 'theme-single-source', 'src/styles/theme.css', 'Missing @generated:themes block; run python -X utf8 tools/sync_themes.py');
    return;
  }

  // Enforce zero raw #hex literals outside @generated:themes (only explicit pdf-paper #ffffff allowlist permitted)
  const cssLines = cssRaw.split('\n');
  let inGen = false;
  let allowlistedCount = 0;
  let rawHexFails = 0;
  for (let i = 0; i < cssLines.length; i++) {
    const rawLine = cssLines[i];
    if (rawLine.includes(startMarker)) { inGen = true; continue; }
    if (rawLine.includes(endMarker)) { inGen = false; continue; }
    if (inGen) continue;
    const stripped = rawLine.replace(/\/\*[\s\S]*?\*\//g, '');
    if (!stripped.includes(':')) continue;
    const hexes = [...stripped.matchAll(/(?<=[:\s,(])#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toLowerCase());
    if (hexes.length === 0) continue;
    if (rawLine.includes('allow-hex: pdf-paper') && hexes.every((h) => h === '#ffffff')) {
      allowlistedCount += hexes.length;
      continue;
    }
    rawHexFails += hexes.length;
    record('FAIL', 'theme-no-raw-hex', `src/styles/theme.css:${i + 1}`, `Raw hex literal ${hexes.join(', ')} outside @generated:themes; use a semantic token from src/ui/themes.json`);
  }

  // Verify consumers read themes.json / generated headers
  for (const [rel, needle] of [
    ['src/features/extensions/appearanceThemes.ts', 'themes.json'],
    ['src/ui/appearanceRuntime.ts', 'themes.json'],
    ['native/src/main.cpp', '#include "theme_gen.h"'],
    ['apple/macOS/TeXlineMacApp.swift', 'TeXlineThemeManifest'],
  ]) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (!content.includes(needle)) {
      violations++;
      record('FAIL', 'theme-single-source', rel, `Expected single-source reference "${needle}"`);
    }
  }

  if (violations === 0 && rawHexFails === 0) {
    record('PASS', 'theme-single-source', 'src/ui/themes.json -> CSS/Win32/Apple', `${palettes.length} palettes synced; 0 disallowed raw #hex outside @generated:themes (${allowlistedCount} allowlisted pdf-paper #ffffff)`);
  }
}

// ---------------------------------------------------------------------------
// 13. Three-Platform RPC Protocol Schema & Local-Only Isolation Gate
// ---------------------------------------------------------------------------

function checkRpcSchemaSingleSource() {
  const schemaPath = path.join(ROOT, 'protocol/rpc_schema.json');
  const genTsPath = path.join(ROOT, 'src/bridge/rpcTypes.generated.ts');
  const vectorsPath = path.join(ROOT, 'protocol/contract_vectors.json');

  if (!fs.existsSync(schemaPath) || !fs.existsSync(genTsPath) || !fs.existsSync(vectorsPath)) {
    record('FAIL', 'rpc-schema-single-source', 'protocol/rpc_schema.json', 'Missing protocol/rpc_schema.json, src/bridge/rpcTypes.generated.ts, or protocol/contract_vectors.json');
    return;
  }

  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  const genTs = fs.readFileSync(genTsPath, 'utf8');
  const methodSet = new Set(schema.methods.map((m) => m.method));
  const eventSet = new Set(schema.events.map((e) => e.event));
  let bad = 0;

  // Verify every schema method & event exists in rpcTypes.generated.ts
  for (const m of methodSet) {
    if (!genTs.includes(`'${m}'`)) {
      bad++;
      record('FAIL', 'rpc-schema-single-source', 'src/bridge/rpcTypes.generated.ts', `Missing RPC method '${m}'; run python -X utf8 tools/check_rpc_schema.py --write`);
    }
  }
  for (const e of eventSet) {
    if (!genTs.includes(`'${e}'`)) {
      bad++;
      record('FAIL', 'rpc-schema-single-source', 'src/bridge/rpcTypes.generated.ts', `Missing RPC event '${e}'; run python -X utf8 tools/check_rpc_schema.py --write`);
    }
  }

  // Verify all frontend bridge.invoke / bridge.on literals exist in schema
  for (const abs of walkFiles(path.join(ROOT, 'src'), ['.ts'])) {
    const rel = relPath(abs);
    const clean = stripJsCommentsPreserveLines(fs.readFileSync(abs, 'utf8'));
    for (const m of clean.matchAll(/\bbridge\.invoke(?:<[^>]*>)?\s*\(\s*['"]([a-zA-Z0-9._-]+)['"]/g)) {
      if (!methodSet.has(m[1])) {
        bad++;
        record('FAIL', 'rpc-schema-single-source', `${rel}:${offsetToLine(clean, m.index)}`, `Undeclared bridge.invoke('${m[1]}') not in protocol/rpc_schema.json`);
      }
    }
    for (const e of clean.matchAll(/\bbridge\.on\s*\(\s*['"]([a-zA-Z0-9._-]+)['"]/g)) {
      if (!eventSet.has(e[1])) {
        bad++;
        record('FAIL', 'rpc-schema-single-source', `${rel}:${offsetToLine(clean, e.index)}`, `Undeclared bridge.on('${e[1]}') not in protocol/rpc_schema.json`);
      }
    }
  }

  // Verify remote Companion isolation: forbidden local-only methods never exposed & git.run is disabled stub
  const forbidden = new Set(schema.methods.filter((m) => m.companionPolicy === 'forbidden').map((m) => m.method));
  for (const rel of ['apple/companion/server.mjs', 'native/src/companion_server.cpp', 'apple/macOS/NativeCompanionServer.swift']) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (!raw.includes('Remote Git is disabled')) {
      bad++;
      record('FAIL', 'rpc-local-only-isolation', rel, 'git.run must return "Remote Git is disabled" on remote Companion');
    }
    const literals = rel.endsWith('.mjs')
      ? new Set([...raw.slice(raw.indexOf('async function handleRpc')).matchAll(/case '([a-zA-Z0-9._-]+)':/g)].map((x) => x[1]))
      : new Set([...raw.matchAll(/"([a-zA-Z0-9._-]+)"/g)].map((x) => x[1]));
    for (const f of forbidden) {
      if (literals.has(f)) {
        bad++;
        record('FAIL', 'rpc-local-only-isolation', rel, `Forbidden local-only RPC "${f}" leaked into remote Companion`);
      }
    }
  }

  if (bad === 0) {
    record('PASS', 'rpc-schema-single-source', 'protocol/rpc_schema.json -> Win32/macOS/Companion/TS', `${methodSet.size} RPCs & ${eventSet.size} events verified; ${forbidden.size} local-only RPCs isolated from remote Companion`);
  }
}

// ---------------------------------------------------------------------------
// Execute all gates and print report
// ---------------------------------------------------------------------------

console.log('=== TeXline v2.1 Static Redline & Quality Gate ===\n');

checkChinesePeriods();
checkForbiddenKbdCap();
checkBackdropFilterBudget();
checkReducedMotionCoverage();
checkPdfFidelityInvariant();
checkUnboundedCaches();
checkObserverAndIntervalLeaks();
checkInnerHtmlSafety();
checkI18nCatalogParityAndPurity();
checkVersionSingleSource();
checkCommandRegistryIntegrity();
checkThemeTokensSingleSource();
checkRpcSchemaSingleSource();

for (const f of findings) {
  const tag = f.level.padEnd(4, ' ');
  console.log(`  [${tag}] (${f.check}) ${f.location} — ${f.detail}`);
}

console.log(`\nSummary: PASS=${passCount}  WARN=${warnCount}  FAIL=${failCount}`);
if (failCount > 0) {
  console.error(`\nREDLINE GATE FAILED (${failCount} hard violation${failCount === 1 ? '' : 's'})`);
  process.exit(1);
}
console.log('\nREDLINE GATE PASSED');
