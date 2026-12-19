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

await test('DiagQuickFixController respects Focus Mode and routes actions cleanly', () => {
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
    let jumped = null;
    let fixed = null;
    const ctrl = new diagMod.DiagQuickFixController(container, {
      getLang: () => 'zh',
      isFocusMode: () => focus,
      canUseAiFix: () => true,
      onJumpToDiagnostic: (d) => { jumped = d; },
      onFixWithAi: (d, t) => { fixed = { d, t }; },
    });
    const el = container._children[0];
    ctrl.showErrors([
      { file: 'a.tex', line: 10, severity: 'error', message: 'Emergency stop.' },
      { file: 'a.tex', line: 7, severity: 'error', message: 'Missing $ inserted.' },
    ]);
    assert.equal(ctrl.isVisible(), true);
    assert.equal(el.classList.contains('visible'), true);
    // Should prioritize non-Emergency-stop error first
    assert.ok(el.innerHTML.includes('第 7 行'));
    assert.ok(!el.innerHTML.includes('。'));

    el.dispatchClickOnAction('jump');
    assert.equal(jumped?.line, 7);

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

// ---- 3. Hard invariants & main.ts wiring checks ----
await test('Zero Chinese periods (。) in all owned UI/feature TypeScript files', () => {
  const ownedFiles = [
    'src/ui/diagQuickFix.ts',
    'src/features/collaboration/bibLookup.ts',
    'src/features/collaboration/bibModal.ts',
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
  assert.ok(mainSrc.includes("this.setCompilePhase('success', 650)"), 'Missing success 650ms clear');
  assert.ok(mainSrc.includes("this.setCompilePhase('error', 1400)"), 'Missing error 1400ms clear');
  assert.ok(mainSrc.includes('new DiagQuickFixController('), 'Missing DiagQuickFixController mounting');
  assert.ok(mainSrc.includes('this.diagQuickFix?.setFocusMode(enable)'), 'Missing Focus mode hide for DiagQuickFixController');
  assert.ok(mainSrc.includes('this.openAgentDrawer(\'assist\')'), 'AI quick-fix must route through AgentDrawerController (Track Changes)');
});

console.log(`\nAll ${passed} workflow-ux v2.1 tests passed!`);
