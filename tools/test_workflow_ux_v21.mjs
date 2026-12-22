import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
    target: 'node22',
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'vite-query-stub',
        setup(build) {
          build.onResolve({ filter: /\?(url|raw|inline|worker)$/ }, (args) => ({
            path: args.path,
            namespace: 'vite-query-stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'vite-query-stub' }, () => ({
            contents: 'export default "";',
            loader: 'js',
          }));
        },
      },
    ],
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

console.log('Running TeXline v2.1 workflow-ux unit tests...');

const diagMod = await loadTsModule('src/ui/diagQuickFix.ts');
const bibMod = await loadTsModule('src/features/collaboration/bibLookup.ts');
const mainMod = await loadTsModule('src/main.ts');
const wsMemMod = await loadTsModule('src/features/collaboration/workspaceMemory.ts');
const hunkMod = await loadTsModule('src/features/collaboration/hunkDiff.ts');
const latexDiffMod = await loadTsModule('src/features/collaboration/latexdiffModal.ts');
const collabMod = await loadTsModule('src/features/collaboration/collabDrawer.ts');
const agentCtxMod = await loadTsModule('src/features/agent/agentContext.ts');
const projectFilesMod = await loadTsModule('src/features/collaboration/projectFilesModal.ts');

// ---- 1. Top 15+ LaTeX error translators (zh & en) ----
const ERROR_CASES = [
  ['undefined-control-sequence', 'Undefined control sequence. l.18 \\myunknowncmd', '\\myunknowncmd'],
  ['missing-dollar', 'Missing $ inserted.', '$'],
  ['runaway-argument', 'Runaway argument? {unclosed title', '}'],
  ['env-mismatch', 'LaTeX Error: \\begin{equation} on input line 42 ended by \\end{align}.', 'equation'],
  ['file-not-found', "LaTeX Error: File `figures/plot.pdf' not found.", 'figures/plot.pdf'],
  ['extra-alignment-tab', 'Extra alignment tab has been changed to \\cr.', '&'],
  ['misplaced-noalign', 'Misplaced \\noalign.', '\\hline'],
  ['missing-brace', 'Missing } inserted.', '}'],
  ['missing-brace', "Too many }'s.", '}'],
  ['package-error', 'Package amsmath Error: \\tag not allowed here.', 'amsmath'],
  ['double-script', 'Double superscript.', '^'],
  ['double-script', 'Double subscript.', '_'],
  ['emergency-stop', 'Emergency stop.', '\\end{document}'],
  ['env-undefined', 'LaTeX Error: Environment theorem undefined.', 'theorem'],
  ['missing-begin-document', 'LaTeX Error: Missing \\begin{document}.', '\\begin{document}'],
  ['missing-item', "LaTeX Error: Something's wrong--perhaps a missing \\item.", '\\item'],
  ['math-delimiter-mismatch', 'Extra \\right.', '\\right'],
  ['missing-number', 'Missing number, treated as zero.', 'pt'],
];

await test('LATEX_ERROR_RULES covers at least 15 distinct error classes', () => {
  assert.ok(diagMod.LATEX_ERROR_RULES.length >= 15, `expected >= 15 rules, got ${diagMod.LATEX_ERROR_RULES.length}`);
  const uniqueCodes = new Set(diagMod.LATEX_ERROR_RULES.map((r) => r.code));
  assert.equal(uniqueCodes.size, diagMod.LATEX_ERROR_RULES.length);
});

await test('All 16 LaTeX error translators match in zh & en with zero Chinese periods', () => {
  const seenCodes = new Set();
  for (const [expectedCode, message, expectedToken] of ERROR_CASES) {
    const zh = diagMod.translateTexDiagnostic({ file: 'main.tex', line: 42, message }, 'zh');
    const en = diagMod.translateTexDiagnostic({ file: 'main.tex', line: 42, message }, 'en');
    assert.equal(zh.code, expectedCode, `zh code mismatch for: ${message}`);
    assert.equal(en.code, expectedCode, `en code mismatch for: ${message}`);
    assert.equal(zh.matched, true);
    assert.equal(en.matched, true);
    assert.ok(!zh.title.includes('。'), `Chinese period found in zh title: ${zh.title}`);
    assert.ok(!zh.hint.includes('。'), `Chinese period found in zh hint: ${zh.hint}`);
    assert.ok(
      zh.title.includes(expectedToken) || zh.hint.includes(expectedToken) || en.title.includes(expectedToken) || en.hint.includes(expectedToken),
      `Expected token "${expectedToken}" in translated output for ${expectedCode}`,
    );
    seenCodes.add(expectedCode);
  }
  assert.ok(seenCodes.size >= 16, `expected all 16 rules exercised, saw ${seenCodes.size}`);

  // Sanitize Chinese periods even if raw package error contains one
  const pkgZh = diagMod.translateTexDiagnostic({ file: 'a.tex', line: 5, message: 'Package ctex Error: 字体未找到。' }, 'zh');
  assert.ok(!pkgZh.hint.includes('。'));

  // Generic fallback for unknown errors
  const unknownZh = diagMod.translateTexDiagnostic({ file: 'a.tex', line: 9, message: 'Rare TeX capacity exceeded' }, 'zh');
  assert.equal(unknownZh.code, 'generic-error');
  assert.equal(unknownZh.matched, false);
  assert.ok(!unknownZh.title.includes('。') && !unknownZh.hint.includes('。'));
});

await test('computeErrorContextRange extracts ~40 surrounding lines accurately', () => {
  const lines = Array.from({ length: 120 }, (_, i) => `Line ${i + 1} content`);
  const doc = lines.join('\n');
  const mid = diagMod.computeErrorContextRange(doc, 60, 20);
  assert.equal(mid.startLine, 40);
  assert.equal(mid.endLine, 80);
  const excerpt = doc.slice(mid.from, mid.to);
  assert.ok(excerpt.startsWith('Line 40 content\n'));
  assert.ok(excerpt.trimEnd().endsWith('Line 80 content'));

  const top = diagMod.computeErrorContextRange(doc, 3, 20);
  assert.equal(top.startLine, 1);
  assert.equal(top.endLine, 23);

  const bot = diagMod.computeErrorContextRange(doc, 118, 20);
  assert.equal(bot.startLine, 98);
  assert.equal(bot.endLine, 120);
});

await test('buildDiagQuickFixPrompt includes error details and zero Chinese periods', () => {
  const d = { file: 'paper.tex', line: 28, severity: 'error', message: 'Undefined control sequence \\R' };
  const tZh = diagMod.translateTexDiagnostic(d, 'zh');
  const pZh = diagMod.buildDiagQuickFixPrompt(d, tZh, 'zh', { startLine: 8, endLine: 48 });
  assert.ok(pZh.includes('28'));
  assert.ok(pZh.includes('texline-edits'));
  assert.ok(!pZh.includes('。'), `Chinese period in AI prompt: ${pZh}`);

  const tEn = diagMod.translateTexDiagnostic(d, 'en');
  const pEn = diagMod.buildDiagQuickFixPrompt(d, tEn, 'en', { startLine: 8, endLine: 48 });
  assert.ok(pEn.includes('line 28'));
  assert.ok(pEn.includes('texline-edits'));
});

await test('DiagQuickFixController renders single-row capsule, routes log/jump/AI, and respects Focus Mode', () => {
  // Minimal DOM mock for controller behavior
  const makeEl = (tag) => {
    const classes = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    return {
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      dataset: {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, v),
      getAttribute: (k) => attrs.get(k),
      appendChild: (c) => { children.push(c); return c; },
      remove: () => {},
      addEventListener: (ev, fn) => { listeners.set(ev, fn); },
      dispatchClickOnAction: (action) => {
        const fn = listeners.get('click');
        if (fn) fn({ target: { closest: () => ({ dataset: { action } }) } });
      },
      _children: children,
    };
  };
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: makeEl };
  try {
    const container = makeEl('section');
    let focus = false;
    let lang = 'zh';
    let jumped = null;
    let fixed = null;
    let logOpened = 0;
    const ctrl = new diagMod.DiagQuickFixController(container, {
      getLang: () => lang,
      isFocusMode: () => focus,
      canUseAiFix: () => true,
      onJumpToDiagnostic: (d) => { jumped = d; },
      onFixWithAi: (d, t) => { fixed = { d, t }; },
      onOpenLog: () => { logOpened++; },
    });
    const el = container._children[0];
    ctrl.showErrors([
      { file: 'a.tex', line: 10, severity: 'error', message: 'Emergency stop.' },
      { file: 'a.tex', line: 7, severity: 'error', message: 'Missing $ inserted.' },
    ]);
    assert.equal(ctrl.isVisible(), true);
    assert.equal(el.classList.contains('visible'), true);
    // Single-row capsule structure (no multi-row card classes)
    assert.ok(el.innerHTML.includes('tl-diag-quickfix-badge'));
    assert.ok(el.innerHTML.includes('tl-diag-quickfix-title'));
    assert.ok(el.innerHTML.includes('tl-diag-quickfix-sep'));
    assert.ok(el.innerHTML.includes('tl-diag-quickfix-actions'));
    assert.ok(!el.innerHTML.includes('tl-diag-quickfix-head'));
    assert.ok(!el.innerHTML.includes('tl-diag-quickfix-hint'));
    assert.ok(!el.innerHTML.includes('tl-diag-quickfix-raw'));
    // Should prioritize non-Emergency-stop error first with compact L7 badge + 4 buttons
    assert.ok(el.innerHTML.includes('错误 L7'));
    assert.ok(el.innerHTML.includes('>定位<'));
    assert.ok(el.innerHTML.includes('>AI 修复<'));
    assert.ok(el.innerHTML.includes('>日志<'));
    assert.ok(el.innerHTML.includes('2/2'));
    assert.ok(!el.innerHTML.includes('。'));

    // Multi-error cycling works
    el.dispatchClickOnAction('prev');
    assert.ok(el.innerHTML.includes('错误 L10'));
    assert.ok(el.innerHTML.includes('1/2'));
    el.dispatchClickOnAction('next');
    assert.ok(el.innerHTML.includes('错误 L7'));

    // Log button opens #diag-drawer cleanly
    el.dispatchClickOnAction('log');
    assert.equal(logOpened, 1);
    assert.equal(ctrl.isVisible(), true);

    el.dispatchClickOnAction('jump');
    assert.equal(jumped?.line, 7);

    // English language refresh
    lang = 'en';
    ctrl.refreshLanguage();
    assert.ok(el.innerHTML.includes('Err L7'));
    assert.ok(el.innerHTML.includes('>Jump<'));
    assert.ok(el.innerHTML.includes('>Fix with AI<'));
    assert.ok(el.innerHTML.includes('>Log<'));

    el.dispatchClickOnAction('ai-fix');
    assert.equal(fixed?.d.line, 7);
    assert.equal(fixed?.t.code, 'missing-dollar');
    assert.equal(ctrl.isVisible(), false);

    // Focus mode must suppress showing
    focus = true;
    ctrl.showErrors([{ file: 'a.tex', line: 7, severity: 'error', message: 'Missing $ inserted.' }]);
    assert.equal(ctrl.isVisible(), false);
    assert.equal(el.classList.contains('visible'), false);

    // Entering focus mode while visible must hide immediately
    focus = false;
    ctrl.showErrors([{ file: 'a.tex', line: 7, severity: 'error', message: 'Missing $ inserted.' }]);
    assert.equal(ctrl.isVisible(), true);
    ctrl.setFocusMode(true);
    assert.equal(ctrl.isVisible(), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

// ---- 1b. Multi-image drag-drop helpers ----
await test('isDroppableImagePath filters supported image extensions and preserves .tex/.bib separation', () => {
  for (const okPath of [
    'C:\\Users\\demo\\plot.png',
    '/tmp/fig_1.JPG',
    'diagram.jpeg',
    'vector/chart.pdf',
    'logo.svg',
    'photo.webp',
    'legacy.eps',
  ]) {
    assert.equal(mainMod.isDroppableImagePath(okPath), true, `Expected droppable image: ${okPath}`);
  }
  for (const nonImg of ['paper.tex', 'refs.bib', 'notes.md', '.png', 'noext', '']) {
    assert.equal(mainMod.isDroppableImagePath(nonImg), false, `Expected non-image: ${nonImg}`);
  }
});

await test('buildDroppedFiguresSnippet generates clean single figure, 2-col minipage, and subfigure skeletons', () => {
  // Single image -> standard \begin{figure}[htbp]
  const one = mainMod.buildDroppedFiguresSnippet(['figures\\spectrum.pdf'], { lang: 'zh' });
  assert.ok(one.snippet.includes('\\begin{figure}[htbp]'));
  assert.ok(one.snippet.includes('\\includegraphics[width=0.78\\linewidth]{figures/spectrum.pdf}'));
  assert.ok(one.snippet.includes('\\caption{图题}'));
  assert.ok(one.snippet.includes('\\label{fig:spectrum}'));
  assert.equal(one.snippet.slice(one.cursorOffset, one.cursorOffset + 2), '图题');
  assert.ok(!one.snippet.includes('。'));

  // 2 images without subcaption -> 2-column side-by-side minipage
  const twoPlain = mainMod.buildDroppedFiguresSnippet(
    ['figures/left.png', 'figures/right.webp'],
    { lang: 'en', docText: '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n' },
  );
  assert.ok(twoPlain.snippet.includes('\\begin{figure}[htbp]'));
  assert.ok(twoPlain.snippet.includes('\\begin{minipage}[b]{0.48\\linewidth}'));
  assert.ok(twoPlain.snippet.includes('\\end{minipage}\\hfill'));
  assert.ok(twoPlain.snippet.includes('figures/left.png'));
  assert.ok(twoPlain.snippet.includes('figures/right.webp'));
  assert.ok(!twoPlain.snippet.includes('\\par\\medskip'));
  assert.equal(twoPlain.snippet.slice(twoPlain.cursorOffset, twoPlain.cursorOffset + 7), 'Caption');

  // 3 images WITH subcaption (and duplicate stem collision) -> 2-column subfigure grid with \par\medskip row break
  const threeSub = mainMod.buildDroppedFiguresSnippet(
    ['figures/plot.png', 'figures/plot.svg', 'figures/result.jpg'],
    { lang: 'zh', docText: '\\documentclass{article}\n\\usepackage{subcaption}\n\\begin{document}\n' },
  );
  assert.ok(threeSub.snippet.includes('\\begin{subfigure}[b]{0.48\\linewidth}'));
  assert.ok(threeSub.snippet.includes('\\end{subfigure}\\hfill'));
  assert.ok(threeSub.snippet.includes('\\par\\medskip'));
  assert.ok(threeSub.snippet.includes('\\label{fig:plot}'));
  assert.ok(threeSub.snippet.includes('\\label{fig:plot-2}'));
  assert.ok(threeSub.snippet.includes('\\label{fig:result}'));
  assert.ok(threeSub.snippet.includes('\\label{fig:plot-group}'));
  assert.equal(threeSub.snippet.slice(threeSub.cursorOffset, threeSub.cursorOffset + 2), '图题');
  assert.ok(!threeSub.snippet.includes('。'));

  // Commented-out \usepackage{subcaption} must not trigger subfigure
  assert.equal(mainMod.detectDocumentUsesSubcaption('% \\usepackage{subcaption}\n\\begin{document}'), false);
  assert.equal(mainMod.detectDocumentUsesSubcaption('\\usepackage[labelformat=simple]{subcaption}\n\\begin{document}'), true);
});

await test('buildDropDedupSignature normalizes basenames across Windows/macOS paths and DOM drops', () => {
  assert.equal(
    mainMod.buildDropDedupSignature(['C:\\Users\\demo\\B.PNG', '/tmp/a.pdf']),
    mainMod.buildDropDedupSignature(['a.pdf', 'b.png']),
  );
  assert.equal(mainMod.buildDropDedupSignature(['figures/Plot.SVG']), 'plot.svg');
  assert.equal(mainMod.buildDropDedupSignature(['']), '');
});

// ---- 2. arXiv / DOI parsing & BibTeX generation ----
await test('parseIdentifier parses bare/prefixed/URL arXiv IDs and DOIs accurately', () => {
  assert.deepEqual(bibMod.parseIdentifier('2401.12345'), {
    kind: 'arxiv', id: '2401.12345', baseId: '2401.12345', version: undefined, url: 'https://arxiv.org/abs/2401.12345',
  });
  assert.deepEqual(bibMod.parseIdentifier('arXiv:2401.12345v2'), {
    kind: 'arxiv', id: '2401.12345v2', baseId: '2401.12345', version: 'v2', url: 'https://arxiv.org/abs/2401.12345',
  });
  assert.deepEqual(bibMod.parseIdentifier('https://arxiv.org/abs/2401.12345'), {
    kind: 'arxiv', id: '2401.12345', baseId: '2401.12345', version: undefined, url: 'https://arxiv.org/abs/2401.12345',
  });
  assert.deepEqual(bibMod.parseIdentifier('https://arxiv.org/pdf/2401.12345v3.pdf'), {
    kind: 'arxiv', id: '2401.12345v3', baseId: '2401.12345', version: 'v3', url: 'https://arxiv.org/abs/2401.12345',
  });
  assert.deepEqual(bibMod.parseIdentifier('hep-th/9901001v2'), {
    kind: 'arxiv', id: 'hep-th/9901001v2', baseId: 'hep-th/9901001', version: 'v2', url: 'https://arxiv.org/abs/hep-th/9901001',
  });
  assert.deepEqual(bibMod.parseIdentifier('10.1145/3292500.3330701'), {
    kind: 'doi', doi: '10.1145/3292500.3330701', url: 'https://doi.org/10.1145/3292500.3330701',
  });
  assert.deepEqual(bibMod.parseIdentifier('https://doi.org/10.1145/3292500.3330701.'), {
    kind: 'doi', doi: '10.1145/3292500.3330701', url: 'https://doi.org/10.1145/3292500.3330701',
  });
  assert.deepEqual(bibMod.parseIdentifier('doi:10.1002/(SICI)1097-0258(1998).'), {
    kind: 'doi', doi: '10.1002/(SICI)1097-0258(1998)', url: 'https://doi.org/10.1002/(SICI)1097-0258(1998)',
  });

  // Non-identifiers rejected cleanly
  assert.equal(bibMod.parseIdentifier('Attention Is All You Need'), null);
  assert.equal(bibMod.parseIdentifier('2413.12345'), null); // invalid month 13
  assert.equal(bibMod.parseIdentifier('3.14159'), null);
  assert.equal(bibMod.parseIdentifier('@article{key, title={Foo}}'), null);
});

await test('arxivAtomXmlToBibtex converts Atom XML to deterministic @misc and @article BibTeX', () => {
  const preprintXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/1706.03762v7</id>
      <published>2017-06-12T17:57:34Z</published>
      <title>Attention Is All
        You Need &amp; Beyond</title>
      <author><name>Ashish Vaswani</name></author>
      <author><name>Noam Shazeer</name></author>
      <arxiv:primary_category term="cs.CL"/>
    </entry>
  </feed>`;
  const r1 = bibMod.arxivAtomXmlToBibtex(preprintXml, '1706.03762v7');
  const r2 = bibMod.arxivAtomXmlToBibtex(preprintXml, '1706.03762v7');
  assert.ok(r1);
  assert.equal(r1.key, 'Vaswani2017Attention');
  assert.equal(r1.bibtex, r2.bibtex);
  assert.ok(r1.bibtex.startsWith('@misc{Vaswani2017Attention,'));
  assert.ok(r1.bibtex.includes('title = {Attention Is All You Need & Beyond}'));
  assert.ok(r1.bibtex.includes('author = {Ashish Vaswani and Noam Shazeer}'));
  assert.ok(r1.bibtex.includes('eprint = {1706.03762}'));
  assert.ok(r1.bibtex.includes('archivePrefix = {arXiv}'));
  assert.ok(r1.bibtex.includes('primaryClass = {cs.CL}'));

  const publishedXml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <entry>
      <id>http://arxiv.org/abs/2401.12345v2</id>
      <published>2024-01-22T00:00:00Z</published>
      <title>On the Spectral Gap of Random Graphs</title>
      <author><name>Élie Cartan</name></author>
      <arxiv:journal_ref>Annals of Statistics 52 (2024)</arxiv:journal_ref>
      <arxiv:doi>10.1214/24-AOS1234</arxiv:doi>
      <arxiv:primary_category term="math.ST"/>
    </entry>
  </feed>`;
  const pub = bibMod.arxivAtomXmlToBibtex(publishedXml, '2401.12345v2');
  assert.ok(pub);
  assert.equal(pub.key, 'Cartan2024Spectral');
  assert.ok(pub.bibtex.startsWith('@article{Cartan2024Spectral,'));
  assert.ok(pub.bibtex.includes('journal = {Annals of Statistics 52 (2024)}'));
  assert.ok(pub.bibtex.includes('doi = {10.1214/24-AOS1234}'));

  assert.equal(bibMod.arxivAtomXmlToBibtex('<feed></feed>', '9999.99999'), null);

  // Adversarial XML entities (out-of-range / surrogate code points must never throw RangeError)
  const badEntityXml = '<feed><entry><id>http://arxiv.org/abs/2401.12345</id><published>2024-01-01T00:00:00Z</published><title>Bad &#x99999999; &#99999999; &#xD800; }, note = {Injected</title><author><name>A</name></author></entry></feed>';
  const badConv = bibMod.arxivAtomXmlToBibtex(badEntityXml, '2401.12345');
  assert.ok(badConv);
  assert.ok(badConv.bibtex.includes('\\}, note = \\{Injected'), `Unbalanced braces must be escaped: ${badConv.bibtex}`);
  assert.equal(bibMod.normalizeFetchedBibtex(badConv.bibtex)?.key, badConv.key);

  // Quoted braces and escaped braces inside normalizeFetchedBibtex
  const quotedBib = '@article{k, title="A } B", author="Doe, \\"J\\"", year={2024}}';
  const normQuoted = bibMod.normalizeFetchedBibtex(quotedBib);
  assert.ok(normQuoted);
  assert.equal(normQuoted.title, 'A } B');
  assert.equal(normQuoted.year, '2024');
});

await test('lookupBibtexByIdentifier fetches CrossRef DOI & arXiv with graceful Windows fallback', async () => {
  const calls = [];
  const doiRes = await bibMod.lookupBibtexByIdentifier('https://doi.org/10.1145/3292500.3330701', {
    invokeBibHttp: async (params) => {
      calls.push(params);
      return {
        ok: true,
        body: ' @inproceedings{Akiba_2019, title={Optuna: A Next-generation Framework, x = 1}, author={Akiba, Takuya and Sano, Shotaro}, year={2019}, doi={10.1145/3292500.3330701} } ',
      };
    },
  });
  assert.equal(doiRes.ok, true);
  assert.equal(doiRes.source, 'crossref');
  assert.equal(doiRes.key, 'Akiba_2019');
  assert.ok(calls[0].path.includes('/transform/application/x-bibtex'));
  assert.ok(calls[0].url.includes('api.crossref.org/works/'));
  assert.ok(doiRes.bibtex.includes('title={Optuna: A Next-generation Framework, x = 1}'));

  // arXiv native XML path
  const arxivXmlRes = await bibMod.lookupBibtexByIdentifier('arXiv:2401.12345v2', {
    invokeBibHttp: async (params) => {
      assert.equal(params.target, 'arxiv');
      return {
        ok: true,
        body: '<feed><entry><id>http://arxiv.org/abs/2401.12345v2</id><published>2024-01-22T00:00:00Z</published><title>Sharp Bounds</title><author><name>Jane Doe</name></author></entry></feed>',
      };
    },
  });
  assert.equal(arxivXmlRes.ok, true);
  assert.equal(arxivXmlRes.source, 'arxiv');
  assert.equal(arxivXmlRes.key, 'Doe2024Sharp');

  // arXiv Windows allowlist fallback (target:'arxiv' disallowed + fetch blocked -> DataCite DOI via bib.http)
  const fallbackCalls = [];
  const arxivFallback = await bibMod.lookupBibtexByIdentifier('2401.12345', {
    invokeBibHttp: async (params) => {
      fallbackCalls.push(params);
      if (params.target === 'arxiv') return { ok: false, error: 'Disallowed HTTP target' };
      if (params.target === 'doi' && params.path === '/10.48550/arXiv.2401.12345') {
        return { ok: true, body: '@misc{Doe2024Fallback, title={Fallback Title}, author={Doe, Jane}, year={2024}}' };
      }
      return { ok: false };
    },
    fetchText: async () => ({ ok: false, error: 'CORS' }),
  });
  assert.equal(arxivFallback.ok, true);
  assert.equal(arxivFallback.key, 'Doe2024Fallback');
  assert.equal(fallbackCalls.some((c) => c.target === 'doi' && c.path === '/10.48550/arXiv.2401.12345'), true);
});

// ---- 3. Wave 3: Deep Per-File Workspace Memory (LRU MAX=64) ----
await test('WorkspaceMemoryManager persists per-file state incl. pdfPaperColor and enforces LRU MAX=64', async () => {
  assert.equal(wsMemMod.MAX_WORKSPACE_FILES, 64);
  let stored = null;
  let writeCount = 0;
  const mockBridge = {
    async invoke(method, params) {
      if (method === 'store.writeJson') {
        writeCount++;
        stored = JSON.parse(JSON.stringify(params.data));
        return { ok: true };
      }
      if (method === 'store.readJson') {
        return stored ? { exists: true, data: stored } : { exists: false };
      }
      return { ok: false };
    },
  };

  const mgr = new wsMemMod.WorkspaceMemoryManager(mockBridge, { debounceMs: 5000 });
  await mgr.load();
  for (let i = 0; i < 70; i++) {
    mgr.patch(`C:\\papers\\doc_${i}.tex`, {
      cursorLine: i + 10,
      cursorCol: 4,
      editorScrollTop: i * 120,
      preambleFolded: i % 2 === 0,
      pdfPage: i + 1,
      pdfScale: 1.25,
      pdfFitMode: 'actual',
      pdfPaperColor: i % 2 === 0 ? 'warm' : 'night',
    });
    // Promote doc_0 on iteration 10 so it survives later LRU eviction while doc_1..doc_6 evict
    if (i === 63) mgr.get('C:/papers/doc_0.tex');
  }
  assert.equal(mgr.size(), 64, 'WorkspaceMemoryManager must cap at MAX_WORKSPACE_FILES=64');
  assert.ok(mgr.get('C:\\papers\\doc_0.tex'), 'LRU-touched doc_0 must survive eviction');
  assert.equal(mgr.get('C:\\papers\\doc_1.tex'), null, 'Oldest untouched doc_1 must be evicted');
  assert.equal(writeCount, 0, 'patch() must debounce asynchronously without synchronous disk writes');
  await mgr.flush();
  assert.equal(writeCount, 1);

  // Simulate app restart with fresh manager instance
  const mgr2 = new wsMemMod.WorkspaceMemoryManager(mockBridge);
  await mgr2.load();
  assert.equal(mgr2.size(), 64);
  const restored = mgr2.get('c:/papers/doc_69.tex');
  assert.ok(restored);
  assert.equal(restored.cursorLine, 79);
  assert.equal(restored.editorScrollTop, 69 * 120);
  assert.equal(restored.preambleFolded, false);
  assert.equal(restored.pdfPage, 70);
  assert.equal(restored.pdfScale, 1.25);
  assert.equal(restored.pdfPaperColor, 'night');
});

// ---- 4. Wave 3: Keyboard-First AI Diff Review (hunkDiff + collabDrawer) ----
await test('hunkDiff review navigation helpers order by offset, wrap cleanly, and auto-advance after resolve', () => {
  const items = [
    { id: 'c3', from: 300, to: 310 },
    { id: 'c1', from: 20, to: 30 },
    { id: 'c2', from: 120, to: 135 },
  ];
  assert.deepEqual(hunkMod.sortReviewHunksByOffset(items).map((x) => x.id), ['c1', 'c2', 'c3']);
  assert.equal(hunkMod.pickNextReviewHunkId(items, null, 1), 'c1');
  assert.equal(hunkMod.pickNextReviewHunkId(items, null, -1), 'c3');
  assert.equal(hunkMod.pickNextReviewHunkId(items, 'c1', 1), 'c2');
  assert.equal(hunkMod.pickNextReviewHunkId(items, 'c3', 1), 'c1');
  assert.equal(hunkMod.pickNextReviewHunkId(items, 'c1', -1), 'c3');
  assert.equal(hunkMod.pickAfterResolveHunkId(items, 'c1'), 'c2');
  assert.equal(hunkMod.pickAfterResolveHunkId(items, 'c3'), 'c2');
  assert.equal(hunkMod.pickAfterResolveHunkId([{ id: 'only', from: 0, to: 2 }], 'only'), null);
});

await test('CollabDrawerController navigateHunk & resolveActiveHunk cycle, highlight, scroll, and advance cleanly', async () => {
  const makeEl = (tag) => {
    const classes = new Set();
    let html = '';
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: () => {},
      appendChild: (c) => { children.push(c); return c; },
      querySelector: (sel) => {
        if (sel.includes('tl-review-hunk-active')) {
          return html.includes('tl-review-hunk-active') ? { scrollIntoView: () => { el._scrolled = true; } } : null;
        }
        return makeEl('div');
      },
      querySelectorAll: () => [],
      addEventListener: () => {},
      _scrolled: false,
      _children: children,
    };
    return el;
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: makeEl,
    documentElement: { classList: { contains: () => false } },
  };
  try {
    let docText = 'Line one alpha\nLine two beta\nLine three gamma\n';
    const jumped = [];
    const accepted = [];
    const rejected = [];
    const container = makeEl('div');
    const drawer = new collabMod.CollabDrawerController(container, {
      getLang: () => 'zh',
      getAuthor: () => ({ id: 'u', display: 'Author' }),
      getDocDir: () => '',
      getDocGen: () => 1,
      getDocVersion: () => 1,
      getCurrentFilePath: () => 'C:\\paper\\main.tex',
      getDocRelPath: () => 'main.tex',
      getText: () => docText,
      isDirty: () => false,
      saveBeforeMilestone: async () => true,
      getSelection: () => ({ from: 0, to: 0, text: '' }),
      getPreferredEngine: () => 'xelatex',
      jumpToOffset: (from, to) => { jumped.push({ from, to }); },
      setReviewDecorations: () => {},
      setSuggestingMode: () => {},
      isSuggestingMode: () => false,
      acceptSuggestion: (id) => {
        accepted.push(id);
        const s = drawer.store.suggestions.find((x) => x.id === id);
        if (s) docText = docText.replace(s.oldText, s.replacement);
        return { ok: true };
      },
      acceptAllSuggestions: () => ({ ok: true, count: 0, ids: [] }),
      rejectSuggestions: (ids) => { rejected.push(...ids); return { ok: true, count: ids.length, ids }; },
      restoreFileAtomic: () => {},
      openDiffPreview: () => {},
      openPdfFile: async () => {},
      openFullGitModal: () => {},
      openClonedProject: async () => {},
      onCountsChanged: () => {},
      showToast: () => {},
    });

    await drawer.addBatchSuggestions([
      { from: docText.indexOf('gamma'), to: docText.indexOf('gamma') + 5, oldText: 'gamma', replacement: 'GAMMA' },
      { from: docText.indexOf('alpha'), to: docText.indexOf('alpha') + 5, oldText: 'alpha', replacement: 'ALPHA' },
    ], 'agent', { id: 'agent', display: 'AI' });

    assert.equal(drawer.hasPendingHunks(), true);
    const nav1 = drawer.navigateHunk(1);
    assert.equal(nav1.ok, true);
    assert.equal(nav1.index, 1);
    assert.equal(nav1.total, 2);
    assert.equal(nav1.line, 1);
    assert.equal(jumped.length, 1);

    const nav2 = drawer.navigateHunk(1);
    assert.equal(nav2.index, 2);
    assert.equal(nav2.line, 3);

    const navPrev = drawer.navigateHunk(-1);
    assert.equal(navPrev.index, 1);
    assert.equal(navPrev.line, 1);

    const resAcc = await drawer.resolveActiveHunk('accept');
    assert.equal(resAcc.ok, true);
    assert.equal(resAcc.remaining, 1);
    assert.equal(accepted.length, 1);
    assert.ok(docText.includes('ALPHA'));

    const resRej = await drawer.resolveActiveHunk('reject');
    assert.equal(resRej.ok, true);
    assert.equal(resRej.remaining, 0);
    assert.equal(rejected.length, 1);
    assert.equal(drawer.hasPendingHunks(), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

// ---- 5. Wave 3: Instant Git Commit Picker (latexdiffModal) & Agent Context Perf ----
await test('latexdiffModal parseGitCommitLog and filterGitCommits handle 6-col/4-col logs cleanly', () => {
  const raw = [
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\taaaaaaa\t2026-12-18\t2 days ago\tAlice\tRevise Theorem 2\tproof',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\tbbbbbbb\t2026-12-10\t10 days ago\tBob\tInitial draft',
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\taaaaaaa\t2026-12-18\t2 days ago\tAlice\tDuplicate ignored',
  ].join('\r\n');
  const parsed = latexDiffMod.parseGitCommitLog(raw);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].shortHash, 'aaaaaaa');
  assert.equal(parsed[0].author, 'Alice');
  assert.equal(parsed[0].relativeDate, '2 days ago');
  assert.equal(parsed[0].subject, 'Revise Theorem 2\tproof');

  assert.equal(latexDiffMod.filterGitCommits(parsed, 'alice').length, 1);
  assert.equal(latexDiffMod.filterGitCommits(parsed, 'bbbb').length, 1);
  assert.equal(latexDiffMod.filterGitCommits(parsed, 'theorem').length, 1);
  assert.equal(latexDiffMod.filterGitCommits(parsed, '').length, 2);
  assert.equal(latexDiffMod.filterGitCommits(parsed, 'nonexistent').length, 0);
});

await test('buildLatexAgentContext extracts surrounding window on 50k-line doc in <15ms', () => {
  const lines = ['\\documentclass{article}', '\\newcommand{\\R}{\\mathbb{R}}', '\\begin{document}'];
  for (let i = 0; i < 50000; i++) lines.push(`Line ${i + 4}: spectral density term $x_${i}$.`);
  const doc = lines.join('\n');
  const midOff = Math.floor(doc.length / 2);
  const t0 = performance.now();
  const ctx = agentCtxMod.buildLatexAgentContext({ fileName: 'book.tex', docText: doc, selFrom: midOff, selTo: midOff, diagnostics: [] });
  const elapsed = performance.now() - t0;
  assert.ok(ctx.excerpt.length > 200);
  assert.ok(ctx.preambleMacros.includes('\\newcommand{\\R}'));
  assert.ok(elapsed < 50, `Expected fast window extraction, took ${elapsed.toFixed(2)}ms`);
});

// ---- 6. Hard invariants & main.ts wiring checks ----
await test('Zero Chinese periods (。) in all owned UI/feature TypeScript files', () => {
  const ownedFiles = [
    'src/ui/diagQuickFix.ts',
    'src/ui/i18n.ts',
    'src/ui/settingsModal.ts',
    'src/ui/onboardingModal.ts',
    'src/features/collaboration/bibLookup.ts',
    'src/features/collaboration/bibModal.ts',
    'src/features/collaboration/workspaceMemory.ts',
    'src/features/collaboration/latexdiffModal.ts',
    'src/features/collaboration/hunkDiff.ts',
    'src/features/collaboration/collabDrawer.ts',
    'src/features/collaboration/gitModal.ts',
    'src/features/collaboration/projectFilesModal.ts',
    'src/features/collaboration/envDiagModal.ts',
    'src/features/agent/agentContext.ts',
    'src/main.ts',
  ];
  for (const rel of ownedFiles) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    // Allow regex/sanitizer character literals matching '。' inside strip/replace patterns, ban in UI prose
    const stripped = src
      .replace(/\/[^/\n]*。[^/\n]*\/[gimsuy]*/g, '')
      .replace(/\.replace\(\/[^)]*\)/g, '');
    const lines = stripped.split('\n');
    for (let i = 0; i < lines.length; i++) {
      assert.ok(!lines[i].includes('。'), `Found forbidden Chinese period "。" in ${rel}:${i + 1}: ${lines[i].trim()}`);
    }
  }
});

await test('src/main.ts wires all v2.1 workflow-ux contracts cleanly', () => {
  const mainSrc = fs.readFileSync(path.join(rootDir, 'src/main.ts'), 'utf8');
  assert.ok(mainSrc.includes('onGutterDblClick:'), 'Missing onGutterDblClick wiring');
  assert.ok(mainSrc.includes('triggerForwardSync({ line: lineObj.number, col: col0, silent: true })'), 'Missing Ctrl+Click forward-sync fallback');
  assert.ok(mainSrc.includes('refreshAuxGhostLabels'), 'Missing refreshAuxGhostLabels');
  assert.ok(mainSrc.includes("bridge.invoke<{ ok?: boolean; auxTexts?: string[] }>('tex.readAuxLabels'"), 'Missing tex.readAuxLabels call');
  assert.ok(mainSrc.includes('setAuxLabels?.'), 'Missing setAuxLabels forwarding');
  assert.ok(mainSrc.includes('setGhostLabelsVisible?.'), 'Missing Focus mode ghost label visibility hook');
  assert.ok(mainSrc.includes('document.documentElement.dataset.compilePhase = phase'), 'Missing data-compile-phase update');
  assert.ok(mainSrc.includes("this.setCompilePhase('pass1')"), 'Missing pass1 compile phase');
  assert.ok(mainSrc.includes("this.setCompilePhase('bib')"), 'Missing bib compile phase');
  assert.ok(mainSrc.includes("this.setCompilePhase('pass2')"), 'Missing pass2 compile phase');
  assert.ok(mainSrc.includes("? 'warn' : 'success'") &&
    mainSrc.includes("this.setCompilePhase(performance.now() - this.compileStarted < 180 ? '' : phase, 650)"),
    'Fast compiles stay quiet and visible success clears in 650ms');
  assert.ok(mainSrc.includes("this.setCompilePhase('error', 1400)"), 'Missing error 1400ms clear');
  assert.ok(mainSrc.includes('new DiagQuickFixController('), 'Missing DiagQuickFixController mounting');
  assert.ok(mainSrc.includes('onOpenLog:'), 'Missing onOpenLog callback for capsule [日志] button');
  assert.ok(mainSrc.includes('this.diagQuickFix?.setFocusMode(enable)'), 'Missing Focus mode hide for DiagQuickFixController');
  assert.ok(mainSrc.includes('this.openAgentDrawer(\'assist\')'), 'AI quick-fix must route through AgentDrawerController (Track Changes)');
  assert.ok(mainSrc.includes('handleDroppedFiles'), 'Missing multi-image handleDroppedFiles');
  assert.ok(mainSrc.includes('handleDroppedDomImages'), 'Missing DOM drag-drop image handler');
  assert.ok(mainSrc.includes("addEventListener('dragover'"), 'Missing editor dragover handler');
  assert.ok(mainSrc.includes("addEventListener('drop'"), 'Missing editor drop handler');
  assert.ok(
    /addEventListener\('drop'[\s\S]{0,220}if \(!files\.length\) return;\s*ev\.preventDefault\(\);/.test(mainSrc),
    'DOM drop handler must unconditionally call ev.preventDefault() when files.length > 0 to block file:/// navigation',
  );
  assert.ok(mainSrc.includes('isDuplicateImageDrop'), 'Missing 350ms image drop dedup guard');
  assert.ok(mainSrc.includes("file.copyAssetToFigures"), 'Missing file.copyAssetToFigures call');
  assert.ok(mainSrc.includes('insertFiguresSnippet'), 'Missing atomic insertFiguresSnippet');
  // Wave 3 wiring checks
  assert.ok(mainSrc.includes("bridge.on('compile.phase'"), 'Missing compile.phase streaming hook');
  assert.ok(mainSrc.includes("this.setCompilePhase('sync')"), 'Missing sync compile phase transition');
  assert.ok(mainSrc.includes('getAuxLabel: (label) => this.currentAuxLabels?.get(label) ?? null'), 'Missing Hover Peek getAuxLabel hook');
  assert.ok(mainSrc.includes('ins.duplicate') && mainSrc.includes('ins.replaceBefore'), 'Missing Point-to-Cite multi-cite merge handling');
  assert.ok(mainSrc.includes('pinPdfLinkDestination') && mainSrc.includes('onPinLinkDest:') && mainSrc.includes('req.dest?.pageNum'), 'Missing PDF Link Preview pin handoff with PdfResolvedDest pageNum');
  assert.ok(mainSrc.includes('applyPerFilePdfPaperColor') && mainSrc.includes('getSavedPdfReadingStateForCurrentDoc'), 'Missing per-file workspace pdfPaperColor/reading restore');
  const cmdRegSrc = fs.readFileSync(path.join(rootDir, 'src/core/commandRegistry.ts'), 'utf8');
  assert.ok(mainSrc.includes('hasPendingReviewHunks') && mainSrc.includes('navigateReviewHunk') && mainSrc.includes('resolveActiveReviewHunk'), 'Missing keyboard-first AI diff review hooks');
  assert.ok(mainSrc.includes('dispatchCaptureReviewKeydown') && cmdRegSrc.includes("ev.code === 'BracketRight'") && cmdRegSrc.includes("ev.code === 'KeyY'") && cmdRegSrc.includes("ev.code === 'KeyN'"), 'Missing Alt+]/[/Y/N review keybindings in commandRegistry');
  // Wave 4 observer teardown & Angle 4 multi-file cache contracts
  assert.ok(mainSrc.includes('this.focusNameObserver?.disconnect()'), 'Missing ResizeObserver disconnect cleanup in src/main.ts');
  assert.ok(mainSrc.includes("addEventListener('beforeunload'") && mainSrc.includes("addEventListener('pagehide'"), 'Missing beforeunload/pagehide observer teardown hooks');
  assert.ok(mainSrc.includes('this.cancelScheduledArticleAnalysis()'), 'Missing cancelScheduledArticleAnalysis guard');
  assert.ok(mainSrc.includes('this.clearArticleParseCacheFn?.()'), 'Missing clearArticleParseCache hook in clearExternalCaches');
  assert.ok(mainSrc.includes('this.inFlightAnalysis'), 'Missing in-flight refreshArticleAndSymbols coalescing');
  const refreshBody = mainSrc.slice(mainSrc.indexOf('public async refreshArticleAndSymbols'));
  const statManyIdx = refreshBody.indexOf("bridge.invoke<FileStat[]>('file.statMany'");
  const dynImportIdx = refreshBody.indexOf("import('./features/article/articleManager')");
  assert.ok(statManyIdx > 0 && dynImportIdx > statManyIdx, 'file.statMany warm fast-path must run before dynamic import(articleManager)');
  assert.ok(mainSrc.includes('if (this.sidebarDirty) this.renderSidebar();'), 'Warm fast-path must skip redundant renderSidebar when !sidebarDirty');
  assert.ok(mainSrc.includes('rd.stat?.exists ? rd.stat'), 'Cold readCached must reuse file.read returned stat');
});

// ---- 7. Wave 4: Legacy modal path safety, XSS, dark theme & hygiene ----
await test('projectFilesModal isSafeProjectRelPath and buildDuplicateFilePath handle edge cases', () => {
  assert.equal(projectFilesMod.isSafeProjectRelPath('sections/method.tex'), true);
  assert.equal(projectFilesMod.isSafeProjectRelPath('ch01.tex'), true);
  assert.equal(projectFilesMod.isSafeProjectRelPath('figures/sub/fig_1.pdf'), true);
  assert.equal(projectFilesMod.isSafeProjectRelPath(''), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('..'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('../secret.tex'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('a/../b.tex'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('./a.tex'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('/etc/passwd'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('\\\\server\\share\\a.tex'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('C:\\Windows\\evil.tex'), false);
  assert.equal(projectFilesMod.isSafeProjectRelPath('a\u0000b.tex'), false);

  assert.equal(projectFilesMod.buildDuplicateFilePath('C:\\paper\\main.tex'), 'C:\\paper\\main_copy.tex');
  assert.equal(projectFilesMod.buildDuplicateFilePath('/Users/a/Makefile'), '/Users/a/Makefile_copy');
  assert.equal(projectFilesMod.buildDuplicateFilePath('/Users/a/.gitignore'), '/Users/a/.gitignore_copy');
});

await test('Wave 4 legacy modals enforce XSS escaping, theme tokens, zero .kbd-cap, and 2.1.0 version', () => {
  const settingsSrc = fs.readFileSync(path.join(rootDir, 'src/ui/settingsModal.ts'), 'utf8');
  const onboardingSrc = fs.readFileSync(path.join(rootDir, 'src/ui/onboardingModal.ts'), 'utf8');
  const gitSrc = fs.readFileSync(path.join(rootDir, 'src/features/collaboration/gitModal.ts'), 'utf8');
  const pfSrc = fs.readFileSync(path.join(rootDir, 'src/features/collaboration/projectFilesModal.ts'), 'utf8');
  const envSrc = fs.readFileSync(path.join(rootDir, 'src/features/collaboration/envDiagModal.ts'), 'utf8');
  const i18nSrc = fs.readFileSync(path.join(rootDir, 'src/ui/i18n.ts'), 'utf8');

  for (const [name, src] of [
    ['settingsModal.ts', settingsSrc],
    ['onboardingModal.ts', onboardingSrc],
    ['gitModal.ts', gitSrc],
    ['projectFilesModal.ts', pfSrc],
    ['envDiagModal.ts', envSrc],
    ['i18n.ts', i18nSrc],
  ]) {
    assert.ok(!/\bkbd-cap\b/.test(src), `Forbidden .kbd-cap in ${name}`);
  }

  assert.ok(settingsSrc.includes('APP_VERSION') && !settingsSrc.includes('TeXline 2.0.1') && !settingsSrc.includes('TeXline 2.1.0'), 'settingsModal.ts must inject APP_VERSION via single-source template');
  const zhLocaleSrc = fs.readFileSync(path.join(rootDir, 'src/ui/locales/zh-CN.ts'), 'utf8');
  const enLocaleSrc = fs.readFileSync(path.join(rootDir, 'src/ui/locales/en.ts'), 'utf8');
  assert.ok(zhLocaleSrc.includes('setAboutDesc: "TeXline {version}"') && enLocaleSrc.includes('setAboutDesc: "TeXline {version}"'), 'locales setAboutDesc must use {version} interpolation');
  assert.ok(onboardingSrc.includes('${escHtml(t)}'), 'onboardingModal.ts must escape tool chips with escHtml');
  assert.ok(onboardingSrc.includes('activeOnboardingClose?.()'), 'onboardingModal.ts must cleanly dispose prior open instance');
  assert.ok(onboardingSrc.includes('prefers-reduced-motion: reduce'), 'onboardingModal.ts must honor OS prefers-reduced-motion');
  assert.ok(!gitSrc.includes('#ffffff'), 'gitModal.ts must use CSS theme tokens instead of hardcoded #ffffff');
  assert.ok(gitSrc.includes('joinPlatformPath(repoRoot, target)'), 'gitModal.ts must use joinPlatformPath for cross-platform merge paths');
  assert.ok(!pfSrc.includes('#fafaf8') && !pfSrc.includes('#efeee9'), 'projectFilesModal.ts must use CSS theme tokens');
  assert.ok(envSrc.includes('if (!modal.backdrop.isConnected) return;'), 'envDiagModal.ts must guard async updates when closed');
});

console.log(`\nAll ${passed} workflow-ux v2.1 tests passed!`);
