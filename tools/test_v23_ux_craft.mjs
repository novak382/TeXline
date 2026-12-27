import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';
import * as cmSearch from '@codemirror/search';
import * as cmCommands from '@codemirror/commands';
import * as cmLanguage from '@codemirror/language';

const read = file => fs.readFileSync('src/' + file, 'utf8');
function load(file, deps = {}, testExports = '') {
  const result = ts.transpileModule(read(file) + testExports, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const output = {};
  Function('exports', 'require', result.outputText)(output, id => {
    assert.ok(Object.hasOwn(deps, id), 'Missing test dependency ' + id);
    return deps[id];
  });
  return output;
}
const css = read('styles/theme.css'), main = read('main.ts');
const zh = load('ui/locales/zh-CN.ts').zhCN, en = load('ui/locales/en.ts').en;
const tr = (lang, id, params = {}) => (lang === 'zh' ? zh : en)[id].replace(/\{(\w+)\}/g, (_, key) => params[key]);
const i18n = { tr, getCurrentLang: () => 'zh', t: key => zh[key] };
const dom = { escHtml: val => val.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;') };

{
  const { CustomFindBarController } = load('ui/findBar.ts', {
    '@codemirror/commands': cmCommands, './findScope': load('ui/findScope.ts'), './findBar.css': {},
    '../editor/latexEditor': {}, '../editor/reviewExtension': {}, '../features/beamer/beamerParser': {},
    '@codemirror/search': cmSearch, './icons': {}, './i18n': i18n, './liquidGlass': {},
  });
  const replace = (doc, search, replacement, regexp = false) => {
    const view = {
      state: cmState.EditorState.create({doc, extensions: [cmSearch.search()]}),
      dispatch(spec) { this.state = this.state.update(spec).state; },
    };
    const bar = Object.assign(Object.create(CustomFindBarController.prototype), {
      view, regexp, findInput: { value: search }, replaceInput: { value: replacement },
    });
    view.dispatch({ effects: cmSearch.setSearchQuery.of(bar.buildQuery()) });
    bar.runReplaceAll();
    return view.state.doc.toString();
  };
  for (const word of ['\\theta', '\\rho', '\\newcommand', '\\\\']) {
    assert.equal(replace(word + ' ' + word, word, '\\text'), '\\text \\text');
    const long = '中'.repeat(200001);
    assert.equal(replace(long + word, word, 'A'), long + 'A');
  }
  assert.equal(replace('ab', '(a)b', '$1c', true), 'ac');
  console.log('PASS literal LaTeX search and replace, long documents and regex captures');
}
assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
const editor = read('editor/latexEditor.ts'), viewer = read('pdf/pdfViewer.ts');
const emblem = css.match(/\.cm-lineNumbers \.cm-activeLineGutter::before,[^{]*\{([^}]*)\}/)[1];
assert.match(emblem, /left: calc\(100% - 3px\); top: calc\(var\(--ms-row\) \* 0\.5 \+ 4px\)/);
assert.match(emblem, /width: 16px; height: 2px; border-radius: 0; background: var\(--accent-cool\); pointer-events: none/);
assert.doesNotMatch(emblem, /transition|animation|ink-primary/);
assert.match(css, /\.cm-lineNumbers \.cm-activeLineGutter \{[^}]*color: var\(--ink-primary\); font-weight: 600/);
assert.match(css, /\.cm-gutters, [^{]*\.cm-lineNumbers,[^{]*\.cm-gutterElement \{ overflow: visible/);
assert.match(css, /\.cm-gutters:hover \.cm-lineNumbers [^{]*\.cm-activeLineGutter[^{}]*::before \{ opacity: 0/);
assert.match(css, /\.shell:is\(\.focus-mode, \.no-hl-line\)[^{]*\.cm-activeLineGutter[^{]*\.cm-synctex-pulse[^{]*\.shell\.focus-mode \.pdf-synctex-highlight[^{]*\{ display: none/);
assert.match(css, /#editor-host \.cm-activeLine:not\(\.ms-math\) \{ background: transparent/);
assert.doesNotMatch(css, /\.cm-activeLineGutter::before[^{]*\{[^}]*width: 2px|\.cm-activeLine:not\(\.ms-math\)[^{]*\{[^}]*line-tint/);
for (const selector of ['.buffer-tab.active', '.sidebar-item.ol-sec.active::before']) {
  const rule = css.split(selector + ' {')[1].split('}')[0];
  assert.match(rule, /var\(--ink-primary\)/);
  assert.doesNotMatch(rule, /accent-cool/);
}
assert.match(editor, /lineNumberMarkers\.from\(f\)/);
assert.match(editor, /if \(tr\.docChanged\) return RangeSet\.empty/);
assert.match(editor, /lineNumComp\.reconfigure\(v \? this\.createLineNumbersExtension\(\) : \[\]\)/);
assert.match(css, /\.pdf-synctex-highlight \{[^}]*width: 12px; height: 2px; border-radius: 0; background: var\(--accent-cool\)/);
assert.doesNotMatch(css, /synctex-(pulse|highlight)::after|--sync-width|proofFade/);
for (const [dir, duration] of [['forward', 1200], ['inverse', 680]]) {
  const rule = css.split('.cm-synctex-' + dir + '::before {')[1].split('}')[0];
  assert.ok(rule.includes(duration + 'ms cubic-bezier(0.45, 0, 0.55, 1) both'));
  assert.ok(main.includes("highlightSyncLine(line, '" + dir + "')"));
}
const optics = load('ui/syncOptics.ts');
const tokens = JSON.parse(read('ui/themes.json')).palettes;
assert.equal(tokens.length, 6);
for (const palette of tokens) {
  for (const name of ['core', 'beam', 'glow']) assert.ok(palette.tokens['--optical-' + name]);
  for (const name of ['surface', 'input', 'edge']) assert.ok(palette.tokens['--ag-' + name]);
}
const frames = [...css.matchAll(/@keyframes ((?:sync|optical)\w+) \{((?:[^{}]|\{[^{}]*\})*)\}/g)];
assert.equal(frames.length, 8);
for (const [, name, body] of frames) {
  const props = [...body.matchAll(/([\w-]+)\s*:/g)].map(m => m[1]);
  assert.ok(props.length && props.every(p => ['transform', 'opacity'].includes(p)), name);
}
assert.match(css, /@keyframes syncForward [\s\S]*?scaleX\(0\.25\)/);
assert.match(css, /\.sync-optics \{[^}]*contain: strict; pointer-events: none/);
assert.match(css, /\.optical-prism \{[^}]*width: 2px; height: 48px/);
assert.match(css, /\.optical-ray \{[^}]*height: 2px/);
assert.match(css, /\.reduce-motion \.sync-optics \{ display: none !important/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[^@]*?\.sync-optics \{ display: none !important/);
assert.match(css, /cubic-bezier\(0\.16, 1, 0\.3, 1\)/);
assert.match(css, /\.reduce-motion \.cm-synctex-pulse::before, \.reduce-motion \.pdf-synctex-highlight \{ animation: none !important/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.cm-synctex-pulse::before, \.pdf-synctex-highlight \{ animation: none !important/);
for (const pane of [read('ui/embeddedPdfPane.ts'), read('ui/pdfWindow.ts')]) {
  assert.match(pane, /highlightSyncBox\(page, xPt, yPt, 0, 0, false, 'inverse'\)/);
  assert.match(pane, /highlightSyncBox\(page, x, y, w, h, true, 'forward'\)/);
  assert.match(pane, /onSyncBeam: pdfSyncBeam/);
  assert.match(pane, /beginInverseSync\(\)/);
}
assert.match(main, /onDocChange: [^{]*\{\s*this\.cancelSync\(\)/);
assert.match(main, /async activateBufferWithoutStash[^{]*\{\s*this\.cancelSync\(\)/);
assert.match(viewer, /async loadPdf\([^\n]*\{\s*this\.clearSyncBox\(\)/);
assert.match(editor, /highlightSyncLine\(null\), dir === 'forward' \? 1200 : 680/);
assert.match(css, /animation-delay: 180ms/);
assert.doesNotMatch(css.replace(/\/\* @generated:themes-start[\s\S]*?@generated:themes-end \*\//, ''), /#[\da-f]{3,8}\b/i);
assert.doesNotMatch(main.slice(main.indexOf('onCursorActivity:'), main.indexOf('onDelimiterCycled:')).split('onForwardSync')[0], /synctex\.forward/);
assert.match(main, /id="btn-file-tree"[^\n]*\n\s*<div class="buffer-tabs"/);
assert.doesNotMatch(main, /id="status-agent-btn"/);
console.log('PASS 137_ geometry, fold yield, ink, 16px paired keyframes, reduced motion, Focus, locale parity');


// Exercise the actual class methods without booting WebView2.
function methods(from, to, deps = {}, source = main) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start);
  const js = ts.transpileModule('class Harness {\n' + source.slice(start, end) + '\n}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new (Function(...Object.keys(deps), js + '\nreturn Harness;')(...Object.values(deps)))();
}
{
  const row = css.split('\n.sidebar-item {')[1].split('}')[0];
  assert.match(row, /flex: 0 0 auto; box-sizing: border-box; min-height: 29px/);
  assert.match(row, /display: flex; align-items: center/);
  assert.match(css, /\.ol-title \{[^}]*flex: 1 1 auto;[^}]*text-align: left/);
  assert.match(css, /\.tex-preview-lens\[data-pending\]::after \{[^}]*infinite alternate/);
  assert.match(css, /\.tex-preview-lens\[data-mode="draft"\]:not\(\[aria-busy="true"\]\):not\(\[data-failed\]\):hover::before \{[^}]*content: 'TeX'/);
  assert.match(main, /if \(range\.empty && !hasReview\) \{\s*void this\.openAgentDrawer\('assist'\);\s*return;\s*\}/);
  assert.match(css, /\.sidebar-list\.is-virtualized \.sidebar-item \{ height: 29px/);
  for (const name of ['palette-row','completion-row','welcome-recent-row','diag-item','project-file-item','beamer-frame-row','ld-commit-row','sd-card']) {
    assert.match(css, new RegExp('\\.' + name + '\\b[^{}]*\\{[^}]*flex-shrink: 0'));
  }
  assert.doesNotMatch(css, /(?:#editor-host|\.shell\b|\.cm-[\w-]+|(?<![-\w])body)[^{}]*:has\(|#editor-host \.cm-line \{[^}]*transition/);
  assert.match(editor, /scroll: \(\) => \{ this\.callbacks\.onEditorScroll\?\.\(\)/);
  assert.match(main, /contextChipsEnabled && this\.contextChips\.getCurrent\(\)/);
  assert.match(main, /lines > 10000 \? 1200 : lines > 2500 \? 700 : 420/);
  assert.match(main, /if \(!flush && !this\.boundsDirty\) return;/);
  let resets = 0;
  const node = () => ({
    style: {}, children: [], isConnected: true, dataset: {}, classList: { add() {}, remove() {} },
    setAttribute() {}, append(...nodes) { this.children.push(...nodes); }, appendChild(n) { this.append(n); },
    prepend(n) { this.children.unshift(n); },
    get firstElementChild() { return { remove: () => this.children.shift() }; },
    get lastElementChild() { return { remove: () => this.children.pop() }; },
    replaceChildren(fragment) { resets++; this.children = fragment?.children ?? []; }, querySelector: () => null,
  });
  const document = { createElement: node, createDocumentFragment: node };
  const app = methods('  private syncActiveOutlineRow()', '  public showToast(', {
    document, tr, mapKey: load('bridge/platform.ts').normalizePathForCompare,
  });
  Object.assign(app, {
    sidebarSignature: [], sidebarListEl: Object.assign(node(), { clientHeight: 580, scrollTop: 120 }),
    sidebarFilterInput: { value: '' }, settings: { sidebarTab: 'sections', showOutline: true }, lang: 'en',
    currentFilePath: 'a.tex', activeHeading: null, expandedTheorems: new Set(), sbScrollTop: 120,
  });
  const render = size => {
    const sections = Array.from({ length: size }, (_, i) => ({ title: 'Section ' + i, filePath: 'a.tex', line: i + 1, level: 1 }));
    app.articleStruct = { sections, theorems: [] };
    app.renderSidebar();
  };
  for (const size of [60, 80, 81, 2000, 60]) {
    render(size);
    assert.equal(!!app.sbVirtual.sliceHost, size > 80);
    assert.equal(app.sbVirtual.rowH, 29);
    assert.equal(app.sidebarListEl.scrollTop, 120);
    const before = resets;
    render(size);
    assert.equal(resets, before);
    if (size === 2000) {
      const slice = app.sbVirtual.sliceHost, retained = slice.children[20];
      for (const top of [435, 580, 435, 120]) {
        app.paintVirtualSidebarWindow(false, { top, height: 580 });
        assert.ok(slice.children.includes(retained));
        assert.equal(slice.children.length, app.sbVirtual.lastEnd - app.sbVirtual.lastStart);
        assert.ok(slice.children.every((row, i) => Number(row.dataset.sbIdx) === i + app.sbVirtual.lastStart));
      }
      assert.equal(resets, before);
    }
    app.articleStruct.sections[0].title += ' edited';
    app.renderSidebar();
    assert.ok(resets > before);
  }
  const obj = { id: 'a', sectionIndex: 0, filePath: 'a.tex', startLine: 1, displayKind: 'Lemma', refSites: [] };
  app.articleStruct.theorems.push(obj);
  app.renderSidebar();
  const prev = resets;
  obj.refSites.push({filePath: 'a.tex', line: 3});
  app.renderSidebar();
  assert.ok(resets > prev);
  app.expandedTheorems.add('a');
  app.renderSidebar();
  assert.equal(app.sbVirtual.items.length, 62);
  obj.refSites[0].line = 7;
  app.renderSidebar();
  assert.equal(app.sbVirtual.items[2].target.startLine, 7);
  app.activeHeading = {line: 2};
  app.renderSidebar();
  assert.equal(app.sbVirtual.items.length, 60);
  const heading = app.sbVirtual.items[0].h;
  const key = JSON.stringify([heading.filePath, heading.line, heading.title]);
  app.outlineOverrides = new Map([[key, true]]);
  app.renderSidebar();
  assert.equal(app.sbVirtual.items.length, 62);
  app.outlineOverrides.clear();
  app.sidebarFilterInput.value = 'lemma';
  app.renderSidebar();
  assert.ok(app.sbVirtual.items.some(row => row.target?.id === 'a'));
}
console.log('PASS no flex squashing, scroll isolation, exact sidebar reuse, expanded targets and 80/81 boundary');

{
  const { livingManuscriptExtension } = load('editor/manuscriptDecorations.ts', {
    '@codemirror/state': cmState, '@codemirror/view': cmView, '@codemirror/language': cmLanguage, '../ui/i18n': i18n,
  });
  let state = cmState.EditorState.create({
    doc: '\\section{A}\nx\n\\subsection{B}\ny\n\\section{C}\nz\n\\end{document}',
    extensions: [livingManuscriptExtension],
  });
  function checkFold(n, last) {
    const line = state.doc.line(n);
    const fold = cmLanguage.foldable(state, line.from, line.to);
    assert.equal(fold?.to, state.doc.line(last).to);
  }
  checkFold(1, 4);
  checkFold(3, 4);
  state = state.update({ changes: { from: state.doc.line(3).from, insert: '\\section{D}\n' } }).state;
  checkFold(1, 2);
  checkFold(3, 5);
  state = state.update({ changes: { from: state.doc.line(3).from, to: state.doc.line(6).from } }).state;
  checkFold(1, 2);
  checkFold(3, 4);
  state = state.update({ changes: { from: state.doc.line(3).from, insert: '%' } }).state;
  checkFold(1, 4);
}
console.log('PASS CM6 fold boundary index, nested headings, insertion, deletion and comment edits');

{
  const timers = new Map();
  let serial = 0, now = 0, patches = 0, bounds = 0;
  const window = {
    setTimeout(fn, delay) { timers.set(++serial, { fn, delay }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  };
  const bridge = { isNative: true, async invoke(name) { assert.equal(name, 'window.getBounds'); bounds++; return {}; } };
  const { lineAnchor, relocateLines, remapEdit } = load('features/collaboration/writingPosition.ts');
  const { computeLineDiffHunks } = load('features/collaboration/hunkDiff.ts');
  const diff = computeLineDiffHunks('a\nb\nc', 'a\nbb\nxx\nc');
  assert.deepEqual(remapEdit({line:3, col:1}, diff.hunks), {line:4, col:1});
  assert.equal(remapEdit({line:2, col:1}, diff.hunks), null);
  const doc = cmState.Text.of(Array.from({length: 100000}, (_, i) => '证明第 ' + i + ' 行'));
  const shifted = doc.replace(0, 0, cmState.Text.of(['引言', '', '']));
  assert.deepEqual(relocateLines(shifted, lineAnchor(doc, 7), lineAnchor(doc, 99999)), [9, 100001]);
  const repeated = cmState.Text.of(['a', 'b', 'c', 'a', 'b', 'c']);
  assert.deepEqual(relocateLines(repeated, lineAnchor(repeated, 2)), [0]);
  assert.deepEqual(relocateLines(cmState.Text.of(['a', 'changed', 'c']), lineAnchor(repeated, 2)), [2]);
  const { PendingGraphs } = load('features/paperMap/pendingGraph.ts');
  const app = methods('  private scheduleBoundsSnapshot()', '  private buildCurrentPdfSyncMeta(', { window, bridge, lineAnchor, PendingGraphs, performance: { now: () => now } });
  Object.assign(app, {
    settings: { rememberWorkspaceLayout: true }, currentFilePath: 'paper.tex', workspaceSaveTimer: null,
    editor: { view: { state: { doc } }, getCurrentLineCol: () => ({ line: 7, col: 2 }), getScrollTop: () => 10, isPreambleFolded: () => false, getLineCount: () => 9000 },
    workspaceMemory: { patch() { patches++; }, async flush() {} },
  });
  for (let i = 0; i < 100; i++) { now++; app.scheduleWorkspaceSnapshot(1500); }
  assert.equal(timers.size, 1);
  now = 1600;
  timers.get(1).fn();
  assert.equal(patches, 1);
  assert.equal(bounds, 0);
  app.scheduleBoundsSnapshot();
  await app.captureWorkspaceStateNow();
  await app.captureWorkspaceStateNow();
  assert.equal(bounds, 2);
  await app.captureWorkspaceStateNow(true);
  assert.equal(bounds, 4);
}
console.log('PASS 100 coalesced snapshots, no cursor IPC, one bounds pair per geometry event or flush');

{
  let split = true, reduced = false, suppressed = false, frames = new Map();
  const mounted = new Set();
  const host = (top, width) => ({
    isConnected: true, closest: sel => sel.includes('single-window-mode') ? (split ? studio : null) : suppressed,
    append(n) { mounted.add(n); }, getBoundingClientRect: () => ({ top, left: 0, width, height: 600, bottom: top + 600 }),
  });
  const pane = host(30, 680), stage = host(30, 500), seam = host(30, 10);
  const scroll = Object.assign(host(30, 500), { parentElement: stage });
  const anchor = { getBoundingClientRect: () => ({ right: 94, top: 255 }) };
  const studio = { querySelector: selector => selector === '#split-resizer' ? seam : anchor };
  const view = {
    dom: { closest: () => pane, querySelector: () => ({ getBoundingClientRect: () => ({ top: 100, right: 40 }) }) },
    coordsAtPos: () => ({ top: 100, left: 59 }), state: { doc: { line: () => ({ from: 0 }) } }, scrollDOM: pane,
  };
  globalThis.window = { matchMedia: () => ({ matches: reduced }) };
  globalThis.getComputedStyle = () => ({ lineHeight: '22px' });
  globalThis.requestAnimationFrame = fn => { frames.set(1, fn); return 1; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.document = { createElement: () => ({
    children: [], dataset: {}, style: { setProperty(name, value) { this[name] = value; } }, setAttribute() {},
    append(n) { this.children.push(n); }, remove() { mounted.delete(this); },
  }) };
  for (const dir of ['forward', 'inverse']) {
    const stopPdf = optics.pdfSyncBeam(scroll, anchor, 54, dir);
    const stopSource = optics.sourceSyncBeam(view, 137, dir);
    frames.get(1)?.();
    const part = name => Array.from(mounted).find(el => el.className.includes('optical-' + name));
    assert.equal(mounted.size, 3);
    assert.equal(part('prism').style['--travel-y'], dir === 'forward' ? '140px' : '-140px');
    assert.equal(part('source').children[0].style.width, '643px');
    const tracks = part('pdf').children;
    assert.equal(tracks.length, dir === 'forward' ? 2 : 1);
    if (dir === 'forward') {
      assert.equal(tracks[0].style.width, '94px');
      assert.equal(tracks[1].style.left, '100px');
      assert.equal(tracks[1].style.width, '54px');
    } else {
      assert.equal(tracks[0].style.transform, 'scaleX(-1)');
      assert.equal(part('source').children[0].style.transform, 'scaleX(-1)');
    }
    stopPdf(); stopSource();
    assert.equal(mounted.size + frames.size, 0);
  }
  optics.sourceSyncBeam(view, 137, 'inverse')();
  assert.equal(frames.size, 0);
  split = false;
  const stop = optics.sourceSyncBeam(view, 137, 'forward');
  assert.equal(mounted.size, 1);
  stop();
  for ([reduced, suppressed] of [[true, false], [false, true]]) {
    optics.sourceSyncBeam(view, 137, 'forward');
    optics.pdfSyncBeam(scroll, anchor, 54, 'forward');
    assert.equal(mounted.size, 0);
  }
  for (const key of ['window', 'document', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) delete globalThis[key];
}
console.log('PASS source and PDF flight coordinates, reversed seam, dual, Focus, OS reduced motion and cancellation');

{
  const editor = methods('  private lastInverseId', '  async triggerForwardSync(');
  const pdf = methods('  private async showForwardSync(', '  private async handleInverseSync(', {}, read('ui/pdfWindow.ts'));
  const received = [], sent = [];
  editor.editor = { highlightSyncLine(line) { received.push(line); } };
  editor.syncVisuals = { postMessage(m) { sent.push(m); } };
  const start = main.indexOf('this.syncVisuals.onmessage =');
  Function(main.slice(start, main.indexOf('\n      };', start) + 9)).call(editor);
  pdf.syncVisuals = { postMessage(data) { editor.syncVisuals.onmessage({ data }); } };
  pdf.viewer = { clearSyncBox() {}, async highlightSyncBox() { return true; } };
  pdf.cancelledForward = 0;
  editor.remoteSyncId = 2;
  editor.pendingForwardLine = 137;
  await pdf.showForwardSync({ syncId: 1 });
  assert.deepEqual(sent, [{ type: 'cancel', id: 1 }]);
  assert.deepEqual(received, []);
  await pdf.showForwardSync({ syncId: 2 });
  pdf.syncVisuals.postMessage({ type: 'cleared', id: 1 });
  assert.deepEqual(received, [137]);
  assert.ok(editor.registerRemoteInverse(-1));
  pdf.syncVisuals.postMessage({ type: 'inverse', id: -1 });
  assert.deepEqual(received, [137, null]);
  editor.cancelSync();
  assert.equal(editor.registerRemoteInverse(-1), false);
  assert.deepEqual(sent.at(-1), { type: 'cancel', id: -1 });
}
console.log('PASS dual-window registration, stale acknowledgements and cancelled inverse delivery');

// Use a real CM6 state and facet without requiring a browser or a live document.
{
  const deps = Object.fromEntries(ts.preProcessFile(editor).importedFiles.map(({ fileName }) => [fileName, {}]));
  const { LatexEditorController, pulseLineField } = load('editor/latexEditor.ts', {
    ...deps, '@codemirror/state': cmState, '@codemirror/view': cmView,
  }, '\nexport { pulseLineField };');
  const timers = new Map();
  globalThis.window = {
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; },
    clearTimeout(id) { timers.delete(id); },
  };
  const view = {
    state: cmState.EditorState.create({ doc: 'x\n'.repeat(140), extensions: [cmView.lineNumbers(), pulseLineField] }),
    dispatch(spec) { this.state = this.state.update(spec).state; },
    scrollDOM: { scrollTop: 0 },
  };
  let beams = 0;
  const callbacks = { onSyncBeam() { beams++; return () => beams--; } };
  const ed = Object.assign(Object.create(LatexEditorController.prototype), { view, callbacks, pulseTimer: null });
  const markers = () => view.state.facet(cmView.lineNumberMarkers)[0];
  ed.highlightSyncLine(137, 'forward');
  assert.equal(view.state.selection.main.head, 0);
  assert.equal(markers().iter().from, view.state.doc.line(137).from);
  assert.equal(markers().iter().value.elementClass, 'cm-synctex-pulse cm-synctex-forward');
  assert.equal(markers().iter().value.toDOM, undefined);
  assert.ok(timers.has(1200));
  const pulseClass = () => view.state.facet(cmView.EditorView.editorAttributes).some(a => a.class === 'has-synctex-pulse');
  assert.equal(pulseClass(), true);
  ed.highlightSyncLine(136, 'inverse');
  assert.equal(markers().iter().value.elementClass, 'cm-synctex-pulse cm-synctex-inverse');
  assert.deepEqual([...timers.keys()], [680]);
  assert.equal(beams, 1);
  timers.get(680)();
  assert.equal(markers().size + timers.size + beams, 0);
  assert.equal(pulseClass(), false);
  ed.highlightSyncLine(137);
  assert.equal(ed.captureBufferState().state.field(pulseLineField).size + timers.size, 0);
  ed.highlightSyncLine(137);
  view.dispatch({ changes: { from: 0, insert: 'edit' } });
  assert.equal(markers().size, 0);
  ed.highlightSyncLine(null);
  assert.equal(timers.size, 0);
  assert.equal(beams, 0);
  delete globalThis.window;
}
console.log('PASS real CM6 line 137 with caret elsewhere, inverse, timeout, edit and buffer snapshot');

// Run the actual PDF overlay code with a deterministic clock and a delayed page.
{
  const { PdfViewerController } = load('pdf/pdfViewer.ts', {
    'pdfjs-dist': { GlobalWorkerOptions: {} }, 'pdfjs-dist/build/pdf.worker.min.mjs?url': {},
    './pdfLinkPreview': {}, './pdfOpticalStage': {}, '../bridge/platform': { getMaxHydratedPdfPages: () => 12 },
  });
  const timers = new Map(), marks = new Set();
  let serial = 0, scrolled = 0;
  globalThis.window = {
    setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); },
  };
  globalThis.document = { createElement: () => ({ style: {}, dataset: {}, remove() { marks.delete(this); } }) };
  const meta = { pageNum: 1, widthPt: 600, scale: 1.5, hydrated: true, geometryVerified: true,
    wrap: { isConnected: true, appendChild: el => marks.add(el) } };
  let hidden = false, width, rays = 0;
  const pdf = Object.assign(Object.create(PdfViewerController.prototype), {
    pages: [meta], syncJump: 0, renderToken: 1, callbacks: { onSyncBeam(_el, _box, w) { width = w; rays++; return () => rays--; } }, doc: {}, cancelPendingZoomGesture() {},
    pushHistory() {}, getPageOffsetTop: () => 0, scrollBehavior: () => 'instant',
    scrollEl: { closest: () => hidden, clientHeight: 100, scrollTo({ top }) { scrolled = top; } },
  });
  assert.equal(await pdf.highlightSyncBox(2, 80, 90, 50, 12), false);
  assert.equal(await pdf.highlightSyncBox(1, 80, 90, 50, 12), true);
  assert.equal(scrolled, 82);
  assert.equal(width, 75);
  assert.deepEqual(pdf.syncBox.style, { right: 'calc(100% - 114px)', top: '133px' });
  assert.equal(pdf.syncBox.dataset.syncDir, 'forward');
  assert.equal(timers.get(pdf.syncTimer).ms, 1200);
  const old = pdf.syncBox;
  await pdf.highlightSyncBox(1, 2, 1, 0, 0, false, 'inverse');
  assert.ok(!marks.has(old) && marks.size === 1 && timers.size === 1);
  assert.equal(width, 12);
  assert.equal(rays, 1);
  assert.equal(pdf.syncBox.dataset.syncDir, 'inverse');
  assert.deepEqual(pdf.syncBox.style, { right: 'calc(100% - 16px)', top: '0px' });
  assert.equal(timers.get(pdf.syncTimer).ms, 680);
  timers.get(pdf.syncTimer).fn();
  assert.equal(marks.size + timers.size, 0);
  await pdf.highlightSyncBox(1, 580, 90, 100, 12);
  assert.equal(width, 30);
  hidden = true;
  await pdf.highlightSyncBox(1, 80, 90, 5, 12);
  assert.equal(marks.size + timers.size + rays, 0);
  hidden = false;
  const current = pdf.beginInverseSync();
  let resume;
  meta.hydrated = false;
  pdf.hydratePage = () => new Promise(resolve => { resume = resolve; });
  const pending = pdf.highlightSyncBox(1, 80, 90, 50, 12);
  assert.equal(current(), false);
  pdf.clearSyncBox();
  resume();
  assert.equal(await pending, false);
  assert.equal(marks.size + timers.size, 0);
  delete globalThis.window;
  delete globalThis.document;
}
console.log('PASS PDF baseline and right anchor, 1200/680ms cleanup, interrupted hydration and stale inverse');

const { analyzeArticleStructure: scan } = load('features/article/articleManager.ts', {
  '../paperMap/texScan': load('features/paperMap/texScan.ts'),
  '../../bridge/nativeBridge': { bridge: { isNative: false } },
  '../../bridge/platform': { dirnamePath: path.posix.dirname, joinPlatformPath: path.posix.join, normalizePathForCompare: v => v },
  '../../ui/i18n': i18n,
});
const source = String.raw`\section{One}
\begin{theorem}\label{thm.a}
Text
\end{theorem}
% \ref{thm.a}
\begin{proof}
\end{proof}
\begin{lemma}\label{lem:b}\end{lemma}
\section{Two}
\ref{thm.a}\eqref{lem:b}
\cref{thm.a, lem:b}
\Cref{thm.a}
\begin{verbatim}
\ref{thm.a}
\end{verbatim}
\input{other}`;
const chapter = async () => String.raw`\begin{proof}[Proof of \ref{lem:b}]\end{proof}`;
const root = '/papers/book.tex';
const first = await scan(root, source, chapter);
const [theorem, , lemma] = first.theorems;
assert.equal(theorem.linkedProofLine, 6);
assert.deepEqual(theorem.refSites.map(s => s.line), [10, 11, 12]);
assert.equal(lemma.linkedProofFile, '/papers/other.tex');
assert.equal(lemma.linkedProofLine, 1);
assert.deepEqual(lemma.refSites.map(s => s.line), [10, 11, 1]);
theorem.refSites[0].line = -1;
lemma.linkedProofFile = 'bad';
const second = await scan(root, source, async () => null);
assert.equal(second.theorems[0].refSites[0].line, 10);
assert.equal(second.theorems[2].linkedProofFile, undefined);
assert.equal(second.theorems[2].refSites.length, 2);
const many = await scan(root, source + '\n' + '\\ref{thm.a}\n'.repeat(50));
assert.equal(many.theorems[0].refSites.length, 24);
for (const [gap, expected] of [['text\n'.repeat(5), true], ['text\n'.repeat(6), false], ['\\section{Next}\n', false]]) {
  const article = await scan(root, '\\begin{corollary}X\\end{corollary}\n' + gap + '\\begin{proof}');
  assert.equal(!!article.theorems[0].linkedProofLine, expected);
}
const long = await scan(root, '\\begin{proposition}\n' + 'line\n'.repeat(500) + '\\label{long}\n\\end{proposition}\n\\begin{proof}\n\\end{proof}');
assert.equal(long.theorems[0].label, 'long');
assert.equal(long.theorems[0].linkedProofLine, 504);
const book = ('\\section{Test}\n\\begin{lemma}x\\end{lemma}\n\\begin{proof}p\\end{proof}\n' + 'text\n'.repeat(47)).repeat(1000);
await scan(root, book);
const times = [];
for (let i = 0; i < 9; ++i) {
  const start = performance.now();
  const parsed = await scan(root, book);
  times.push(performance.now() - start);
  assert.equal(parsed.theorems.length, 2000);
}
const median = times.sort((a,b) => a-b)[4];
assert.ok(median < 25, 'warm scan median ' + median + ' ms');
assert.match(main, /if \(items.length > 80\)/);
console.log('PASS map, proof/refs, includes, cap, cache isolation, 50k warm median', median.toFixed(2), 'ms');

const { computeDeterministicTexFix: fix } = load('ui/diagQuickFix.ts', { './i18n': i18n, './dom': dom });
const msg = '\\begin{align} on input line 1 ended by \\end{equation}';
const doc = '\\begin{align}\r\nx=1\r\n\\end{equation}';
const from = doc.indexOf('\\end');
for (const line of [1, 3, 5]) {
  assert.deepEqual(fix(doc, { line, message: msg }), {
    labelKey: 'diagFix.fixEnvTo', labelParams: { env: 'align' }, from, to: doc.length, replacement: '\\end{align}',
  });
}
for (const sample of [doc.replace('\\end','% \\end'), doc + '\\end{equation}', doc.replace('align','other'), doc.replace('\\end','\\\\end')])
  assert.equal(fix(sample, { line: 3, message: msg }), null);
assert.equal(fix(doc, { line: 6, message: msg }), null);
assert.equal(fix(doc, { line: 3, message: 'Missing $' }), null);
assert.match(main, /replaceRangeAtomic\(fix.from, fix.to, fix.replacement\)/);
console.log('PASS deterministic TeX fix, CRLF, adjacent lines, invalid/ambiguous cases');

const { WorkspaceMemoryManager } = load('features/collaboration/workspaceMemory.ts');
let stored;
const memoryBridge = { async invoke(method, args) {
  if (method === 'store.writeJson') stored = structuredClone(args.data);
  else return { exists: true, data: stored };
}};
const memory = new WorkspaceMemoryManager(memoryBridge);
memory.patch(root, { lastSectionTitle: '  First\n' + 'x'.repeat(200), lastTotalLines: 54.7, cursorLine: 12 });
memory.patch('other.tex', { lastSectionTitle: '\x00 ', lastTotalLines: -5 });
await memory.flush();
const fresh = new WorkspaceMemoryManager(memoryBridge);
await fresh.load();
assert.equal(fresh.get(root).lastSectionTitle, 'First ' + 'x'.repeat(114));
assert.equal(fresh.get(root).lastTotalLines, 54);
assert.equal(fresh.get('other.tex').lastTotalLines, undefined);
assert.equal(fresh.get('other.tex').lastSectionTitle, undefined);
console.log('PASS workspace persistence and sanitization');

const schema = load('core/settingsSchema.ts');
assert.equal(schema.DEFAULT_SETTINGS.autoHideStatusBar, true);
assert.equal(schema.sanitizeSettings({ autoHideStatusBar: 'true' }).autoHideStatusBar, true);
assert.equal(schema.sanitizeSettings({ autoHideStatusBar: false }).autoHideStatusBar, false);
assert.equal(schema.sanitizeSettings({ autoHideStatusBar: true }).autoHideStatusBar, true);
assert.equal(schema.getTabResetPatch('writing').autoHideStatusBar, true);
assert.match(css, /\.statusbar\.auto-hide:not\(:hover,:focus-within,\.relevant,\.has-selection\)/);
console.log('PASS auto-hide schema, reset and visibility guards');

const { isCurrentReviewRange: valid } = load('editor/reviewMicroBar.ts', { '../ui/i18n': i18n });
const h = { from: 1, to: 3, id: 'x', anchored: true, item: { oldText: 'bc', replacement: 'new' } };
assert.ok(valid('abc', h, h));
for (const stale of [undefined, { ...h, anchored: false }, { ...h, id: 'y' }, { ...h, to: 2 }, { ...h, item: { ...h.item, replacement: 'changed' } }])
  assert.equal(valid('abc', h, stale), false);
assert.equal(valid('aBc', h, h), false);
assert.match(css, /\.review-micro-bar \{[^}]*height: 30px[^}]*white-space: nowrap/);
assert.match(css, /\.shell.focus-mode \.review-micro-bar \{ display: none/);
assert.match(main, /await drawer.resolveActiveHunk\(decision\)/);
console.log('PASS review stale guards, Focus, single-line actions');

const clientModule = load('features/agent/localAgentClients.ts');
const localBridge = { isNative: false };
const panel = load('features/agent/localAgentPanel.ts', {
  '../../bridge/nativeBridge': { bridge: localBridge }, '../../bridge/platform': {}, '../../ui/i18n': i18n, '../../ui/dom': dom, './localAgentClients': clientModule,
});
const { SettingsModalController } = load('ui/settingsModal.ts', {
  '../core/appVersion': {}, '../core/commandRegistry': {}, '../core/settingsSchema': schema,
  '../bridge/nativeBridge': schema, '../bridge/platform': {}, '../features/agent/localAgentPanel': panel,
  '../features/extensions/extensionCatalog': {}, './icons': {}, './i18n': i18n,
  './appearanceRuntime': { nativeMode: () => undefined }, './dom': dom,
});
const prefs = Object.create(SettingsModalController.prototype);
let confirmation = false, prompts = 0;
globalThis.window = { setTimeout, clearTimeout, confirm() { prompts++; return confirmation; } };
const changes = [];
Object.assign(prefs, {
  origDraft: structuredClone(schema.DEFAULT_SETTINGS), draft: structuredClone(schema.DEFAULT_SETTINGS),
  applied: structuredClone(schema.DEFAULT_SETTINGS), updateFooter() {}, mountFrame() {}, renderPage() {}, renderRail() {},
  onSave: (_, change) => changes.push(change), panel: { change: opts => changes.push(opts) },
});
prefs.draft.editorFontSize = 16;
prefs.applyLive(true);
prefs.draft.editorFontSize = 17;
prefs.applyLive(true);
assert.deepEqual(changes, []);
await new Promise(resolve => setTimeout(resolve, 155));
assert.deepEqual(changes, [{ editorFontSize: 17 }]);
prefs.revert();
assert.deepEqual(changes[1], { editorFontSize: 14 });
prefs.origDraft.localAgentAllowAutoWrite = true;
prefs.revert();
assert.equal(prompts, 1);
assert.equal(changes.length, 2);
confirmation = true;
prefs.revert();
assert.equal(prompts, 2);
assert.equal(changes.at(-1).localAgentAllowAutoWrite, true);
assert.equal(panel.confirmAutoWrite(true, false, 'zh'), true);
assert.equal(prompts, 2);
assert.match(read('features/agent/localAgentPanel.ts'), /!confirmAutoWrite\(value, next, l\)/);
assert.match(read('features/agent/localAgentPanel.ts'), /expectedSha256: info.sha256/);
assert.match(main, /options\.localAgentAllowAutoWrite === undefined \? \{\} : \{ allowAutoWrite: options\.localAgentAllowAutoWrite \}/);
// Exercise the real panel handlers without invoking host RPCs or touching client profiles.
class Element {
  children = [];
  classList = { add() {} };
  get childElementCount() { return this.children.length; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  querySelector(key) {
    if (key === 'details') return this.children.find(x => x.tag === 'details');
    if (key === '[data-la-client]') return { addEventListener: (type, listener) => { this[type] = listener; } };
    return { addEventListener() {} };
  }
}
globalThis.document = { createElement(tag) { return Object.assign(new Element(), { tag }); } };
const localChanges = [];
const controls = new panel.LocalAgentPanel({
  getLang: () => 'zh', onStatus() {}, showToast() {},
  apply: async opts => { localChanges.push(opts); return null; },
});
const rootEl = new Element();
controls.localAgentLoaded = true;
controls.localAgentStatus = { enabled: true, allowAutoWrite: false, running: true, port: 1234, exePath: 'C:/demo/TeXline.exe' };
controls.mount(rootEl);
const [front, details] = rootEl.children;
assert.equal(front.children.length, 6);
assert.equal(details.open, false);
assert.deepEqual(front.children.slice(1).map(row => row.innerHTML.match(/data-la-client="(\w+)"/)[1]), ['codex','claudeCode','claudeDesktop','cursor','antigravity']);
const auto = details.children[1].children[0].children[0].children[1];
confirmation = false;
auto.checked = true;
auto.onchange();
assert.equal(auto.checked, false);
assert.equal(localChanges.length, 0);
confirmation = true;
auto.checked = true;
auto.onchange();
assert.deepEqual(localChanges, [{ localAgentAllowAutoWrite: true }]);
await new Promise(resolve => setImmediate(resolve));
const enabled = rootEl.children[0].children[0].children[0].children[1];
enabled.checked = false;
enabled.onchange();
assert.deepEqual(localChanges.at(-1), { localAgentEnabled: false });
console.log('PASS live debounce, revert, explicit auto-write permission and CAS');

// Only a successful Connect may start the listener. Exercise the real row click and change().
localBridge.isNative = true;
const beforeConnect = prompts;
async function clickClient(id, { enabled = false, ok = true, remove = false } = {}) {
  const exePath = 'C:/demo/TeXline.exe', format = id === 'codex' ? 'toml' : 'json';
  const status = { enabled, allowAutoWrite: false, exePath };
  const client = { id, format, installed: true, configExists: remove, configPath: 'test', sha256: 'observed',
    status: remove ? 'loaded' : 'absent', content: remove ? clientModule.mergeClientConfig(format, '', exePath).content : '' };
  const log = [];
  localBridge.invoke = async (method, args) => {
    if (method === 'localAgent.writeClientConfig') {
      log.push([args.clientId, args.expectedSha256 ?? args.expectAbsent]);
      return { ok };
    }
    if (method === 'localAgent.status') return status;
    if (method === 'localAgent.detectClients') return { exePath, clients: [client] };
    throw new Error(method);
  };
  const testPanel = new panel.LocalAgentPanel({
    getLang: () => 'zh', onStatus() {}, showToast() {},
    async apply(patch) { log.push(patch); status.enabled = patch.localAgentEnabled; return status; },
  });
  const root = new Element();
  Object.assign(testPanel, { localAgentLoaded: true, localAgentStatus: status, localAgentRawClients: [client] });
  testPanel.mount(root);
  assert.deepEqual(log, []);
  const row = root.children[0].children.find(item => item.innerHTML?.includes('data-la-client="' + id + '"'));
  await row.click();
  const expected = [[id, remove ? 'observed' : true]];
  if (ok && !enabled && !remove) expected.push({ localAgentEnabled: true });
  assert.deepEqual(log, expected);
  assert.equal(status.allowAutoWrite, false);
}
for (const id of ['codex', 'claudeCode', 'claudeDesktop', 'cursor', 'antigravity']) await clickClient(id);
await clickClient('codex', { ok: false });
await clickClient('cursor', { enabled: true });
await clickClient('claudeCode', { remove: true });
assert.equal(prompts, beforeConnect);
localBridge.isNative = false;
console.log('PASS one-click MCP for all five clients, failed write, enabled, remove, no auto-write');

const { WelcomeViewController, formatRelativeTime } = load('ui/welcomeView.ts', { './i18n': i18n, './dom': dom });
const now = new Date(2026, 3, 3, 13).getTime();
for (const [offset, expected] of [[0, '刚刚'], [1, '今天'], [24, '昨天'], [72, '3 天前']])
  assert.equal(formatRelativeTime('zh', now - offset * 3600000, now), expected);
const welcome = Object.create(WelcomeViewController.prototype);
welcome.el = { querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [], classList: { add() {} } };
welcome.actions = { getWorkspace: () => ({ lastSectionTitle: '<b>Proof', cursorLine: 128, updatedAt: Date.now() }) };
const recents = ['x/<img>.tex', ...Array.from({ length: 8 }, (_, i) => 'test-' + i + '.tex')];
welcome.show('zh', recents, true);
assert.equal(welcome.el.innerHTML.match(/data-idx=/g).length, 6);
assert.match(welcome.el.innerHTML, /继续写作/);
assert.match(welcome.el.innerHTML, /&lt;b>Proof · L128/);
assert.doesNotMatch(welcome.el.innerHTML, /<img>|<b>Proof|welcome-act-card/);
welcome.show('en', recents, false);
assert.doesNotMatch(welcome.el.innerHTML, /data-idx/);
assert.match(welcome.el.innerHTML, /New document/);
console.log('PASS resume, recent limits, safe labels, relative time and privacy');

// MCP v2 visual purity, neutral idle AI button, 6-palette --ai-* tokens, i18n keys, and 2-option Cloud Sync menu.
{
  const aiTokens = ['--ai-perimeter', '--ai-scan-veil', '--ai-reticle-corner', '--ai-reticle-tick', '--ai-scope-rail', '--ai-caret'];
  for (const palette of tokens) {
    for (const tok of aiTokens) assert.ok(palette.tokens[tok], `Missing ${tok} in ${palette.id}`);
  }
  const aiKeys = ['aiPilot.perceiving', 'aiPilot.navigating', 'aiPilot.editing', 'aiPilot.compiling', 'aiPilot.inspectingPdf', 'aiPilot.verifying', 'aiPilot.takeover'];
  for (const k of aiKeys) {
    assert.ok(zh[k] && en[k], `Missing locale key ${k}`);
    assert.equal(zh[k].includes('。'), false, `Chinese period in ${k}`);
  }
  assert.equal(zh.engDropboxCache, '本地预览');
  assert.equal(zh.engDropboxWriteBack, '直接写入云端');
  assert.equal(en.engDropboxCache, 'Local Preview');
  assert.equal(en.engDropboxWriteBack, 'Write to Cloud');

  // Idle connected #btn-agent-top must stay neutral monochrome (no accent-cool); cobalt reserved for active busy state.
  const connMatch = css.match(/#btn-agent-top\[data-ai-state="connected"\][^{]*\{([^}]*)\}/);
  if (connMatch) assert.doesNotMatch(connMatch[1], /accent-cool/);
  assert.match(css, /\.shell\.focus-mode\s+#ai-pilot-capsule/);
  assert.match(css, /\.pdf-ai-reticle/);

  // Cloud Sync right-click popover shows strictly 2 mutually exclusive modes (no legacy publish/synctex/diff/unmark clutter).
  const menuMod = load('core/menuBuilder.ts', {
    './commandRegistry': { getCommandShortcut: () => '', getMenuSlotCommands: () => [] },
    '../ui/i18n': i18n,
  });
  const nodes = [];
  const popover = { innerHTML: '', append(...items) { nodes.push(...items); } };
  const mkEl = (kind, text = '') => ({
    kind, text, dataset: {},
    setAttribute(k, v) { if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v; },
  });
  menuMod.renderEnginePopover(popover, {}, {
    lang: 'zh', preferredEngine: 'auto', currentFilePath: 'D:/Dropbox/paper/main.tex', docDir: 'D:/Dropbox/paper',
    isDropboxDoc: true, dropboxWriteBack: false, syncProvider: 'dropbox', syncIncludeSynctex: false,
    syncCustomDirs: ['D:/Dropbox/paper'], remoteCompileEnabled: false,
    onSelectEngine() {}, onSetSyncPolicy() {}, onToggleCustomSyncDir() {}, onRemoteCompile() {},
    onCleanRebuild() {}, onShowLog() {}, onEnvDiag() {},
  }, {
    mkMenuBtn: (label) => mkEl('btn', label),
    mkSep: () => mkEl('sep'),
    mkLabel: (label) => mkEl('label', label),
    placePopover() {},
  });
  const syncBtns = nodes.filter((n) => n.dataset.syncMode);
  assert.equal(syncBtns.length, 2, 'Cloud Sync popover must expose strictly 2 mode items');
  assert.deepEqual(syncBtns.map((b) => b.dataset.syncMode), ['local-only', 'auto-writeback']);
  const allLabels = nodes.map((n) => n.text).join('\n');
  assert.doesNotMatch(allLabels, /立即发布|同时写回|对比上次发布|取消标记/);
  console.log('PASS MCP v2 tokens, i18n, neutral idle button, Focus guards and 2-option Cloud Sync menu');
}
