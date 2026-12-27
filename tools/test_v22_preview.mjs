import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const read = file => fs.readFileSync(file, 'utf8');
// Compile in memory to avoid requiring esbuild's service pipe in restricted Windows sessions.
function load(file, deps = {}) {
  const { outputText } = ts.transpileModule(read(file), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const exports = {};
  Function('exports', 'require', outputText.replaceAll('import.meta.url', JSON.stringify(import.meta.url)))(exports, name => {
    assert.ok(Object.hasOwn(deps, name), 'Missing test dependency ' + name);
    return deps[name];
  });
  return exports;
}

const { draftFormula, extractPreviewBlock, extractPreamble, estimateCounters, FragmentCache } = load('src/features/preview/liveTexPreview.ts');
const { computeInkedCropBounds: crop, equationInk } = load('src/pdf/pdfPreviewLens.ts', {
  '../ui/i18n': {}, '../ui/liquidGlass': {},
});
{
  const pixels = new Uint8ClampedArray(200*12*4).fill(255);
  const ink = (x, w) => { for (let i = x; i < x+w; ++i) pixels[(200*5+i)*4] = 0; };
  const box = { x: 10, y: 3, width: 180, height: 6 };
  assert.equal(equationInk(pixels, 200, box, 1), null);
  ink(15, 62);
  assert.equal(equationInk(pixels, 200, box, 1), null);
  ink(170, 15);
  assert.deepEqual(equationInk(pixels, 200, box, 1), {start:5, body:62, tag:160, tagWidth:15});
  ink(103, 60);
  assert.equal(equationInk(pixels, 200, box, 1), null);
}
const tex = String.raw;
const pre = tex`% \begin{document}
\documentclass[11pt]{article}
\usepackage{amsmath}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\numberwithin{equation}{section}
\begin{document}
`;
const parse = (body, header = pre, manual = true) => {
  const text = header + body + '\n\\end{document}';
  const pos = text.indexOf('|');
  assert.ok(pos >= 0);
  return extractPreviewBlock(text.replace('|', ''), pos, undefined, manual);
};
const header = extractPreamble(pre);
assert.equal(header.bodyStart, pre.lastIndexOf('\n'));
assert.equal(header.preamble, pre.slice(pre.indexOf('\\documentclass'), pre.lastIndexOf('\\begin')).trim());
assert.equal(extractPreamble('%\\documentclass{article}\n\\begin{document}'), null);
assert.equal(extractPreviewBlock(pre, 5), null);
assert.equal(extractPreamble(tex`\documentclass{article}\catcode` + 'x' + tex`\begin{document}`)?.slides, false);
for (const base of ['equation', 'align', 'gather', 'multline', 'flalign', 'alignat']) {
  for (const name of [base, base + '*']) {
    const body = '\\begin{' + name + '}' + (base === 'alignat' ? '{2}' : '') + '[a,|b]\\end{' + name + '}';
    assert.equal(parse(body)?.kind, 'math', body);
    assert.equal(parse(body)?.source, body.replace('|', ''));
  }
}
for (const name of ['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'proof', 'example']) {
  const body = '\\begin{' + name + '}[Title]Claim \\[x|\\]\\end{' + name + '}';
  assert.equal(parse(body)?.kind, 'theorem', name);
}
assert.equal(parse(tex`\[a|+b\]`)?.kind, 'math');
assert.equal(parse(tex`$$x|$$`)?.kind, 'math');
assert.equal(parse(tex`\begin{equation}50\%|x\end{equation}`)?.kind, 'math');
assert.equal(parse(tex`\begin{tikzpicture}[scale=2]\draw (0,0)--(1,|2);\end{tikzpicture}`)?.kind, 'tikz');
const frame = tex`\begin{frame}<1-3>[fragile]{Topic}
\only<2>{\[x|+y\]}
\end{frame}`;
const slides = pre.replace('{article}', '{beamer}');
assert.equal(extractPreamble(slides).slides, true);
assert.equal(extractPreamble(pre.replace('{article}', '{ctexbeamer}')).slides, true);
assert.equal(parse(frame, slides)?.source, frame.replace('|', ''));
assert.equal(parse(frame, slides)?.kind, 'frame');
for (const body of [
  tex`\begin{alignat}{2}|\end{alignat}`,
  tex`\begin{alignat*}{2}\label{e}| % empty
  \end{alignat*}`,
  tex`\begin{equation}|\label{eq:x}\end{equation}`,
  tex`\begin{equation}| % only comments
  \end{equation}`,
  tex`\begin{align}x|`, tex`\begin{lemma}\begin{proof}x|\end{lemma}\end{proof}`,
  tex`\begin{equation}x|\end{align}`, tex`\begin{equation}{x|\end{equation}`,
  tex`\begin{verbatim}\[x|\]\end{verbatim}`, tex`\begin{minted}{tex}$$x|$$\end{minted}`,
  tex`\begin{lstlisting}\[x|\]\end{lstlisting}`, tex`\verb+\[x|\]+`,
  tex`\begin{tikzpicture}[remember picture]\draw |x;\end{tikzpicture}`,
  tex`\begin{tikzpicture}[overlay]\draw |x;\end{tikzpicture}`,
  tex`\begin{frame}[fragile]|\end{frame}`, tex`\begin{proof}[Proof]|\end{proof}`,
  tex`\catcode32=12 \[|x\]`, tex`\begin{equation}x% |oops
  \end{equation}`,
  tex`% $$x|$$`, tex`\begin{equation}x| %\end{equation}`, tex`\[|\]`, tex`$$ | $$`,
]) assert.equal(parse(body), null, body);
assert.equal(extractPreamble(pre.replace('{amsmath}', '{amsmath}\\catcode32=12 ')), null);
assert.equal(parse(tex`% \begin{align} fake
\[x|\]`)?.kind, 'math');
assert.equal(parse('中文段落中的 $x^2$ 测试|')?.kind, 'paragraph');
for (const body of ['中文 $x|', '中文 % 注释|', '\\begin{verbatim}\n中文|\n\\end{verbatim}',
  '\\section{中文|}', '\\begin{itemize}\n中文|\n\\end{itemize}']) assert.equal(parse(body), null);
const prose = parse('First line with $x^2$\n第二行含 \\(a+b\\) 测试|\nThird line\n\nNext paragraph');
assert.equal(prose.kind, 'paragraph');
assert.equal(prose.source, 'First line with $x^2$\n第二行含 \\(a+b\\) 测试\nThird line');
assert.equal(draftFormula(prose), null);
for (const raw of ['普通文字|', 'English text|', '普通文字| $a$', '普通文字 $a$ 后面|', '\\begin{proof}证明|\\end{proof}'])
  assert.equal(parse(raw, pre, false), null);
for (const raw of ['正文 $x|+y$ 文字', 'See \\(x+|y\\)', '\\begin{lemma}$x+|y$\\end{lemma}'])
  assert.equal(draftFormula(parse(raw, pre, false)), 'x+y');
assert.equal(parse('Plain English|')?.kind, 'paragraph');
assert.equal(parse('Chapter \\input{foo}|'), null);
assert.equal(parse('Unclosed \\(x|'), null);
assert.equal(draftFormula(parse('\\[x^2|\\]')), 'x^2');
const prefix = pre + tex`\section{A}\subsection{A1}
\begin{lemma}One\end{lemma}\begin{theorem}Two\end{theorem}
\begin{equation}x\end{equation}
\begin{align}a\\b\notag\\c\end{align}
\begin{equation*}x\end{equation*}
% \section{comment}
\begin{frame}Text\end{frame}`;
assert.deepEqual(estimateCounters(prefix), { section: 1, subsection: 1, subsubsection: 0, equation: 3, theorem: 2, framenumber: 1 });
assert.equal(estimateCounters(prefix + tex`\section{B}`).equation, 0);
assert.equal(estimateCounters(prefix + tex`\section{B}`).theorem, 0);
assert.equal(estimateCounters(prefix + tex`\setcounter{equation}{17}\addtocounter{equation}{-2}`).equation, 15);
assert.equal(estimateCounters(pre + tex`\begin{equation}\label{x}z\end{equation}`,
  new Map([['x', { numberText: '2.11', hyperAnchor: 'equation.2.11' }]])).equation, 11);
const cache = new FragmentCache();
for (let i = 0; i < 32; i++) cache.set(String(i), i + '.pdf');
assert.equal(cache.get('0'), '0.pdf');
cache.set('32', '32.pdf');
assert.equal(cache.size, 32);
assert.equal(cache.get('1'), undefined);
assert.ok(cache.get('0'));
cache.clear();
assert.equal(cache.size, 0);
const rgba = new Uint8ClampedArray(100 * 80 * 4).fill(255);
const dot = (x, y, ...color) => rgba.set(color, (y * 100 + x) * 4);
dot(1, 1, 0, 0, 0, 0);
dot(0, 1, 251, 251, 251, 255);
assert.equal(crop(rgba, 100, 80), null);
assert.equal(crop(rgba, 100, 80, { beamer: true }), null);
dot(20, 30, 0, 0, 0, 255);
dot(67, 42, 250, 0, 255, 255);
assert.deepEqual(crop(rgba, 100, 80), { x: 2, y: 12, width: 84, height: 49 });
assert.deepEqual(crop(rgba, 100, 80, { beamer: true }), { x: 0, y: 0, width: 100, height: 80 });
dot(99, 79, 1, 2, 3, 255);
assert.deepEqual(crop(rgba, 100, 80, { padding: 3 }), { x: 17, y: 27, width: 83, height: 53 });
assert.equal(crop(rgba, 101, 80), null);
{
  const sample = pre + '中文正文\n\\begin{equation}\n\\lambda_i = x\n\\end{equation}\n\\end{document}';
  const fast = load('src/features/preview/liveTexPreview.ts');
  const cold = load('src/features/preview/liveTexPreview.ts');
  for (const value of ['x', 'xy', 'x+y', '\\frac{a}{b}', 'x%hidden', '{', '\\read1', 'x\\end{equation}', 'z']) {
    const text = sample.replace('= x', '= ' + value);
    const pos = text.indexOf('= ') + 2 + value.length;
    const actual = fast.extractPreviewBlock(text, pos);
    cold.extractPreviewBlock('', 0);
    assert.deepEqual(actual, cold.extractPreviewBlock(text, pos));
  }
  for (const value of ['正文','正文补充','$x$','\\begin{verbatim}']) {
    const text = sample.replace('正文', value);
    const pos = text.indexOf('中文') + 3;
    cold.extractPreviewBlock('', 0);
    assert.deepEqual(fast.extractPreviewBlock(text, pos), cold.extractPreviewBlock(text, pos));
  }
}
console.log('PASS blocks, exclusions, prefix/aux counters, LRU, RGBA crop');

async function testReload() {
  const optical = load('src/pdf/pdfOpticalStage.ts', {
    './opticalDiffWorker': {}, './opticalDiffModel': load('src/pdf/opticalDiffModel.ts'),
  });
  const pdfjs = { GlobalWorkerOptions: {} };
  const { PdfViewerController } = load('src/pdf/pdfViewer.ts', {
    'pdfjs-dist': pdfjs, 'pdfjs-dist/build/pdf.worker.min.mjs?url': {}, './pdfLinkPreview': {},
    './pdfOpticalStage': optical, '../bridge/platform': { getMaxHydratedPdfPages: () => 12, buildPdfResourceUrl: f => f },
  });
  globalThis.window = { clearTimeout, setTimeout, location: { href: 'https://texline.app/' }, devicePixelRatio: 1 };
  globalThis.document = { createElement: () => ({ appendChild() {}, getContext: () => ({ drawImage() {} }), remove() {} }) };
  const stage = new optical.PdfOpticalStage();
  const node = n => ({
    wrap: { offsetTop: (n - 1) * 820, replaceChild() {} }, scale: 1, pageNum: n,
    canvas: { ownerDocument: document, width: 600, height: 800, getBoundingClientRect: () => ({}), style: {} },
  });
  const viewer = Object.create(PdfViewerController.prototype);
  {
    const v = Object.create(PdfViewerController.prototype);
    const revealed = [], reads = [];
    let release;
    Object.assign(v, {
      doc: { numPages: 4 }, findCache: { query: '', pages: [], idx: -1 }, findGen: 0,
      findChars: 0, findTextCache: new Map(), getCurrentPageNumber: () => 3,
      goToPage: p => revealed.push(p), applyFindSpanHighlights() {},
      getCachedPage: async (_, p) => ({ getTextContent: async () => {
        reads.push(p);
        return { items: [{str: p === 1 || p === 3 ? '中文 Spectral' : 'Other'}] };
      } }),
    });
    const first = await v.findText('中文');
    assert.equal(first.currentPage, 3);
    assert.deepEqual(reads, [3,4,1,2]);
    assert.equal((await v.findText('中文')).currentPage, 1);
    assert.equal((await v.findText('SPECTRAL')).matches, 2);
    assert.equal(reads.length, 4);
    for (let i=5; i<660; ++i) v.rememberPageText(i, 'y'.repeat(4096));
    assert.ok(v.findChars <= 1048576 && v.findTextCache.size <= 512);
    v.dropPageText();
    v.getCachedPage = () => new Promise(r => {release = r;});
    const old = v.findText('x');
    ++v.findGen;
    release({});
    assert.equal((await old).cancelled, true);
    assert.equal(v.findTextCache.size, 0);
    assert.deepEqual(revealed, [3,1,3]);
  }
  {
    const v = Object.create(PdfViewerController.prototype);
    const readPages = [];
    const runs = [['实', ' ', '对称 复测复测'], ['复', '测', '   ', 'ﬁnite', ' ', 'sum'], ['实对称']];
    Object.assign(v, {
      doc: {numPages: 3}, findCache: { query: '', pages: [], idx: -1, total: 0 }, findGen: 0,
      findChars: 0, findTextCache: new Map(), getCurrentPageNumber: () => 1,
      goToPage() {}, applyFindSpanHighlights() {}, scrollEl: { querySelectorAll: () => [] },
      getCachedPage: async (_, p) => ({ getTextContent: async () => {
        readPages.push(p);
        return {items: runs[p - 1].map(str => ({str}))};
      } }),
    });
    const find = async (q, dir = 1) => {
      const r = await v.findText(q,dir);
      return [r.matches,r.currentIdx,r.currentPage];
    };
    assert.deepEqual(await find('复测'), [3,1,1]);
    assert.deepEqual(await find('复测'), [3,2,1]);
    assert.deepEqual(await find('复测'), [3,3,2]);
    assert.deepEqual(await find('复测'), [3,1,1]);
    assert.deepEqual(await find('复测',-1), [3,3,2]);
    v.clearFindHighlights();
    assert.deepEqual(await find('复测',-1), [3,2,1]);
    assert.deepEqual(await find('实对称'), [2,1,1]);
    assert.deepEqual(await find('finite   SUM'), [1,1,2]);
    assert.deepEqual(await find('finitesum'), [0,0,0]);
    assert.deepEqual(readPages, [1,2,3]);
    v.dropPageText();
    console.log('PASS occurrence navigation, split Chinese runs, ligatures, repeated keys and wrap');
  }
  let swaps = 0, replaced = 0, opt = 0;
  stage.onPageReloaded = (_meta, _canvas, reveal) => { if (reveal) opt++; };
  Object.assign(viewer, {
    findTextCache: new Map(), findGen: 0,
    scrollEl: { querySelectorAll: () => [], scrollTop: 930, clientHeight: 500, replaceChildren() { swaps++; } },
    currentPath: '/000041/main.pdf', logicalDocId: '/src/main.tex', pages: [node(1), node(2), node(3)],
    callbacks: {}, loadToken: 0, renderToken: 0, pageUseSeq: 0, pageCache: new Map(), opticalStage: stage,
    cancelPendingZoomGesture() {}, cancelLoupe() {}, linkPopover: { hideNow() {} }, cancelAllTextLayers() {},
    scheduleHydrateWindow() {}, async attachInteractiveLayers() {}, reportCurrentPage() {},
    computeScale: () => 1, createPageNode: node,
  });
  assert.equal(viewer.isSameDocument('/000042/main.pdf', '/other/main.tex'), false);
  let count = 4;
  pdfjs.getDocument = opts => {
    assert.equal(opts.useSystemFonts, false); assert.equal(opts.disableFontFace, false);
    assert.equal(opts.cMapPacked, true); assert.equal(opts.isEvalSupported, false);
    return { promise: Promise.resolve({
      numPages: count, getPage: async () => ({ getViewport: () => ({ width: 600, height: 800 }) }),
      async destroy() { replaced++; },
    }) };
  };
  for (const [next, pages] of [['/000042/main.pdf', 4], ['/000043/main.pdf', 2]]) {
    count = pages;
    const previous = viewer.pages;
    const before = swaps;
    let release;
    const gate = new Promise(r => { release = r; });
    viewer.renderPageToOffscreen = () => gate;
    const result = viewer.load(next, { logicalDocId: '/src/main.tex' });
    await new Promise(r => setImmediate(r));
    assert.equal(viewer.pages, previous);
    assert.equal(swaps, before);
    assert.equal(previous[1].canvas.width, 600);
    release(node(1).canvas);
    assert.equal(await result, true);
    assert.equal(swaps, before + 1);
    assert.equal(viewer.pages.length, pages);
    assert.equal(viewer.scrollEl.scrollTop, 930);
    assert.equal(viewer.pages[1].hydrated, true);
    assert.equal(stage.getBuildDelta().hasPrevBuild, true);
  }
  assert.equal(replaced, 1);
  assert.ok(opt >= 2);
  console.log('PASS logical ID, insertion/deletion staging, scroll anchor, optical snapshots');
}
await testReload();

for (const file of ['src/main.ts', 'src/editor/latexEditor.ts', 'src/ui/i18n.ts', 'src/ui/settingsModal.ts',
  'src/ui/pdfWindow.ts', 'src/ui/embeddedPdfPane.ts', 'src/verifySuite.ts', 'src/bridge/nativeBridge.ts',
  'src/bridge/platform.ts', 'src/pdf/pdfViewer.ts', 'src/pdf/pdfOpticalStage.ts', 'src/pdf/pdfPreviewLens.ts',
  'src/features/preview/liveTexPreview.ts', 'src/styles/theme.css', 'apple/macOS/TexEngineService.swift',
  'apple/Shared/RpcProtocol.swift', 'apple/macOS/RpcDispatcher.swift', 'apple/companion/server.mjs',
  'native/src/tex_engine.cpp', 'native/src/warm_document.inc', 'native/src/tex_engine.h', 'native/src/main.cpp', 'tools/v22_live_test.py', 'tools/test_v22_preview.mjs']) {
  // The takeover verifier explicitly asserts the absence of both forbidden tokens.
  const source = file === 'src/verifySuite.ts' ? read(file)
    .replace("!capsuleText.includes('\u3002')", '')
    .replace("capsule.querySelectorAll('\x2ekbd-cap').length === 0", '') : read(file);
  assert.doesNotMatch(source, /\u3002|[.]kbd-cap/, file);
}
assert.equal((read('src/styles/theme.css').match(/(?:-webkit-)?backdrop-filter\s*:/g) || []).length, 17);
const main = read('src/main.ts');
assert.doesNotMatch(main.slice(main.indexOf('private scheduleLivePreview'), main.indexOf('private schedulePauseAutoCompile')),
  /saveCurrentFile|file\.write|handleCompileDone/);
console.log('PASS preview redlines and source isolation');

// Exercise the actual editor scheduling methods without booting a WebView or a project.
async function testScheduler() {
  const methods = main.slice(main.indexOf('  private previewLens?'), main.indexOf('  private schedulePauseAutoCompile'));
  assert.ok(methods.includes('runLivePreview'));
  const ctor = ts.transpileModule('class App {\n' + methods + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const calls = [], timers = new Map();
  let serial = 0, suggesting = false, suspend;
  const mock = {
    isNative: true,
    async invoke(name, payload) {
      calls.push({ name, payload });
      if (suspend) await suspend;
      return { ok: true, preambleHash: 'sha', warmDocument: !payload?.liveSlide, liveSlide: payload?.liveSlide };
    },
  };
  const rpc = { prepare: 'prepare', request: 'request', cancel: 'cancel', release: 'release' };
  const App = Function('window', 'bridge', 'previewRpc', 'FragmentCache', 'extractPreamble', 'extractPreviewBlock',
    'estimateCounters', 'draftFormula', 'PdfPreviewLens', ctor + '\nreturn App;')({
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  }, mock, rpc, FragmentCache, extractPreamble, extractPreviewBlock, estimateCounters, draftFormula, class {
    context() {} hide() {} invalidate() {} clear() {}
    waitForTex() {} busy() {} async draft(formula) { assert.equal(formula, 'u+v'); return true; }
  });
  const text = pre + '\\[u+v\\]\n\\end{document}';
  const from = text.indexOf('u+v'), edit = { from, to: from + 1 };
  const view = { composing: false, state: { doc: { lineAt: () => ({ number: 4 }) }, selection: { main: { head: from + 1 } } } };
  const app = Object.assign(new App(), {
    currentFilePath: 'paper.tex', docGeneration: 5, settings: { liveTexPreview: true, preferredEngine: 'auto' },
    editor: { view, isSuggestingMode: () => suggesting, getText: () => text },
    externalBannerEl: { classList: { contains: () => false } },
  });
  const fire = async ms => {
    assert.equal(timers.size, 1);
    const entry = timers.get(serial);
    assert.equal(entry.ms, ms);
    timers.clear(); entry.fn();
    await new Promise(r => setImmediate(r));
  };
  app.scheduleLivePreview();
  await fire(0);
  assert.deepEqual(calls.map(c => c.name), ['prepare']);
  assert.ok(app.warmDocumentUntil > performance.now());
  assert.equal(calls[0].payload.editing, false);
  app.dismissPreview(true);
  assert.equal(calls.at(-1).name, 'release');
  assert.equal(app.previewPrepared, false);
  app.scheduleLivePreview({ from: 0, to: 2 });
  await fire(16);
  assert.equal(calls.at(-1).name, 'prepare');
  for (const key of ['focusMode', 'isCompiling', 'dirtyExtState', 'activeConflictBanner']) {
    app[key] = true; app.scheduleLivePreview(edit); app[key] = false;
    assert.equal(timers.size, 0, key);
  }
  view.composing = true; app.scheduleLivePreview(edit); view.composing = false;
  assert.equal(timers.size, 0);
  suggesting = true; app.scheduleLivePreview(edit); suggesting = false;
  assert.equal(timers.size, 0);
  app.settings.liveTexPreview = false; app.scheduleLivePreview(edit); app.settings.liveTexPreview = true;
  assert.equal(timers.size, 0);
  for (let i = 0; i < 8; i++) app.scheduleLivePreview(edit);
  await fire(16);
  assert.equal(app.previewVisible, true);
  assert.equal(calls.filter(c => c.name === 'request').length, 0);
  assert.equal(calls.at(-1).payload.editing, true);
  const beforeNavigation = calls.length;
  app.scheduleLivePreview({ ...edit, navigation: true });
  await fire(16);
  assert.equal(app.previewVisible, true);
  assert.equal(calls.length, beforeNavigation, 'Moving the caret must not wake TeX');
  app.scheduleLivePreview({ ...edit, manual: true });
  await fire(16);
  assert.equal(calls.filter(c => c.name === 'request').length, 1);
  assert.equal(calls.at(-1).payload.source, '\\[u+v\\]');
  assert.equal(calls.at(-1).payload.generation, 5);
  let resume;
  suspend = new Promise(r => { resume = r; });
  app.scheduleLivePreview(edit);
  await fire(16);
  app.dismissPreview(true);
  resume();
  await new Promise(r => setImmediate(r));
  assert.equal(calls.at(-1).name, 'release');
  assert.equal(app.previewPending, null);
  assert.equal(calls.filter(c => c.name === 'request').length, 1);
  console.log('PASS scheduler debounce, guards, release during prepare');

  const header = pre.replace('{article}', '{ctexbeamer}');
  const rawSource = tex`\begin{frame}{标题}正文\end{frame}`;
  const deck = header + rawSource + tex`\end{document}`;
  const at = deck.indexOf('正文');
  const change = { from: at, to: at + 1 };
  const slide = { index: 2, startOffset: header.length, rawSource };
  app.editor.getText = () => deck;
  view.state.doc.sliceString = (a, b) => deck.slice(a, b);
  view.state.selection.main.head = at + 1;
  mock.transport = 'webview2';
  let eligible = true;
  app.beamerCtrl = { isActive: () => true, slideEdit: () => eligible && { frame: slide, first: 5, version: 20 } };
  calls.length = 0;
  app.scheduleLivePreview();
  await fire(0);
  assert.equal(calls.length, 0, 'Opening a deck must not load the class');
  app.scheduleLivePreview(undefined, true);
  await fire(0);
  assert.deepEqual(calls.map(c => c.name), ['prepare'], 'After build, prepare without rendering');
  assert.equal(calls[0].payload.liveSlide, true);
  assert.equal(calls[0].payload.warmSlide, true);
  assert.equal(calls[0].payload.editing, false);
  app.dismissPreview(true);
  calls.length = 0;
  app.settings.autoCompileMode = 'onPause';
  app.scheduleLivePreview(undefined, true);
  await fire(0);
  app.scheduleLivePreview(change);
  await fire(16);
  assert.equal(timers.size + calls.length, 0, 'A scheduled full build has priority');
  app.settings.autoCompileMode = 'manual';
  for (let i = 0; i < 8; i++) { app.scheduleLivePreview(change); await fire(16); }
  assert.equal(calls.length, 0, 'No dependency scan while typing');
  await fire(80);
  assert.deepEqual(calls.map(c => c.name), ['prepare', 'request']);
  assert.equal(calls[0].payload.liveSlide, true);
  assert.equal(calls[0].payload.warmSlide, false);
  assert.equal(calls[0].payload.editing, false);
  assert.equal(calls[1].payload.source, rawSource);
  assert.equal(calls[1].payload.counters.framenumber, 1);
  assert.equal(calls[1].payload.counters.page, 5);
  eligible = false;
  app.scheduleLivePreview(change);
  await fire(16);
  await fire(80);
  assert.equal(calls.length, 2, 'Invalid frames leave the last PDF intact');
  assert.equal(app.slidePending, undefined);
  console.log('PASS live Beamer single-frame scheduling, counters and budget');
}
await testScheduler();

// Edits during a build coalesce. Never save a later unrequested edit
// or restart a cancelled build when the completion event is delivered.
async function testBuildQueue() {
  const methods = main.slice(main.indexOf('  private pendingAutoBuild?'), main.indexOf('  private scheduleWorkspaceSnapshot'));
  const code = ts.transpileModule('class App {\n' + methods + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const App = Function(code + '\nreturn App;')();
  let version = 1, dirty = true, runs = 0;
  const app = Object.assign(new App(), {
    currentFilePath: 'paper.tex', docGeneration: 1, settings: { autoCompileMode: 'onPause' },
    editor: { view: { composing: false }, isDirty: () => dirty, getDocVersion: () => version },
    externalBannerEl: { classList: { contains: () => false } },
    compileCurrentFile(open) { assert.equal(open, false); runs++; },
  });
  async function finish(change = () => {}, cancelled = false) {
    app.isCompiling = true;
    for (let i = 0; i < 3; ++i) { version++; app.requestAutoBuild(dirty); }
    change();
    app.isCompiling = false;
    app.drainAutoBuild(cancelled);
    await Promise.resolve();
  }
  await finish();
  assert.equal(runs, 1);
  await finish(() => version++);
  await finish(() => app.docGeneration++);
  await finish(undefined, true);
  await finish(() => app.settings.autoCompileMode = 'manual');
  assert.equal(runs, 1);
  app.settings.autoCompileMode = 'onSave'; dirty = false;
  await finish();
  await finish(() => dirty = true);
  assert.equal(runs, 2);
  console.log('PASS auto compile coalescing, version, mode, cancellation and dirty guards');
}
await testBuildQueue();

{
  // Force the slower annotated build to resolve after a return to the
  // original or a document switch. The display and print paths must agree.
  const src = read('src/ui/pdfWindow.ts');
  const method = src.slice(src.indexOf('  private async showPdfVersion('), src.indexOf('  private async loadPdf(path:'));
  const code = ts.transpileModule('class Pane {\n' + method + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const Pane = Function('tr', code + '\nreturn Pane;')((_, key) => key);
  const loaded = [];
  let resolve, mode = 'original', loadOk = true;
  const pane = Object.assign(new Pane(), {
    currentPdfPath: 'a.pdf', displayedPdfPath: 'a.pdf', annViewSeq: 0, loadSeq: 1,
    settings: {}, statusLeftEl: {}, renderAnnotationBadges() {}, syncDockStatus() {},
    viewer: { async loadPdf(path) { loaded.push(path); return loadOk; } },
    annManager: {
      buildAnnotatedPdf: () => new Promise(done => { resolve = done; }),
      setViewMode: m => { mode = m; }, getAnnotations: () => [],
    },
  });
  const note = {ok: true, pdfPath: 'notes.pdf'};
  const slow = pane.showPdfVersion(true);
  await pane.showPdfVersion(false);
  resolve(note);
  await slow;
  const oldDoc = pane.showPdfVersion(true);
  ++pane.loadSeq;
  resolve(note);
  await oldDoc;
  assert.deepEqual(loaded, ['a.pdf']);
  for (const ok of [false, true]) {
    loadOk = ok;
    const attempt = pane.showPdfVersion(true);
    resolve(note);
    await attempt;
    assert.equal(mode, ok ? 'annotated' : 'original');
    assert.equal(pane.displayedPdfPath, ok ? 'notes.pdf' : 'a.pdf');
  }
  console.log('PASS PDF version races, failed loads and print path');
}

const scratch = path.resolve('.tmp-v22');
const created = !fs.existsSync(scratch);
fs.mkdirSync(scratch, { recursive: true });
try {
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-B', '-u', 'tools/v22_live_test.py'],
    { stdio: 'inherit', windowsHide: true, env: { ...process.env, TMP: scratch, TEMP: scratch, TMPDIR: scratch } });
  assert.equal(run.status, 0, String(run.error || 'live engine tests failed'));
} finally {
  if (created && !fs.readdirSync(scratch).length) fs.rmdirSync(scratch);
}
