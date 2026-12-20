import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const read = file => fs.readFileSync('src/' + file, 'utf8');
function load(file, deps = {}) {
  const result = ts.transpileModule(read(file), {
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

const sync = css.match(/\.cm-synctex-pulse::before, \.pdf-synctex-highlight \{([^}]*)\}/)?.[1];
assert.match(sync, /width: 2px; border-radius: 1px; background: var\(--accent-cool\)/);
assert.match(sync, /1500ms/);
assert.doesNotMatch(sync, /dotted|dashed|svg|content:\s*["'][^"']/);
assert.match(css, /\.shell\.focus-mode \.cm-synctex-pulse::before[^{}]+\.shell\.focus-mode \.pdf-synctex-highlight \{ display: none/);
assert.match(css, /animation-delay: 180ms/);
assert.doesNotMatch(css.replace(/\/\* @generated:themes-start[\s\S]*?@generated:themes-end \*\//, ''), /#[\da-f]{3,8}\b/i);
assert.match(read('pdf/pdfViewer.ts'), /jump !== this.syncJump/);
assert.match(read('editor/latexEditor.ts'), /highlightSyncLine\(null\), 1500/);
assert.doesNotMatch(main.slice(main.indexOf('onCursorActivity:'), main.indexOf('onDelimiterCycled:')).split('onForwardSync')[0], /synctex\.forward/);
assert.match(main, /id="btn-file-tree"[^\n]*\n\s*<div class="buffer-tabs"/);
assert.doesNotMatch(main, /id="status-agent-btn"/);
console.log('PASS paired sync lines, motion, Focus, top bar, theme literals');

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
const panel = load('features/agent/localAgentPanel.ts', {
  '../../bridge/nativeBridge': { bridge: { isNative: false } }, '../../bridge/platform': {}, '../../ui/i18n': i18n, '../../ui/dom': dom, './localAgentClients': clientModule,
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
// Exercise the real panel handlers without invoking host RPCs or touching client profiles.
class Element {
  children = [];
  classList = { add() {} };
  get childElementCount() { return this.children.length; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  querySelector(key) {
    if (key === 'details') return this.children.find(x => x.tag === 'details');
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

