import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const moduleUrlCache = new Map();
function loadTsModuleUrl(absFilePath) {
  const normalized = path.resolve(absFilePath);
  if (moduleUrlCache.has(normalized)) return moduleUrlCache.get(normalized);

  const source = fs.readFileSync(normalized, 'utf8');
  let { outputText } = ts.transpileModule(source, {
    fileName: normalized,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
  });

  const specRe = /(^\s*(?:import|export)\b[^\n;]*?\b(?:from|import)\s*)(['"])([^'"]+)\2/gm;
  outputText = outputText.replace(specRe, (_full, prefix, quote, spec) => {
    if (spec.includes('?url')) {
      return `${prefix}${quote}data:text/javascript,export default "";${quote}`;
    }
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const base = path.resolve(path.dirname(normalized), spec);
      const target = fs.existsSync(base + '.ts')
        ? base + '.ts'
        : fs.existsSync(base)
          ? base
          : base + '.js';
      if (target.endsWith('.ts')) {
        return `${prefix}${quote}${loadTsModuleUrl(target)}${quote}`;
      }
      return `${prefix}${quote}${import.meta.resolve(target)}${quote}`;
    }
    const resolved = import.meta.resolve(spec);
    return `${prefix}${quote}${resolved}${quote}`;
  });

  const url = 'data:text/javascript;base64,' + Buffer.from(outputText, 'utf8').toString('base64');
  moduleUrlCache.set(normalized, url);
  return url;
}

const tableEditor = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/visual/tableEditor.ts')));
const beamerParser = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/beamer/beamerParser.ts')));
const overlayWorkbench = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/beamer/overlayWorkbench.ts')));
const preflight = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/article/preflightAnalyzer.ts')));
const pinnedRef = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/article/pinnedRefPanel.ts')));
const articleManager = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/article/articleManager.ts')));
const figureLayout = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/visual/figureLayout.ts')));
const formulaEditor = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/visual/formulaEditor.ts')));
const pointToCite = await import(loadTsModuleUrl(path.join(ROOT, 'src/pdf/pointToCite.ts')));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log('Running TeXline v2.1 power-tools test suite...');

// ---------------------------------------------------------------------------
// 1. Table Editor — TSV / CSV / Excel Paste, LaTeX Escaping, Booktabs & siunitx
// ---------------------------------------------------------------------------

await test('tableEditor: escapeLatexCell escapes specials outside math while preserving $...$ and handling currency', () => {
  assert.equal(tableEditor.escapeLatexCell('Accuracy (%)'), 'Accuracy (\\%)');
  assert.equal(tableEditor.escapeLatexCell('R&D_cost #1'), 'R\\&D\\_cost \\#1');
  assert.equal(tableEditor.escapeLatexCell('a\\b ~ c^2 {x}'), 'a\\textbackslash{}b \\textasciitilde{} c\\textasciicircum{}2 \\{x\\}');
  assert.equal(tableEditor.escapeLatexCell('$\\alpha_1 + \\beta^2$'), '$\\alpha_1 + \\beta^2$');
  assert.equal(tableEditor.escapeLatexCell('$95.4 \\pm 0.2$ (5%)'), '$95.4 \\pm 0.2$ (5\\%)');
  assert.equal(tableEditor.escapeLatexCell('$a_1$ & $b_2$'), '$a_1$ \\& $b_2$');
  // Currency must NOT be treated as math
  assert.equal(tableEditor.escapeLatexCell('$100'), '\\$100');
  assert.equal(tableEditor.escapeLatexCell('$100 to $200'), '\\$100 to \\$200');
  assert.equal(tableEditor.escapeLatexCell('$100-$200'), '\\$100-\\$200');
  assert.equal(tableEditor.escapeLatexCell('$$'), '\\$\\$');
});

await test('tableEditor: parseDelimitedTable handles TSV, RFC-4180 CSV, semicolon CSV, and HTML Excel tables', () => {
  // TSV with header & numeric/decimal columns
  const tsv = 'Method\tAccuracy (%)\tTime (s)\r\nBaseline\t91.4\t2.1\r\nOurs\t95.8\t1.4\r\n';
  const pTsv = tableEditor.parseDelimitedTable(tsv);
  assert.ok(pTsv);
  assert.equal(pTsv.delimiter, 'tsv');
  assert.equal(pTsv.hasHeader, true);
  assert.deepEqual(pTsv.aligns, ['l', 'r', 'r']);
  assert.deepEqual(pTsv.suggestedAligns, ['l', 'S', 'S']);
  assert.deepEqual(pTsv.numericColumns, [false, true, true]);
  assert.equal(pTsv.rows.length, 3);

  // RFC-4180 CSV with BOM, quoted commas, escaped quotes, embedded newline, ragged row
  const csv = '\uFEFF"Method, Variant","Notes","Score"\n"Smith, Jr.","Fast ""v2""\nrun",94.2\n"Ours","Clean",98.7\n"Sparse","-"';
  const pCsv = tableEditor.parseDelimitedTable(csv);
  assert.ok(pCsv);
  assert.equal(pCsv.delimiter, 'csv');
  assert.equal(pCsv.hasHeader, true);
  assert.equal(pCsv.rows[1][0], 'Smith, Jr.');
  assert.equal(pCsv.rows[1][1], 'Fast "v2" run');
  assert.equal(pCsv.rows[3][2], ''); // ragged trailing cell padded cleanly
  assert.deepEqual(pCsv.aligns, ['l', 'l', 'r']);

  // Semicolon-delimited European CSV
  const semi = 'Model;GPU;Error\nNetA;Yes;0.042\nNetB;No;0.019';
  const pSemi = tableEditor.parseDelimitedTable(semi);
  assert.ok(pSemi);
  assert.equal(pSemi.delimiter, 'semicolon');
  assert.deepEqual(pSemi.aligns, ['l', 'c', 'r']);

  // Excel HTML <table> with <thead>, <th>, colspan, and HTML entities (pure Node fallback)
  const html = '<table><thead><tr><th>Method &amp; Mode</th><th colspan="2">Metrics</th></tr></thead><tbody><tr><td>Ours</td><td>95.2</td><td>1.3</td></tr></tbody></table>';
  const pHtml = tableEditor.parseDelimitedTable('', html);
  assert.ok(pHtml);
  assert.equal(pHtml.delimiter, 'html');
  assert.equal(pHtml.hasHeader, true);
  assert.deepEqual(pHtml.rows[0], ['Method & Mode', 'Metrics', '']);
  assert.deepEqual(pHtml.rows[1], ['Ours', '95.2', '1.3']);

  // Pure numeric matrix (no header) & data-only rows without header
  const numOnly = '1.2\t3.4\t5.6\n7.8\t9.0\t1.1';
  const pNum = tableEditor.parseDelimitedTable(numOnly);
  assert.ok(pNum);
  assert.equal(pNum.hasHeader, false);
  assert.deepEqual(pNum.aligns, ['r', 'r', 'r']);

  const noHeaderMixed = 'Baseline\t91.4\t2.1\nOurs\t95.8\t1.4';
  const pNoHdr = tableEditor.parseDelimitedTable(noHeaderMixed);
  assert.ok(pNoHdr);
  assert.equal(pNoHdr.hasHeader, false);

  // Hostile out-of-range HTML numeric entity must not throw RangeError
  const hostileHtml = '<table><tr><th>A</th><th>B</th></tr><tr><td>Bad &#x99999999; &#99999999;</td><td>1.5</td></tr></table>';
  const pHostile = tableEditor.parseDelimitedTable('', hostileHtml);
  assert.ok(pHostile);
  assert.equal(pHostile.rows.length, 2);

  // Single-line comma prose must NOT hijack single-cell paste
  assert.equal(tableEditor.parseDelimitedTable('Hello, world'), null);
  assert.equal(tableEditor.parseDelimitedTable('Dear Alice,\nPlease see below.'), null);
});

await test('tableEditor: formatBooktabsLatex emits crisp booktabs, siunitx S headers, and omits \\midrule when headerless', () => {
  const rows = [
    ['Model_v1', 'Acc (%)', 'Loss ($\\ell_2$)'],
    ['Base & Co', '91.4 ± 0.3', '0.125'],
    ['Ours #1', '95.8 ± 0.1', 'N/A'],
  ];
  const tex = tableEditor.formatBooktabsLatex({
    rows,
    caption: 'Main results',
    label: 'tab:main',
    booktabs: true,
    wrapTableEnv: true,
    escapeCells: true,
  });
  assert.ok(tex.includes('\\begin{tabular}{lrr}'));
  assert.ok(tex.includes('\\toprule'));
  assert.ok(tex.includes('\\midrule'));
  assert.ok(tex.includes('\\bottomrule'));
  assert.ok(tex.includes('Model\\_v1'));
  assert.ok(tex.includes('Acc (\\%)'));
  assert.ok(tex.includes('Loss ($\\ell_2$)'));
  assert.ok(tex.includes('Base \\& Co'));
  assert.ok(tex.includes('Ours \\#1'));

  // siunitx S mode wraps header cells and non-numeric placeholders in {...} and converts ± -> \pm
  const texSi = tableEditor.formatBooktabsLatex({
    rows,
    siunitx: true,
    wrapTableEnv: false,
    escapeCells: true,
  });
  assert.ok(texSi.includes('\\begin{tabular}{lSS}'));
  assert.ok(texSi.includes('{Acc (\\%)}'));
  assert.ok(texSi.includes('{Loss ($\\ell_2$)}'));
  assert.ok(texSi.includes('91.4 \\pm 0.3'));
  assert.ok(texSi.includes('{N/A}'));

  // Headerless matrix omits \midrule
  const texMatrix = tableEditor.formatBooktabsLatex({
    rows: [['1.0', '2.5'], ['3.1', '4.2']],
    hasHeader: false,
    wrapTableEnv: false,
  });
  assert.ok(texMatrix.includes('\\toprule'));
  assert.ok(!texMatrix.includes('\\midrule'));
  assert.ok(texMatrix.includes('\\bottomrule'));

  // parseExistingTabular round-trips S columns cleanly
  const reparsed = tableEditor.parseExistingTabular(texSi);
  assert.ok(reparsed);
  assert.deepEqual(reparsed.aligns, ['l', 'S', 'S']);
  assert.equal(reparsed.booktabs, true);
  assert.equal(reparsed.hasHeader, true);
});

// ---------------------------------------------------------------------------
// 2. Beamer Slide Workbench — Parser, Multi-line Fragile Headers, Lossless Reorder, 80-slide Perf
// ---------------------------------------------------------------------------

await test('beamerParser: parses multi-line [fragile] frames, nested \\section, verbatim \\end{frame}, and forward/backward \\againframe', () => {
  const deck = [
    '\\documentclass[aspectratio=169]{beamer}',
    '\\begin{document}',
    '',
    '\\section[Short]{Intro: \\textbf{Fast} $O(n)$}',
    '',
    '% Commented fake frame must be ignored:',
    '% \\begin{frame}{Ghost Slide}',
    '% \\end{frame}',
    '',
    '\\begin{frame}<1-2>[<+->][',
    '  fragile, % keep verbatim safe',
    '  label={code:demo}',
    ']',
    '  % title comment',
    '  {Multi-line',
    '   Code Slide}',
    '  {Sub header}',
    '  \\begin{lstlisting}',
    '  \\end{frame}',
    '  \\end{lstlisting}',
    '  % \\end{frame}',
    '  Use \\verb|\\end{frame}| safely.',
    '  100\\% valid percent.',
    '\\end{frame}',
    '',
    '\\againframe<2>[',
    '  plain',
    ']{future:key}',
    '',
    '\\begin{frame}[label=future:key]',
    '  % \\frametitle{Old Commented Title}',
    '  \\frametitle{Forward Target}',
    '  \\framesubtitle{Extra Subtitle}',
    '  Body\\pause',
    '  More',
    '\\end{frame}',
    '',
    '\\appendix',
    '\\begin{frame}{Backup Slide}',
    '  Appendix details.',
    '\\end{frame}',
    '\\end{document}',
  ].join('\n');

  const frames = beamerParser.parseBeamerFrames(deck);
  assert.equal(frames.length, 4);

  assert.equal(frames[0].title, 'Multi-line Code Slide');
  assert.equal(frames[0].subtitle, 'Sub header');
  assert.equal(frames[0].sectionTitle, 'Intro: \\textbf{Fast} $O(n)$');
  assert.equal(frames[0].frameLabel, 'code:demo');
  assert.equal(frames[0].isFragile, true);
  assert.ok(frames[0].rawSource.includes('100\\% valid percent.'), 'Fragile frame must not terminate early on verbatim/commented \\end{frame}');

  assert.equal(frames[1].isAgainFrame, true);
  assert.equal(frames[1].againTarget, 'future:key');
  assert.ok(frames[1].title.includes('Forward Target'), 'Forward-referenced \\againframe should resolve target title');

  assert.equal(frames[2].title, 'Forward Target');
  assert.equal(frames[2].subtitle, 'Extra Subtitle');
  assert.equal(frames[2].estimatedSteps, 2);

  assert.equal(frames[3].title, 'Backup Slide');
  assert.equal(frames[3].isBackup, true);
});

await test('beamerParser: lossless keyboard/drag reorder preserves blank lines, comments, CRLF, round-trip identity, and section/appendix boundaries', () => {
  const deck = [
    '\\documentclass{beamer}',
    '\\begin{document}',
    '\\section{Intro}',
    '',
    '% Section-level header note (stays in place)',
    '',
    '% Attached to Slide A',
    '\\begin{frame}[fragile]{Slide A}',
    '  Alpha',
    '\\end{frame} % end A',
    '',
    '% Standalone divider between slots',
    '',
    '% Attached to Slide B',
    '\\begin{frame}{Slide B}',
    '  Beta',
    '\\end{frame}',
    '',
    '\\begin{frame}{Slide C}',
    '  Gamma',
    '\\end{frame}',
    '',
    '\\section{Methods}',
    '\\begin{frame}{Method 1}',
    '  Delta',
    '\\end{frame}',
    '',
    '\\appendix',
    '\\begin{frame}{Backup 1}',
    '  Eps',
    '\\end{frame}',
    '\\end{document}',
  ].join('\r\n');

  // Move Slide A down (index 0 -> index 1)
  const down1 = beamerParser.moveBeamerFrameInSource(deck, 0, 1);
  assert.equal(down1.ok, true);
  assert.equal(down1.newIndex, 1);
  const fAfterDown1 = beamerParser.parseBeamerFrames(down1.text);
  assert.deepEqual(fAfterDown1.map((f) => f.title), ['Slide B', 'Slide A', 'Slide C', 'Method 1', 'Backup 1']);
  // Preserves CRLF, standalone divider, and keeps attached comments traveling with their frames!
  assert.ok(down1.text.includes('\r\n% Standalone divider between slots\r\n'));
  assert.ok(down1.text.includes('% Attached to Slide B\r\n\\begin{frame}{Slide B}'));
  assert.ok(down1.text.includes('% Attached to Slide A\r\n\\begin{frame}[fragile]{Slide A}'));
  assert.ok(down1.text.includes('\\end{frame} % end A'));

  // Exact bit-for-bit round-trip when moving back up!
  const backUp = beamerParser.moveBeamerFrameInSource(down1.text, 1, -1);
  assert.equal(backUp.ok, true);
  assert.equal(backUp.newIndex, 0);
  assert.equal(backUp.text, deck, 'Moving down then up must be a 100% bit-for-bit identity');

  // Moving Slide A to the very end of Intro (insertBeforeIdx = 3, right before \section{Methods}) MUST SUCCEED!
  const toEndOfSec = beamerParser.reorderBeamerFrameInSource(deck, 0, 3);
  assert.equal(toEndOfSec.ok, true);
  assert.equal(toEndOfSec.newIndex, 2);
  assert.deepEqual(
    beamerParser.parseBeamerFrames(toEndOfSec.text).map((f) => f.title),
    ['Slide B', 'Slide C', 'Slide A', 'Method 1', 'Backup 1'],
  );

  // Moving across \section boundary MUST BE BLOCKED cleanly
  const crossSec = beamerParser.moveBeamerFrameInSource(deck, 2, 1);
  assert.equal(crossSec.ok, false);
  assert.equal(crossSec.reason, 'cross-section');

  // Moving across \appendix boundary MUST BE BLOCKED cleanly
  const crossApp = beamerParser.moveBeamerFrameInSource(deck, 3, 1);
  assert.equal(crossApp.ok, false);
  assert.equal(crossApp.reason, 'cross-appendix');
});

await test('overlayWorkbench: ignores commented \\item/\\pause and preserves optional labels and comments', () => {
  const frameSrc = [
    '\\begin{frame}{Points}',
    '  \\begin{itemize}',
    '    % \\item Commented out',
    '    \\item First point % keep note',
    '    \\pause',
    '    \\item[Key] Second point',
    '    \\item<3-4> Third point',
    '  \\end{itemize}',
    '\\end{frame}',
  ].join('\n');
  const items = overlayWorkbench.parseOverlayItems(frameSrc);
  assert.equal(items.length, 3);
  assert.equal(items[0].startStep, 1);
  assert.equal(items[1].startStep, 2);
  assert.ok(items[1].previewText.includes('[Key]'));
  assert.equal(items[2].startStep, 3);
  assert.equal(items[2].endStep, 4);

  items[1].startStep = 2;
  items[1].endStep = null;
  assert.equal(overlayWorkbench.rebuildFrameWithOverlays(frameSrc, items), frameSrc);
  const rebuilt = overlayWorkbench.rebuildFrameWithOverlays(frameSrc, items, 'normalize');
  assert.ok(rebuilt.includes('% \\item Commented out'));
  assert.ok(rebuilt.includes('% keep note'));
  assert.ok(rebuilt.includes('\\item<2->[Key] Second point'));
  assert.ok(!rebuilt.includes('\n    \\pause\n'));
});

await test('Beamer: only complete, contiguous framepages map to the PDF', () => {
  const aux = String.raw`\beamer@framepages {1}{1}\beamer@framepages {2}{4}\beamer@framepages {5}{5}`;
  assert.deepEqual(beamerParser.verifiedFramePages([aux], 3, 5), [[1], [2, 3, 4], [5]]);
  for (const bad of [aux.replace('{2}', '{3}'), aux.replace('{4}', '{5}'), aux.replace('{5}{5}', '{5}{6}')]) {
    assert.equal(beamerParser.verifiedFramePages([bad], 3, 5), null);
  }
  assert.equal(beamerParser.verifiedFramePages([aux], 4, 5), null);
  assert.equal(beamerParser.verifiedFramePages([aux], 3, 6), null);
});

await test('Beamer: command frames, protected literals, CRLF notes and metadata round trip', () => {
  const deck = String.raw`\documentclass {ctexbeamer}
% \title{ignored}
\title[短]{长标题}
\newcommand{\demo}{\frame{not a slide}}
\begin{document}
\frame{\titlepage}
\frame<1->[label=a]{\frametitle<2->[短]{原题}正文 {A}\note<2>[item]{旧备注} % 保留
}
\begin{frame}[fragile]{示例}
\verb|\note{demo}|
\begin{verbatim}
\end{frame}
\frame{demo}
\note{demo}
\end{verbatim}
\end{frame}
\againframe{a}
\end{document}
\frame{unused}`.replace(/\n/g, '\r\n');
  const frames = beamerParser.parseBeamerFrames(deck);
  assert.equal(frames.length, 4);
  const [cover, source, literal, again] = frames;
  assert.ok(cover.isCover && again.isAgainFrame);
  assert.equal(source.title, '原题');
  assert.equal(beamerParser.editableFrameTitle(source.rawSource), '原题');
  assert.equal(beamerParser.updateFrameTitleInSource(source.rawSource, '新题'), source.rawSource.replace('原题', '新题'));
  assert.equal(beamerParser.updateFrameNotesInSource(source.rawSource, '新备注'), source.rawSource.replace('旧备注', '新备注'));
  assert.deepEqual(literal.notes, []);
  assert.deepEqual(beamerParser.parseBeamerFrames(beamerParser.updateFrameNotesInSource(cover.rawSource, '讲义'))[0].notes, ['讲义']);
  const meta = beamerParser.extractBeamerDocMeta(deck);
  assert.equal(beamerParser.applyBeamerDocMeta(deck, meta), deck);
  assert.equal(beamerParser.applyBeamerDocMeta(deck, { ...meta, title: '题目' }), deck.replace('长标题', '题目'));
});

await test('Beamer: editing one overlay leaves other specs, pauses and code examples intact', () => {
  const src = String.raw`\begin{itemize}[<+->]
  \item first
  \item<+-> second
  \item<1,3> third
  \pause
  \item[Key] fourth % keep
\end{itemize}
\begin{verbatim}
  \item literal
\end{verbatim}`;
  const items = overlayWorkbench.parseOverlayItems(src);
  assert.deepEqual(items.map(it => it.startStep), [1, 2, 1, 4]);
  items[3].startStep = 5;
  assert.equal(overlayWorkbench.rebuildFrameWithOverlays(src, items, new Set([items[3].lineIndex])), src.replace('[Key]', '<5->[Key]'));
  assert.equal(overlayWorkbench.rebuildFrameWithOverlays(src, []), src);
});

await test('beamerParser: 80-slide deck parse & adjacent reorder stay fast (< 15ms) with minimal diff span', () => {
  const parts = ['\\documentclass[aspectratio=169]{beamer}\n\\begin{document}\n'];
  for (let i = 1; i <= 80; i++) {
    if (i % 10 === 1) parts.push(`\\section{Section ${Math.ceil(i / 10)}}\n\n`);
    parts.push(
      `% Slide ${i} comment\n` +
      `\\begin{frame}${i % 4 === 0 ? '[fragile]' : ''}{Slide ${i}: Convergence Analysis}\n` +
      `  \\begin{itemize}\n` +
      `    \\item Point A for slide ${i}\n` +
      `    \\item Point B with $\\lambda_{${i}} = O(n^{-1/2})$\n` +
      `  \\end{itemize}\n` +
      `\\end{frame}\n\n`,
    );
  }
  parts.push('\\end{document}\n');
  const bigDeck = parts.join('');

  // Warmup
  beamerParser.parseBeamerFrames(bigDeck);

  const t0 = performance.now();
  const frames = beamerParser.parseBeamerFrames(bigDeck);
  const parseMs = performance.now() - t0;

  assert.equal(frames.length, 80);
  assert.ok(parseMs < 15, `Expected 80-slide parse < 15ms, got ${parseMs.toFixed(2)}ms`);

  const t1 = performance.now();
  const moved = beamerParser.moveBeamerFrameInSource(bigDeck, 44, 1);
  const reorderMs = performance.now() - t1;

  assert.equal(moved.ok, true);
  assert.equal(moved.newIndex, 45);
  assert.ok(reorderMs < 15, `Expected 80-slide reorder < 15ms, got ${reorderMs.toFixed(2)}ms`);
  // Minimal replacement span should touch only the 2 adjacent slides (< 5% of total deck size)
  assert.ok((moved.changedTo - moved.changedFrom) < bigDeck.length * 0.05);
  console.log(`       (80-slide deck: parse=${parseMs.toFixed(2)}ms, reorder=${reorderMs.toFixed(2)}ms)`);
});

// ---------------------------------------------------------------------------
// 3. Preflight Submission Analyzer — All arXiv & Journal Rules + 50-Item Perf Check
// ---------------------------------------------------------------------------

await test('preflightAnalyzer: catches unresolved refs/cites (with .aux & .bib), log overfull/missing chars, draft leftovers, and absolute/unused figures', () => {
  const tex = [
    '\\documentclass{article}',
    '\\graphicspath{{C:/Users/alice/figs/}{figures/}}',
    '\\begin{document}',
    '\\section{Intro}\\label{sec:intro}',
    'See \\ref{sec:intro}, \\eqref{eq:in_aux}, and missing \\cref{eq:missing_1,thm:missing_2}.',
    'Cite \\cite{smith2024, missing2025} and \\nocite{*}.',
    '\\todo[inline]{Finish proof before deadline}',
    'This needs review: \\textcolor{red}{check constant $C$}.',
    'We also left FIXME: tighten bound in body.',
    '% TODO: verify table units',
    'Symbol 𝕏 causes font warning here.',
    '\\includegraphics{C:\\Users\\alice\\Desktop\\plot1.png}',
    '\\includegraphics{/Users/alice/paper/plot2.pdf}',
    '\\includegraphics{figures/used_fig}',
    '\\begin{verbatim}',
    '% TODO: ignore inside verbatim',
    '\\textcolor{red}{ignore inside verbatim}',
    '\\end{verbatim}',
    '\\end{document}',
  ].join('\n');

  const auxText = '\\newlabel{eq:in_aux}{{3.1}{2}{Energy}{equation.3.1}{}}\n';
  const bibText = [
    '@comment{ignored_key,}',
    '@string{j = "Annals"}',
    '@article{smith2024,',
    '  author = {Smith, A.},',
    '  title = {Spectral Methods},',
    '  year = {2024}',
    '}',
  ].join('\n');

  const compileLog = [
    'Overfull \\hbox (6.50pt too wide) in paragraph at lines 4--5',
    'Overfull \\hbox (10.00pt too wide) in paragraph at lines 5--6',
    'Overfull \\hbox (14.23pt too wide) in paragraph at lines 5--7',
    'Overfull \\hbox (18.4pt too wide) detected at line 11',
    'Missing character: There is no 𝕏 (U+1D54F) in font [lmroman10-regular]:mapping=tex-text;!',
  ].join('\n');

  const report = preflight.analyzeManuscriptPreflight({
    texSource: tex,
    extraTexSources: ['\\includegraphics{figures/used_in_extra.pdf}'],
    bibSources: [bibText],
    auxTexts: [auxText],
    compileLog,
    projectFigures: ['figures/used_fig.pdf', 'figures/used_in_extra.pdf', 'figures/orphan_chart.png'],
  });

  // (a) Refs: sec:intro (doc) & eq:in_aux (.aux) resolved; eq:missing_1 & thm:missing_2 caught!
  const refErrs = report.issues.filter((i) => i.category === 'ref' && i.severity === 'error');
  assert.deepEqual(refErrs.map((i) => i.line), [5, 5]);
  assert.ok(refErrs.some((i) => i.title.includes('eq:missing_1')));
  assert.ok(refErrs.some((i) => i.title.includes('thm:missing_2')));
  assert.ok(!refErrs.some((i) => i.title.includes('eq:in_aux')), '.aux label must resolve cleanly');

  // (a) Cites: smith2024 resolved via parseBibKeys, missing2025 caught, \nocite{*} ignored
  const citeErrs = report.issues.filter((i) => i.category === 'cite' && i.severity === 'error');
  assert.equal(citeErrs.length, 1);
  assert.ok(citeErrs[0].title.includes('missing2025'));
  assert.equal(citeErrs[0].line, 6);

  // (b) Log: only > 10pt Overfull \hbox (14.23pt & 18.4pt) + Missing char 𝕏 mapped to exact line 11!
  const logIssues = report.issues.filter((i) => i.category === 'log');
  const overfulls = logIssues.filter((i) => i.title.includes('Overfull'));
  assert.equal(overfulls.length, 2, 'Should flag only > 10pt overfull hboxes (skip 6.5pt and 10.0pt)');
  assert.deepEqual(overfulls.map((i) => i.line), [5, 11]);
  const missingChars = logIssues.filter((i) => i.title.includes('𝕏'));
  assert.equal(missingChars.length, 1);
  assert.equal(missingChars[0].line, 11, 'Missing character should jump to exact line in texSource');

  // (c) Draft leftovers: \todo (line 7), \textcolor{red} (line 8), bare FIXME: (line 9), % TODO: (line 10); verbatim ignored!
  const draftIssues = report.issues.filter((i) => i.category === 'draft');
  assert.deepEqual(draftIssues.map((i) => i.line), [7, 8, 9, 10]);

  // (d) Absolute paths (\graphicspath line 2, C:\ line 12, /Users/ line 13) + unreferenced orphan_chart.png (NOT used_in_extra.pdf!)
  const figIssues = report.issues.filter((i) => i.category === 'figure');
  const absIssues = figIssues.filter((i) => i.severity === 'error');
  assert.equal(absIssues.length, 3);
  assert.deepEqual(absIssues.map((i) => i.line), [2, 12, 13]);
  const unusedFigs = figIssues.filter((i) => i.severity === 'warning');
  assert.equal(unusedFigs.length, 1);
  assert.ok(unusedFigs[0].title.includes('orphan_chart.png'));

  // (e) Every single finding has a valid clickable line >= 1
  for (const it of report.issues) assert.ok(Number.isInteger(it.line) && it.line >= 1, `Invalid line for ${it.title}`);
  for (const td of report.todos) assert.ok(Number.isInteger(td.line) && td.line >= 1);
});

await test('preflightAnalyzer: handles commented % \\begin{document} sub-files and \\verb|%| comment traps (regression #68)', () => {
  const subFile = [
    '% \\begin{document}',
    '\\begin{equation}',
    '  x = sin(t) \\label{eq:sub1}',
    '\\end{equation}',
    'Use \\verb|100% \\ref{eq:inverb}| then cite \\eqref{eq:missing_after_verb} % TODO: check after verb',
    'Escaped \\\\verb|notverb| and \\ref{eq:sub1}.',
  ].join('\n');
  const rep = preflight.analyzeManuscriptPreflight({ texSource: subFile });
  assert.equal(rep.stats.equations, 1, 'Sub-file with commented % \\begin{document} must still scan equations');
  assert.equal(rep.stats.labels, 1, 'Sub-file must still scan labels');
  const refErrs = rep.issues.filter((i) => i.category === 'ref' && i.severity === 'error');
  assert.equal(refErrs.length, 1);
  assert.ok(refErrs[0].title.includes('eq:missing_after_verb'), '\\eqref after \\verb|%| must not be truncated as comment');
  assert.ok(!refErrs.some((i) => i.title.includes('eq:inverb')), '\\ref inside \\verb|...| must be ignored');
  const draftErrs = rep.issues.filter((i) => i.category === 'draft');
  assert.equal(draftErrs.length, 1);
  assert.equal(draftErrs[0].line, 5);
});

await test('preflightAnalyzer: 50+ finding performance check runs fast (< 25ms)', () => {
  const lines = ['\\documentclass{article}', '\\begin{document}'];
  const logLines = [];
  const projectFigures = [];
  for (let i = 1; i <= 20; i++) {
    lines.push(`Paragraph ${i}: missing \\eqref{eq:miss_${i}}, cite \\cite{bad_${i}}, \\todo{Fix ${i}}, \\textcolor{red}{note ${i}}.`);
    lines.push(`\\includegraphics{/Users/researcher/img_${i}.png}`);
    logLines.push(`Overfull \\hbox (${(12 + i * 0.5).toFixed(2)}pt too wide) in paragraph at lines ${i * 2}--${i * 2 + 1}`);
    projectFigures.push(`figures/unused_${i}.png`);
  }
  // Pad with 1,500 normal manuscript lines
  for (let p = 1; p <= 1500; p++) {
    lines.push(`Standard academic prose line ${p} with inline math $\\alpha_{${p}} + \\beta_{${p}} = 1$.`);
  }
  lines.push('\\end{document}');
  const texSource = lines.join('\n');
  const compileLog = logLines.join('\n');

  // Warmup
  preflight.analyzeManuscriptPreflight({ texSource, bibKeys: new Set(['valid2024']), compileLog, projectFigures });

  const t0 = performance.now();
  const rep = preflight.analyzeManuscriptPreflight({ texSource, bibKeys: new Set(['valid2024']), compileLog, projectFigures });
  const ms = performance.now() - t0;

  assert.ok(rep.issues.length >= 100, `Expected >= 100 issues, got ${rep.issues.length}`);
  assert.ok(ms < 25, `Expected 50+ finding preflight < 25ms, got ${ms.toFixed(2)}ms`);
  console.log(`       (Preflight ${rep.issues.length} findings across ${lines.length} lines: ${ms.toFixed(2)}ms)`);
});

// ---------------------------------------------------------------------------
// 4. Pinned Ref Panel — Live .aux Number Display & Instant Esc Close
// ---------------------------------------------------------------------------

await test('pinnedRefPanel: resolves live .aux numbers and formats Swiss-editorial header parts', () => {
  const auxText = [
    '\\newlabel{eq:energy}{{12}{3}{Energy}{equation.12}{}}',
    '\\newlabel{thm:spectral}{{3.2}{5}{Spectral Bound}{theorem.3.2}{}}',
    '\\newlabel{sec:method}{{4.1}{7}{Method}{subsection.4.1}{}}',
  ].join('\n');
  const auxMap = pointToCite.parseAuxLabels([auxText]);

  assert.equal(pinnedRef.resolvePinnedAuxNumber('eq:energy', auxMap, 'Equation'), '(12)');
  assert.equal(pinnedRef.resolvePinnedAuxNumber('thm:spectral', auxMap, 'Theorem'), '3.2');
  assert.equal(pinnedRef.resolvePinnedAuxNumber('sec:method', auxMap, 'Section'), '§4.1');
  assert.equal(pinnedRef.resolvePinnedAuxNumber('missing:key', auxMap, 'Theorem'), '');

  const parts = pinnedRef.formatPinnedRefHeaderParts(
    {
      kind: '定理',
      title: '谱收敛',
      label: 'thm:spectral',
      filePath: 'paper.tex',
      startLine: 10,
      endLine: 18,
      sourceExcerpt: '\\begin{theorem}...\\end{theorem}',
    },
    pinnedRef.resolvePinnedAuxNumber('thm:spectral', auxMap, '定理'),
  );
  assert.equal(parts.heading, '定理 · 谱收敛');
  assert.equal(parts.auxBadge, '3.2');
  assert.equal(parts.labelText, 'thm:spectral');
});

await test('pinnedRefPanel: instant Esc dismisses cleanly, respects higher modals, and leaks zero window listeners', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  const winListeners = [];
  let modalOpen = false;
  let activeEl = null;

  function makeEl(id = '') {
    const classes = new Set();
    const attrs = {};
    const children = [];
    const node = {
      id,
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      title: '',
      style: { setProperty() {} },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, v) => (v ? classes.add(c) : classes.delete(c)),
      },
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k]; },
      addEventListener() {},
      removeEventListener() {},
      contains(other) { return other === node || children.includes(other); },
      closest() { return null; },
      appendChild(ch) { children.push(ch); return ch; },
      querySelector(sel) {
        if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
        return null;
      },
      set innerHTML(_v) {},
    };
    if (id) byId.set(id, node);
    return node;
  }

  const byId = new Map();
  const pane = makeEl('editor-pane');
  const rootEl = makeEl('pinned-ref-drawer');
  const titleEl = makeEl('pinned-ref-title');
  const auxEl = makeEl('pinned-ref-aux');
  const labelEl = makeEl('pinned-ref-label');
  const badgeEl = makeEl('pinned-ref-badge');
  const jumpEl = makeEl('pinned-ref-jump');
  const closeEl = makeEl('pinned-ref-close');
  const bodyEl = makeEl('pinned-ref-body');
  const resizerEl = makeEl('pinned-ref-resizer');
  [titleEl, auxEl, labelEl, badgeEl, jumpEl, closeEl, bodyEl, resizerEl].forEach((c) => rootEl.appendChild(c));

  globalThis.window = {
    innerHeight: 900,
    addEventListener(type, fn, capture) { winListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn, capture) {
      const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  globalThis.document = {
    documentElement: { lang: 'en' },
    get activeElement() { return activeEl; },
    getElementById: id => byId.get(id) ?? null,
    createElement: (tag) => makeEl(tag),
    querySelector: (sel) => (modalOpen && sel.includes('.modal-backdrop.visible') ? {} : null),
  };

  try {
    const panel = new pinnedRef.PinnedReferencePanel(rootEl, () => {});
    const auxMap = pointToCite.parseAuxLabels(['\\newlabel{thm:main}{{2.4}{3}{Main}{theorem.2.4}{}}']);

    await panel.pin(
      {
        kind: 'Theorem',
        title: 'Main Bound',
        label: 'thm:main',
        filePath: 'paper.tex',
        startLine: 12,
        endLine: 20,
        sourceExcerpt: '\\begin{theorem}\\label{thm:main} x > 0 \\end{theorem}',
      },
      '',
      false,
      auxMap,
    );

    assert.equal(panel.isOpen(), true);
    assert.equal(pane.classList.contains('has-pinned-ref'), true);
    const neighbor = { filePath: 'paper.tex', startLine: 11, displayKind: 'Theorem', label: 'other' };
    const moved = { ...neighbor, startLine: 48, label: 'thm:main' };
    assert.equal(panel.matchTheorem([neighbor, moved]), moved, 'Labels outrank nearby theorem numbers');
    assert.equal(panel.matchTheorem([neighbor]), null, 'A deleted label cannot silently repin to its neighbor');
    assert.equal(auxEl.textContent, '2.4');
    assert.equal(auxEl.hidden, false);
    assert.equal(labelEl.textContent, 'thm:main');
    assert.equal(winListeners.length, 1, 'Esc listener registered on open');

    // Esc ignored while a higher modal is open and focus is outside panel
    modalOpen = true;
    let prevented = false;
    winListeners[0].fn({ key: 'Escape', defaultPrevented: false, isComposing: false, preventDefault() { prevented = true; }, stopPropagation() {} });
    assert.equal(panel.isOpen(), true);
    assert.equal(prevented, false);

    // Esc closes instantaneously once modal is gone
    modalOpen = false;
    winListeners[0].fn({ key: 'Escape', defaultPrevented: false, isComposing: false, preventDefault() { prevented = true; }, stopPropagation() {} });
    assert.equal(panel.isOpen(), false);
    assert.equal(pane.classList.contains('has-pinned-ref'), false);
    assert.equal(prevented, true);
    assert.equal(winListeners.length, 0, 'Esc listener cleanly removed on close (zero leak)');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

// ---------------------------------------------------------------------------
// 5. Article Manager — Parallel Chapter Prefetch & Per-File LRU Cache (15-Chapter Book)
// ---------------------------------------------------------------------------

await test('articleManager: parallelizes 15 chapter reads and hits O(1) per-file cache (< 5ms warm) with instant edit invalidation', async () => {
  articleManager.clearArticleParseCache();
  const rootPath = 'C:\\book\\main.tex';
  const chapterFiles = new Map();
  const rootLines = ['\\documentclass{book}', '\\newtheorem{theorem}{Theorem}', '\\begin{document}'];
  for (let i = 1; i <= 15; i++) {
    const chName = `ch${String(i).padStart(2, '0')}`;
    rootLines.push(`\\input{${chName}}`);
    const chLines = [
      `\\chapter{Chapter ${i}}`,
      `\\section{Analysis ${i}}`,
      `\\begin{theorem}[Bound ${i}]\\label{thm:c${i}}`,
      `  Statement for chapter ${i}.`,
      `\\end{theorem}`,
    ];
    for (let p = 0; p < 120; p++) chLines.push(`Prose line ${p} in chapter ${i} with $x_{${p}} > 0$.`);
    chapterFiles.set(`c:\\book\\${chName}.tex`, chLines.join('\n'));
  }
  rootLines.push('\\end{document}');
  const rootText = rootLines.join('\n');

  let inFlight = 0;
  let maxConcurrent = 0;
  const asyncReader = async (absPath) => {
    inFlight++;
    if (inFlight > maxConcurrent) maxConcurrent = inFlight;
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    return chapterFiles.get(absPath.toLowerCase()) ?? null;
  };

  const tCold0 = performance.now();
  const cold = await articleManager.analyzeArticleStructure(rootPath, rootText, asyncReader);
  const coldMs = performance.now() - tCold0;
  assert.equal(cold.files.length, 16);
  assert.equal(cold.theorems.length, 15);
  assert.ok(maxConcurrent >= 10, `Expected parallel chapter prefetch (>= 10 concurrent), got ${maxConcurrent}`);

  // Warm scan with instant cached reader (simulating externalReadCache in main.ts)
  const syncReader = async (absPath) => chapterFiles.get(absPath.toLowerCase()) ?? null;
  const tWarm0 = performance.now();
  const warm = await articleManager.analyzeArticleStructure(rootPath, rootText, syncReader);
  const warmMs = performance.now() - tWarm0;

  assert.equal(warm.files.length, 16);
  assert.equal(warm.sections.length, cold.sections.length);
  assert.equal(warm.theorems.length, 15);
  assert.ok(warmMs < 5, `Expected warm 15-chapter parse < 5ms, got ${warmMs.toFixed(2)}ms`);

  // Editing chapter 7 invalidates ONLY chapter 7 immediately
  chapterFiles.set('c:\\book\\ch07.tex', '\\chapter{Revised Chapter 7}\n\\begin{theorem}[Updated]\\label{thm:c7}\n  New.\n\\end{theorem}');
  const afterEdit = await articleManager.analyzeArticleStructure(rootPath, rootText, syncReader);
  assert.ok(afterEdit.sections.some((s) => s.title === 'Revised Chapter 7'));
  assert.ok(afterEdit.theorems.some((t) => t.title === 'Updated'));
  console.log(`       (15-chapter book: coldParallel=${coldMs.toFixed(2)}ms maxConcurrent=${maxConcurrent}, warmCache=${warmMs.toFixed(3)}ms)`);
});

await test('articleManager: coalesces concurrent calls, handles commented % \\begin{verbatim} & inline comments, and skips redundant native reads on warm refresh', async () => {
  articleManager.clearArticleParseCache();
  const rootPath = 'C:\\book2\\main.tex';
  const rootText = [
    '\\documentclass{book}',
    '\\begin{document}',
    '% \\begin{verbatim}',
    '\\section{Real Section} % \\input{ghost}',
    '\\input{ch01}',
    '\\input{ch02}',
    '\\begin{verbatim*}',
    '\\section{Inside Verbatim}',
    '\\end{verbatim*}',
    '\\section{After Verbatim}',
    '\\end{document}',
  ].join('\n');

  const chMap = new Map([
    ['c:\\book2\\ch01.tex', '\\section{Ch1}\n\\begin{theorem}[T1]\\label{thm:1}\nx=1\n\\end{theorem}'],
    ['c:\\book2\\ch02.tex', '\\section{Ch2}\n\\begin{theorem}[T2]\\label{thm:2}\ny=2\n\\end{theorem}'],
  ]);

  let readCalls = 0;
  const slowReader = async (absPath) => {
    readCalls++;
    await new Promise((r) => setTimeout(r, 8));
    return chMap.get(absPath.toLowerCase()) ?? null;
  };

  // Two concurrent identical analyzeArticleStructure calls must coalesce into 1 shared read pass
  const [r1, r2] = await Promise.all([
    articleManager.analyzeArticleStructure(rootPath, rootText, slowReader),
    articleManager.analyzeArticleStructure(rootPath, rootText, slowReader),
  ]);
  assert.equal(r1, r2, 'Identical concurrent calls should coalesce to the same promise');
  assert.equal(readCalls, 2, `Expected 2 total chapter reads (coalesced), got ${readCalls}`);
  assert.ok(r1.sections.some((s) => s.title === 'Real Section'));
  assert.ok(r1.sections.some((s) => s.title === 'After Verbatim'));
  assert.ok(!r1.sections.some((s) => s.title === 'Inside Verbatim'), 'verbatim* body must stay ignored');
  assert.equal(r1.theorems.length, 2);

  // Standalone native mode (no readFileFn): cold uses batched file.read (0 file.stat), warm uses 1 file.statMany + 0 file.read
  articleManager.clearArticleParseCache();
  const nativeBridgeMod = await import(loadTsModuleUrl(path.join(ROOT, 'src/bridge/nativeBridge.ts')));
  const bridge = nativeBridgeMod.bridge;
  const prevTransport = bridge.transport;
  const prevIsNative = bridge.isNative;
  const prevInvoke = bridge.invoke.bind(bridge);
  let statManyCalls = 0;
  let readNativeCalls = 0;
  const diskMeta = new Map([
    ['c:\\book2\\ch01.tex', { mtimeMs: 1000, size: 64, content: chMap.get('c:\\book2\\ch01.tex') }],
    ['c:\\book2\\ch02.tex', { mtimeMs: 1000, size: 64, content: chMap.get('c:\\book2\\ch02.tex') }],
  ]);

  bridge.transport = 'webview2';
  bridge.isNative = true;
  bridge.invoke = async (method, params) => {
    if (method === 'file.statMany') {
      statManyCalls++;
      return (params.paths || []).map((p) => {
        const hit = diskMeta.get(String(p).toLowerCase());
        return hit ? { exists: true, mtimeMs: hit.mtimeMs, size: hit.size } : { exists: false };
      });
    }
    if (method === 'file.read') {
      readNativeCalls++;
      const hit = diskMeta.get(String(params.path).toLowerCase());
      return hit ? { path: params.path, content: hit.content, stat: { exists: true, mtimeMs: hit.mtimeMs, size: hit.size } } : null;
    }
    return prevInvoke(method, params);
  };

  try {
    const coldNative = await articleManager.analyzeArticleStructure(rootPath, rootText);
    assert.equal(coldNative.theorems.length, 2);
    assert.equal(readNativeCalls, 2);
    assert.equal(statManyCalls, 0);

    // Warm refresh: 1 batched file.statMany, ZERO file.read IPC calls!
    const warmNative = await articleManager.analyzeArticleStructure(rootPath, rootText);
    assert.equal(warmNative.theorems.length, 2);
    assert.equal(statManyCalls, 1);
    assert.equal(readNativeCalls, 2, 'Warm native refresh must make 0 redundant file.read IPCs');

    // Mutate only ch02 on disk -> 1 file.statMany + ONLY 1 file.read for ch02!
    diskMeta.set('c:\\book2\\ch02.tex', {
      mtimeMs: 2000,
      size: 80,
      content: '\\section{Ch2 Revised}\n\\begin{theorem}[T2b]\\label{thm:2b}\nz=3\n\\end{theorem}',
    });
    const updatedNative = await articleManager.analyzeArticleStructure(rootPath, rootText);
    assert.equal(statManyCalls, 2);
    assert.equal(readNativeCalls, 3, 'Only the 1 changed chapter should trigger file.read');
    assert.ok(updatedNative.sections.some((s) => s.title === 'Ch2 Revised'));
  } finally {
    bridge.transport = prevTransport;
    bridge.isNative = prevIsNative;
    bridge.invoke = prevInvoke;
  }
});

// ---------------------------------------------------------------------------
// 5b. Figure Layout & Formula Editor — Round-Trip, XSS & Dark-Theme Hygiene
// ---------------------------------------------------------------------------

await test('figureLayout & formulaEditor: round-trip LaTeX generation, NaN guards, XSS-free DOM, and 6-theme contrast', () => {
  const figTex = figureLayout.buildMultiFigureLatex({
    entries: [
      { srcPath: 'figures\\a.png', relPath: 'figures\\a.png', caption: 'Left panel', trim: '2mm 0mm 2mm 0mm', needsImport: false },
      { srcPath: 'figures/b.pdf', relPath: 'figures/b.pdf', caption: 'Right panel', trim: '', needsImport: false },
    ],
    columns: NaN,
    uniformWidth: NaN,
    mainCaption: 'Comparison',
    mainLabel: 'fig:comp',
  });
  assert.ok(figTex.includes('figures/a.png'), 'Windows backslashes must normalize to forward slashes in LaTeX');
  assert.ok(figTex.includes('trim=2mm 0mm 2mm 0mm,clip'));
  assert.ok(figTex.includes('\\caption{Comparison}'));
  assert.ok(figTex.includes('\\label{fig:comp}'));
  const parsedFig = figureLayout.parseExistingFigureEnv(figTex);
  assert.equal(parsedFig.entries.length, 2);
  assert.equal(parsedFig.entries[0].caption, 'Left panel');
  assert.equal(parsedFig.mainCaption, 'Comparison');
  assert.equal(parsedFig.mainLabel, 'fig:comp');

  const fmTex = formulaEditor.buildFormulaLatex('pmatrix', [['a', 'b'], ['c', 'd']], true);
  assert.ok(fmTex.startsWith('\\[\n\\begin{pmatrix}'));
  const parsedFm = formulaEditor.parseExistingFormulaEnv(fmTex);
  assert.ok(parsedFm);
  assert.equal(parsedFm.env, 'pmatrix');
  assert.deepEqual(parsedFm.rows, [['a', 'b'], ['c', 'd']]);
  assert.ok(formulaEditor.buildFormulaLatex('align*', [], true).includes('\\begin{align*}'));

  // Static XSS & dark-theme audit on figureLayout.ts and formulaEditor.ts
  const figSrc = fs.readFileSync(path.join(ROOT, 'src/features/visual/figureLayout.ts'), 'utf8');
  assert.equal(figSrc.includes('.innerHTML'), false, 'figureLayout.ts must use safe DOM nodes instead of innerHTML');
  const fmSrc = fs.readFileSync(path.join(ROOT, 'src/features/visual/formulaEditor.ts'), 'utf8');
  assert.equal(fmSrc.includes('.innerHTML'), false, 'formulaEditor.ts must use safe DOM nodes instead of innerHTML');
  assert.ok(fmSrc.includes('background:var(--bg-canvas)'), 'formulaEditor preview must honor all 6 themes via --bg-canvas');
});

// ---------------------------------------------------------------------------
// 6. TeXline Redlines & Cross-Track CSS Class Contract Audit
// ---------------------------------------------------------------------------

await test('invariants: zero Chinese periods (。) in UI strings, zero .kbd-cap, and 1:1 Wave 3 CSS class contracts', () => {
  const uiOwnedFiles = [
    'src/features/visual/tableEditor.ts',
    'src/features/visual/figureLayout.ts',
    'src/features/visual/formulaEditor.ts',
    'src/features/visual/tikzWorkbench.ts',
    'src/features/beamer/beamerMode.ts',
    'src/features/beamer/overlayWorkbench.ts',
    'src/features/article/preflightAnalyzer.ts',
    'src/features/article/preflightModal.ts',
    'src/features/article/pinnedRefPanel.ts',
    'src/features/article/articleManager.ts',
  ];

  for (const rel of uiOwnedFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    // Ignore regex character classes matching 。 in punctuation checks (e.g. /[.。!?]/)
    const withoutRegexLit = src.replace(/\/[^/\n]+\/[gimsuy]*/g, '');
    assert.equal(withoutRegexLit.includes('。'), false, `Found forbidden Chinese period '。' in ${rel}`);
    assert.equal(src.includes('kbd-cap'), false, `Found forbidden .kbd-cap in ${rel}`);
  }

  // Verify every CSS contract class shared with @aesthetics (#53) is present in our source files
  const tableSrc = fs.readFileSync(path.join(ROOT, 'src/features/visual/tableEditor.ts'), 'utf8');
  assert.ok(tableSrc.includes('tb-paste-meta'));
  assert.ok(tableSrc.includes('tb-align-btn'));
  assert.ok(tableSrc.includes('is-siunitx'));

  const beamerSrc = fs.readFileSync(path.join(ROOT, 'src/features/beamer/beamerMode.ts'), 'utf8');
  assert.ok(beamerSrc.includes('is-reordered'));

  const pfModalSrc = fs.readFileSync(path.join(ROOT, 'src/features/article/preflightModal.ts'), 'utf8');
  assert.ok(pfModalSrc.includes('is-clickable'));
  assert.ok(pfModalSrc.includes('pf-cat-pill'));
  assert.ok(pfModalSrc.includes('pf-readiness-badge'));
  assert.ok(pfModalSrc.includes('is-ready') && pfModalSrc.includes('is-warn') && pfModalSrc.includes('is-blocked'));

  const pinSrc = fs.readFileSync(path.join(ROOT, 'src/features/article/pinnedRefPanel.ts'), 'utf8');
  assert.ok(pinSrc.includes('pinned-ref-aux'));
  assert.ok(pinSrc.includes('pinned-ref-label'));
  assert.ok(pinSrc.includes('pinned-ref-actions'));

  // Regression #68: tikzWorkbench must escape customDash, expr, and kind in inspector innerHTML
  const tikzSrc = fs.readFileSync(path.join(ROOT, 'src/features/visual/tikzWorkbench.ts'), 'utf8');
  assert.ok(tikzSrc.includes('escHtml(pa.customDash'));
  assert.ok(tikzSrc.includes('escHtml(pa.expr'));
  assert.ok(tikzSrc.includes('escHtml(pa.kind)'));
});

console.log(`\nPASS: all ${passed} power-tools v2.1 tests passed!`);
