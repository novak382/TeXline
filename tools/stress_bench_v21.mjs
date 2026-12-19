#!/usr/bin/env node
/**
 * TeXline v2.1 Micro-Latency Benchmark Suite
 *
 * Measures p50 / p95 / max latencies (ms) across 10k, 50k, and 100k line synthetic
 * LaTeX manuscripts for:
 *   1. Viewport ghost-label scanning + DecorationSet building
 *   2. Paired \begin{env}/\end{env} matching & atomic transaction rename
 *   3. Focus-mode soft paragraph spotlight range + visibleRanges decorations
 *   4. Quick-fix LaTeX error translation & surrounding context extraction
 *   5. Optical pixel diffing (480x640 band analysis & 850x1100 onion-skin diff)
 *   6. Optional Wave 2/3 ops auto-detected when merged (mathCraft, unresolvedRefs)
 *
 * Enforces hard latency budgets (including < 5ms p95 for viewport ops at 50k lines).
 * Exits non-zero if any enforced budget is exceeded.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Worktree-safe node_modules & AST-exact TS ESM loader
// ---------------------------------------------------------------------------

function findNodeModulesDir() {
  const local = path.join(ROOT, 'node_modules');
  if (fs.existsSync(local)) return local;
  try {
    const commonGit = execSync('git rev-parse --git-common-dir', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const shared = path.resolve(ROOT, commonGit, '..', 'node_modules');
    if (fs.existsSync(shared)) return shared;
  } catch { /* ignore */ }
  return local;
}

const NODE_MODULES_DIR = findNodeModulesDir();
const nmRequire = createRequire(path.join(NODE_MODULES_DIR, '_resolve.js'));

function resolvePkgUrl(spec) {
  try { return import.meta.resolve(spec); } catch { /* fallback */ }
  const parts = spec.startsWith('@') ? spec.split('/').slice(0, 2) : [spec.split('/')[0]];
  const pkgName = parts.join('/');
  const subpath = spec.slice(pkgName.length);
  const pkgDir = path.join(NODE_MODULES_DIR, pkgName);
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    const pj = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const pick = (v) => {
      if (!v) return null;
      if (typeof v === 'string') return v;
      if (typeof v === 'object') return pick(v.import) || pick(v.module) || pick(v.default);
      return null;
    };
    const key = subpath ? `.${subpath}` : '.';
    const relEntry = pick(pj.exports?.[key]) || (!subpath ? (pj.module || pj.main) : subpath);
    if (relEntry) return pathToFileURL(path.resolve(pkgDir, relEntry)).href;
  }
  return pathToFileURL(nmRequire.resolve(spec)).href;
}

const ts = nmRequire('typescript');
const { EditorSelection, EditorState, Text } = await import(resolvePkgUrl('@codemirror/state'));

const tsUrlCache = new Map();
function loadTsModuleUrl(absFilePath) {
  const normalized = path.resolve(absFilePath);
  if (tsUrlCache.has(normalized)) return tsUrlCache.get(normalized);

  const source = fs.readFileSync(normalized, 'utf8');
  let { outputText } = ts.transpileModule(source, {
    fileName: normalized,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
  });

  const sf = ts.createSourceFile(normalized + '.mjs', outputText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const replacements = [];
  const rewriteSpec = (spec) => {
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const base = path.resolve(path.dirname(normalized), spec);
      const target = fs.existsSync(base + '.ts')
        ? base + '.ts'
        : fs.existsSync(base)
          ? base
          : base + '.js';
      if (target.endsWith('.ts')) return loadTsModuleUrl(target);
      return pathToFileURL(target).href;
    }
    return resolvePkgUrl(spec);
  };
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      replacements.push({
        start: node.moduleSpecifier.getStart(sf),
        end: node.moduleSpecifier.getEnd(),
        text: JSON.stringify(rewriteSpec(node.moduleSpecifier.text)),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (let i = replacements.length - 1; i >= 0; i--) {
    const r = replacements[i];
    outputText = outputText.slice(0, r.start) + r.text + outputText.slice(r.end);
  }
  const url = 'data:text/javascript;base64,' + Buffer.from(outputText, 'utf8').toString('base64');
  tsUrlCache.set(normalized, url);
  return url;
}

async function importTs(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return null;
  return import(loadTsModuleUrl(abs));
}

// ---------------------------------------------------------------------------
// Stats & formatting helpers
// ---------------------------------------------------------------------------

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function measure(fn, { warmup = 10, runs = 50 } = {}) {
  for (let i = 0; i < warmup; i++) fn();
  const samples = new Array(runs);
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples[i] = performance.now() - t0;
  }
  samples.sort((a, b) => a - b);
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    max: samples[samples.length - 1],
  };
}

function buildSyntheticManuscript(totalLines) {
  const lines = [
    '% !TEX program = xelatex',
    '\\documentclass[11pt]{book}',
    '\\usepackage{amsmath,amsthm,cleveref}',
    '\\begin{document}',
  ];
  const labelRec = {};
  let eqIdx = 0;

  while (lines.length < totalLines - 1) {
    eqIdx++;
    const key = `eq:m${eqIdx}`;
    labelRec[key] = `${Math.ceil(eqIdx / 100)}.${((eqIdx - 1) % 100) + 1}`;
    lines.push(
      `\\begin{theorem}[Bound ${eqIdx}]`,
      `  By \\eqref{${key}}, the spectral norm satisfies the uniform bound.`,
      `  \\begin{align*}`,
      `    x_{${eqIdx}} &= y_{${eqIdx}} + z_{${eqIdx}} \\label{${key}} \\\\[4pt]`,
      `    u_{${eqIdx}} &= v_{${eqIdx}} + w_{${eqIdx}}`,
      `  \\end{align*}`,
      `  % \\begin{align*} commented trap ${eqIdx}`,
      `  \\verb|\\label{eq:verb${eqIdx}}| inline literal note.`,
      `\\end{theorem}`,
      ``,
      `Regular prose sentence ${eqIdx} discussing convergence of empirical spectral distributions.`,
      `Second narrative sentence ${eqIdx} referencing \\eqref{${key}} and theorem assumptions.`,
      `\\begin{equation}`,
      `  \\Phi_{${eqIdx}}(t) = \\int_0^t e^{-s} \\, ds`,
      `\\end{equation}`,
      ``,
      `Follow-up remark ${eqIdx} with inline math $\\alpha_n + \\beta_n \\to 0$.`,
      ``,
      `Transition sentence ${eqIdx} leading into the next lemma block.`,
      ``,
    );
  }
  lines.length = totalLines - 1;
  lines.push('\\end{document}');

  const text = lines.join('\n');
  const doc = Text.of(lines);
  return { lines, text, doc, labelRec };
}

function makeRealisticPageRgba(width, height) {
  const len = width * height * 4;
  const oldPx = new Uint8ClampedArray(len).fill(255);
  const newPx = new Uint8ClampedArray(len).fill(255);

  // Realistic typeset page: ~45 horizontal text lines (~7% dark ink pixels, ~93% white margin/interline)
  const marginX = Math.floor(width * 0.12);
  const rightX = Math.floor(width * 0.88);
  for (let rowBand = 0; rowBand < 45; rowBand++) {
    const y0 = Math.floor(height * 0.08) + rowBand * Math.floor((height * 0.84) / 45);
    for (let dy = 0; dy < 3 && y0 + dy < height; dy++) {
      const y = y0 + dy;
      for (let x = marginX; x < rightX; x += 2) {
        const i = (y * width + x) * 4;
        oldPx[i] = 28; oldPx[i + 1] = 28; oldPx[i + 2] = 28;
        newPx[i] = 28; newPx[i + 1] = 28; newPx[i + 2] = 28;
      }
    }
  }

  // Mutate 3 edited paragraph bands (~5% of page changed: deleted & added ink)
  for (const bandY of [Math.floor(height * 0.28), Math.floor(height * 0.54), Math.floor(height * 0.76)]) {
    for (let dy = 0; dy < 16 && bandY + dy < height; dy++) {
      for (let x = marginX; x < rightX; x += 2) {
        const i = ((bandY + dy) * width + x) * 4;
        if (dy < 8) {
          // Removed ink in old, white in new
          oldPx[i] = 18; oldPx[i + 1] = 18; oldPx[i + 2] = 18;
          newPx[i] = 255; newPx[i + 1] = 255; newPx[i + 2] = 255;
        } else {
          // Added ink in new, white in old
          oldPx[i] = 255; oldPx[i + 1] = 255; oldPx[i + 2] = 255;
          newPx[i] = 14; newPx[i + 1] = 14; newPx[i + 2] = 14;
        }
      }
    }
  }

  return { oldPx, newPx };
}

// ---------------------------------------------------------------------------
// Load modules
// ---------------------------------------------------------------------------

const ghostLabels = await importTs('src/editor/ghostLabels.ts');
const envRenameSync = await importTs('src/editor/envRenameSync.ts');
const latexEditor = await importTs('src/editor/latexEditor.ts');
const diagQuickFix = await importTs('src/ui/diagQuickFix.ts');
const opticalDiffWorker = await importTs('src/pdf/opticalDiffWorker.ts');
const pdfOpticalStage = await importTs('src/pdf/pdfOpticalStage.ts');
const mathCraft = await importTs('src/editor/mathCraft.ts');

// ---------------------------------------------------------------------------
// Run Benchmarks
// ---------------------------------------------------------------------------

const results = [];
let budgetFailures = 0;

function recordBench(tier, op, stats, budgetP95Ms) {
  const ok = budgetP95Ms == null || stats.p95 <= budgetP95Ms;
  if (!ok) budgetFailures++;
  results.push({ tier, op, ...stats, budgetP95Ms, status: ok ? 'PASS' : 'FAIL' });
}

console.log('=== TeXline v2.1 Micro-Latency Benchmark Suite ===\n');

// 1–3. Manuscript-scaled operations across 10k, 50k, and 100k lines
const TIERS = [
  { name: '10k', lines: 10_000, vpBudget: 5.0 },
  { name: '50k', lines: 50_000, vpBudget: 5.0 },
  { name: '100k', lines: 100_000, vpBudget: 5.0 },
];

const SAMPLE_ERRORS = [
  { file: 'book.tex', line: 420, severity: 'error', message: 'Undefined control sequence. l.420 \\R' },
  { file: 'book.tex', line: 512, severity: 'error', message: 'Missing $ inserted.' },
  { file: 'book.tex', line: 618, severity: 'error', message: 'LaTeX Error: \\begin{equation} on input line 618 ended by \\end{align}.' },
  { file: 'book.tex', line: 702, severity: 'error', message: "LaTeX Error: File `figures/spectrum.pdf' not found." },
  { file: 'book.tex', line: 810, severity: 'error', message: 'Extra alignment tab has been changed to \\cr.' },
  { file: 'book.tex', line: 915, severity: 'error', message: 'Package amsmath Error: \\tag not allowed here.' },
  { file: 'book.tex', line: 1020, severity: 'error', message: 'Runaway argument? {unclosed' },
  { file: 'book.tex', line: 1122, severity: 'error', message: 'Double superscript.' },
];

for (const tier of TIERS) {
  const { lines, text, doc, labelRec } = buildSyntheticManuscript(tier.lines);
  const labels = ghostLabels.normalizeAuxLabelMap(labelRec);
  const midLine = Math.floor(tier.lines * 0.55);
  const vpStart = Math.max(1, midLine - 30);
  const vpEnd = Math.min(tier.lines, midLine + 30);
  const visibleRanges = [{ from: doc.line(vpStart).from, to: doc.line(vpEnd).to }];

  // 1. Viewport Ghost-Label Scanning + DecorationSet building
  const ghostStats = measure(() => {
    ghostLabels.buildGhostLabelDecorations(doc, visibleRanges, { labels, visible: true });
  }, { warmup: 15, runs: 80 });
  recordBench(tier.name, 'ghostLabels.viewport (60 lines)', ghostStats, tier.vpBudget);

  // 2. Env-Rename Matching + Full CM6 Transaction Mirror
  const alignLnIdx = lines.findIndex((l, i) => i >= midLine && l.trim() === '\\begin{align*}');
  const alignLine = doc.line(alignLnIdx + 1);
  const alignTag = envRenameSync.scanLineEnvTags(alignLine.text, alignLine.from, alignLine.number)[0];
  const baseState = EditorState.create({
    doc,
    selection: EditorSelection.cursor(alignTag.nameTo),
    extensions: [envRenameSync.envRenameSyncExtension()],
  });
  const renameStats = measure(() => {
    const partner = envRenameSync.findMatchingEnvTag(doc, alignTag);
    if (!partner) throw new Error('Expected matching align* partner');
    baseState.update({
      changes: { from: alignTag.nameTo - 1, to: alignTag.nameTo, insert: '' },
      selection: EditorSelection.cursor(alignTag.nameTo - 1),
      userEvent: 'delete.backward',
    });
  }, { warmup: 15, runs: 80 });
  recordBench(tier.name, 'envRename.match+tx', renameStats, tier.vpBudget);

  // 3. Focus Spotlight Range Computation + Visible Decorations
  const spotlightLine = alignLnIdx + 2;
  const spotStats = measure(() => {
    const range = latexEditor.computeActiveParagraphBlock(doc, spotlightLine);
    latexEditor.buildSpotlightDecorations(doc, visibleRanges, range);
  }, { warmup: 15, runs: 80 });
  recordBench(tier.name, 'spotlight.range+decos (60 lines)', spotStats, tier.vpBudget);

  // 4. Quick-Fix Log Translation (8 errors zh+en) + Context Range Extraction
  const qfTranslateStats = measure(() => {
    for (const d of SAMPLE_ERRORS) {
      diagQuickFix.translateTexDiagnostic(d, 'zh');
      diagQuickFix.translateTexDiagnostic(d, 'en');
    }
  }, { warmup: 15, runs: 80 });
  recordBench(tier.name, 'diagQuickFix.translate (16 ops)', qfTranslateStats, 2.0);

  const qfCtxStats = measure(() => {
    diagQuickFix.computeErrorContextRange(text, midLine, 20);
  }, { warmup: 5, runs: 25 });
  // Note: computeErrorContextRange splits full doc string (one-shot on AI Fix click, not per-frame)
  const ctxBudget = tier.lines <= 10_000 ? 5.0 : tier.lines <= 50_000 ? 15.0 : 25.0;
  recordBench(tier.name, 'diagQuickFix.contextRange (1-shot)', qfCtxStats, ctxBudget);

  // Optional Wave 2 benchmarks when merged
  if (mathCraft) {
    const eqLine = doc.line(alignLnIdx + 2);
    const mcStats = measure(() => {
      mathCraft.computeDelimiterJumpOut(doc, eqLine.from + eqLine.text.indexOf('}'));
      mathCraft.computeMathShiftEnter(doc, eqLine.to);
    }, { warmup: 15, runs: 80 });
    recordBench(tier.name, 'mathCraft.jump+shiftEnter [W2]', mcStats, tier.vpBudget);
  }
}

// 5. Optical Pixel Diffing (realistic PDF page resolutions; pre-allocate output buffer
// matching in-place worker execution so V8 major GC pauses never distort p95 latency)
const diffSmall = makeRealisticPageRgba(480, 640);
const analyzeStats = measure(() => {
  pdfOpticalStage.analyzeRgbaDiff(diffSmall.oldPx, diffSmall.newPx, 480, 640, { minChangedPixelsPerRow: 2, lumaThreshold: 22 });
}, { warmup: 10, runs: 50 });
recordBench('480x640', 'opticalDiff.analyzeRgbaDiff', analyzeStats, 15.0);

const diffPage = makeRealisticPageRgba(850, 1100);
const onionOut = new Uint8ClampedArray(850 * 1100 * 4);
const onionLightStats = measure(() => {
  opticalDiffWorker.paintOnion(diffPage.oldPx, diffPage.newPx, onionOut, { nightMode: false });
}, { warmup: 10, runs: 50 });
recordBench('850x1100', 'opticalDiff.paintOnionLight', onionLightStats, 20.0);

const onionNightStats = measure(() => {
  opticalDiffWorker.paintOnion(diffPage.oldPx, diffPage.newPx, onionOut, { nightMode: true });
}, { warmup: 10, runs: 50 });
recordBench('850x1100', 'opticalDiff.paintOnionNight', onionNightStats, 20.0);

// ---------------------------------------------------------------------------
// Print Report Table
// ---------------------------------------------------------------------------

const header = [
  'Tier'.padEnd(9),
  'Operation'.padEnd(36),
  'p50 (ms)'.padStart(9),
  'p95 (ms)'.padStart(9),
  'max (ms)'.padStart(9),
  'Budget'.padStart(9),
  'Status'.padStart(7),
].join(' | ');

console.log(header);
console.log('-'.repeat(header.length));
for (const r of results) {
  const row = [
    r.tier.padEnd(9),
    r.op.padEnd(36),
    r.p50.toFixed(3).padStart(9),
    r.p95.toFixed(3).padStart(9),
    r.max.toFixed(3).padStart(9),
    (r.budgetP95Ms != null ? `<=${r.budgetP95Ms.toFixed(1)}` : 'info').padStart(9),
    r.status.padStart(7),
  ].join(' | ');
  console.log(row);
}

if (process.argv.includes('--json')) {
  console.log('\n' + JSON.stringify({ results, budgetFailures }, null, 2));
}

if (budgetFailures > 0) {
  console.error(`\nBENCHMARK FAILED: ${budgetFailures} operation(s) exceeded latency budget`);
  process.exit(1);
}
console.log(`\nPASS: all ${results.length} micro-latency benchmarks stayed within budget!`);
