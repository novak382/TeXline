import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';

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
assert.match(css, /\.cm-synctex-pulse::before \{\s*--sync-rest: 16px; --sync-hold: 4px; width: var\(--sync-hold\)/);
assert.match(css, /\.pdf-synctex-highlight \{\s*--sync-rest: 0px; --sync-hold: 12px; width: var\(--sync-hold\);[^}]*height: 2px; border-radius: 0; background: var\(--accent-cool\)/);
assert.doesNotMatch(css, /synctex-(pulse|highlight)::after|--sync-width|proofFade/);
for (const [dir, duration] of [['forward', 1200], ['inverse', 580]]) {
  const rule = css.split('.cm-synctex-' + dir + '::before, .pdf-synctex-highlight[data-sync-dir="' + dir + '"]')[1].split('}')[0];
  assert.ok(rule.includes(duration + 'ms cubic-bezier(0.45, 0, 0.55, 1) both'));
  assert.ok(main.includes("highlightSyncLine(line, '" + dir + "')"));
}
assert.match(css, /@keyframes syncForward \{\s*0%, 100% \{ width: var\(--sync-rest\); \}\s*13\.333333%, 86\.666667% \{ width: var\(--sync-hold\)/);
assert.match(css, /@keyframes syncInverse \{\s*0%, 72\.413793% \{ width: var\(--sync-hold\); \}[^}]*100% \{ width: var\(--sync-rest\)/);
assert.match(css, /\.reduce-motion \.cm-synctex-pulse::before, \.reduce-motion \.pdf-synctex-highlight \{ animation: none !important/);
assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.cm-synctex-pulse::before, \.pdf-synctex-highlight \{ animation: none !important/);
for (const pane of [read('ui/embeddedPdfPane.ts'), read('ui/pdfWindow.ts')]) {
  assert.match(pane, /highlightSyncBox\(page, xPt, yPt, 0, 0, false, 'inverse'\)/);
  assert.match(pane, /highlightSyncBox\(page, x, y, w, h, true, 'forward'\)/);
  assert.match(pane, /beginInverseSync\(\)/);
}
assert.match(main, /onDocChange: [^{]*\{\s*this\.cancelSync\(\)/);
assert.match(main, /async activateBufferWithoutStash[^{]*\{\s*this\.cancelSync\(\)/);
assert.match(viewer, /async loadPdf\([^\n]*\{\s*this\.clearSyncBox\(\)/);
assert.match(editor, /highlightSyncLine\(null\), dir === 'forward' \? 1200 : 580/);
assert.match(css, /animation-delay: 180ms/);
assert.doesNotMatch(css.replace(/\/\* @generated:themes-start[\s\S]*?@generated:themes-end \*\//, ''), /#[\da-f]{3,8}\b/i);
assert.doesNotMatch(main.slice(main.indexOf('onCursorActivity:'), main.indexOf('onDelimiterCycled:')).split('onForwardSync')[0], /synctex\.forward/);
assert.match(main, /id="btn-file-tree"[^\n]*\n\s*<div class="buffer-tabs"/);
assert.doesNotMatch(main, /id="status-agent-btn"/);
console.log('PASS 137_ geometry, fold yield, ink, 16px paired keyframes, reduced motion, Focus, locale parity');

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
  const ed = Object.assign(Object.create(LatexEditorController.prototype), { view, pulseTimer: null });
  const markers = () => view.state.facet(cmView.lineNumberMarkers)[0];
  ed.highlightSyncLine(137, 'forward');
  assert.equal(view.state.selection.main.head, 0);
  assert.equal(markers().iter().from, view.state.doc.line(137).from);
  assert.equal(markers().iter().value.elementClass, 'cm-synctex-pulse cm-synctex-forward');
  assert.equal(markers().iter().value.toDOM, undefined);
  assert.ok(timers.has(1200));
  ed.highlightSyncLine(136, 'inverse');
  assert.equal(markers().iter().value.elementClass, 'cm-synctex-pulse cm-synctex-inverse');
  assert.deepEqual([...timers.keys()], [580]);
  timers.get(580)();
  assert.equal(markers().size + timers.size, 0);
  ed.highlightSyncLine(137);
  assert.equal(ed.captureBufferState().state.field(pulseLineField).size + timers.size, 0);
  ed.highlightSyncLine(137);
  view.dispatch({ changes: { from: 0, insert: 'edit' } });
  assert.equal(markers().size, 0);
  ed.highlightSyncLine(null);
  assert.equal(timers.size, 0);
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
  const meta = { pageNum: 1, scale: 1.5, hydrated: true, geometryVerified: true,
    wrap: { isConnected: true, appendChild: el => marks.add(el) } };
  const pdf = Object.assign(Object.create(PdfViewerController.prototype), {
    pages: [meta], syncJump: 0, renderToken: 1, callbacks: {}, doc: {}, cancelPendingZoomGesture() {},
    pushHistory() {}, getPageOffsetTop: () => 0, scrollBehavior: () => 'instant',
    scrollEl: { clientHeight: 100, scrollTo({ top }) { scrolled = top; } },
  });
  assert.equal(await pdf.highlightSyncBox(2, 80, 90, 50, 12), false);
  assert.equal(await pdf.highlightSyncBox(1, 80, 90, 50, 12), true);
  assert.equal(scrolled, 82);
  assert.deepEqual(pdf.syncBox.style, { right: 'calc(100% - 114px)', top: '133px' });
  assert.equal(pdf.syncBox.dataset.syncDir, 'forward');
  assert.equal(timers.get(pdf.syncTimer).ms, 1200);
  const old = pdf.syncBox;
  await pdf.highlightSyncBox(1, 2, 1, 0, 0, false, 'inverse');
  assert.ok(!marks.has(old) && marks.size === 1 && timers.size === 1);
  assert.equal(pdf.syncBox.dataset.syncDir, 'inverse');
  assert.deepEqual(pdf.syncBox.style, { right: 'calc(100% - 16px)', top: '0px' });
  assert.equal(timers.get(pdf.syncTimer).ms, 580);
  timers.get(pdf.syncTimer).fn();
  assert.equal(marks.size + timers.size, 0);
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
console.log('PASS PDF baseline and right anchor, 1200/580ms cleanup, interrupted hydration and stale inverse');

const { analyzeArticleStructure: scan } = load('features/article/articleManager.ts', {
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
assert.match(main, /if \(items.length > 160\)/);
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
assert.equal(schema.DEFAULT_SETTINGS.autoHideStatusBar, false);
assert.equal(schema.sanitizeSettings({ autoHideStatusBar: 'true' }).autoHideStatusBar, false);
assert.equal(schema.sanitizeSettings({ autoHideStatusBar: true }).autoHideStatusBar, true);
assert.equal(schema.getTabResetPatch('writing').autoHideStatusBar, false);
assert.match(css, /\.statusbar\.auto-hide:not\(:hover,:focus-within,\.relevant\)/);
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
assert.equal(front.children.length, 5);
assert.equal(details.open, false);
assert.deepEqual(front.children.slice(1).map(row => row.innerHTML.match(/data-la-client="(\w+)"/)[1]), ['codex','claudeCode','claudeDesktop','cursor']);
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
for (const id of ['codex', 'claudeCode', 'claudeDesktop', 'cursor']) await clickClient(id);
await clickClient('codex', { ok: false });
await clickClient('cursor', { enabled: true });
await clickClient('claudeCode', { remove: true });
assert.equal(prompts, beforeConnect);
localBridge.isNative = false;
console.log('PASS one-click MCP for all four clients, failed write, enabled, remove, no auto-write');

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

