import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function loadTsModule(relPath) {
  const absPath = path.join(rootDir, relPath);
  const built = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    loader: { '.css': 'empty' },
    target: 'node22',
    logLevel: 'silent',
  });
  const code = built.outputFiles[0].text;
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(url);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

console.log('Running TeXline v2.1 research-kit unit tests...');

const labelMod = await loadTsModule('src/features/extensions/labelRefactor.ts');
const wcMod = await loadTsModule('src/features/extensions/wordCount.ts');
const bundleMod = await loadTsModule('src/features/extensions/submissionBundle.ts');
const snippetMod = await loadTsModule('src/features/extensions/snippetPacks.ts');
const catalogMod = await loadTsModule('src/features/extensions/extensionCatalog.ts');
const compMod = await loadTsModule('src/features/completion/completionEngine.ts');

// =====================================================================
// 1. Multi-Key Safe Label Refactor (labelRefactor.ts)
// =====================================================================

await test('labelRefactor: renames single & multi-key refs while preserving whitespace and skipping partial prefixes', () => {
  const src = [
    '\\begin{theorem}\\label{old}',
    'See \\ref{old}, \\eqref{old}, \\autoref{old}, \\pageref{old}, \\nameref{old}, \\vref{old}, \\Vref{old}.',
    'Multi: \\cref{a,  old,   b} and \\Cref{ old , old_2 , my_old , old }.',
    'Pages: \\cpageref{x, old, y} and \\Cpageref*{old, z} and \\ref*{old}.',
    'Ranges: \\crefrange{old}{old_2} and \\Crefrange{sec:1}{ old } and \\cpagerefrange{old}{old}.',
    'Hyper: \\hyperref[ old ]{Theorem~\\ref*{old}} and \\label[theorem]{old}.',
    'Partial decoys: \\label{old_2} \\ref{old:2} \\cref{old_2, old2, xold}.',
    '\\end{theorem}',
  ].join('\n');

  const hits = labelMod.findLabelOccurrencesInText(src, 'old', 'C:\\paper\\main.tex', 'main.tex');
  assert.equal(hits.length, 21, `expected 21 exact matches, got ${hits.length}`);

  const renamed = labelMod.applyOccurrencesToText(src, hits, 'thm:main', 'old');
  assert.ok(renamed !== null);

  const expected = [
    '\\begin{theorem}\\label{thm:main}',
    'See \\ref{thm:main}, \\eqref{thm:main}, \\autoref{thm:main}, \\pageref{thm:main}, \\nameref{thm:main}, \\vref{thm:main}, \\Vref{thm:main}.',
    'Multi: \\cref{a,  thm:main,   b} and \\Cref{ thm:main , old_2 , my_old , thm:main }.',
    'Pages: \\cpageref{x, thm:main, y} and \\Cpageref*{thm:main, z} and \\ref*{thm:main}.',
    'Ranges: \\crefrange{thm:main}{old_2} and \\Crefrange{sec:1}{ thm:main } and \\cpagerefrange{thm:main}{thm:main}.',
    'Hyper: \\hyperref[ thm:main ]{Theorem~\\ref*{thm:main}} and \\label[theorem]{thm:main}.',
    'Partial decoys: \\label{old_2} \\ref{old:2} \\cref{old_2, old2, xold}.',
    '\\end{theorem}',
  ].join('\n');

  assert.equal(renamed, expected);
});

await test('labelRefactor: skips % comments, verbatim/lstlisting/minted blocks, inline \\verb, and \\\\ref decoys', () => {
  const src = [
    '% \\label{old} \\cref{a, old, b}',
    '% \\begin{verbatim} decoy comment must NOT disable scanning below',
    '50\\% match in \\cref{a, old, b} % trailing \\ref{old}',
    'Line break comment \\\\% \\ref{old}',
    'Escaped linebreak before literal word: \\\\ref{old} and real: \\\\\\ref{old}',
    'Inline verb: \\verb|\\cref{old}| and \\verb*+\\ref{old}+ and \\lstinline|\\cref{old}| and \\lstinline{\\ref{old}} and \\mintinline{tex}|\\ref{old}| then \\cref{old}.',
    '\\begin{verbatim}',
    '\\label{old} \\cref{a, old, b}',
    '\\end{comment}',
    'Still inside verbatim: \\ref{old}',
    '\\end{verbatim}',
    '\\begin{lstlisting}[language=TeX]',
    '\\ref{old} \\cpageref{a, old}',
    '\\end{lstlisting}',
    '\\begin{minted}[linenos]{latex}',
    '\\cref{old} \\eqref{old}',
    '\\end{minted}',
    '\\begin{comment}',
    '\\ref{old}',
    '\\end{comment}',
    'After blocks: \\cpageref{a, old, b}.',
  ].join('\n');

  const hits = labelMod.findLabelOccurrencesInText(src, 'old', 'C:\\paper\\sec.tex', 'sec.tex');
  assert.equal(hits.length, 4, `expected 4 real matches, got ${hits.length}: ${JSON.stringify(hits)}`);
  assert.deepEqual(hits.map((h) => h.line), [3, 5, 6, 21]);

  const renamed = labelMod.applyOccurrencesToText(src, hits, 'eq:new', 'old');
  assert.ok(renamed !== null);
  assert.ok(renamed.includes('% \\label{old} \\cref{a, old, b}'));
  assert.ok(renamed.includes('50\\% match in \\cref{a, eq:new, b} % trailing \\ref{old}'));
  assert.ok(renamed.includes('Line break comment \\\\% \\ref{old}'));
  assert.ok(renamed.includes('\\\\ref{old} and real: \\\\\\ref{eq:new}'));
  assert.ok(renamed.includes('\\verb|\\cref{old}| and \\verb*+\\ref{old}+ and \\lstinline|\\cref{old}| and \\lstinline{\\ref{old}} and \\mintinline{tex}|\\ref{old}| then \\cref{eq:new}.'));
  assert.ok(renamed.includes('Still inside verbatim: \\ref{old}'));
  assert.ok(renamed.includes('\\ref{old} \\cpageref{a, old}'));
  assert.ok(renamed.includes('\\cref{old} \\eqref{old}'));
  assert.ok(renamed.includes('After blocks: \\cpageref{a, eq:new, b}.'));
});

await test('labelRefactor: handles multi-line \\cref with inline comments and CRLF line endings', () => {
  const src = [
    '\\cref{',
    '  eq:alpha, % do not touch old, or comma',
    '  old, % target',
    '  old_2, % decoy',
    '  eq:beta',
    '}',
  ].join('\r\n');

  const hits = labelMod.findLabelOccurrencesInText(src, 'old', 'C:\\paper\\m.tex', 'm.tex');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 3);
  assert.equal(hits[0].cmd, 'cref');
  const out = labelMod.applyOccurrencesToText(src, hits, 'eq:renamed', 'old');
  assert.equal(out, [
    '\\cref{',
    '  eq:alpha, % do not touch old, or comma',
    '  eq:renamed, % target',
    '  old_2, % decoy',
    '  eq:beta',
    '}',
  ].join('\r\n'));
});

await test('labelRefactor: extractLabelAtCursor & applyOccurrencesToText safety checks', () => {
  const line = 'See \\cref{fig:a, thm:target, eq:b} and \\crefrange{eq:1}{eq:2}';
  assert.equal(labelMod.extractLabelAtCursor(line, line.indexOf('thm:target') + 3), 'thm:target');
  assert.equal(labelMod.extractLabelAtCursor(line, line.indexOf('fig:a') + 1), 'fig:a');
  assert.equal(labelMod.extractLabelAtCursor(line, line.indexOf('eq:2') + 2), 'eq:2');

  const commented = 'Text % \\cref{hidden}';
  assert.equal(labelMod.extractLabelAtCursor(commented, commented.indexOf('hidden') + 2), '');

  const inlineVerb = 'Use \\verb|\\ref{fake}| and \\cpageref{real}';
  assert.equal(labelMod.extractLabelAtCursor(inlineVerb, inlineVerb.indexOf('fake') + 1), '');
  assert.equal(labelMod.extractLabelAtCursor(inlineVerb, inlineVerb.indexOf('real') + 1), 'real');

  // Guard against stale/mismatched expectedOldKey and overlapping ranges
  const sample = '\\ref{old}';
  assert.equal(labelMod.applyOccurrencesToText(sample, [{ filePath: '', relPath: '', line: 1, from: 5, to: 8, cmd: 'ref', lineText: sample }], 'new', 'wrong'), null);
  assert.equal(labelMod.applyOccurrencesToText(sample, [
    { filePath: '', relPath: '', line: 1, from: 5, to: 8, cmd: 'ref', lineText: sample },
    { filePath: '', relPath: '', line: 1, from: 6, to: 8, cmd: 'ref', lineText: sample },
  ], 'new'), null);
});

// =====================================================================
// 2. Publication-Grade Word Count (wordCount.ts)
// =====================================================================

await test('wordCount: cleanly separates prose (EN + CJK), captions, and math while ignoring preamble/comments/keys', () => {
  const tex = `
\\documentclass[11pt]{article}
\\usepackage{amsmath,graphicx}
\\title{Preamble title words should be completely ignored}
% \\begin{document} decoy inside preamble comment
\\newcommand{\\myvec}[1]{\\mathbf{#1}}
\\begin{document}
\\begin{abstract}
We present state-of-the-art analysis for Schr\\"odinger operators.
\\end{abstract}

\\section{Introduction}
We prove \\textbf{Theorem}~\\ref{thm:main} using \\emph{\\textit{spectral methods}} \\citep[see][p. 5]{knuth1984,lamport1994}. % ignored comment words 123
Click \\href{https://example.com/ignored-url}{this link} and \\textcolor{red}{highlighted} text with 50\\% gain.
中文正文包含\\textbf{加粗}词，以及公式 $E = mc^2$ 和 \\(a + b = c\\)。

\\begin{equation}\\label{eq:energy}
  E = m c^2 + \\alpha_1
\\end{equation}

\\begin{subequations}
\\begin{align}
  x &= 1 \\\\
  y &= 2
\\end{align}
\\end{subequations}

\\[
  \\int_0^1 f(x)\\,\\mathrm{d}x = 0
\\]

\\begin{verbatim}
ignored verbatim words \\textbf{not counted} $x+y$
\\end{verbatim}

\\begin{tikzpicture}
  \\draw[thick, blue] (0,0) -- (1,1);
\\end{tikzpicture}

\\begin{figure}[htbp]
  \\centering
  \\includegraphics[width=0.8\\linewidth]{figs/loss_curve}
  \\caption[Short ignored]{Training loss curve with \\textbf{Adam} for $n=100$ and \\ref{eq:energy}，展示收敛速度。}
  \\label{fig:loss}
\\end{figure}

\\begin{table}[t]
  \\centering
  \\caption*{Summary table}
  \\begin{tabular}{lcc}
    Alpha & 3.14 & Beta
  \\end{tabular}
\\end{table}

\\end{document}
Post-document draft notes should never be counted!
`;

  const s = wcMod.computeLatexWordCount(tex);

  // Verify exact prose EN words:
  // Abstract: We(1) present(2) state-of-the-art(3) analysis(4) for(5) Schrödinger(6) operators(7)
  // Section Introduction: Introduction(8)
  // Body: We(9) prove(10) Theorem(11) using(12) spectral(13) methods(14)
  //       Click(15) this(16) link(17) and(18) highlighted(19) text(20) with(21) 50(22) gain(23)
  // Table body: Alpha(24) 3.14(25) Beta(26)
  assert.equal(s.prose.words, 26, `prose EN words mismatch: got ${s.prose.words}`);
  // Prose CJK: 中 文 正 文 包 含 加 粗 词 以 及 公 式 和 = 14 Han chars (punctuation ，。 excluded)
  assert.equal(s.prose.cjkChars, 14, `prose CJK mismatch: got ${s.prose.cjkChars}`);
  assert.equal(s.prose.totalUnits, 40);

  // Captions:
  // Figure caption: Training(1) loss(2) curve(3) with(4) Adam(5) for(6) and(7) + 展 示 收 敛 速 度 (6 CJK)
  // Table caption*: Summary(8) table(9)
  assert.equal(s.captions.words, 9, `caption EN words mismatch: got ${s.captions.words}`);
  assert.equal(s.captions.cjkChars, 6, `caption CJK mismatch: got ${s.captions.cjkChars}`);
  assert.equal(s.captions.totalUnits, 15);

  // Math:
  // Inline: $E = mc^2$, \(a + b = c\), $n=100$ -> 3
  // Display: equation, align (inside subequations), \[...\] -> 3
  assert.equal(s.math.inline, 3, `inline math mismatch: got ${s.math.inline}`);
  assert.equal(s.math.display, 3, `display math mismatch: got ${s.math.display}`);
  assert.equal(s.math.total, 6);

  // Conservation invariants
  assert.equal(s.words, s.prose.words + s.captions.words);
  assert.equal(s.cjkChars, s.prose.cjkChars + s.captions.cjkChars);
  assert.equal(s.totalUnits, s.words + s.cjkChars);

  // Sections sum matches totals
  assert.equal(s.sections.length, 2);
  assert.equal(s.sections[1].title, 'Introduction');
  assert.equal(s.sections.reduce((a, x) => a + x.prose.words, 0), s.prose.words);
  assert.equal(s.sections.reduce((a, x) => a + x.prose.cjkChars, 0), s.prose.cjkChars);
  assert.equal(s.sections.reduce((a, x) => a + x.captions.totalUnits, 0), s.captions.totalUnits);
  assert.equal(s.sections.reduce((a, x) => a + x.math.total, 0), s.math.total);
});

let wc50kColdMs = 0;
let wc50kEditMedianMs = 0;
let wc50kEditMinMs = 0;
let wc50kLines = 0;

await test('wordCount: 50,000-line manuscript incremental & cold accuracy + < 5ms latency', () => {
  // Build a realistic 50,000-line LaTeX manuscript (25 lines per block * 2000 blocks = 50,004 lines)
  const blocks = ['\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}'];
  const blockCount = 2000;
  for (let b = 0; b < blockCount; b++) {
    const secLine = (b % 50 === 0) ? `\\section{Section ${b / 50 + 1}}` : '% ordinary comment line with ignored words alpha beta gamma';
    blocks.push([
      secLine,
      'We analyze \\textbf{spectral} convergence for high-dimensional matrices with $n \\ge 100$ and \\cite{ref2025}.',
      'Consider a random matrix $X_n$ obeying \\emph{standard} moment bounds \\eqref{eq:m1} under mild assumptions.',
      '中文段落包含\\textbf{特征值}分布与随机矩阵理论的严格证明，详见\\cref{thm:a,thm:b}。',
      'The empirical spectral distribution converges weakly to the semicircle law as $n \\to \\infty$.',
      'By applying Resolvent identities and Lindeberg swapping we establish optimal error rates.',
      '\\begin{equation}\\label{eq:b' + b + '}',
      '  \\| G(z) - m(z) I \\| \\le C (n \\eta)^{-1/2}',
      '\\end{equation}',
      'Furthermore, the local law holds uniformly across the bulk spectrum and spectral edges.',
      'Each entry satisfies bounded fourth moment and zero mean with variance $1/n$ throughout.',
      'We verify the numerical stability on synthetic benchmarks with reproducible random seeds.',
      '\\begin{figure}[htbp]',
      '  \\centering',
      '  \\includegraphics[width=0.8\\linewidth]{figs/plot_' + b + '}',
      '  \\caption{Empirical density curve for block ' + b + ' with $n=500$.}',
      '  \\label{fig:b' + b + '}',
      '\\end{figure}',
      'In addition, sub-Gaussian tails yield sharp concentration around the deterministic limit.',
      'Using integration by parts, the cumulant expansion truncates cleanly at fourth order.',
      'All auxiliary estimates remain uniform over the spectral domain without extra log factors.',
      'Next we extend the argument to spiked covariance models and deformed Wigner ensembles.',
      'Our proof avoids heavy diagrammatic expansions and relies solely on elementary algebra.',
      'Finally, the eigenvector delocalization bound follows directly from the imaginary part.',
      'The resulting theorem strengthens prior guarantees in both dense and sparse regimes.',
    ].join('\n'));
  }
  blocks.push('\\end{document}');
  const bigDoc = blocks.join('\n');
  wc50kLines = bigDoc.split('\n').length;
  assert.ok(wc50kLines >= 50000, `expected >= 50000 lines, got ${wc50kLines}`);

  // Warmup + seed cache with cold scan
  const baseline = wcMod.computeLatexWordCount(bigDoc);
  assert.equal(baseline.sections.length, 40);
  assert.equal(baseline.math.display, blockCount);
  assert.equal(baseline.math.inline, blockCount * 5); // 4 in prose + 1 in caption
  assert.equal(baseline.captions.words, blockCount * 7); // Empirical density curve for block <id> with
  assert.ok(baseline.prose.words > 200000);
  assert.equal(baseline.prose.cjkChars, blockCount * 25);

  // Measure cold scan (bypassing cache)
  const coldSamples = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    const res = wcMod.computeLatexWordCount(bigDoc, { bypassCache: true });
    coldSamples.push(performance.now() - t0);
    assert.deepEqual(res, baseline);
  }
  coldSamples.sort((a, b) => a - b);
  wc50kColdMs = coldSamples[2];

  // Measure live incremental edits across the 50,000-line manuscript (every edit produces a brand-new string)
  wcMod.computeLatexWordCount(bigDoc);
  const midAnchor = bigDoc.indexOf('resolvent', Math.floor(bigDoc.length / 2));
  const editSamples = [];
  let curDoc = bigDoc;
  for (let r = 0; r < 9; r++) {
    const pos = Math.floor((bigDoc.length * (r + 1)) / 10);
    const nl = curDoc.indexOf('\n', pos);
    const nextDoc = [curDoc.slice(0, nl + 1), `Added prose line ${r} with $x_${r}=1$ and 中文测试.\n`, curDoc.slice(nl + 1)].join('');
    const t0 = performance.now();
    const inc = wcMod.computeLatexWordCount(nextDoc);
    const dt = performance.now() - t0;
    editSamples.push(dt);
    // Cross-check incremental result bit-for-bit against fresh cold scan!
    const exact = wcMod.computeLatexWordCount(nextDoc, { bypassCache: true });
    assert.deepEqual(inc, exact, `incremental mismatch on edit ${r}`);
    curDoc = nextDoc;
  }

  // Adversarial incremental edits: caption edit, section rename, unclosed verbatim, \end{document} insertion, preamble edit
  const adversarialDocs = [
    bigDoc.replace('Section 20', 'Renamed Spectral Chapter'),
    bigDoc.replace('Empirical density curve for block 500', 'Updated figure caption for block 500 with extra words'),
    bigDoc.slice(0, midAnchor) + '\n\\begin{verbatim}\n' + bigDoc.slice(midAnchor),
    bigDoc.slice(0, midAnchor) + '\n\\end{document}\n' + bigDoc.slice(midAnchor),
    '\\usepackage{tikz}\n' + bigDoc,
  ];
  for (let idx = 0; idx < adversarialDocs.length; idx++) {
    wcMod.computeLatexWordCount(bigDoc);
    const inc = wcMod.computeLatexWordCount(adversarialDocs[idx]);
    const exact = wcMod.computeLatexWordCount(adversarialDocs[idx], { bypassCache: true });
    assert.deepEqual(inc, exact, `adversarial incremental mismatch on case ${idx}`);
  }

  editSamples.sort((a, b) => a - b);
  wc50kEditMinMs = editSamples[0];
  wc50kEditMedianMs = editSamples[Math.floor(editSamples.length / 2)];
  console.log(`        [bench] ${wc50kLines.toLocaleString()} lines (${(bigDoc.length / 1024 / 1024).toFixed(2)} MB): live-edit median=${wc50kEditMedianMs.toFixed(2)}ms (min=${wc50kEditMinMs.toFixed(2)}ms), cold-full=${wc50kColdMs.toFixed(2)}ms`);
  assert.ok(wc50kEditMedianMs < 5.0, `50k-line wordCount live-edit median ${wc50kEditMedianMs.toFixed(2)}ms exceeded 5ms budget`);
});

// =====================================================================
// 3. arXiv / Journal Submission Bundler Hardening (submissionBundle.ts)
// =====================================================================

await test('submissionBundle: stripLatexCommentsSafe preserves \\%, verbatim/minted, inline verb/urls, directives, and % continuations', () => {
  const src = [
    '% !TEX program = xelatex',
    '% !BIB program = biber',
    '%auto-ignore',
    '% pure comment line removed',
    '\\newcommand{\\foo}[1]{% keep continuation',
    '  % inner comment removed',
    '  \\textbf{#1}% no trailing space',
    '}',
    'Gain is 50\\% today % strip trailing comment',
    'Line break \\\\% strip comment but keep %',
    'Three slashes \\\\\\% keep escaped % and strip % rest',
    'Control word \\alpha% comment',
    'x remains separate.',
    'Inline: \\verb|50% off| and \\lstinline{a % b} and \\mintinline{python}|x % y| % real comment',
    'URLs: \\url{https://example.com/a%20b}% keep join',
    'and \\href{https://example.com/c%20d}{100\\% valid} % strip this',
    '% \\begin{verbatim} commented begin must NOT enter verbatim mode',
    'Visible line % must still be stripped',
    '\\begin{minted}{python}',
    'x = 10 % 3  # keep % inside minted',
    '\\end{verbatim}',
    'y = 20 % 7  # still inside minted after decoy end{verbatim}',
    '\\end{minted}',
    '\\begin{verbatim}',
    '% literal percent inside verbatim',
    '\\end{verbatim}',
  ].join('\n');

  const stripped = bundleMod.stripLatexCommentsSafe(src);
  const expected = [
    '% !TEX program = xelatex',
    '% !BIB program = biber',
    '%auto-ignore',
    '\\newcommand{\\foo}[1]{%',
    '  \\textbf{#1}%',
    '}',
    'Gain is 50\\% today',
    'Line break \\\\%',
    'Three slashes \\\\\\% keep escaped',
    'Control word \\alpha%',
    'x remains separate.',
    'Inline: \\verb|50% off| and \\lstinline{a % b} and \\mintinline{python}|x % y|',
    'URLs: \\url{https://example.com/a%20b}%',
    'and \\href{https://example.com/c%20d}{100\\% valid}',
    'Visible line',
    '\\begin{minted}{python}',
    'x = 10 % 3  # keep % inside minted',
    '\\end{verbatim}',
    'y = 20 % 7  # still inside minted after decoy end{verbatim}',
    '\\end{minted}',
    '\\begin{verbatim}',
    '% literal percent inside verbatim',
    '\\end{verbatim}',
  ].join('\n');

  assert.equal(stripped, expected);

  // Preserve CRLF line endings cleanly
  const crlfIn = 'Line 1 % note\r\n% drop\r\nLine 2\r\n';
  assert.equal(bundleMod.stripLatexCommentsSafe(crlfIn), 'Line 1\r\nLine 2\r\n');
});

await test('submissionBundle: dependency graph resolves extensionless & dotted graphics, \\graphicspath, recursive \\input, and hazards', async () => {
  const files = new Map([
    ['c:\\paper\\sections\\intro.tex', `
      \\section{Intro}
      \\includegraphics[width=0.8\\linewidth]{loss_curve}
      \\includegraphics*{exp_v2.1}
      \\includegraphics{"my plot"}
      \\input{sections/missing_sub}
    `],
    ['c:\\paper\\sections\\cycle.tex', '\\input{main}'],
    ['c:\\paper\\figs\\loss_curve.pdf', '%PDF'],
    ['c:\\paper\\plots\\exp_v2.1.png', 'PNG'],
    ['c:\\paper\\figs\\my plot.pdf', '%PDF'],
    ['c:\\paper\\refs.bib', '@article{a, title={A}}'],
    ['c:\\paper\\custom.sty', '\\ProvidesPackage{custom}'],
    ['c:\\paper\\journal.bst', 'ENTRY'],
  ]);

  const mockFs = {
    exists: async (p) => files.has(p.toLowerCase()),
    readText: async (p) => files.get(p.toLowerCase()) ?? null,
  };

  const rootTex = `
    \\documentclass{article}
    \\usepackage{amsmath, custom}
    \\usepackage{minted}
    \\graphicspath{ {./figs/} {plots/} {C:/abs/figs/} {../outside/} }
    \\begin{document}
    % \\begin{verbatim}
    \\input{sections/intro}
    \\include{sections/cycle}
    % \\includegraphics{commented_out_missing}
    \\begin{verbatim}
    \\includegraphics{verbatim_missing}
    \\input{/etc/passwd}
    \\end{verbatim}
    \\verb|\\includegraphics{inline_verb_missing}|
    \\includegraphics{C:/Users/alice/Desktop/abs_fig.png}
    \\includegraphics{/tmp/unix_fig.pdf}
    \\input{../shared/macros}
    \\includegraphics{totally_missing_plot}
    \\bibliographystyle{journal}
    \\bibliography{refs, missing_bib}
    \\end{document}
  `;

  const report = await bundleMod.analyzeSubmissionBundle('C:\\paper\\main.tex', rootTex, { fs: mockFs, lang: 'zh' });

  const rels = report.entries.map((e) => e.relPath).sort();
  assert.deepEqual(rels, [
    'custom.sty',
    'figs/loss_curve.pdf',
    'figs/my plot.pdf',
    'journal.bst',
    'main.tex',
    'plots/exp_v2.1.png',
    'refs.bib',
    'sections/cycle.tex',
    'sections/intro.tex',
  ]);

  assert.deepEqual(report.graphicsPaths, ['figs', 'plots']);

  // Verify every hazard category was caught accurately (and ZERO false hazards from comments/verbatim!)
  const hasHazard = (kind, rawSubstr) =>
    report.hazards.some((h) => h.kind === kind && h.rawTarget.includes(rawSubstr));

  assert.ok(hasHazard('absolute-path', 'C:/abs/figs/'), 'expected absolute graphicspath hazard');
  assert.ok(hasHazard('parent-traversal', '../outside/'), 'expected parent graphicspath hazard');
  assert.ok(hasHazard('absolute-path', 'C:/Users/alice/Desktop/abs_fig.png'), 'expected Windows absolute figure hazard');
  assert.ok(hasHazard('absolute-path', '/tmp/unix_fig.pdf'), 'expected POSIX absolute figure hazard');
  assert.ok(hasHazard('parent-traversal', '../shared/macros'), 'expected parent traversal input hazard');
  assert.ok(hasHazard('missing-file', 'totally_missing_plot'), 'expected missing figure hazard');
  assert.ok(hasHazard('missing-file', 'sections/missing_sub'), 'expected missing nested input hazard');
  assert.ok(hasHazard('missing-file', 'missing_bib'), 'expected missing bib hazard');
  assert.ok(hasHazard('missing-bbl', 'main.bbl'), 'expected missing .bbl warning');
  assert.ok(hasHazard('shell-escape', 'minted'), 'expected minted shell-escape warning');

  // Verify commented / verbatim decoys did NOT trigger hazards
  assert.ok(!report.hazards.some((h) => /commented_out_missing|verbatim_missing|inline_verb_missing|passwd/.test(h.rawTarget)));

  // Zero Chinese periods in all hazard strings (zh & en)
  for (const h of report.hazards) {
    assert.ok(!h.detail.includes('。'), `Chinese period in zh hazard: ${h.detail}`);
  }

  // When frozencache + .bbl exist, no missing-bbl or minted shell-escape warnings
  files.set('c:\\paper\\.texline-cache\\main.bbl', '\\begin{thebibliography}{1}\\end{thebibliography}');
  const cleanTex = `
    \\documentclass{article}
    \\usepackage[frozencache]{minted}
    \\graphicspath{{figs/}}
    \\begin{document}
    \\includegraphics{loss_curve}
    \\bibliography{refs}
    \\end{document}
  `;
  const cleanReport = await bundleMod.analyzeSubmissionBundle('C:\\paper\\main.tex', cleanTex, { fs: mockFs, lang: 'en' });
  assert.equal(cleanReport.hazards.length, 0, `expected 0 hazards on clean manuscript, got ${JSON.stringify(cleanReport.hazards)}`);
  assert.ok(cleanReport.entries.some((e) => e.relPath === 'main.bbl' && e.kind === 'bbl'));
});

// =====================================================================
// 4. Researcher Snippet Packs & Redline Audit (src/features/extensions/*.ts)
// =====================================================================

await test('snippetPacks: all built-in packs validate cleanly, have unique prefixes, and include math/theorem/align/tikz', () => {
  for (const lang of ['zh', 'en']) {
    const packs = snippetMod.getBuiltinSnippetPacks(lang);
    assert.ok(packs.length >= 4, `expected >= 4 builtin packs, got ${packs.length}`);

    const globalPrefixes = new Set();
    for (const pack of packs) {
      assert.ok(pack.id && pack.name);
      assert.ok(!pack.name.includes('。') && !(pack.description || '').includes('。'));
      const packPrefixes = new Set();
      for (const s of pack.snippets) {
        const err = compMod.validateUserSnippet(s, packPrefixes);
        assert.equal(err, null, `invalid snippet ${s.prefix} in ${pack.id}: ${err}`);
        assert.ok(!globalPrefixes.has(s.prefix), `duplicate prefix across builtin packs: ${s.prefix}`);
        packPrefixes.add(s.prefix);
        globalPrefixes.add(s.prefix);
        assert.ok(!(s.description || '').includes('。'), `Chinese period in snippet description: ${s.description}`);
        const parsed = compMod.parseSnippetBody(s.body, 'x');
        assert.ok(parsed.text.length > 0, `empty parsed body for ${s.prefix}`);
      }
    }

    for (const essential of ['thm', 'lem', 'prop', 'cor', 'defn', 'pf', 'eq', 'ali', 'alis', 'bmat', 'tikz', 'tikzcd', 'taxis', 'tnode', 'tdraw']) {
      assert.ok(globalPrefixes.has(essential), `missing essential researcher snippet: ${essential}`);
    }
  }

  // JSONC VS Code .code-snippets import & project override precedence
  const jsonc = `{
    // Researcher macros
    "Norm": {
      "prefix": ["vnorm"],
      "body": ["\\\\left\\\\| $1 \\\\right\\\\|$0"],
      "description": "Vector norm",
    },
  }`;
  const imp = snippetMod.parseImportedSnippetPackJson(jsonc, 'Lab');
  assert.equal(imp.ok, true);
  assert.equal(imp.packs[0].snippets[0].prefix, 'vnorm');

  const resolved = snippetMod.resolveActivePackSnippets(
    {
      version: 1,
      packs: [{ id: 'p1', name: 'Global', enabledGlobal: true, snippets: [{ prefix: 'thm', body: 'GLOBAL' }] }],
      projectOverrides: { 'c:\\proj': { p1: 'disable' } },
    },
    'C:\\proj\\',
    [{ id: 'local', name: 'Local', enabledGlobal: true, snippets: [{ prefix: 'thm', body: 'LOCAL' }] }],
  );
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].body, 'LOCAL');
});

await test('redline lint: ZERO Chinese periods (。), ZERO .kbd-cap, and clean copy across all src/features/extensions/*.ts', async () => {
  const extDir = path.join(rootDir, 'src', 'features', 'extensions');
  const files = fs.readdirSync(extDir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 10, `expected >= 10 extension files, got ${files.length}`);

  const bannedPhrases = [
    '。',
    'kbd-cap',
    '（默认）',
    '（推荐）',
    '（支持一步撤销）',
    '（免上传）',
    '（暗色 / 色板）',
    '（云主机 / 实验室服务器）',
  ];

  for (const file of files) {
    const content = fs.readFileSync(path.join(extDir, file), 'utf8');
    for (const phrase of bannedPhrases) {
      assert.ok(!content.includes(phrase), `Redline violation "${phrase}" found in src/features/extensions/${file}`);
    }
  }

  const i18nMod = await loadTsModule('src/ui/i18n.ts');
  for (const item of catalogMod.EXTENSION_CATALOG) {
    const zhName = i18nMod.tr('zh', item.nameKey);
    const enName = i18nMod.tr('en', item.nameKey);
    assert.ok(item.id && item.nameKey && zhName && enName && item.keywords);
    assert.ok(!zhName.includes('。'));
  }
});

console.log(`\nALL ${passed} TESTS PASSED (50k-line wordCount: live-edit median ${wc50kEditMedianMs.toFixed(2)}ms / min ${wc50kEditMinMs.toFixed(2)}ms, cold-full ${wc50kColdMs.toFixed(2)}ms over ${wc50kLines.toLocaleString()} lines).`);
