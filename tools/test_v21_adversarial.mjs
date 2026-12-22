#!/usr/bin/env node
/**
 * TeXline v2.1 Adversarial LaTeX & Engine Edge-Case Suite
 *
 * Dynamically imports pure v2.1 TypeScript modules (all Wave 1 modules on 226d13d +
 * graceful auto-detection of Wave 2/3 modules like mathCraft.ts, hoverPeek.ts,
 * tableEditor.ts, preflightAnalyzer.ts, workspaceMemory.ts when merged) and hammers
 * them with hostile, boundary, and book-scale edge cases.
 */

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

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
  // Prefer Node's native import.meta.resolve when local node_modules is present.
  try {
    return import.meta.resolve(spec);
  } catch { /* fallback to shared worktree node_modules */ }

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
const { EditorSelection, EditorState, Text, Transaction } = await import(resolvePkgUrl('@codemirror/state'));
const { history, undo, redo } = await import(resolvePkgUrl('@codemirror/commands'));

// ---------------------------------------------------------------------------
// Module loaders:
//   1. ts.transpileModule + resolvePkgUrl (preserves @codemirror/state singleton!)
//   2. esbuild loader with pdfjs-dist/?url stubs for src/pdf/pdfViewer.ts
// ---------------------------------------------------------------------------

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

  // Use TypeScript AST to rewrite ONLY real import/export module specifiers (zero false hits in strings/comments).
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
      const spec = node.moduleSpecifier.text;
      const rewritten = rewriteSpec(spec);
      replacements.push({
        start: node.moduleSpecifier.getStart(sf),
        end: node.moduleSpecifier.getEnd(),
        text: JSON.stringify(rewritten),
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

function loadEsbuild() {
  for (const cand of [
    path.join(NODE_MODULES_DIR, 'esbuild'),
    path.join(NODE_MODULES_DIR, 'vite', 'node_modules', 'esbuild'),
    'esbuild',
  ]) {
    try { return nmRequire(cand); } catch { /* try next */ }
  }
  throw new Error('esbuild not found');
}

async function importPdfViewerStubbed() {
  const esbuild = loadEsbuild();
  const absPath = path.join(ROOT, 'src/pdf/pdfViewer.ts');
  const built = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    mainFields: ['module', 'main'],
    plugins: [{
      name: 'stub-pdfjs-and-urls',
      setup(build) {
        build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: 'stub-url' }));
        build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "pdf.worker.mjs";' }));
        build.onResolve({ filter: /^pdfjs-dist$/ }, () => ({ path: 'pdfjs-dist', namespace: 'stub-pdfjs' }));
        build.onLoad({ filter: /.*/, namespace: 'stub-pdfjs' }, () => ({
          contents: `
            export const GlobalWorkerOptions = { workerSrc: '' };
            export class TextLayer { constructor() {} async render() {} cancel() {} }
            export function getDocument() { return { promise: Promise.reject(new Error('stub')), destroy: async () => {} }; }
          `,
        }));
      },
    }],
  });
  const code = built.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let passed = 0;
let optionalSkipped = 0;
const liveBugsFound = [];

async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

function probeBug(id, owner, fileLine, fn) {
  const result = fn();
  if (result.reproduced) {
    liveBugsFound.push({ id, owner, fileLine, detail: result.detail });
    console.log(`  [BUG-LIVE]  ${id} (${owner} @ ${fileLine}) — ${result.detail}`);
  } else {
    console.log(`  [BUG-FIXED] ${id} (${owner} @ ${fileLine}) — ${result.detail}`);
  }
}

function makeStateDriver(docText, extensions = []) {
  let state = EditorState.create({ doc: docText, extensions });
  return {
    get state() { return state; },
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : state.update(spec);
      state = tr.state;
      return tr;
    },
  };
}

// ---------------------------------------------------------------------------
// Load Wave 1 core modules + auto-detect Wave 2/3 modules
// ---------------------------------------------------------------------------

console.log('=== TeXline v2.1 Adversarial LaTeX & Engine Edge-Case Suite ===\n');

const ghostLabels = await importTs('src/editor/ghostLabels.ts');
const envRenameSync = await importTs('src/editor/envRenameSync.ts');
const manuscriptDecorations = await importTs('src/editor/manuscriptDecorations.ts');
const latexEditor = await importTs('src/editor/latexEditor.ts');
const diagQuickFix = await importTs('src/ui/diagQuickFix.ts');
const bibLookup = await importTs('src/features/collaboration/bibLookup.ts');
const opticalDiffWorker = await importTs('src/pdf/opticalDiffWorker.ts');
const pdfOpticalStage = await importTs('src/pdf/pdfOpticalStage.ts');
const pointToCite = await importTs('src/pdf/pointToCite.ts');
const liquidGlass = await importTs('src/ui/liquidGlass.ts');
const tableEditor = await importTs('src/features/visual/tableEditor.ts');
const preflightAnalyzer = await importTs('src/features/article/preflightAnalyzer.ts');
const pdfViewer = await importPdfViewerStubbed();

// Optional Wave 2 / Wave 3 modules (auto-detected gracefully when merged)
const mathCraft = await importTs('src/editor/mathCraft.ts');
const hoverPeek = await importTs('src/editor/hoverPeek.ts');
const workspaceMemory = await importTs('src/features/collaboration/workspaceMemory.ts');
const latexFormatter = await importTs('src/features/lsp/latexFormatter.ts');
const wordCount = await importTs('src/features/extensions/wordCount.ts');
const labelRefactor = await importTs('src/features/extensions/labelRefactor.ts');
const submissionBundle = await importTs('src/features/extensions/submissionBundle.ts');
const draftRecovery = await importTs('src/features/collaboration/draftRecovery.ts');
const annotationManager = await importTs('src/features/annotations/annotationManager.ts');
const beamerParser = await importTs('src/features/beamer/beamerParser.ts');
const completionEngine = await importTs('src/features/completion/completionEngine.ts');
const macroExtractor = await importTs('src/editor/macroExtractor.ts');
const delimiterCycle = await importTs('src/editor/delimiterCycle.ts');

console.log(
  `Loaded Wave 1–3 modules cleanly (mathCraft=${Boolean(mathCraft)}, hoverPeek=${Boolean(hoverPeek)}, ` +
  `formatter=${Boolean(latexFormatter)}, wordCount=${Boolean(wordCount)}, labelRefactor=${Boolean(labelRefactor)}, ` +
  `submissionBundle=${Boolean(submissionBundle)}, draftRecovery=${Boolean(draftRecovery)}, ` +
  `annotationManager=${Boolean(annotationManager)}, beamerParser=${Boolean(beamerParser)}, ` +
  `completionEngine=${Boolean(completionEngine)}).\n`,
);

// ---------------------------------------------------------------------------
// SUITE A: 100,000-line Synthetic Book with 5,000 \label/\eqref + Nested Envs
// ---------------------------------------------------------------------------

const BOOK_LINES = 100_000;
const bookLines = [
  '% !TEX program = xelatex',
  '\\documentclass[11pt]{book}',
  '\\usepackage{amsmath,amsthm,cleveref}',
  '\\begin{document}',
];
const auxLines = [];
let labelCounter = 0;

// Build 100,000-line synthetic book with 5,000 \label + 5,000 \eqref + nested align*/equation + theorem blocks
while (bookLines.length < BOOK_LINES - 2) {
  const idx = labelCounter + 1;
  if (labelCounter < 5000) {
    labelCounter++;
    const key = idx % 50 === 0 ? `eq:定理${idx}` : `eq:b${idx}`;
    const numStr = `${Math.ceil(idx / 100)}.${((idx - 1) % 100) + 1}`;
    auxLines.push(`\\newlabel{${key}}{{{${numStr}}}{${Math.ceil(idx / 12)}}{Eq ${idx}}{equation.${numStr}}{}}`);
    bookLines.push(
      `\\begin{theorem}[Spectral Bound ${idx}]`,
      `  By \\eqref{${key}} and Unicode bound $\\forall x \\in \\mathbb{R}, \\sum_{k=1}^{\\infty} \\alpha_k \\le \\infty$:`,
      `  \\begin{equation}`,
      `    \\begin{aligned}`,
      `      x_{${idx}} &= y_{${idx}} + z_{${idx}} \\label{${key}}`,
      `    \\end{aligned}`,
      `  \\end{equation}`,
      `  % \\begin{equation} commented trap ${idx} \\label{eq:fake${idx}}`,
      `  \\verb|\\begin{equation} \\label{eq:verb${idx}}| prose trailing ${idx}.`,
      `\\end{theorem}`,
      ``,
      `Regular narrative paragraph ${idx} referencing \\eqref{${key}} with convergence rate $O(n^{-1/2})$.`,
      `Second narrative sentence ${idx} ensuring realistic prose density across the book.`,
      `\\begin{align*}`,
      `  a_{${idx}} &= b_{${idx}} \\\\[4pt]`,
      `  c_{${idx}} &= d_{${idx}}`,
      `\\end{align*}`,
      ``,
      `Closing remark for block ${idx} before next section.`,
      ``,
    );
  } else {
    bookLines.push(`Filler manuscript line ${bookLines.length + 1} with inline math $\\beta_k = \\gamma_k$.`);
  }
}
bookLines.push('\\end{document}');
while (bookLines.length < BOOK_LINES) bookLines.push('');

const bookDoc = Text.of(bookLines);
const bigAuxText = auxLines.join('\n');
let parsedBookAux;

await test('Suite A1: parseAuxLabels parses 5,000-entry book .aux (including CJK labels) cleanly', () => {
  const t0 = performance.now();
  parsedBookAux = pointToCite.parseAuxLabels([bigAuxText]);
  const ms = performance.now() - t0;
  assert.equal(parsedBookAux.size, 5000);
  assert.equal(parsedBookAux.get('eq:b1')?.numberText, '1.1');
  assert.equal(parsedBookAux.get('eq:定理50')?.numberText, '1.50');
  assert.equal(parsedBookAux.get('eq:定理50')?.kind, 'equation');
  assert.equal(parsedBookAux.get('eq:定理5000')?.numberText, '50.100');
  assert.equal(parsedBookAux.get('eq:b4999')?.numberText, '50.99');
  assert.ok(ms < 500, `5,000-entry parseAuxLabels took ${ms.toFixed(1)}ms`);
});

await test('Suite A2: 100k-line book ghostLabels viewport scan at head, middle (L50000), and tail', () => {
  const labels = ghostLabels.normalizeAuxLabelMap(parsedBookAux);
  assert.equal(labels.size, 5000);

  for (const startLn of [1, 50000, 99940]) {
    const endLn = Math.min(bookDoc.lines, startLn + 60);
    const vp = [{ from: bookDoc.line(startLn).from, to: bookDoc.line(endLn).to }];
    const items = ghostLabels.collectVisibleGhostLabels(bookDoc, vp, { labels, visible: true });
    assert.ok(items.length >= 2 || startLn > 99900, `Expected visible ghost labels near line ${startLn}`);
    // Must NEVER emit fake labels from `% \label{eq:fake...}` or `\verb|\label{eq:verb...}|`
    for (const it of items) {
      assert.ok(it.text.startsWith('(') && it.text.endsWith(')'), `Expected formatted equation number, got ${it.text}`);
      assert.equal(it.kind, 'equation');
    }
  }

  // Verify CJK label line specifically renders `(1.50)`
  const cjkLineIdx = bookLines.findIndex((l) => l.includes('\\label{eq:定理50}')) + 1;
  assert.ok(cjkLineIdx > 0);
  const cjkLine = bookDoc.line(cjkLineIdx);
  const cjkVisible = ghostLabels.collectVisibleGhostLabels(bookDoc, [{ from: cjkLine.from, to: cjkLine.to }], { labels, visible: true });
  assert.equal(cjkVisible.length, 1);
  assert.equal(cjkVisible[0].text, '(1.50)');
});

await test('Suite A3: 100k-line book envRenameSync on nested align*/equation at line ~50,000 with 1-step Undo/Redo', () => {
  const targetLnIdx = bookLines.findIndex((l, i) => i > 50000 && l === '\\begin{align*}');
  assert.ok(targetLnIdx > 50000);
  const drv = makeStateDriver(bookDoc.toString(), [history(), envRenameSync.envRenameSyncExtension()]);
  const ln = drv.state.doc.line(targetLnIdx + 1);
  const starPos = ln.from + ln.text.indexOf('*');

  // Remove '*' from \begin{align*} -> must mirror \end{align*} to \end{align}
  drv.dispatch({
    changes: { from: starPos, to: starPos + 1, insert: '' },
    selection: EditorSelection.cursor(starPos),
    userEvent: 'delete.backward',
  });
  assert.equal(drv.state.doc.line(targetLnIdx + 1).text, '\\begin{align}');
  assert.equal(drv.state.doc.line(targetLnIdx + 4).text, '\\end{align}');

  // 1-step undo reverts both atomically
  assert.equal(undo(drv), true);
  assert.equal(drv.state.doc.line(targetLnIdx + 1).text, '\\begin{align*}');
  assert.equal(drv.state.doc.line(targetLnIdx + 4).text, '\\end{align*}');

  // 1-step redo reapplies both atomically
  assert.equal(redo(drv), true);
  assert.equal(drv.state.doc.line(targetLnIdx + 1).text, '\\begin{align}');
  assert.equal(drv.state.doc.line(targetLnIdx + 4).text, '\\end{align}');
});

await test('Suite A4: 100k-line book focus spotlight & preambleFoldField deep-edit stability', () => {
  const thmLnIdx = bookLines.findIndex((l, i) => i > 50000 && l.startsWith('\\begin{theorem}'));
  assert.ok(thmLnIdx > 50000);
  // Cursor on equation line inside theorem should group entire theorem cohesively
  const block = latexEditor.computeActiveParagraphBlock(bookDoc, thmLnIdx + 5);
  assert.equal(block.startLine, thmLnIdx + 1);
  assert.equal(block.endLine, thmLnIdx + 10);

  // preambleFoldField must keep cached PreambleRange object identity when editing line 95,000
  let st = EditorState.create({ doc: bookDoc, extensions: [manuscriptDecorations.preambleFoldField] });
  const initialRange = st.field(manuscriptDecorations.preambleFoldField).range;
  assert.ok(initialRange && initialRange.docClass === 'book' && initialRange.texProgram === 'xelatex');
  const deepPos = st.doc.line(95000).to;
  st = st.update({ changes: { from: deepPos, to: deepPos, insert: ' extra' } }).state;
  assert.equal(st.field(manuscriptDecorations.preambleFoldField).range, initialRange, 'Deep edit must not rescan preamble');
});

// ---------------------------------------------------------------------------
// SUITE B: Commented-out % \begin{equation}, \verb|\begin{equation}|, & Verbatim Traps
// ---------------------------------------------------------------------------

await test('Suite B1: % comments, \\%, \\\\%, \\\\label, \\verb, verbatim/lstlisting/minted traps across engines', () => {
  const trapLines = [
    '\\begin{equation}',
    '  % \\begin{equation}',
    '  % \\end{equation}',
    '  \\verb|\\begin{equation}\\end{equation}\\label{eq:inverb}|',
    '  \\verb*+\\end{equation}+',
    '  100\\% valid \\label{eq:real}',
    '  a \\\\% \\label{eq:afterbreakcomment}',
    '  a \\\\label{eq:escapedbs}',
    '  \\begin{verbatim}',
    '    \\end{equation}',
    '    \\label{eq:inverbatim}',
    '  \\end{verbatim}',
    '  \\begin{lstlisting}',
    '    \\end{equation}',
    '  \\end{lstlisting}',
    '  \\begin{minted}{tex}',
    '    \\end{equation}',
    '  \\end{minted}',
    '\\end{equation}',
  ];
  const doc = Text.of(trapLines);

  // 1. envRenameSync must match line 1 to line 19, ignoring all traps in lines 2..18
  const drv = makeStateDriver(doc.toString(), [history(), envRenameSync.envRenameSyncExtension()]);
  drv.dispatch({ changes: { from: 15, to: 15, insert: '*' }, selection: EditorSelection.cursor(16), userEvent: 'input.type' });
  assert.equal(drv.state.doc.line(1).text, '\\begin{equation*}');
  assert.equal(drv.state.doc.line(19).text, '\\end{equation*}');
  // Every trap line must remain 100% untouched
  for (let ln = 2; ln <= 18; ln++) {
    assert.equal(drv.state.doc.line(ln).text, trapLines[ln - 1], `Trap line ${ln} must not be mutated`);
  }

  // Backward rename from line 19 back to equation
  const endStar = drv.state.doc.line(19).from + drv.state.doc.line(19).text.indexOf('*');
  drv.dispatch({ changes: { from: endStar, to: endStar + 1, insert: '' }, selection: EditorSelection.cursor(endStar), userEvent: 'delete.backward' });
  assert.equal(drv.state.doc.line(1).text, '\\begin{equation}');
  assert.equal(drv.state.doc.line(19).text, '\\end{equation}');

  // 2. ghostLabels must only surface eq:real on line 6 (note: lines 10-12 inside verbatim are single-line scanned by ghostLabels; check line 6, 4, 7, 8)
  const auxMap = ghostLabels.normalizeAuxLabelMap({
    'eq:real': '1',
    'eq:inverb': '99',
    'eq:afterbreakcomment': '98',
    'eq:escapedbs': '97',
  });
  const vis = ghostLabels.collectVisibleGhostLabels(doc, [{ from: 0, to: doc.line(8).to }], { labels: auxMap, visible: true });
  assert.deepEqual(vis.map((x) => ({ line: x.lineNumber, text: x.text })), [{ line: 6, text: '(1)' }]);

  // 3. pointToCite.resolveLabelsAtSourceLine must ignore all trapped labels & resolve only eq:real
  const ptcAux = pointToCite.parseAuxLabels(['\\newlabel{eq:real}{{1}{1}{}{equation.1}{}}']);
  const cands = pointToCite.resolveLabelsAtSourceLine({
    sourceText: doc.toString(),
    filePath: 'trap.tex',
    lineNumber: 6,
    auxMap: ptcAux,
  });
  assert.deepEqual(cands.map((c) => c.key), ['eq:real']);

  // Clicking inside verbatim line 10 must return [] (not leak eq:inverbatim)
  const verbCands = pointToCite.resolveLabelsAtSourceLine({
    sourceText: doc.toString(),
    filePath: 'trap.tex',
    lineNumber: 11,
    auxMap: ptcAux,
  });
  assert.equal(verbCands.length, 0);
});

// ---------------------------------------------------------------------------
// SUITE C: Malformed .aux, CJK Labels, Unicode Math, Empty Files, CRLF vs LF
// ---------------------------------------------------------------------------

await test('Suite C1: Malformed/truncated .aux files, reversed @cref hints, CJK labels, and binary noise', () => {
  const nastyAux1 = [
    '% comment \\newlabel{eq:ignored}{{9}{1}{}{equation.9}{}}',
    '\\newlabel{eq:cut}{{1.2', // truncated!
    '\\newlabel{}{}',          // empty key & body
    '\\newlabel{onlyone}{{1}}', // missing page field (<2 fields)
    '\\newlabel{thm:定理1@cref}{{[theorem][1][]1.1}{[1][1][]2}}', // @cref BEFORE primary!
    '\\newlabel{eq:定理1}{{2.3}{4}{\\textbf{\\emph{能量恒等式}}}{equation.2.3}{}}',
    '\x00\x01garbage\xff\\newlabel{fig:实验_α}{{3}{5}{\\protect\\relax {图3}}{figure.3}{}}',
  ].join('\r\n');

  const nastyAux2 = [
    '\\newlabel{thm:定理1}{{1.1}{2}{主要定理}{custom.1.1}{}}',
  ].join('\r');

  const aux = pointToCite.parseAuxLabels([nastyAux1, nastyAux2]);
  assert.equal(aux.has('eq:ignored'), false);
  assert.equal(aux.has('eq:cut'), false);
  assert.equal(aux.has('onlyone'), false);
  assert.equal(aux.get('eq:定理1')?.numberText, '2.3');
  assert.equal(aux.get('eq:定理1')?.titleText, '能量恒等式');
  assert.equal(aux.get('eq:定理1')?.kind, 'equation');
  assert.equal(aux.get('fig:实验_α')?.numberText, '3');
  assert.equal(aux.get('fig:实验_α')?.kind, 'figure');
  // Reversed-order @cref across separate .aux files MUST upgrade thm:定理1 to theorem
  assert.equal(aux.get('thm:定理1')?.kind, 'theorem');

  // Feed directly into ghostLabels
  const norm = ghostLabels.normalizeAuxLabelMap(aux);
  assert.equal(ghostLabels.formatGhostLabelText('eq:定理1', norm.get('eq:定理1')), '(2.3)');
  assert.equal(ghostLabels.formatGhostLabelText('thm:定理1', norm.get('thm:定理1')), 'Thm 1.1');
  assert.equal(ghostLabels.formatGhostLabelText('fig:实验_α', norm.get('fig:实验_α')), 'Fig 3');
});

await test('Suite C2: Empty files, single-char files, CRLF vs LF parity across pure modules', () => {
  const emptyDoc = Text.of(['']);
  const aux = ghostLabels.normalizeAuxLabelMap({ 'eq:1': '1' });

  // Empty doc safety
  assert.deepEqual(ghostLabels.collectVisibleGhostLabels(emptyDoc, [{ from: 0, to: 0 }], { labels: aux, visible: true }), []);
  assert.equal(ghostLabels.buildGhostLabelDecorations(emptyDoc, [{ from: 0, to: 0 }], { labels: aux, visible: true }).size, 0);
  assert.equal(manuscriptDecorations.findPreambleRange(emptyDoc), null);
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(emptyDoc, 1), { startLine: 1, endLine: 1 });
  assert.deepEqual(diagQuickFix.computeErrorContextRange('', 1, 20), { from: 0, to: 0, startLine: 1, endLine: 1 });
  assert.deepEqual(diagQuickFix.computeErrorContextRange('', -99, 20), { from: 0, to: 0, startLine: 1, endLine: 1 });
  assert.deepEqual(diagQuickFix.computeErrorContextRange('', NaN, 20), { from: 0, to: 0, startLine: 1, endLine: 1 });
  assert.deepEqual(pointToCite.resolveLabelsAtSourceLine({ sourceText: '', filePath: 'e.tex', lineNumber: 1, auxMap: new Map() }), []);
  assert.equal(pointToCite.detectDocumentUsesCleveref(''), false);

  // CRLF vs LF equivalence
  const lfText = [
    '\\documentclass{article}',
    '\\usepackage{cleveref}',
    '\\begin{document}',
    '\\begin{equation}',
    '  \\mathbb{E}[X] = \\int_{\\mathbb{R}} x\\,d\\mu(x) \\label{eq:定理1}',
    '\\end{equation}',
    '\\end{document}',
  ].join('\n');
  const crlfText = lfText.replace(/\n/g, '\r\n');

  assert.equal(pointToCite.detectDocumentUsesCleveref(lfText), true);
  assert.equal(pointToCite.detectDocumentUsesCleveref(crlfText), true);

  const ptcAux = pointToCite.parseAuxLabels(['\\newlabel{eq:定理1}{{7}{2}{}{equation.7}{}}']);
  const candsLf = pointToCite.resolveLabelsAtSourceLine({ sourceText: lfText, filePath: 'a.tex', lineNumber: 5, auxMap: ptcAux });
  const candsCrlf = pointToCite.resolveLabelsAtSourceLine({ sourceText: crlfText, filePath: 'a.tex', lineNumber: 5, auxMap: ptcAux });
  assert.deepEqual(candsCrlf, candsLf);

  const ctxLf = diagQuickFix.computeErrorContextRange(lfText, 5, 2);
  const ctxCrlf = diagQuickFix.computeErrorContextRange(crlfText, 5, 2);
  assert.equal(ctxLf.startLine, ctxCrlf.startLine);
  assert.equal(ctxLf.endLine, ctxCrlf.endLine);
  assert.equal(
    crlfText.slice(ctxCrlf.from, ctxCrlf.to).replace(/\r\n/g, '\n'),
    lfText.slice(ctxLf.from, ctxLf.to),
  );

  // Preflight CRLF vs LF parity
  const pfLf = preflightAnalyzer.analyzeManuscriptPreflight({ texSource: lfText });
  const pfCrlf = preflightAnalyzer.analyzeManuscriptPreflight({ texSource: crlfText });
  assert.equal(pfLf.stats.equations, pfCrlf.stats.equations);
  assert.equal(pfLf.stats.labels, pfCrlf.stats.labels);
  assert.equal(pfLf.issues.length, pfCrlf.issues.length);

  // Table editor CRLF clipboard & Unicode math escaping
  const clip = tableEditor.parseSpreadsheetClipboard('Method\tScore\r\n$\\alpha$-Net\t99.5%\r\nBaseline_1\t95.0%');
  assert.ok(clip && clip.length === 3 && clip[0].length === 2);
  assert.equal(tableEditor.escapeLatexCell('$\\alpha$-Net_1 50% & #1'), '$\\alpha$-Net\\_1 50\\% \\& \\#1');
});

// ---------------------------------------------------------------------------
// SUITE D: Optical Diff Worker, Optical Stage & Rapid Zoom/Scroll Oscillation Bursts
// ---------------------------------------------------------------------------

await test('Suite D1: opticalDiffWorker rejects zero/negative/NaN/Infinity/huge/mismatched buffers & handles unaligned views', () => {
  const tiny = new Uint8ClampedArray(4).fill(255);
  const zero = new Uint8ClampedArray(0);

  // Invalid dimensions MUST return empty array / onionError without throwing
  const badDims = [
    [zero, zero, 0, 0],
    [zero, zero, 0, 10],
    [zero, zero, 10, 0],
    [tiny, tiny, -1, 1],
    [tiny, tiny, NaN, 1],
    [tiny, tiny, Infinity, 1],
    [tiny, tiny, 1.5, 1],
    [tiny, tiny, 1_000_000, 1_000_000],
    [tiny, new Uint8ClampedArray(8), 1, 1],
  ];
  for (const [a, b, w, h] of badDims) {
    assert.equal(opticalDiffWorker.validRgbaPair(a, b, w, h), false);
    assert.equal(opticalDiffWorker.computeOnionDiff(a, b, w, h).length, 0);
    const res = opticalDiffWorker.processOpticalOnionRequest({
      type: 'onion', reqId: 1, pageNum: 1, gen: 1, width: w, height: h, nightMode: false,
      beforeBuffer: a.slice().buffer, afterBuffer: b.slice().buffer,
    });
    assert.equal(res.response.type, 'onionError');
    assert.equal(res.transfer.length, 0);
  }

  // 1x1 minimum valid pixel: added ink (white -> black)
  const w1 = new Uint8ClampedArray([255, 255, 255, 255]);
  const b1 = new Uint8ClampedArray([0, 0, 0, 255]);
  const diff1 = opticalDiffWorker.computeOnionDiff(w1, b1, 1, 1, { nightMode: false });
  assert.equal(diff1.length, 4);
  assert.ok(diff1[2] > diff1[0], 'Added ink in light mode must tint sapphire blue');

  // Unaligned byteOffset subarray (byteOffset % 4 !== 0) must produce bit-identical output
  const rawBuf = new ArrayBuffer(16 * 12 * 4 + 3);
  const unalignedA = new Uint8ClampedArray(rawBuf, 1, 16 * 12 * 4);
  const rawBuf2 = new ArrayBuffer(16 * 12 * 4 + 3);
  const unalignedB = new Uint8ClampedArray(rawBuf2, 3, 16 * 12 * 4);
  unalignedA.fill(255);
  unalignedB.fill(255);
  for (let i = 0; i < 40; i += 4) { unalignedA[i] = 10; unalignedA[i + 1] = 10; unalignedA[i + 2] = 10; }
  for (let i = 64; i < 104; i += 4) { unalignedB[i] = 20; unalignedB[i + 1] = 20; unalignedB[i + 2] = 20; }

  const outUnaligned = new Uint8ClampedArray(new ArrayBuffer(16 * 12 * 4 + 2), 2, 16 * 12 * 4);
  opticalDiffWorker.paintOnion(unalignedA, unalignedB, outUnaligned, { nightMode: true, lumaThreshold: 0 });
  const outAligned = opticalDiffWorker.computeOnionDiff(unalignedA.slice(), unalignedB.slice(), 16, 12, { nightMode: true, lumaThreshold: 0 });
  assert.deepEqual(outUnaligned, outAligned, 'Unaligned subarray output must match aligned output bit-for-bit');
});

await test('Suite D2: pdfOpticalStage analyzeRgbaDiff band cap (<= 18) & 50-cycle rapid mode/worker stress', () => {
  // Invalid dims report full change gracefully
  const bad = pdfOpticalStage.analyzeRgbaDiff(new Uint8ClampedArray(0), new Uint8ClampedArray(0), 0, 0);
  assert.equal(bad.hasChanges, true);
  assert.equal(bad.changedRatio, 1);

  // 40 separate alternating changed stripes on a 64x200 image MUST coalesce to <= 18 bands
  const w = 64, h = 200;
  const oldPx = new Uint8ClampedArray(w * h * 4).fill(255);
  const newPx = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let stripe = 0; stripe < 40; stripe++) {
    const y = stripe * 5;
    for (let x = 4; x < 30; x++) {
      const idx = (y * w + x) * 4;
      newPx[idx] = 0; newPx[idx + 1] = 0; newPx[idx + 2] = 0;
    }
  }
  const rep = pdfOpticalStage.analyzeRgbaDiff(oldPx, newPx, w, h, { mergeGapRows: 1, minChangedPixelsPerRow: 2 });
  assert.equal(rep.hasChanges, true);
  assert.ok(rep.changedBands.length > 0 && rep.changedBands.length <= 18, `Expected <= 18 bands, got ${rep.changedBands.length}`);

  // Identical image -> zero changes
  const same = pdfOpticalStage.analyzeRgbaDiff(oldPx, oldPx, w, h);
  assert.equal(same.hasChanges, false);
  assert.equal(same.changedRatio, 0);
  assert.equal(same.changedBands.length, 0);

  // Edge options: maxSnapshots: 0 and NaN must never throw
  const s0 = new pdfOpticalStage.PdfOpticalStage({ maxSnapshots: 0 });
  s0.capturePreviousBuild('/tmp/a.pdf', [], 5);
  assert.equal(s0.hasSnapshotForPage(1), false);
  s0.destroy();

  const sNaN = new pdfOpticalStage.PdfOpticalStage({ maxSnapshots: NaN });
  sNaN.setCurrentPageCount(0);
  assert.deepEqual(sNaN.getBuildDelta(), { hasPrevBuild: false, prevNumPages: 0, curNumPages: 0, pageDelta: 0, changedPages: [] });
  sNaN.destroy();

  // 50-cycle rapid mode oscillation (blink / onion / split / stale out-of-order worker drops / worker crash fallback)
  const makeMiniEl = (tag) => {
    const classes = new Set();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      style: {},
      children,
      parentNode: null,
      ownerDocument: null,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 }),
      appendChild(c) { c.parentNode = this; children.push(c); return c; },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
    };
    return el;
  };
  const makeMiniCanvas = (doc, cw, ch, fill) => {
    const c = makeMiniEl('canvas');
    c.ownerDocument = doc;
    c._w = cw; c._h = ch;
    c._px = new Uint8ClampedArray(cw * ch * 4).fill(fill);
    Object.defineProperty(c, 'width', { get: () => c._w, set: (v) => { c._w = Math.max(0, Math.trunc(v)); c._px = new Uint8ClampedArray(c._w * c._h * 4); } });
    Object.defineProperty(c, 'height', { get: () => c._h, set: (v) => { c._h = Math.max(0, Math.trunc(v)); c._px = new Uint8ClampedArray(c._w * c._h * 4); } });
    const ctx = {
      fillStyle: '#fff',
      fillRect() { c._px.fill(255); },
      clearRect() { c._px.fill(0); },
      drawImage(src) { if (src._px && src._px.length === c._px.length) c._px.set(src._px); },
      getImageData(_x, _y, gw, gh) { return { width: gw, height: gh, data: new Uint8ClampedArray(c._px) }; },
      createImageData(gw, gh) { return { width: gw, height: gh, data: new Uint8ClampedArray(gw * gh * 4) }; },
      putImageData(img) { c._px = new Uint8ClampedArray(img.data); },
    };
    c.getContext = () => ctx;
    return c;
  };

  const miniWin = { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  const miniDoc = {
    defaultView: miniWin,
    createElement(tag) {
      if (tag === 'canvas') return makeMiniCanvas(miniDoc, 0, 0, 255);
      const e = makeMiniEl(tag);
      e.ownerDocument = miniDoc;
      return e;
    },
  };

  let msgCb = null;
  let errCb = null;
  let workerJobs = [];
  let terminated = 0;
  const mockWorker = {
    postMessage(msg, transfer) { workerJobs.push({ msg, transfer }); },
    addEventListener(t, fn) { if (t === 'message') msgCb = fn; if (t === 'error') errCb = fn; },
    removeEventListener(t, fn) { if (t === 'message' && msgCb === fn) msgCb = null; if (t === 'error' && errCb === fn) errCb = null; },
    terminate() { terminated++; },
  };
  const stage = new pdfOpticalStage.PdfOpticalStage({
    isReduceMotion: () => true,
    isNightMode: () => false,
    createWorker: () => mockWorker,
  });

  const wrap = miniDoc.createElement('div');
  const prevCv = makeMiniCanvas(miniDoc, 16, 16, 255);
  const curCv = makeMiniCanvas(miniDoc, 16, 16, 40);
  stage.capturePreviousBuild('/tmp/stress.pdf', [{ pageNum: 1, canvas: prevCv, hydrated: true }], 1);
  stage.setCurrentPageCount(1);
  const pageView = [{ pageNum: 1, wrap, canvas: curCv, hydrated: true }];

  for (let i = 0; i < 50; i++) {
    stage.setOnionDiffMode(true, pageView);
    stage.setBlinkMode(i % 2 === 0, pageView);
    stage.setBlinkMode(false, pageView);
    stage.setSplitCompareMode(i % 3 === 0, pageView, 0.25 + (i % 5) * 0.12);
    stage.setSplitCompareMode(false, pageView);
  }
  // Deliver stale first worker reply after 50 oscillations -> must be ignored cleanly
  stage.setOnionDiffMode(true, pageView);
  assert.ok(workerJobs.length >= 2);
  const staleResp = opticalDiffWorker.processOpticalOnionRequest(workerJobs[0].msg).response;
  msgCb?.({ data: staleResp });
  // Simulate fatal worker error -> must terminate worker and fall back synchronously without throwing
  errCb?.({ type: 'error' });
  assert.equal(terminated, 1);
  stage.setCurrentPageCount(0);
  assert.equal(stage.getBuildDelta().curNumPages, 0);
  stage.destroy();
});

await test('Suite D3: pdfViewer rapid 500-tick zoom/scroll oscillation burst preserves exact cursor anchor (< 1e-9 drift)', () => {
  const {
    PDF_MIN_ZOOM_SCALE,
    PDF_MAX_ZOOM_SCALE,
    clampPdfZoomScale,
    computeWheelZoomFactor,
    computeCursorAnchoredTransform,
    computeCommitAnchoredScroll,
  } = pdfViewer;

  // Extreme / hostile inputs
  assert.equal(clampPdfZoomScale(NaN), 1.0);
  assert.equal(clampPdfZoomScale(Infinity), 1.0);
  assert.equal(clampPdfZoomScale(-Infinity), 1.0);
  assert.equal(clampPdfZoomScale(-100), PDF_MIN_ZOOM_SCALE);
  assert.equal(clampPdfZoomScale(999), PDF_MAX_ZOOM_SCALE);
  assert.equal(computeWheelZoomFactor(NaN, 0), 1);
  assert.equal(computeWheelZoomFactor(0, 0), 1);

  // 500-tick oscillating zoom-in / zoom-out burst at arbitrary pointer coordinates
  const stageOffsetX = 32, stageOffsetY = 66, scrollLeft0 = 140, scrollTop0 = 2400;
  const anchorLocalX = 412.7, anchorLocalY = 2680.3;
  const vpX = stageOffsetX - scrollLeft0 + anchorLocalX;
  const vpY = stageOffsetY - scrollTop0 + anchorLocalY;

  let ratio = 1, tx = 0, ty = 0;
  let scale = 1.0;
  for (let tick = 0; tick < 500; tick++) {
    const deltaY = tick % 7 < 4 ? -120 : 120; // asymmetric rapid oscillation
    const factor = computeWheelZoomFactor(deltaY, tick % 3 === 0 ? 1 : 0);
    const nextScale = clampPdfZoomScale(scale * factor);
    const nextRatio = nextScale / 1.0;
    const out = computeCursorAnchoredTransform({
      oldRatio: ratio,
      newRatio: nextRatio,
      oldTx: tx,
      oldTy: ty,
      vpX,
      vpY,
      stageOffsetX,
      stageOffsetY,
      scrollLeft: scrollLeft0,
      scrollTop: scrollTop0,
    });
    ratio = out.ratio; tx = out.tx; ty = out.ty; scale = nextScale;

    assert.ok(Number.isFinite(tx) && Number.isFinite(ty) && Number.isFinite(ratio));
    const visX = stageOffsetX - scrollLeft0 + tx + ratio * anchorLocalX;
    const visY = stageOffsetY - scrollTop0 + ty + ratio * anchorLocalY;
    assert.ok(Math.abs(visX - vpX) < 1e-8, `Tick ${tick} X drift: ${Math.abs(visX - vpX)}`);
    assert.ok(Math.abs(visY - vpY) < 1e-8, `Tick ${tick} Y drift: ${Math.abs(visY - vpY)}`);
  }

  // Commit scroll clamping on degenerate zero/negative maxScroll
  const deg = computeCommitAnchoredScroll({
    pageContentLeft: 32, pageContentTop: 66, newPageWidth: 595, newPageHeight: 842,
    fracX: 0.5, fracY: 0.5, vpX: -500, vpY: 99999, maxScrollLeft: 0, maxScrollTop: -10,
  });
  assert.equal(deg.scrollLeft, 0);
  assert.equal(deg.scrollTop, 0);
});

// ---------------------------------------------------------------------------
// SUITE E: Malicious / Weird BibTeX, arXiv / DOI Strings, XSS & Malformed XML/JSON
// ---------------------------------------------------------------------------

await test('Suite E1: diagQuickFix XSS escaping, Chinese period sanitization, and pathological error logs', () => {
  const prevDoc = globalThis.document;
  const makeEl = (tag) => {
    const classes = new Set();
    const children = [];
    return {
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute() {},
      appendChild(c) { children.push(c); return c; },
      remove() {},
      addEventListener() {},
      _children: children,
    };
  };
  globalThis.document = { createElement: makeEl };
  try {
    const hostEl = makeEl('div');
    const ctrl = new diagQuickFix.DiagQuickFixController(hostEl, {
      getLang: () => 'zh',
      isFocusMode: () => false,
      canUseAiFix: () => true,
      onJumpToDiagnostic: () => {},
      onFixWithAi: () => {},
    });

    const xssPayload = `Package evil Error: <img src=x onerror="alert(1)"><script>pwn()</script> 错误说明。。`;
    const translated = diagQuickFix.translateTexDiagnostic({ file: 'a.tex', line: 12, message: xssPayload }, 'zh');
    assert.equal(translated.title.includes('。'), false, 'Chinese period must be stripped from translated title');
    assert.equal(translated.hint.includes('。'), false, 'Chinese period must be stripped from translated hint');

    ctrl.showErrors([{ file: 'a.tex', line: 12, severity: 'error', message: xssPayload }]);
    const card = hostEl._children[0];
    assert.ok(card.innerHTML.includes('&lt;img'), 'HTML tags must be escaped in diagQuickFix');
    assert.equal(card.innerHTML.includes('<img'), false, 'Raw <img tag must never appear in innerHTML');
    assert.equal(card.innerHTML.includes('<script'), false, 'Raw <script tag must never appear in innerHTML');

    // Oversized 10KB error message must be compacted cleanly
    const hugeMsg = 'Undefined control sequence \\' + 'a'.repeat(10000);
    const t = diagQuickFix.translateTexDiagnostic({ file: 'x.tex', line: NaN, message: hugeMsg }, 'en');
    assert.equal(t.line, 0);
    assert.ok(t.rawMessage.length <= 240);
  } finally {
    globalThis.document = prevDoc;
  }
});

await test('Suite E2: bibLookup rejects hostile identifiers, malformed XML/HTML/JSON, and survives failing transports', async () => {
  // Hostile / invalid identifiers must return null
  const invalidIds = [
    '',
    '   ',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://evil.com/arxiv.org/abs/2401.12345',
    '10.1145/foo\nbar',
    '10.1145/foo<script>alert(1)</script>',
    '10.1145/foo"onclick=alert(1)',
    '2413.12345', // invalid month 13
    '2400.12345', // invalid month 00
    '0601.12345', // pre-2007 modern format
    'notanarchive/9901001',
    'x'.repeat(10000),
  ];
  for (const raw of invalidIds) {
    assert.equal(bibLookup.parseIdentifier(raw), null, `Expected null for invalid identifier: ${raw.slice(0, 40)}`);
  }

  // Valid edge identifiers
  assert.equal(bibLookup.parseIdentifier('<https://doi.org/10.1000/xyz123>')?.kind, 'doi');
  assert.equal(bibLookup.parseIdentifier('https://doi.org/10.1000/xyz123.')?.doi, '10.1000/xyz123');
  assert.equal(bibLookup.parseIdentifier('https://arxiv.org/pdf/2401.12345v2.pdf?download=1#page=2')?.id, '2401.12345v2');
  assert.equal(bibLookup.parseIdentifier('math.PR/0601234v2')?.kind, 'arxiv');

  // Malformed XML responses -> return null cleanly
  assert.equal(bibLookup.parseArxivAtomXml(''), null);
  assert.equal(bibLookup.parseArxivAtomXml('<feed><entry><title>Truncated'), null);
  assert.equal(bibLookup.parseArxivAtomXml('<feed><entry><title>Error</title><id>http://arxiv.org/abs/2401.12345</id><author><name>X</name></author></entry></feed>'), null);
  assert.equal(bibLookup.parseArxivAtomXml('<feed><entry><title>No Authors</title><id>http://arxiv.org/abs/2401.12345</id></entry></feed>'), null);

  // XML with HTML/script entities decodes cleanly & deterministic key strips non-ASCII/HTML tokens
  const xssXml = `<feed><entry><id>http://arxiv.org/abs/2401.99999v1</id><published>2024-05-01T00:00:00Z</published><title>&lt;script&gt;alert(1)&lt;/script&gt; Quantum &amp; Bounds</title><author><name>O'Connor &lt;b&gt;</name></author></entry></feed>`;
  const xssBib = bibLookup.arxivAtomXmlToBibtex(xssXml, '2401.99999v1');
  assert.ok(xssBib);
  assert.match(xssBib.key, /^[A-Za-z0-9]+$/, `Cite key must stay strict alphanumeric: ${xssBib.key}`);

  // Malformed BibTeX / HTML 502 / JSON 404 -> null cleanly
  assert.equal(bibLookup.normalizeFetchedBibtex(''), null);
  assert.equal(bibLookup.normalizeFetchedBibtex('<html><body>502 Bad Gateway</body></html>'), null);
  assert.equal(bibLookup.normalizeFetchedBibtex('{"status":"error","message":"Resource not found"}'), null);
  assert.equal(bibLookup.normalizeFetchedBibtex('@article{unclosed, title={Missing end brace'), null);

  // Nested braces in valid single-line CrossRef BibTeX
  const nested = bibLookup.normalizeFetchedBibtex(
    '@article{Knuth1984, title={The {TeX}book and {L}^2 Spaces}, author={Donald E. Knuth}, year={1984}}',
  );
  assert.ok(nested);
  assert.equal(nested.key, 'Knuth1984');
  assert.equal(nested.title, 'The {TeX}book and {L}^2 Spaces');
  assert.equal(nested.year, '1984');

  // Failing / throwing transports must never reject unhandled
  const failRes = await bibLookup.lookupBibtexByIdentifier('10.1145/3292500.3330701', {
    invokeBibHttp: async () => { throw new Error('network down'); },
  });
  assert.equal(failRes.ok, false);

  const arxivFail = await bibLookup.lookupBibtexByIdentifier('2401.12345', {
    invokeBibHttp: async () => ({ ok: true, body: '<html>Bad Gateway</html>' }),
    fetchText: async () => { throw new Error('CORS blocked'); },
  });
  assert.equal(arxivFail.ok, false);
});

// ---------------------------------------------------------------------------
// SUITE F: LiquidGlass Adversarial Mutation Storm
// ---------------------------------------------------------------------------

await test('Suite F1: liquidGlass collectLiquidGlassMutationTargets survives 2,000-record hostile DOM storm in O(n)', () => {
  const makeNode = (nodeType, classes = [], parent = null, connected = true) => {
    const set = new Set(classes);
    const node = {
      nodeType,
      isConnected: connected,
      parentElement: parent,
      children: [],
      get childElementCount() { return this.children.length; },
      classList: { contains: (c) => set.has(c), add: (c) => set.add(c), remove: (c) => set.delete(c) },
      matches(sel) {
        return sel.split(',').some((p) => {
          const cs = p.trim().split('.').filter(Boolean);
          return cs.length > 0 && cs.every((c) => set.has(c));
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.nodeType === 1 && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) { if (cur === this) return true; cur = cur.parentElement; }
        return false;
      },
      querySelectorAll(sel) {
        const out = [];
        for (const ch of this.children) {
          if (ch.nodeType === 1 && ch.matches(sel)) out.push(ch);
          if (ch.children?.length) out.push(...ch.querySelectorAll(sel));
        }
        return out;
      },
    };
    return node;
  };

  const cmContent = makeNode(1, ['cm-content']);
  const cmLine = makeNode(1, ['cm-line'], cmContent);
  const pdfText = makeNode(1, ['pdf-text-layer']);
  const textNode = makeNode(3, [], cmLine);
  const detachedPopover = makeNode(1, ['popover'], null, false);
  const liveQuickFix = makeNode(1, ['tl-diag-quickfix'], null, true);
  const tracked = new Set([detachedPopover]);

  const records = [];
  for (let i = 0; i < 1000; i++) {
    records.push({ type: 'attributes', target: null, attributeName: 'class' });
    records.push({ type: 'attributes', target: textNode, attributeName: 'class' });
    records.push({ type: 'childList', target: cmContent, addedNodes: [makeNode(1, ['cm-line'], cmContent)], removedNodes: [] });
    records.push({ type: 'childList', target: pdfText, addedNodes: [makeNode(1, [], pdfText)], removedNodes: [] });
  }
  records.push({ type: 'childList', target: makeNode(1, ['shell']), addedNodes: [liveQuickFix], removedNodes: [detachedPopover] });

  const t0 = performance.now();
  const { toSync, removed } = liquidGlass.collectLiquidGlassMutationTargets(records, tracked);
  const ms = performance.now() - t0;

  assert.equal(toSync.size, 1);
  assert.equal(toSync.has(liveQuickFix), true);
  assert.equal(removed.size, 1);
  assert.equal(removed.has(detachedPopover), true);
  assert.ok(ms < 50, `4,001-record mutation filter took ${ms.toFixed(2)}ms`);
});

// ---------------------------------------------------------------------------
// SUITE G: Graceful Auto-Detected Wave 2 / Wave 3 Modules
// ---------------------------------------------------------------------------

if (mathCraft) {
  await test('Suite G1 [Wave 2]: mathCraft computeDelimiterJumpOut & computeMathShiftEnter adversarial checks', () => {
    const doc = Text.of([
      '\\begin{align}',
      '  f(x) &= \\left(a + b\\right) % comment )',
      '\\end{align}',
      '  \\frac{1}{2}',
    ]);
    const ln2 = doc.line(2);
    const beforeRight = ln2.from + ln2.text.indexOf('\\right)');
    assert.equal(mathCraft.computeDelimiterJumpOut(doc, beforeRight), beforeRight + '\\right)'.length);
    // Inside comment -> must NOT jump
    const inComment = ln2.from + ln2.text.indexOf(')', ln2.text.indexOf('%'));
    assert.equal(mathCraft.computeDelimiterJumpOut(doc, inComment), null);
    // Shift+Enter inside align inserts \\ and aligns with &=
    const edit = mathCraft.computeMathShiftEnter(doc, ln2.from + ln2.text.indexOf(' %'));
    assert.ok(edit && edit.envName === 'align');
  });
} else {
  optionalSkipped++;
  console.log('  SKIP  Suite G1 [Wave 2]: src/editor/mathCraft.ts not present on this commit (will auto-run when merged)');
}

if (typeof ghostLabels.collectVisibleUnresolvedRefs === 'function') {
  await test('Suite G2 [Wave 2]: ghostLabels collectVisibleUnresolvedRefs adversarial checks', () => {
    const doc = Text.of([
      '\\label{eq:定理1}',
      'See \\eqref{eq:定理1}, \\cref{eq:定理1, eq:missing}, and % \\ref{eq:commented}',
      'Also \\verb|\\ref{eq:inverb}|.',
    ]);
    const docLabels = ghostLabels.extractDocLabelSet(doc);
    assert.equal(docLabels.has('eq:定理1'), true);
    const aux = ghostLabels.normalizeAuxLabelMap({ 'eq:定理1': '1' });
    const unresolved = ghostLabels.collectVisibleUnresolvedRefs(
      doc,
      [{ from: 0, to: doc.length }],
      { labels: aux, docLabels, visible: true },
    );
    assert.deepEqual(unresolved.map((u) => u.key), ['eq:missing']);
  });
} else {
  optionalSkipped++;
  console.log('  SKIP  Suite G2 [Wave 2]: ghostLabels.collectVisibleUnresolvedRefs not present on this commit (will auto-run when merged)');
}

if (typeof tableEditor.parseDelimitedTable === 'function') {
  await test('Suite G3 [Wave 3]: tableEditor parseDelimitedTable & booktabs escaping adversarial checks', () => {
    const res = tableEditor.parseDelimitedTable('Model,Acc (%),Loss\nOurs_1,98.4,0.12\nBase & Co,91.0,0.45');
    assert.ok(res, 'parseDelimitedTable must parse valid 3x3 CSV');
    if (Array.isArray(res)) {
      assert.equal(res.length, 3);
      assert.equal(res[0].length, 3);
    } else if (typeof res === 'object') {
      const rows = Array.isArray(res.rows) ? res.rows : [];
      const headers = Array.isArray(res.headers) ? res.headers : null;
      const totalRows = headers ? rows.length + (rows.length === 2 ? 1 : 0) : rows.length;
      assert.ok(
        totalRows >= 3 && (rows[0]?.length === 3 || headers?.length === 3),
        `Unexpected parseDelimitedTable shape: ${JSON.stringify(res).slice(0, 120)}`,
      );
    } else {
      assert.fail(`Unexpected parseDelimitedTable return type: ${typeof res}`);
    }
  });
} else {
  optionalSkipped++;
  console.log('  SKIP  Suite G3 [Wave 3]: tableEditor.parseDelimitedTable not present on this commit (will auto-run when merged)');
}

if (typeof pdfViewer.computeCappedRenderDpr === 'function' && typeof pdfViewer.buildPredictivePageOrder === 'function') {
  await test('Suite G4 [Wave 2]: pdfViewer computeCappedRenderDpr & buildPredictivePageOrder adversarial checks', () => {
    const dpr = pdfViewer.computeCappedRenderDpr(4000, 4000, 3);
    assert.ok(Math.floor(4000 * dpr) * Math.floor(4000 * dpr) <= pdfViewer.MAX_PAGE_CANVAS_PIXELS);
    assert.deepEqual(pdfViewer.buildPredictivePageOrder(5, 3, 4, 1), []);
    assert.deepEqual(pdfViewer.buildPredictivePageOrder(1, 5, 3, 1).slice(0, 3), [3, 4, 5]);
    assert.deepEqual(pdfViewer.buildPredictivePageOrder(1, 5, 3, -1).slice(0, 3), [3, 2, 1]);
  });
} else {
  optionalSkipped++;
  console.log('  SKIP  Suite G4 [Wave 2]: pdfViewer Wave 2 helpers not present on this commit (will auto-run when merged)');
}

if (hoverPeek) {
  await test('Suite G5: hoverPeek pickRefLabelAtColumn, resolveLabelInText & parseBibPeekEntries edge cases', () => {
    const line = 'See \\cref{eq:定理1, eq:two} and \\eqref{eq:three}.';
    const hit1 = hoverPeek.pickRefLabelAtColumn(line, line.indexOf('定理'));
    assert.equal(hit1?.label, 'eq:定理1');
    const hit2 = hoverPeek.pickRefLabelAtColumn(line, line.indexOf('eq:two') + 2);
    assert.equal(hit2?.label, 'eq:two');
    // Commented \label must be skipped in resolveLabelInText
    const docTxt = '% \\label{eq:x}\n\\begin{equation}\n  a = b \\label{eq:x}\n\\end{equation}';
    const target = hoverPeek.resolveLabelInText(docTxt, 'eq:x', 'm.tex');
    assert.equal(target?.line, 3);
    assert.equal(target?.kind, 'equation');
  });
}

if (workspaceMemory) {
  await test('Suite G6: workspaceMemory path normalization, LRU/size cap, corrupt store resilience & flush', async () => {
    const prevWin = globalThis.window;
    globalThis.window = {
      setTimeout: () => 1,
      clearTimeout() {},
    };
    try {
      // Case-insensitive & slash-insensitive Windows key normalization
      assert.equal(
        workspaceMemory.normalizeProjectKey('C:/Papers/Main.tex'),
        workspaceMemory.normalizeProjectKey('c:\\papers\\main.tex'),
      );

      // Corrupt store.readJson returning non-object / throwing must not crash
      const corruptBridge = {
        async invoke(method) {
          if (method === 'store.readJson') throw new Error('corrupt JSON');
          return { ok: true };
        },
      };
      const mgr1 = new workspaceMemory.WorkspaceMemoryManager(corruptBridge);
      await mgr1.load();
      assert.equal(mgr1.get('C:\\Papers\\Main.tex'), null);

      // Eviction cap past 70 distinct files & flush serialization
      let lastWritten = null;
      const writeBridge = {
        async invoke(method, params) {
          if (method === 'store.readJson') return { exists: false };
          if (method === 'store.writeJson') { lastWritten = params.data; return { ok: true }; }
          return {};
        },
      };
      const mgr2 = new workspaceMemory.WorkspaceMemoryManager(writeBridge);
      await mgr2.load();
      mgr2.patch('', { cursorLine: 5 }); // empty path ignored
      for (let i = 0; i < 75; i++) {
        mgr2.patch(`C:\\Book\\ch_${i}.tex`, { cursorLine: i + 1, pdfPage: (i % 10) + 1 });
      }
      await mgr2.flush();
      assert.ok(lastWritten && lastWritten.projects);
      const count = Object.keys(lastWritten.projects).length;
      assert.ok(count <= 64, `WorkspaceMemory must bound entries <= 64, got ${count}`);
      assert.equal(mgr2.get('c:/book/ch_74.tex')?.cursorLine, 75);
    } finally {
      globalThis.window = prevWin;
    }
  });
} else {
  optionalSkipped++;
  console.log('  SKIP  Suite G6 [Wave 3]: src/features/collaboration/workspaceMemory.ts not present on this commit (will auto-run when merged)');
}

// ---------------------------------------------------------------------------
// SUITE I–S: Wave 3 Platform, Academic, Formatting & Craft Adversarial Suites
// ---------------------------------------------------------------------------

if (latexFormatter) {
  await test('Suite I [Wave 3]: latexFormatter alignment, verbatim/CRLF preservation, CJK widths, & strict idempotency', () => {
    const crlfDoc = [
      '\\documentclass{article}',
      '\\begin{document}',
      '% \\begin{verbatim}',
      '\\begin{equation}x=1\\end{equation}',
      '\\begin{align*}',
      'a &= 1 \\\\[4pt]',
      '\\text{定理一} &= 2 + 3 % trailing comment',
      '&= 5',
      '\\end{align*}',
      '\\begin{tabular}{lll}',
      '\\multicolumn{2}{c}{Header} & Val \\\\',
      '\\verb|a&b| & x \\& y & 10 \\\\',
      '\\end{tabular}',
      '\\begin{verbatim*}',
      '    keep   exact\tspaces & % \\begin{align}',
      '\\end{verbatim*}',
      '\\begin{minted}{python}',
      '    def f(x):  return x & 1',
      '\\end{minted}',
      '\\end{document}',
    ].join('\r\n') + '\r\n';

    const out1 = latexFormatter.formatLatexBuiltin(crlfDoc, { indentWidth: 2, alignColumns: true });
    const out2 = latexFormatter.formatLatexBuiltin(out1, { indentWidth: 2, alignColumns: true });
    assert.equal(out1, out2, 'Formatter must be strictly idempotent');
    assert.ok(out1.includes('\r\n') && !/(?<!\r)\n/.test(out1), 'CRLF line endings must be preserved');
    assert.ok(out1.endsWith('\r\n'), 'Trailing newline must be preserved');
    assert.ok(out1.includes('    keep   exact\tspaces & % \\begin{align}'), 'verbatim* body must stay byte-for-byte intact');
    assert.ok(out1.includes('    def f(x):  return x & 1'), 'minted body must stay byte-for-byte intact');
    assert.ok(out1.includes('\\begin{document}\r\n'), '\\begin{document} must remain at indent 0');
    assert.ok(out1.includes('  \\verb|a&b|'), '\\verb|a&b| must not be split on inner &');

    // Unclosed verbatim at EOF, empty input, and NaN/Infinity indentWidth must never throw
    assert.equal(latexFormatter.formatLatexBuiltin(''), '');
    const unclosed = '\\begin{verbatim}\n  raw   text\n';
    assert.equal(latexFormatter.formatLatexBuiltin(unclosed, { indentWidth: NaN }), unclosed);
    assert.equal(latexFormatter.formatLatexBuiltin('\\begin{equation}\nx=1\n\\end{equation}', { indentWidth: Infinity }), '\\begin{equation}\n  x=1\n\\end{equation}');
  });
}

if (wordCount) {
  await test('Suite J [Wave 3]: wordCount prose/caption/math separation, comment/verbatim traps & incremental parity', () => {
    const doc = [
      '% !TEX program = xelatex',
      '% \\begin{document}',
      '\\documentclass{article}',
      '\\newcommand{\\ignored}{preamble words not counted}',
      '\\begin{document}',
      '% \\begin{verbatim}',
      '\\section{Spectral Bounds}',
      'Here are \\textbf{four} prose-words and 中文测试，。\\label{sec:one} \\eqref{eq:one} \\cite{Vaswani2017}.',
      'Inline math $x + y = z$ and \\(a^2\\) plus \\verb|%| and \\href{https://example.com}{two words}.',
      '\\begin{equation}',
      '  E = mc^2',
      '\\end{equation}',
      '\\begin{subequations}',
      '  \\begin{align}',
      '    a &= b \\\\ c &= d',
      '  \\end{align}',
      '\\end{subequations}',
      '\\begin{figure}[htbp]',
      '  \\caption[Short ignored]{Caption has three words and 标题}',
      '\\end{figure}',
      '\\begin{verbatim}',
      '  verbatim words must not be counted',
      '\\end{verbatim}',
      '\\end{document}',
      'Trailing text after end document must be ignored.',
    ].join('\r\n');

    const res = wordCount.computeLatexWordCount(doc);
    assert.equal(res.prose.cjkChars, 4, 'Must count 4 CJK Han chars and exclude CJK punctuation ，。');
    assert.equal(res.captions.words, 5, 'Must count caption prose words while ignoring [Short ignored]');
    assert.equal(res.captions.cjkChars, 2, 'Must count caption CJK chars');
    assert.equal(res.math.inline, 2, 'Must count $...$ and \\(...\\) inline math');
    assert.equal(res.math.display, 2, 'Must count equation + align without double-counting subequations');

    // Empty file safety
    const empty = wordCount.computeLatexWordCount('');
    assert.equal(empty.totalUnits, 0);

    // Incremental cache parity on 2,000-line doc across mid-doc edits and verbatim insertions
    const baseLines = ['\\begin{document}'];
    for (let i = 0; i < 2000; i++) baseLines.push(`Line ${i} has prose words $x_${i}$ and \\label{eq:w${i}}.`);
    baseLines.push('\\end{document}');
    const baseText = baseLines.join('\n');
    const c1 = wordCount.computeLatexWordCount(baseText);
    const editedLines = baseLines.slice();
    editedLines[1000] = 'Edited line with extra words 中文 and \\begin{verbatim} hidden \\end{verbatim}.';
    const editedText = editedLines.join('\n');
    const inc = wordCount.computeLatexWordCount(editedText);
    // Bust incremental cache with a different doc, then re-scan cold to verify bit-for-bit equality
    wordCount.computeLatexWordCount('\\begin{document}\nreset\n\\end{document}');
    const cold = wordCount.computeLatexWordCount(editedText);
    assert.deepEqual(inc, cold, 'Incremental wordCount must match cold full scan bit-for-bit');
    assert.notEqual(inc.prose.cjkChars, c1.prose.cjkChars);
  });
}

if (labelRefactor) {
  await test('Suite K [Wave 3]: labelRefactor multi-key \\cref, CJK/regex keys, verbatim/comment shields & overlap guard', () => {
    const src = [
      '\\label{eq:a+b.(1)}',
      'See \\cref{x, eq:a+b.(1), eq:a+b.(1)_2, y} and \\crefrange{eq:a+b.(1)}{eq:end}.',
      'Also \\hyperref[eq:a+b.(1)]{Theorem} and 100\\% \\eqref{eq:a+b.(1)}.',
      'Use \\verb|%| \\eqref{eq:a+b.(1)} and \\verb|\\ref{eq:a+b.(1)}|.',
      '% \\ref{eq:a+b.(1)}',
      '\\lstinline{\\ref{eq:a+b.(1)}} \\mintinline{tex}{\\ref{eq:a+b.(1)}}',
      '\\begin{verbatim}',
      '\\label{eq:a+b.(1)} \\ref{eq:a+b.(1)}',
      '\\end{verbatim}',
    ].join('\r\n');

    assert.equal(labelRefactor.isValidLabelKey('eq:a+b.(1)'), true);
    assert.equal(labelRefactor.isValidLabelKey('eq:定理1'), true);
    assert.equal(labelRefactor.isValidLabelKey('bad key'), false);
    assert.equal(labelRefactor.isValidLabelKey('bad,key'), false);

    const hits = labelRefactor.findLabelOccurrencesInText(src, 'eq:a+b.(1)', 'p.tex', 'p.tex');
    assert.equal(hits.length, 6, `Expected 6 valid occurrences (excluding partial prefix, comment, verbatim, lstinline, mintinline), got ${hits.length}`);

    const updated = labelRefactor.applyOccurrencesToText(src, hits, 'eq:renamed');
    assert.ok(updated.includes('\\cref{x, eq:renamed, eq:a+b.(1)_2, y}'), 'Must preserve whitespace and never touch partial prefix');
    assert.ok(updated.includes('\\crefrange{eq:renamed}{eq:end}'));
    assert.ok(updated.includes('\\hyperref[eq:renamed]{Theorem}'));
    assert.ok(updated.includes('Use \\verb|%| \\eqref{eq:renamed} and \\verb|\\ref{eq:a+b.(1)}|.'));
    assert.ok(updated.includes('% \\ref{eq:a+b.(1)}'));
    assert.ok(updated.includes('\\begin{verbatim}\r\n\\label{eq:a+b.(1)} \\ref{eq:a+b.(1)}\r\n\\end{verbatim}'));

    // Overlapping spans must be safely rejected (returns null without corrupting text)
    const overlapSafe = labelRefactor.applyOccurrencesToText('abcdef', [
      { filePath: 'a', relPath: 'a', line: 1, from: 1, to: 4, cmd: 'ref', lineText: '' },
      { filePath: 'a', relPath: 'a', line: 1, from: 2, to: 5, cmd: 'ref', lineText: '' },
    ], 'X');
    assert.equal(overlapSafe, null, 'Overlapping spans must be rejected with null');
  });
}

if (submissionBundle) {
  await test('Suite L [Wave 3]: submissionBundle comment stripping, cyclic \\input termination & arXiv hazards', async () => {
    const tex = [
      '% !TEX program = xelatex',
      '% Pure comment line',
      '% \\begin{verbatim}',
      '100\\% kept and \\verb|100%| % strip me',
      'Line continuation% keep bare percent',
      'URL \\url{https://example.com/a%20b} % strip trailing',
      '\\begin{verbatim}',
      '  % preserve comment inside verbatim',
      '\\end{verbatim}',
    ].join('\r\n');

    const stripped = submissionBundle.stripLatexCommentsSafe(tex);
    assert.ok(stripped.includes('% !TEX program = xelatex'), 'Magic % !TEX comment must be preserved');
    assert.equal(stripped.includes('Pure comment line'), false);
    assert.ok(stripped.includes('100\\% kept and \\verb|100%|\r\n'));
    assert.ok(stripped.includes('Line continuation%\r\n'), 'Bare % line continuation must be retained');
    assert.ok(stripped.includes('\\url{https://example.com/a%20b}\r\n'));
    assert.ok(stripped.includes('  % preserve comment inside verbatim'));

    // Cyclic \input + \graphicspath + absolute/traversal/missing/shell-escape hazards via mock FS
    const files = new Map([
      ['/proj/main.tex', [
        '\\documentclass{article}',
        '\\usepackage{minted}',
        '\\graphicspath{{figs/}}',
        '\\begin{document}',
        '\\input{a}',
        '\\input{../outside}',
        '\\includegraphics{exp_v2.1}',
        '\\includegraphics{C:\\Users\\me\\abs.png}',
        '\\includegraphics{/etc/passwd.png}',
        '\\includegraphics{missing_fig}',
        '\\bibliography{refs}',
        '\\end{document}',
      ].join('\n')],
      ['/proj/a.tex', '\\input{b}\n'],
      ['/proj/b.tex', '\\input{a}\n'], // cycle back to a.tex!
      ['/proj/figs/exp_v2.1.png', 'PNG'],
      ['/proj/refs.bib', '@article{k, title={T}}'],
    ]);
    const normKey = (p) => p.replace(/\\/g, '/').replace(/\/+/g, '/');
    const fsAdapter = {
      exists: async (abs) => files.has(normKey(abs)),
      readText: async (abs) => files.get(normKey(abs)) ?? null,
    };

    const report = await submissionBundle.analyzeSubmissionBundle(
      '/proj/main.tex',
      files.get('/proj/main.tex'),
      { fs: fsAdapter, lang: 'en' },
    );
    const rels = new Set(report.entries.map((e) => e.relPath));
    assert.ok(rels.has('main.tex') && rels.has('a.tex') && rels.has('b.tex'), 'Cyclic inputs must resolve once without infinite loop');
    assert.ok(rels.has('figs/exp_v2.1.png'), 'Dotted-stem extensionless graphic must resolve via \\graphicspath');

    const hazardKinds = new Set(report.hazards.map((h) => h.kind));
    assert.ok(hazardKinds.has('absolute-path'), 'Must flag Windows & POSIX absolute image paths');
    assert.ok(hazardKinds.has('parent-traversal'), 'Must flag ../ parent traversal');
    assert.ok(hazardKinds.has('missing-file'), 'Must flag missing_fig');
    assert.ok(hazardKinds.has('missing-bbl'), 'Must flag missing .bbl when \\bibliography present');
    assert.ok(hazardKinds.has('shell-escape'), 'Must flag minted shell-escape hazard');
  });
}

if (draftRecovery) {
  await test('Suite M [Wave 3]: draftRecovery traversal sanitization, corrupt JSON/NDJSON salvage, dedup & ring cap', async () => {
    assert.equal(draftRecovery.sanitizeDraftName('C:\\Users\\evil\\..\\secret.tex'), 'secret.tex');
    assert.equal(draftRecovery.sanitizeDraftName('../../etc/passwd'), 'passwd');
    assert.equal(draftRecovery.sanitizeDraftName('\x00\x01\x1f'), 'Untitled.tex');

    // Corrupt primary text recovers automatically from verified history snapshot
    const goodHist = { text: 'verified body', time: 1000, hash: draftRecovery.computeDraftHash('verified body') };
    const tampered = { key: 'k1', name: 'a.tex', text: 'TAMPERED', time: 2000, hash: 'v1:9:deadbeef00000000', history: [goodHist] };
    const parsed = draftRecovery.parseDraftRecord(tampered);
    assert.equal(parsed.corrupted, true);
    assert.equal(parsed.recoveredFromHistory, true);
    assert.equal(parsed.draft?.text, 'verified body');

    // Empty-string draft preserved cleanly
    const emptyDraft = { key: 'k-empty', name: 'empty.tex', text: '', time: 500, hash: draftRecovery.computeDraftHash('') };
    const parsedEmpty = draftRecovery.parseDraftRecord(emptyDraft);
    assert.equal(parsedEmpty.corrupted, false);
    assert.equal(parsedEmpty.draft?.text, '');

    // NDJSON salvage mixed with truncated lines
    const nd = `${JSON.stringify(emptyDraft)}\n{truncated\n${JSON.stringify(tampered)}`;
    const salvaged = draftRecovery.parseDraftSnapshotJson(nd);
    assert.equal(salvaged.drafts.length, 2);
    assert.equal(salvaged.recoveredCount, 1);
    assert.equal(salvaged.corruptedCount, 2);

    // DraftRecovery dedup & bounded ring buffer via in-memory adapter
    const store = new Map();
    let batchWrites = 0;
    const adapter = {
      async getAll() { return Array.from(store.values()); },
      async applyBatch(ops, pruneKeys = []) {
        batchWrites++;
        for (const k of pruneKeys) store.delete(k);
        for (const op of ops) {
          if (op.kind === 'put') store.set(op.record.key, op.record);
          else store.delete(op.key);
        }
      },
    };
    let fakeNow = 10_000;
    const dr = new draftRecovery.DraftRecovery(() => {}, { maxDrafts: 4, storage: adapter, now: () => (fakeNow += 100) });
    try {
      const docA = Text.of(['Hello LaTeX']);
      dr.stage('docA', 'a.tex', docA);
      await dr.flush();
      assert.equal(batchWrites, 1);
      // Identical content must be deduplicated (0 extra writes!)
      dr.stage('docA', 'a.tex', Text.of(['Hello LaTeX']));
      await dr.flush();
      assert.equal(batchWrites, 1, 'Content-hash dedup must skip identical write');
      // Exceed maxDrafts=4 -> store size stays bounded <= 4
      for (let i = 0; i < 6; i++) {
        dr.stage(`doc_${i}`, `f${i}.tex`, Text.of([`Content ${i}`]));
        await dr.flush();
      }
      assert.ok(store.size <= 4, `Ring buffer must bound stored drafts <= 4, got ${store.size}`);
    } finally {
      dr.dispose();
    }
  });
}

if (annotationManager) {
  await test('Suite N [Wave 3]: annotationManager LaTeX injection guard, corrupt storage & anchor reconciliation', () => {
    const hostile = '\\write18{calc.exe}\0 \\immediate\\input{/etc/passwd} \\directlua{os.exit()} \\begin{document} ok';
    const clean = annotationManager.sanitizeAnnotationLatex(hostile);
    assert.equal(clean.includes('\0'), false);
    assert.equal(/\\(?:write18|immediate|input|directlua|begin\{document\})/i.test(clean), false);

    assert.equal(annotationManager.sanitizeStoredAnnotation(null), null);
    assert.equal(annotationManager.sanitizeStoredAnnotation({ id: NaN, page: 1, xPt: 0, yPt: 0, wPt: 1, hPt: 1, comment: 'x' }), null);
    assert.equal(annotationManager.sanitizeStoredAnnotation({ id: 1, page: 0, xPt: 0, yPt: 0, wPt: 1, hPt: 1, comment: 'x' }), null);
    const okAnn = annotationManager.sanitizeStoredAnnotation({ id: 2, page: 1, xPt: 10, yPt: 20, wPt: -5, hPt: -3, comment: ' check ', anchorText: 'a'.repeat(500) });
    assert.ok(okAnn && okAnn.wPt === 0 && okAnn.hPt === 0 && okAnn.anchorText.length <= 240);

    // Line remap & NaN safety
    assert.equal(annotationManager.remapAnnotationLine(10, 5, 2, 5), 13);
    assert.equal(annotationManager.remapAnnotationLine(3, 5, 2, 5), 3);
    assert.equal(annotationManager.remapAnnotationLine(10, NaN, 1, 2), 10);
    assert.equal(annotationManager.remapAnnotationLine(-1, 1, 1, 2), 0);

    // Anchor reconciliation clamped inside document body (ignoring commented % \begin{document})
    const lines = [
      '% \\begin{document}',
      '\\documentclass{article}',
      '\\begin{document}',
      'Intro paragraph one.',
      'Inserted paragraph.',
      'The spectral gap satisfies a sharp uniform bound.',
      '\\end{document}',
    ];
    const resolved = annotationManager.reconcileAnnotationLine(lines, {
      sourceLine: 4,
      excerpt: '',
      anchorText: 'spectral gap satisfies sharp uniform bound',
    });
    assert.equal(resolved, 6);
  });
}

if (beamerParser) {
  await test('Suite O [Wave 3]: beamerParser multi-line fragile headers, verbatim traps, lossless CRLF reorder & section guard', () => {
    const deck = [
      '\\documentclass{beamer}',
      '\\begin{document}',
      '\\section{Intro {Part 1}}',
      '% \\begin{frame}{Commented fake}',
      '\\begin{frame}<1->[',
      '  fragile, % comment inside options',
      '  label=thm-slide',
      ']{First Slide}',
      '  \\begin{verbatim}',
      '    \\end{frame}',
      '  \\end{verbatim}',
      '  Use \\verb|100%| text',
      '\\end{frame}',
      '',
      '% Leading note attached to Slide 2',
      '\\begin{frame}{Second Slide}',
      '  Body two',
      '\\end{frame}',
      '\\section{Results}',
      '\\againframe{thm-slide}',
      '\\end{document}',
    ].join('\r\n') + '\r\n';

    const frames = beamerParser.parseBeamerFrames(deck);
    assert.equal(frames.length, 3);
    assert.equal(frames[0].title, 'First Slide');
    assert.equal(frames[0].isFragile, true);
    assert.equal(frames[0].frameLabel, 'thm-slide');
    assert.equal(frames[0].sectionTitle, 'Intro {Part 1}');
    assert.equal(frames[2].isAgainFrame, true);
    assert.equal(frames[2].againTarget, 'thm-slide');

    // Lossless down -> up round-trip preserves exact CRLF bytes & comments
    const movedDown = beamerParser.moveBeamerFrameInSource(deck, 0, 1);
    assert.equal(movedDown.ok, true);
    assert.ok(movedDown.text.includes('\r\n') && !/(?<!\r)\n/.test(movedDown.text));
    const movedBack = beamerParser.moveBeamerFrameInSource(movedDown.text, 1, -1);
    assert.equal(movedBack.ok, true);
    assert.equal(movedBack.text, deck, 'Move down then up must round-trip bit-for-bit');

    // Cross-section reorder must be blocked cleanly (move frame 1 across \section{Results} onto frame 2)
    const crossSec = beamerParser.moveBeamerFrameInSource(deck, 1, 1);
    assert.equal(crossSec.ok, false);
    assert.equal(crossSec.reason, 'cross-section');
    const crossSec2 = beamerParser.reorderBeamerFrameInSource(deck, 1, 3);
    assert.equal(crossSec2.ok, false);
    assert.equal(crossSec2.reason, 'cross-section');
  });
}

await test('Suite P [Wave 3]: tableEditor RFC-4180 CSV/TSV/HTML paste, hostile entities, currency vs math & siunitx booktabs', () => {
  // RFC-4180 quoted CSV with embedded comma, doubled quotes, and missing placeholder
  const csv = 'Method,"Acc, Top-1 (%)",Latency\n"Ours ""v2""",95.4,1.20\nBaseline_1,--,2.45';
  const parsed = tableEditor.parseDelimitedTable(csv);
  assert.ok(parsed && parsed.rows.length === 3);
  assert.equal(parsed.rows[0][1], 'Acc, Top-1 (%)');
  assert.equal(parsed.rows[1][0], 'Ours "v2"');
  assert.equal(parsed.hasHeader, true);
  assert.equal(parsed.numericColumns[1], true);
  assert.equal(parsed.numericColumns[2], true);

  // Hostile HTML entity &#x99999999; in Excel clipboard must never crash
  const htmlParsed = tableEditor.parseDelimitedTable('', '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>&#x99999999;</td><td>3.14</td></tr></tbody></table>');
  assert.ok(htmlParsed && htmlParsed.rows.length === 2);

  // Single-line prose must NOT be hijacked as a table
  assert.equal(tableEditor.parseDelimitedTable('Just a regular sentence, with a comma.'), null);

  // Math preserved vs currency escaped without double-escaping
  assert.equal(tableEditor.escapeLatexCell('Cost $100-$200 for $\\alpha_1$ & 50%'), 'Cost \\$100-\\$200 for $\\alpha_1$ \\& 50\\%');

  // Booktabs + siunitx formatting braces header cells
  const latex = tableEditor.formatBooktabsLatex({
    rows: [['Method', 'Score'], ['Ours', '95.4'], ['Base', '--']],
    aligns: ['l', 'S'],
    hasHeader: true,
    booktabs: true,
    siunitx: true,
    escapeCells: true,
  });
  assert.ok(latex.includes('\\toprule') && latex.includes('\\midrule') && latex.includes('\\bottomrule'));
  assert.ok(latex.includes('{Score}'), 'siunitx S column header must be braced');
});

await test('Suite Q [Wave 3]: preflightAnalyzer arXiv/journal readiness (.aux, .bib, .log, drafts, abs paths, verbatim)', () => {
  const tex = [
    '\\documentclass{article}',
    '\\begin{document}',
    'Use \\verb|100%| \\label{eq:local} \\eqref{eq:local} \\eqref{eq:from_aux} \\ref{eq:missing_ref}.',
    'Cite \\cite{known2024, missing2025} and \\nocite{*}.',
    'Draft \\todo{finish proof} and \\textcolor{red}{check this}.',
    '% TODO: verify constant',
    '\\begin{verbatim}',
    '\\todo{not a real todo} \\includegraphics{C:\\ignored.png}',
    '\\end{verbatim}',
    '\\includegraphics{C:\\Users\\me\\plot.pdf}',
    '\\includegraphics{/Users/me/other.png}',
    '\\includegraphics{figures/used.png}',
    '\\end{document}',
  ].join('\n');

  const log = [
    'Overfull \\hbox (14.5pt too wide) in paragraph at lines 3--4',
    'Overfull \\hbox (4.2pt too wide) in paragraph at lines 5--5',
    'Missing character: There is no 𝕏 (U+1D54F) in font cmr10!',
    'Missing character: There is no ? (U+99999999) in font cmr10!',
  ].join('\n');

  const bibKeys = preflightAnalyzer.parseBibKeys('@article{known2024, title={Known}}');
  const aux = preflightAnalyzer.parseAuxDefinedLabels('\\newlabel{eq:from_aux}{{1.1}{1}{}{equation.1.1}{}}');
  const report = preflightAnalyzer.analyzeManuscriptPreflight({
    texSource: tex,
    bibKeys,
    hasBibFile: true,
    auxLabels: aux.labels,
    compileLog: log,
    overfullPtThreshold: 10,
    projectFigures: ['figures/used.png', 'figures/unused.png'],
  });

  const titles = report.issues.map((i) => i.title);
  assert.ok(titles.some((t) => t.includes('eq:missing_ref')), 'Must catch unresolved \\ref{eq:missing_ref}');
  assert.equal(titles.some((t) => t.includes('eq:from_aux')), false, 'Must resolve eq:from_aux from .aux');
  assert.equal(titles.some((t) => t.includes('eq:local')), false, 'Must resolve eq:local after \\verb|100%|');
  assert.ok(titles.some((t) => t.includes('missing2025')), 'Must catch unresolved citation');
  assert.equal(titles.some((t) => t.includes('known2024')), false);
  assert.ok(report.issues.some((i) => i.category === 'log' && i.line === 3), 'Must flag >10pt overfull hbox on line 3');
  assert.equal(report.issues.some((i) => i.category === 'log' && i.line === 5), false, 'Must skip <=10pt overfull hbox');
  assert.ok(report.issues.some((i) => i.category === 'draft'), 'Must catch draft leftovers');
  assert.equal(report.issues.filter((i) => i.category === 'figure' && i.severity === 'error').length >= 2, true, 'Must flag Windows & POSIX absolute image paths');
  assert.ok(titles.some((t) => t.includes('unused.png')), 'Must flag unreferenced figures/unused.png');
  assert.equal(titles.some((t) => t.includes('ignored.png')), false, 'Must ignore verbatim block contents');
});

await test('Suite R [Wave 3]: pointToCite smart multi-cite merge, mid-key safety, chain dedup & snippet sanitization', () => {
  // Merge inside \cite{a|} -> \cite{a, b}
  const m1 = pointToCite.buildCiteInsertion({ key: 'b', kind: 'other', textBeforeCursor: '\\cite{a', textAfterCursor: '}' });
  assert.equal(m1.merged, true);
  assert.equal(pointToCite.applyCiteInsertionToText('\\cite{a}', '\\cite{a'.length, m1).text, '\\cite{a, b}');

  // Compact comma preservation inside \citep[p.~1]{a,b|} -> \citep[p.~1]{a,b,c}
  const m2 = pointToCite.buildCiteInsertion({ key: 'c', kind: 'other', textBeforeCursor: '\\citep[p.~1]{a,b', textAfterCursor: '}' });
  assert.equal(pointToCite.applyCiteInsertionToText('\\citep[p.~1]{a,b}', '\\citep[p.~1]{a,b'.length, m2).text, '\\citep[p.~1]{a,b,c}');

  // Immediately adjacent after closing brace: \cref{thm:1}| -> \cref{thm:1,thm:2}
  const m3 = pointToCite.buildCiteInsertion({ key: 'thm:2', kind: 'theorem', hasCleveref: true, textBeforeCursor: '\\cref{thm:1}', textAfterCursor: '' });
  assert.equal(m3.merged, true);
  assert.equal(pointToCite.applyCiteInsertionToText('\\cref{thm:1}', '\\cref{thm:1}'.length, m3).text, '\\cref{thm:1,thm:2}');

  // amsmath \eqref stays paired & detects chain-wide duplicates
  const m4 = pointToCite.buildCiteInsertion({ key: 'eq:2', kind: 'equation', textBeforeCursor: '\\eqref{eq:1', textAfterCursor: '}' });
  assert.equal(pointToCite.applyCiteInsertionToText('\\eqref{eq:1}', '\\eqref{eq:1'.length, m4).text, '\\eqref{eq:1}, \\eqref{eq:2}');
  const dupChain = pointToCite.buildCiteInsertion({ key: 'eq:1', kind: 'equation', textBeforeCursor: '\\eqref{eq:1}, \\eqref{eq:2', textAfterCursor: '}' });
  assert.equal(dupChain.duplicate, true);
  assert.equal(dupChain.insertText, '');

  // Mid-key safety: \cite{alp|ha} must NOT split 'alpha'
  const mid = pointToCite.buildCiteInsertion({ key: 'beta', kind: 'other', textBeforeCursor: '\\cite{alp', textAfterCursor: 'ha}' });
  assert.equal(pointToCite.applyCiteInsertionToText('\\cite{alpha}', '\\cite{alp'.length, mid).text, '\\cite{alpha, beta}');

  // Escaped \\cite{a}| must NOT merge as a citation command
  const esc = pointToCite.buildCiteInsertion({ key: 'b', kind: 'other', textBeforeCursor: '\\\\cite{a}', textAfterCursor: '' });
  assert.equal(esc.merged, false);

  // Snippet sanitization
  assert.ok(typeof pointToCite.sanitizePreviewSnippet('  E = mc^2  \\label{eq:e}  ') === 'string');
});

if (completionEngine && macroExtractor && delimiterCycle) {
  await test('Suite S [Wave 3]: macroExtractor signatures, completionEngine ranking, delimiterCycle & Smart URL Paste & hoverPeek LRU', () => {
    const src = [
      '\\newcommand*{\\R}{\\mathbb{R}}',
      '\\newcommand{\\ip}[2]{\\langle #1, #2 \\rangle}',
      '\\newcommand{\\prob}[2][\\mathbb{P}]{#1(#2)}',
      '\\DeclareMathOperator*{\\argmin}{arg\\,min}',
      '\\def\\mydef#1#2{#1+#2}',
    ].join('\n');
    const sigs = macroExtractor.extractMacroSignatures(src);
    const byCmd = new Map(sigs.map((s) => [s.cmd, s]));
    assert.equal(byCmd.get('\\ip')?.args, 2);
    assert.equal(byCmd.get('\\prob')?.optionalDefault, '\\mathbb{P}');
    assert.equal(byCmd.get('\\argmin')?.kind, 'operator');
    assert.equal(byCmd.get('\\mydef')?.args, 2);
    assert.equal(macroExtractor.buildMacroSnippet(byCmd.get('\\ip')).insertText, '\\ip{${1}}{${2}}$0');

    // Ranking: eqref boosts eq: labels, MRU tracker boosts recent key above alphabetical peers
    const tracker = { counts: new Map([['label:eq:zeta', 3]]), recent: new Map([['label:eq:zeta', 10]]), seq: 10 };
    const rankedLabels = completionEngine.rankLabelCandidates(['thm:alpha', 'eq:alpha', 'eq:zeta'], '', 'eqref', tracker);
    assert.equal(rankedLabels[0].label, 'eq:zeta');
    assert.equal(rankedLabels[1].label, 'eq:alpha');

    // Command ranking: document macros rank ahead of builtins and deduplicate
    const rankedCmds = completionEngine.rankCommandCandidates('\\', sigs, []);
    assert.equal(rankedCmds[0].kind, 'macro');

    // Delimiter cycle syncs \middle| and skips invisible \left. / \right.
    const pair = delimiterCycle.findEnclosingDelimiterPair('\\left( x \\middle| y \\right)', 12);
    assert.ok(pair && pair.tierIdx === 5 && pair.middles.length === 1);
    const invis = delimiterCycle.findEnclosingDelimiterPair('\\left. x \\right|', 8);
    assert.equal(invis, null, 'Asymmetric invisible \\left. pair must be skipped');

    // Smart URL Paste
    if (mathCraft && typeof mathCraft.computeSmartUrlPaste === 'function') {
      const doc = Text.of(['See paper here and $x+y$.']);
      const ok = mathCraft.computeSmartUrlPaste(doc, 4, 9, 'https://arxiv.org/abs/2401.12345#a%20b');
      assert.equal(ok?.insert, '\\href{https://arxiv.org/abs/2401.12345\\#a\\%20b}{paper}');
      assert.equal(mathCraft.computeSmartUrlPaste(doc, 4, 9, 'https://evil.com/a}b'), null, 'URL containing brace must be rejected');
      assert.equal(mathCraft.computeSmartUrlPaste(doc, 20, 23, 'https://arxiv.org/abs/2401.12345'), null, 'Inside math must be skipped');
    }

    // Optional Wave 4 Smart Math Surround & Context-Aware \label{} Prefix Completion
    if (mathCraft && typeof mathCraft.computeSmartMathSurround === 'function') {
      const mdoc = Text.of(['Let alpha + beta be positive. % comment x']);
      const wrapped = mathCraft.computeSmartMathSurround(mdoc, 4, 16);
      assert.ok(wrapped && wrapped.insert.includes('$alpha + beta$'));
      assert.equal(mathCraft.computeSmartMathSurround(mdoc, 32, 39), null, 'Comment selection must not surround with $');
    }
    if (typeof completionEngine.detectLabelContext === 'function' && typeof completionEngine.suggestLabelPrefixesForContext === 'function') {
      const eqDoc = Text.of(['\\begin{equation}', '  x = 1 \\label{}', '\\end{equation}']);
      const pos = eqDoc.line(2).from + 15;
      const ctx = completionEngine.detectLabelContext(eqDoc, pos);
      assert.ok(ctx && ctx.prefix === 'eq:');
      const sug = completionEngine.suggestLabelPrefixesForContext(eqDoc, pos, '', []);
      assert.ok(Array.isArray(sug) && sug.length > 0 && sug[0].insertText.startsWith('eq:'));
    }

    // HoverPeek bounded LRU cache
    if (hoverPeek && typeof hoverPeek.KatexHtmlLruCache === 'function') {
      const lru = new hoverPeek.KatexHtmlLruCache(2);
      lru.set('k1', '<span>1</span>');
      lru.set('k2', '<span>2</span>');
      assert.equal(lru.get('k1'), '<span>1</span>'); // promotes k1
      lru.set('k3', '<span>3</span>'); // evicts k2
      assert.equal(lru.size, 2);
      assert.equal(lru.get('k2'), undefined);
      assert.equal(lru.get('k1'), '<span>1</span>');
    }
  });
}

// ---------------------------------------------------------------------------
// SUITE H: Live Bug Probes (Diagnostic Telemetry — verified minimal repros)
// ---------------------------------------------------------------------------

console.log('\n--- Live Bug Probes (Diagnostic Telemetry) ---');

probeBug('BUG-1', '@workflow-ux', 'src/features/collaboration/bibLookup.ts:162', () => {
  try {
    bibLookup.parseArxivAtomXml(
      '<feed><entry><id>http://arxiv.org/abs/2401.12345</id><title>Bad &#x99999999; Entity</title><author><name>A</name></author></entry></feed>',
      '2401.12345',
    );
    return { reproduced: false, detail: 'Out-of-range XML numeric entity handled safely without RangeError' };
  } catch (err) {
    return { reproduced: true, detail: `Uncaught ${err.name}: ${err.message} on out-of-range XML entity &#x99999999;` };
  }
});

probeBug('BUG-2', '@workflow-ux', 'src/features/collaboration/bibLookup.ts:332', () => {
  const res = bibLookup.normalizeFetchedBibtex('@article{k, title="A } B", year={2024}}');
  const broken = !res || res.year !== '2024';
  return {
    reproduced: broken,
    detail: broken
      ? `Outer brace scan ignores quoted strings, truncating entry at '}' inside title="A } B" (got year="${res?.year ?? ''}")`
      : 'Quoted "}" inside BibTeX field parsed cleanly',
  };
});

probeBug('BUG-3', '@workflow-ux', 'src/features/collaboration/bibLookup.ts:275', () => {
  const res = bibLookup.formatArxivBibtex({
    id: '2401.12345', baseId: '2401.12345', title: 'Bad }, note = {Injected',
    authors: ['Jane Doe'], year: '2024', url: 'https://arxiv.org/abs/2401.12345',
  });
  const unescaped = res.bibtex.includes('title = {Bad }, note = {Injected}');
  return {
    reproduced: unescaped,
    detail: unescaped
      ? 'Unbalanced "}" in arXiv title breaks BibTeX field braces / allows field injection'
      : 'Unbalanced braces in arXiv metadata escaped/sanitized',
  };
});

probeBug('BUG-4', '@editor-craft', 'src/editor/ghostLabels.ts:285 & envRenameSync.ts:47', () => {
  const doc = Text.of(['Use \\verb|100%| here \\label{eq:afterverb}']);
  const map = ghostLabels.normalizeAuxLabelMap({ 'eq:afterverb': '42' });
  const vis = ghostLabels.collectVisibleGhostLabels(doc, [{ from: 0, to: doc.length }], { labels: map, visible: true });
  const missed = vis.length === 0;
  return {
    reproduced: missed,
    detail: missed
      ? 'findLatexCommentStart runs before maskLatexInlineVerb: "%" inside \\verb|100%| truncates line and drops \\label{eq:afterverb}'
      : 'Ghost label after \\verb|100%| detected accurately',
  };
});

probeBug('BUG-5', '@editor-craft', 'src/editor/manuscriptDecorations.ts:56', () => {
  const prevDoc = globalThis.document;
  let capturedHtml = '';
  globalThis.document = {
    createElement(tag) {
      const el = {
        tagName: tag, className: '', textContent: '', title: '', dataset: {},
        setAttribute() {}, appendChild() {}, append() {}, addEventListener() {},
        set innerHTML(v) { capturedHtml += String(v); },
        get innerHTML() { return capturedHtml; },
      };
      return el;
    },
  };
  try {
    const doc = Text.of(['\\documentclass{<img src=x onerror=alert(1)>}', '\\usepackage{amsmath}', '\\usepackage{amssymb}', '\\begin{document}', 'hi', '\\end{document}']);
    let st = EditorState.create({ doc, extensions: [manuscriptDecorations.preambleFoldField] });
    st = st.update({ effects: manuscriptDecorations.setPreambleFoldedEffect.of(true) }).state;
    const decos = st.field(manuscriptDecorations.preambleFoldField).decorations;
    decos.between(0, doc.length, (_f, _t, val) => { val.spec.widget.toDOM({ dispatch() {}, focus() {} }); });
    const xss = capturedHtml.includes('<img src=x onerror=alert(1)>');
    return {
      reproduced: xss,
      detail: xss
        ? 'Unescaped this.info.docClass injected raw <img src=x onerror=alert(1)> into PreambleFoldWidget innerHTML'
        : 'docClass safely escaped in PreambleFoldWidget',
    };
  } finally {
    globalThis.document = prevDoc;
  }
});

probeBug('BUG-6', '@pdf-engine', 'src/pdf/pdfOpticalStage.ts:79,1163 & opticalDiffWorker.ts:98', () => {
  const px = new Uint8ClampedArray(16 * 16 * 4).fill(200);
  const rep = pdfOpticalStage.analyzeRgbaDiff(px, px, 16, 16, { lumaThreshold: NaN });
  const stage = new pdfOpticalStage.PdfOpticalStage();
  stage.setSplitRatio(NaN);
  const badRatio = Number.isNaN(stage.getSplitRatio());
  stage.destroy();
  const broken = rep.hasChanges || badRatio;
  return {
    reproduced: broken,
    detail: broken
      ? `NaN lumaThreshold flags identical images as changed (hasChanges=${rep.hasChanges}, ratio=${rep.changedRatio}); setSplitRatio(NaN) poisons splitRatio=${badRatio ? 'NaN' : 'finite'}`
      : 'NaN lumaThreshold and setSplitRatio(NaN) guarded cleanly',
  };
});

probeBug('BUG-7', '@power-tools', 'src/features/article/preflightAnalyzer.ts:73', () => {
  const subFile = '% \\begin{document}\n\\begin{equation}\n  x = sin(y) \\label{eq:sub}\n\\end{equation}\n';
  const rep = preflightAnalyzer.analyzeManuscriptPreflight({ texSource: subFile });
  const broken = rep.stats.equations === 0 && rep.stats.labels === 0;
  return {
    reproduced: broken,
    detail: broken
      ? 'Commented "% \\begin{document}" in a sub-file sets inBody=false permanently, causing 0 equations / 0 labels / 0 issues scanned'
      : 'Sub-file with commented % \\begin{document} analyzed normally',
  };
});

if (mathCraft && typeof mathCraft.findEnclosingMathLinebreakEnv === 'function') {
  probeBug('BUG-8', '@editor-craft', 'src/editor/mathCraft.ts findEnclosingMathLinebreakEnv', () => {
    const doc = Text.of(['\\begin{verbatim}', '\\begin{align}', '\\end{verbatim}', 'Prose line here']);
    const env = mathCraft.findEnclosingMathLinebreakEnv(doc, doc.line(4).to);
    const broken = env !== null;
    return {
      reproduced: broken,
      detail: broken
        ? `\\begin{align} inside verbatim leaked onto stack after \\end{verbatim} (got env=${env.name})`
        : 'Verbatim blocks properly shield inner \\begin{align} tags',
    };
  });
}

if (macroExtractor && typeof macroExtractor.extractMacroSignatures === 'function') {
  probeBug('BUG-9', '@editor-craft', 'src/editor/macroExtractor.ts:56,74-83', () => {
    const src = '% \\begin{verbatim}\n\\newcommand{\\R}{\\mathbb{R}}\n\\DeclareMathOperator{\\Tr}{Tr}\n\\begin{verbatim}\n\\newcommand{\\fake}{x}\n\\end{verbatim}\n';
    const sigs = macroExtractor.extractMacroSignatures(src);
    const macros = macroExtractor.extractLatexMacros(src);
    const broken = sigs.length < 2 || !('\\R' in macros);
    return {
      reproduced: broken,
      detail: broken
        ? `Commented "% \\begin{verbatim}" swallowed all macros before later \\end{verbatim} (sigs=${sigs.length}, macros=${Object.keys(macros).length})`
        : 'Commented % \\begin{verbatim} ignored when extracting macros',
    };
  });
}

if (hoverPeek && typeof hoverPeek.resolveLabelInText === 'function') {
  probeBug('BUG-10', '@editor-craft', 'src/editor/hoverPeek.ts resolveLabelInText', () => {
    const target = hoverPeek.resolveLabelInText('Use \\verb|100%| \\label{eq:v}\n', 'eq:v', 'a.tex');
    const broken = target === null;
    return {
      reproduced: broken,
      detail: broken
        ? '"%" inside \\verb|100%| falsely marked trailing \\label{eq:v} as commented in resolveLabelInText'
        : 'resolveLabelInText ignores "%" inside \\verb|100%| cleanly',
    };
  });
}

if (latexFormatter && typeof latexFormatter.formatLatexBuiltin === 'function') {
  probeBug('BUG-11', '@format-craft', 'src/features/lsp/latexFormatter.ts:803-808,999', () => {
    const mkMathAlign = (blocks) => {
      const lines = ['\\documentclass{article}', '\\begin{document}'];
      for (let i = 0; i < blocks; i++) {
        lines.push(
          '\\begin{align*}',
          `  x_${i} &= \\frac{1}{2} y_${i} \\label{eq:b${i}} \\\\`,
          `  z_${i} &= \\alpha_${i} + \\beta_${i}`,
          '\\end{align*}',
          `Text paragraph line ${i} with enough body text to make total file length realistic for scanning.`,
        );
      }
      lines.push('\\end{document}');
      return lines.join('\n') + '\n';
    };
    const small = mkMathAlign(400);  // ~2,000 lines
    const large = mkMathAlign(2400); // ~12,000 lines (6x size -> ~6x linear vs ~36x quadratic)
    latexFormatter.formatLatexBuiltin(small, { indentWidth: 2, alignColumns: true });
    latexFormatter.formatLatexBuiltin(large, { indentWidth: 2, alignColumns: true });
    const t0 = performance.now();
    latexFormatter.formatLatexBuiltin(small, { indentWidth: 2, alignColumns: true });
    const smallMs = Math.max(0.2, performance.now() - t0);
    const t1 = performance.now();
    latexFormatter.formatLatexBuiltin(large, { indentWidth: 2, alignColumns: true });
    const largeMs = performance.now() - t1;
    const ratio = largeMs / smallMs;
    const quadratic = largeMs > 25 && ratio > 12;
    return {
      reproduced: quadratic,
      detail: quadratic
        ? `O(N^2) unbounded text.indexOf inside pushSimpleAlignRowDirect: 2k=${smallMs.toFixed(1)}ms -> 12k=${largeMs.toFixed(1)}ms (${ratio.toFixed(1)}x for 6x size)`
        : `Linear scaling on interior-backslash align* rows: 2k=${smallMs.toFixed(1)}ms -> 12k=${largeMs.toFixed(1)}ms (${ratio.toFixed(1)}x)`,
    };
  });
}

console.log(`\nPASS: ${passed} adversarial test suites passed (${optionalSkipped} optional Wave 2/3 suites deferred, ${liveBugsFound.length} live bugs probed).`);
