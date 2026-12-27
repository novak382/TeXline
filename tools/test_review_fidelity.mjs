// Independent copy only. No filesystem writes, IPC or rendered views.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';
import * as state from '@codemirror/state';
import * as commands from '@codemirror/commands';
import * as viewApi from '@codemirror/view';

const langs = { tr: (_, key) => key, t: key => key };
const bridge = { isNative: false };
function load(name, deps = {}, code = fs.readFileSync('src/' + name + '.ts', 'utf8')) {
  const js = ts.transpileModule(code, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const out = {};
  Function('exports', 'require', js)(out, key => {
    assert.ok(key in deps, key);
    return deps[key];
  });
  return out;
}

const ranges = fs.existsSync('src/editor/sourceRanges.ts') ? load('editor/sourceRanges') : {};
const model = load('features/collaboration/reviewModel', { '../../ui/i18n': langs, '../../editor/sourceRanges': ranges });
const st = load('features/collaboration/reviewStore', {
  '../../bridge/nativeBridge': { bridge }, './reviewModel': model, '../../ui/i18n': langs,
});
const diff = load('features/collaboration/hunkDiff');
const ext = load('editor/externalSync');
const review = load('editor/reviewExtension', {
  '@codemirror/state': state, '@codemirror/view': viewApi, '@codemirror/commands': commands,
  '../features/collaboration/reviewModel': model, '../ui/i18n': langs, './sourceRanges': ranges,
});
const { CollabDrawerController: Drawer } = load('features/collaboration/collabDrawer', {
  '../../bridge/nativeBridge': { bridge }, '../../ui/i18n': langs, '../../ui/icons': {},
  './reviewModel': model, './reviewStore': st, './hunkDiff': diff, '../../editor/sourceRanges': ranges,
});
const patch = load('features/extensions/patchImport', { '../../ui/dom': {}, '../../ui/i18n': langs });
const actor = { id: 'local', display: 'Local' };
const sid = 'test001';
const range = (from, to, oldText, replacement) => ({ from, to, oldText, replacement });
const suggestion = (doc, from, to, replacement) => ({
  id: sid, source: 'agent', actor, at: '2025', updatedAt: '2025', status: 'pending',
  anchor: model.createTextAnchor(doc, from, to, 'main.tex'), oldText: doc.slice(from, to), replacement,
});
const active = (edit, id = sid) => ({ id, author: actor.display, source: 'agent', ...edit });
const makeView = (doc, suggestions = [], extensions = []) => {
  const host = new review.ReviewExtensionHost({
    onInspectItem() {}, onUserSuggestEdits() {}, onReviewStatusTransitions() {},
  });
  const view = { state: state.EditorState.create({
    doc, extensions: [commands.history(), host.createExtension(), ...extensions],
  }) };
  view.dispatch = v => { view.state = v.startState ? v.state : view.state.update(v).state; };
  view.dispatch({ effects: review.setReviewItemsEffect.of({ suggestions }) });
  return view;
};
function makeDrawer(doc, suggestions = []) {
  const view = makeView(doc);
  const store = new st.ReviewStore();
  store.suggestions = suggestions;
  const host = {
    getText: () => view.state.doc.toString(), getLang: () => 'zh', getDocGen: () => 1, getDocVersion: () => 2,
    getDocRelPath: () => 'main.tex', getDocDir: () => '', getCurrentFilePath: () => 'main.tex',
    onCountsChanged() {}, showToast() {}, jumpToOffset() {},
    getMappedSuggestions: () => pending(view),
    setReviewDecorations: (suggestions, comments, activeId) =>
      view.dispatch({ effects: review.setReviewItemsEffect.of({ suggestions, comments, activeId }) }),
    acceptSuggestion: id => review.acceptSingleSuggestion(view, id),
    rejectSuggestions: ids => review.rejectSuggestionsAtomic(view, ids),
  };
  const drawer = Object.assign(Object.create(Drawer.prototype), {
    host, store, render() {}, open() {}, activeId: sid, visible: false,
  });
  return { view, drawer, store, host };
}
const text = v => v.state.doc.toString();
const pending = v => v.state.field(review.reviewStateField).suggestions;
function proveUndoRedo(v, original, result) {
  assert.equal(text(v), result);
  assert.equal(commands.undo(v), true);
  assert.equal(text(v), original);
  assert.equal(commands.redo(v), true);
  assert.equal(text(v), result);
}
function hunk(doc, input, target = 'main.tex') {
  return patch.matchUnifiedHunksToDoc(doc, patch.parseUnifiedDiff(input), 'en', target);
}
const tests = [];
const test = (name, run) => tests.push({ name, run });

test('moved quotation with rewritten neighbours cannot accept', async () => {
  const doc = '引理\n原始证明\n证毕\n附录', a = doc.indexOf('原始证明');
  const item = suggestion(doc, a, a + 4, '修订证明');
  const edited = '引理\n新证明\n证毕\n附录\n外部引用\n原始证明\n他文';
  const { view, drawer } = makeDrawer(edited, [item]);
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, false);
  assert.equal(text(view), edited);
  assert.equal(item.status, 'pending');
});
test('unrelated prefix insertion can move an unambiguous complete anchor', async () => {
  const doc = 'lemma\nproof\nqed', edited = '中英\n'.repeat(300) + doc;
  const { view, drawer } = makeDrawer(edited, [suggestion(doc, 6, 11, 'Proof')]);
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, true);
  proveUndoRedo(view, edited, edited.replace('proof', 'Proof'));
});
test('ambiguous repeated complete quotation is detached', async () => {
  const doc = 'book\nlemma\nproof\nqed', edited = doc + '\n' + doc;
  const { view, drawer } = makeDrawer(edited, [suggestion(doc, 11, 16, 'Proof')]);
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, false);
  assert.equal(text(view), edited);
});
test('cancel insertion whose boundary changed during review', () => {
  const v = makeView('ABC', [active(range(1, 1, '', '!'))]);
  v.dispatch({ changes: { from: 0, to: 3, insert: 'XYZ' } });
  assert.equal(review.acceptSingleSuggestion(v, sid).ok, false);
  assert.equal(text(v), 'XYZ');
});
test('never clamp an out-of-range insertion to EOF', () => {
  const v = makeView('ABC', [active(range(4, 4, '', '!'))]);
  assert.equal(review.acceptSingleSuggestion(v, sid).ok, false);
  assert.equal(text(v), 'ABC');
});
test('Unicode scalar boundaries and malformed replacements', () => {
  for (const bad of [range(1, 2, '\ud83d', 'x'), range(2, 2, '', 'x'), range(1, 3, '📖', '\ud83d')]) {
    const v = makeView('A📖B', [active(bad)]);
    assert.equal(review.acceptSingleSuggestion(v, sid).ok, false);
    assert.equal(text(v), 'A📖B');
  }
});
test('atomic accept rejects duplicate identifiers', () => {
  const v = makeView('ABC', [active(range(0, 1, 'A', 'x')), active(range(1, 2, 'B', 'y'))]);
  assert.equal(review.acceptAllSuggestionsAtomic(v).ok, false);
  assert.equal(text(v), 'ABC');
});
test('failed transaction filters do not report success', () => {
  const ext = state.EditorState.transactionFilter.of(tr => tr.docChanged ? [] : tr);
  const v = makeView('ABC', [active(range(0, 1, 'A', 'x'))], [ext]);
  assert.equal(review.acceptSingleSuggestion(v, sid).ok, false);
  assert.equal(pending(v).length, 1);
});
test('no-op leaves the document and history untouched', () => {
  const v = makeView('ABC', [active(range(1, 2, 'B', 'B'))]);
  const before = v.state.doc;
  review.acceptSingleSuggestion(v, sid);
  assert.equal(v.state.doc === before, true);
  assert.equal(commands.undo(v), false);
});
for (const [name, edits] of [
  ['old text differs from excerpt', [range(0, 1, 'B', 'x')]],
  ['fractional offset', [range(1.25, 2, 'B', 'x')]],
  ['overlapping replacements', [range(0, 2, 'AB', 'x'), range(1, 3, 'BC', 'y')]],
  ['two insertions at one boundary', [range(2, 2, '', 'x'), range(2, 2, '', 'y')]],
  ['one stale edit among valid edits', [range(0, 1, 'A', 'x'), range(2, 3, 'Z', 'y')]],
]) {
  test('refuse entire batch for ' + name, async () => {
    const { drawer, store } = makeDrawer('ABC');
    const result = await drawer.addBatchSuggestions(edits, 'agent', actor, { presentation: 'quiet' });
    assert.equal(result.ok, false);
    assert.equal(store.suggestions.length, 0);
  });
}
test('oversized replacement is never truncated to fit the ledger', () => {
  assert.equal(model.sanitizeSuggestedEdit(suggestion('xx', 0, 1, 'b'.repeat(262145))) === null, true);
});
test('corrupt review payload never silently rewrites a different quote', () => {
  assert.equal(model.sanitizeSuggestedEdit({ ...suggestion('xx', 0, 1, 'b'), oldText: 'y' }) === null, true);
});
test('adjacent changes can be accepted one at a time', async () => {
  const { drawer, view } = makeDrawer('abcde', [
    suggestion('abcde', 1, 2, '⟨B⟩'), { ...suggestion('abcde', 2, 3, 'C'), id: 'test002' },
  ]);
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, true);
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, true);
  assert.equal(text(view), 'a⟨B⟩Cde');
  assert.ok(commands.undo(view)); assert.equal(text(view), 'a⟨B⟩cde');
  assert.ok(commands.undo(view)); assert.equal(text(view), 'abcde');
});
for (const [name, diff] of [
  ['missing new lines', '@@ -1 +1 @@\n-old\n'],
  ['truncated context', '@@ -1,3 +1,3 @@\n-old\n+new\n'],
  ['unexpected extra line', '@@ -1 +1 @@\n-old\n+new\n+oops\n'],
  ['ambiguous same basename in two folders', '--- a/other/main.tex\n+++ b/other/main.tex\n@@ -1 +1 @@\n-old\n+new\n'],
  ['rename disguised as a patch', '--- a/wrong.tex\n+++ b/main.tex\n@@ -1 +1 @@\n-old\n+new\n'],
  ['newline marker at interior line', '@@ -1 +1 @@\n-old\n+new\n\\ No newline at end of file\n'],
  ['wrong old EOF', '@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n'],
]) {
  test('patch rejects ' + name, () => assert.equal(hunk('old\nnext\n', diff).some(m => m.ok), false));
}
test('ambiguous old lines cannot use nearest-line guessing', () => {
  assert.equal(hunk('old\nnext\nold\n', '@@ -4 +4 @@\n-old\n+new\n').some(m => m.ok), false);
});
test('valid EOF, newline and context handling', () => {
  const d = '--- a/main.tex\n+++ b/main.tex\n@@ -1,2 +1,2 @@\n 一\n-二\n+三\n\\ No newline at end of file\n';
  const [m] = hunk('一\n二\n', d);
  assert.equal(m.ok, true);
  assert.equal(m.patch.replacement, '一\n三');
  const [i] = hunk('A\nB\n', '@@ -1,0 +2,1 @@\n+文\n');
  assert.equal(i.patch.from, 2);
  assert.equal(i.patch.replacement, '文\n');
});
test('batch application/reject history and Unicode', () => {
  const doc = '原文\n📖B\n尾';
  const edits = [active(range(0, 2, '原文', '原文改')), active(range(5, 6, 'B', 'Z'), 'test002')];
  const v = makeView(doc, edits);
  assert.equal(review.acceptAllSuggestionsAtomic(v).count, 2);
  assert.equal(pending(v).length, 0);
  assert.equal(text(v), '原文改\n📖Z\n尾');
  assert.ok(commands.undo(v)); assert.equal(text(v), doc); assert.equal(pending(v).length, 2);
  assert.ok(commands.redo(v)); assert.equal(text(v), '原文改\n📖Z\n尾');
  assert.ok(commands.undo(v)); assert.equal(review.rejectSuggestionsAtomic(v).count, 2);
  assert.equal(text(v), doc); assert.equal(pending(v).length, 0);
  assert.ok(commands.undo(v)); assert.equal(text(v), doc); assert.equal(pending(v).length, 2);
});
test('merge and external-sync exactness on lone CR, CRLF, LF', () => {
  for (const disk of ['一\r二\r', '一\r\n二\r\n', '一\n二\n']) {
    const doc = '一\n三\n', v = makeView(doc);
    const summary = diff.computeLineDiffHunks(doc, disk);
    assert.equal(diff.buildMergedFromHunks(summary, new Map()), '一\n二\n');
    const changes = ext.externalChangeSet(v.state, v.state.toText(disk), summary);
    v.dispatch({ changes, annotations: commands.isolateHistory.of('full') });
    proveUndoRedo(v, doc, '一\n二\n');
  }
});
test('250 deterministic mixed manuscript transformations with undo/redo', () => {
  const fragments = ['α', '% 注\n', '\\ref{a}', '\\textbf{c{d}}', '📖', '\\\\[3pt]\n', ' ', 'x', '\n', '\t', '{}'];
  let seed = 170017;
  function part(length) {
    let out = '';
    while (length-- > 0) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      out += fragments[seed % fragments.length];
    }
    return out;
  }
  for (let i = 0; i < 250; i++) {
    const prefix = part(i % 13), before = part(i % 4), after = part(i % 6) + 'β', suffix = part(i % 11);
    const doc = prefix + before + suffix, changed = prefix + after + suffix;
    const v = makeView(doc, [active(range(prefix.length, prefix.length + before.length, before, after))]);
    assert.equal(review.acceptSingleSuggestion(v, sid).ok, true);
    proveUndoRedo(v, doc, changed);
    const sync = makeView(doc), summary = diff.computeLineDiffHunks(doc, changed);
    assert.equal(diff.buildMergedFromHunks(summary, new Map(summary.hunks.map(h => [h.id, 'base']))), doc);
    assert.equal(diff.buildMergedFromHunks(summary, new Map(summary.hunks.map(h => [h.id, 'next']))), changed);
    sync.dispatch({ changes: ext.externalChangeSet(sync.state, sync.state.toText(changed), summary) });
    proveUndoRedo(sync, doc, changed);
  }
});

function methods(file, names, prefix = '', deps = {}) {
  const src = fs.readFileSync('src/' + file + '.ts', 'utf8');
  const ast = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const methods = ast.statements.filter(ts.isClassDeclaration).flatMap(node => node.members)
    .filter(m => ts.isMethodDeclaration(m) && names.includes(m.name.getText(ast))).map(m => m.getText(ast));
  return load(file, deps, prefix + '\nexport class Host {\n' + methods.join('\n') + '\n}').Host;
}
const Agent = methods('features/agent/agentDrawer', ['resolveBoundExcerptRange']);
test('AI excerpt moved after background replacement is not rebound', () => {
  const host = { getDocGen: () => 1, getDocVersion: () => 8, getDocPath: () => 'main.tex' };
  const agent = Object.assign(new Agent(), { host });
  const entry = { docGen: 1, docVersion: 7, docPath: 'main.tex', excerpt: '引理', scopeFrom: 2, scopeTo: 4 };
  assert.equal(agent.resolveBoundExcerptRange(entry, '章节改写\n附录引理'), null);
  assert.deepEqual(agent.resolveBoundExcerptRange({ ...entry, docVersion: 8 }, '章节引理'), { from: 2, to: 4 });
});

const Editor = methods('editor/latexEditor', ['applyBatchEditsAtomic'],
  'import { checkedSourceEdits } from "./sourceRanges"; import { Transaction } from "@codemirror/state"; import { isolateHistory } from "@codemirror/commands";',
  { './sourceRanges': ranges, '@codemirror/state': state, '@codemirror/commands': commands });
test('editor batch validates overlapping, malformed, old and stale ranges', () => {
  const v = makeView('ABCDE'), editor = Object.assign(new Editor(), { view: v, currentVersion: 4 });
  const attempt = (edits, ver = 4) => editor.applyBatchEditsAtomic(edits, ver, true);
  assert.equal(attempt([range(1, 3, 'BC', '1'), range(2, 4, 'CD', '2')]), false);
  assert.equal(attempt([range(1.2, 3, 'BC', '1')]), false);
  assert.equal(attempt([{ ...range(1, 3, 'BC', '1'), expectedOriginal: 'CB' }]), false);
  assert.equal(attempt([range(1, 3, 'BC', '1')], 2), false);
  assert.equal(attempt([range(1, 3, 'BC', 'BC')]), true);
  assert.equal(text(v), 'ABCDE');
  assert.equal(commands.undo(v), false);
  assert.equal(attempt([range(4, 5, 'E', '五'), range(1, 3, 'BC', '二三')]), true);
  proveUndoRedo(v, 'ABCDE', 'A二三D五');
});
for (const stale of ['disk', 'generation']) {
  test('review guard changes ' + stale, async () => {
    const doc = 'lemma\nproof\nqed', item = suggestion(doc, 6, 11, 'Proof');
    const { drawer, host, view } = makeDrawer(doc, [item]);
    host.validateReviewSource = async () => {
      if (stale === 'disk') return false;
      host.getDocGen = () => 2;
      return true;
    };
    assert.equal((await drawer.resolveActiveHunk('accept')).ok, false);
    assert.equal(text(view), doc); assert.equal(item.status, 'pending');
  });
}
const controls = new Map();
const bytes = fs.existsSync('src/editor/sourceBytes.ts')
  ? load('editor/sourceBytes', { '@codemirror/state': state, '@codemirror/commands': commands }) : {};
function qs(_, key) {
  if (!controls.has(key)) controls.set(key, {
    addEventListener(event, cb) { this[event] = cb; }, querySelectorAll: () => [],
  });
  return controls.get(key);
}
const { openExternalMergeModal, openGitCollaborationModal } = load('features/collaboration/gitModal', {
  '../../ui/dom': { qs, selectSegment() {}, mountModal: () => ({ box: { setAttribute() {} }, close() {}, isOpen: () => true }) },
  '../../bridge/nativeBridge': { bridge }, '../../bridge/platform': { joinPlatformPath: (...p) => p.join('/') }, '../../ui/i18n': langs,
  '../../editor/sourceBytes': bytes, '../../editor/sourceRanges': ranges,
  './hunkDiff': diff, './reviewModel': model,
});
test('unreviewed conflict hunks cannot overwrite local text on Apply', () => {
  let result;
  const open = mode => {
    controls.clear();
    openExternalMergeModal({ fileName: 'a.tex', currentText: 'local\nx\nfootnote', diskText: 'remote\nx\n', mode,
      onApplyMerged: s => { result = s; } });
  };
  open('conflict'); controls.get('#em-apply').click(); assert.equal(result, undefined);
  controls.get('#em-use-cur').click(); controls.get('#em-apply').click(); assert.equal(result, 'local\nx\nfootnote');
  open('review-synced'); controls.get('#em-apply').click(); assert.equal(result, 'remote\nx\n');
});
let ui;
const App = methods('main', ['validateReviewSource', 'openConflictCopyMerge', 'openLastExternalSyncReview'],
  'import { bridge, tr, createModalShell, escHtml } from "./test";', {
    './test': { bridge, tr: langs.tr, escHtml: s => s, createModalShell: () => ({footer: { querySelector: () => ({ addEventListener() {} }) }}) },
    './features/collaboration/gitModal': { openExternalMergeModal: opts => { ui = opts; } },
    './features/collaboration/hunkDiff': diff,
  });
function fakeApp() {
  const v = makeView('local\nx');
  const app = Object.assign(new App(), {
    docGeneration: 1, activeBufferId: 'doc-1', currentFilePath: 'main.tex', lastKnownSha256: 'base',
    getDocDir: () => 'project', showToast() {}, renderExternalBanner() {}, handleExternalChange() {},
    statusDiffBtn: { style: {} }, editor: {
      view: v, getText: () => text(v), getDocVersion: () => 1,
      replaceRangeAtomic: (from, to, insert) => v.dispatch({ changes: { from, to, insert } }),
      applyExternalSync: (next, clean, summary) => v.dispatch({ changes: ext.externalChangeSet(v.state, v.state.toText(next), summary) }),
    },
  });
  bridge.isNative = true;
  const files = { 'main.tex': { sha256: 'base', content: 'local\nx' }, 'copy.tex': { sha256: 'copy', content: 'other\nx' } };
  bridge.invoke = async (_, {path}) => files[path];
  return { app, files, v };
}
for (const mode of ['generation', 'copy', 'active', 'valid']) {
  test('conflict copy merge ' + mode, async () => {
    const { app, files, v } = fakeApp();
    ui = null;
    await app.openConflictCopyMerge({ path: 'copy.tex', name: 'copy.tex' });
    assert.ok(ui);
    if (mode === 'generation') app.docGeneration++;
    if (mode === 'copy') files['copy.tex'] = { sha256: 'new', content: 'unreviewed' };
    if (mode === 'active') files['main.tex'] = { sha256: 'new', content: 'unreviewed' };
    await ui.onApplyMerged('other\nx');
    if (mode === 'valid') proveUndoRedo(v, 'local\nx', 'other\nx');
    else assert.equal(text(v), 'local\nx');
  });
}
test('stale external-review modal cannot revert a reopened buffer', async () => {
  const { app, v } = fakeApp();
  app.lastExternalSyncSnapshot = { filePath: 'main.tex', syncVersion: 1, prevText: 'before', nextText: 'local\nx' };
  await app.openLastExternalSyncReview();
  app.docGeneration++;
  await ui.onApplyMerged('before');
  assert.equal(text(v), 'local\nx');
});
for (const issue of ['malformed', 'duplicate', 'unreadable', 'missing hash']) {
  test('review store refuses to rewrite ' + issue + ' ledger', async () => {
    const store = new st.ReviewStore();
    store.setDocDir('project');
    let writes = 0;
    const item = suggestion('x', 0, 1, 'y');
    bridge.isNative = true;
    bridge.invoke = async (method, p) => {
      if (method === 'collab.writeJson') { writes++; return { ok: true, sha256: 'new' }; }
      if (p.relPath !== 'suggestions.json') return { exists: false };
      if (issue === 'unreadable') throw new Error('offline');
      const suggestions = issue === 'malformed' ? [item, null] : issue === 'duplicate' ? [item, item] : [item];
      return { exists: true, sha256: issue === 'missing hash' ? '' : '1'.repeat(64), content: JSON.stringify({ v: 1, suggestions }) };
    };
    await store.loadAll();
    const result = await store.saveSuggestions();
    assert.equal(result.ok, false);
    assert.equal(writes, 0);
  });
}

test('save/undo/redo ledger compare-and-swap requests are serialized', async () => {
  const store = new st.ReviewStore();
  store.setDocDir('project');
  store.suggestions = [suggestion('x', 0, 1, 'y')];
  const received = [];
  let release;
  const firstSave = new Promise(resolve => { release = resolve; });
  bridge.isNative = true;
  bridge.invoke = async (method, p) => {
    assert.equal(method, 'collab.writeJson');
    received.push([p.expectedSha256, JSON.parse(p.content).suggestions[0].status]);
    if (received.length === 1) await firstSave;
    return { ok: true, sha256: String(received.length).repeat(64) };
  };
  const first = store.saveSuggestions();
  store.suggestions[0].status = 'accepted';
  const second = store.saveSuggestions();
  const initially = received.length;
  release();
  assert.ok((await first).ok);
  assert.ok((await second).ok);
  assert.equal(initially, 1);
  assert.deepEqual(received, [['__ABSENT__', 'pending'], ['1'.repeat(64), 'accepted']]);
});
test('unreadable changed remote suggestions cannot be recreated after conflict', async () => {
  const store = new st.ReviewStore();
  store.setDocDir('project');
  store.suggestions = [suggestion('x', 0, 1, 'y')];
  bridge.isNative = true;
  let writes = 0;
  bridge.invoke = async method => {
    if (method === 'collab.readJson') throw new Error('read failed');
    writes++;
    return { conflict: true };
  };
  assert.equal((await store.saveSuggestions()).ok, false);
  assert.equal(writes, 1);
});
test('portable review with a bad change does not partly import a different change', async () => {
  const { store } = makeDrawer('doc');
  const input = { v: 1, suggestions: [suggestion('doc', 0, 1, 'x'), { id: 'malformed' }], comments: [] };
  await store.importPortableBundle(JSON.stringify(input));
  assert.equal(store.suggestions.length, 0);
});

async function milestone(bytes, stale = false) {
  const { drawer, host, store, view } = makeDrawer('original');
  const sha256 = await st.sha256HexBytes(bytes);
  const f = { relPath: 'main.tex', bytesBase64: Buffer.from(bytes).toString('base64'), sha256 };
  const ms = { id: 'ms-1', name: 'v1', actor, files: [f], at: '2026-01-01T00:00:00Z' };
  store.milestones = [ms];
  store.loadMilestoneFiles = async () => ({ ok: true, files: [f] });
  const restore = { dataset: { msid: 'ms-1', mact: 'restore' }, addEventListener(ev, cb) { this[ev] = cb; } };
  const body = {
    actions: [], prepend(x) { this.actions.push(x); },
    querySelectorAll: selector => selector === '[data-mact]' ? [restore] : [],
    querySelector: () => ({ addEventListener() {} }),
  };
  host.restoreFileAtomic = content => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } });
  host.validateReviewSource = async () => !stale;
  host.openPaperTimeline = () => {};
  globalThis.document = { createElement: () => ({}) };
  try {
    drawer.renderTimelineTab(body, true, 'main.tex');
    await restore.click();
  } finally { delete globalThis.document; }
  return { view, body };
}
test('milestone timeline entry reachable and valid UTF-8 reversible', async () => {
  const { view, body } = await milestone(new TextEncoder().encode('\ufeff原文\nβ'));
  proveUndoRedo(view, 'original', '原文\nβ');
  assert.equal(body.actions.length, 1);
});
test('milestone restore rejects invalid UTF-8 instead of replacement characters', async () => {
  const { view } = await milestone(new Uint8Array([0x61, 0xff]));
  assert.equal(text(view), 'original');
  assert.equal(commands.undo(view), false);
});
test('milestone restore refuses an unresolved external change', async () => {
  const { view } = await milestone(new TextEncoder().encode('older'), true);
  assert.equal(text(view), 'original');
  assert.equal(commands.undo(view), false);
});

test('large sparse merge keeps both user and reviewed distant edits', () => {
  const lines = Array.from({length: 100000}, (_, i) => '章节 ' + i + '，原文未变 % 本地');
  const v = makeView(lines.join('\n'));
  lines[90000] = '附录新证';
  const wanted = lines.join('\n');
  lines[7] = '新段落';
  const summary = diff.computeLineDiffHunks(text(v), lines.join('\n'));
  assert.equal(summary.hunks.length, 2);
  const merged = diff.buildMergedFromHunks(summary, new Map([[1, 'base'], [2, 'next']]));
  assert.equal(merged === wanted, true);
  const before = text(v);
  v.dispatch({ changes: ext.externalChangeSet(v.state, v.state.toText(merged), diff.computeLineDiffHunks(before, merged)) });
  proveUndoRedo(v, before, wanted);
});


for (const issue of ['crlf', 'no-choice', 'invalid', 'dirty', 'stale']) {
  test('Git resolution ' + issue + ' via mock IPC', async () => {
    const writes = [], staged = [];
    controls.clear();
    bridge.isNative = true;
    const current = { content: 'first\r\nconflict\r\nlast\r\n', hasBom: true, sha256: 'a'.repeat(64) };
    bridge.invoke = async (method, p) => {
      if (method === 'file.read') return { ...current };
      if (method === 'file.write') {
        writes.push(p);
        current.sha256 = (issue === 'stale' ? 'c' : 'b').repeat(64);
        return { ok: true, sha256: 'b'.repeat(64) };
      }
      assert.equal(method, 'git.run');
      const cmd = p.args[0];
      if (cmd === 'add') staged.push(p.args);
      const stdout = cmd === 'status' ? 'UU main.tex\0' : cmd === 'rev-parse' ? 'repo\n' : '\ufefffirst\nselected\nlast\n';
      return { ok: true, stdout, stdoutUtf8Valid: issue !== 'invalid' || cmd !== 'show' };
    };
    openGitCollaborationModal({ workDir: 'repo', hasUnsavedEdits: () => issue === 'dirty', onAfterCheckoutOrMerge() {} });
    controls.get('#gt-merge').click();
    await new Promise(resolve => setImmediate(resolve));
    if (issue !== 'no-choice') controls.get('#gm-theirs')?.click();
    const save = controls.get('#gm-save');
    if (save && !save.disabled) await save.click();
    if (issue === 'crlf') {
      assert.equal(writes.length, 1);
      assert.equal(writes[0].expectedSha256, 'a'.repeat(64));
      assert.equal(writes[0].content, 'first\r\nselected\r\nlast\r\n');
      assert.equal(writes[0].preserveBom, true);
      assert.equal(staged.length, 1);
    } else {
      assert.equal(writes.length, issue === 'stale' ? 1 : 0);
      assert.equal(staged.length, 0);
    }
  });
}

test('review content edited during asynchronous validation cannot be accepted', async () => {
  const doc = 'A\nB\nC', item = suggestion(doc, 2, 3, 'Proposed');
  const { drawer, host, view } = makeDrawer(doc, [item]);
  host.validateReviewSource = async () => { item.replacement = 'Unreviewed'; return true; };
  assert.equal((await drawer.resolveActiveHunk('accept')).ok, false);
  assert.equal(text(view), doc);
});
test('incomplete multi-file patch fails closed', () => {
  const lines = '--- a/main.tex\n+++ b/main.tex\n@@ -1 +1 @@\n-old\n+new\n--- a/other.tex\n+++ b/other.tex\n';
  assert.equal(hunk('old\n', lines).some(m => m.ok), false);
  assert.equal(hunk('old\n', 'diff --git a/other.tex b/other.tex\n@@ -1 +1 @@\n-old\n+new\n').some(m => m.ok), false);
});


test('interrupted AI response is marked incomplete', () => {
  const { extractVerifiedAgentEdits } = load('features/agent/agentProtocol', { '../../ui/dom': {} });
  const raw = '```texline-edits\n[{"old":"proof","replacement":"Proof"}]\n```\n```texline-edits\n[{"old":';
  assert.equal(extractVerifiedAgentEdits(raw, 'proof', 0, 5).rejectedCount, 1);
  assert.equal(extractVerifiedAgentEdits(raw, 'proof', 0, 50).patches.length, 0);
});

let failed = 0;
for (const { name, run } of tests) {
  try { await run(); console.log('PASS', name); }
  catch (err) { failed++; console.log('FAIL', name, '|', err.stack?.split('\n').slice(0, 6).join(' ')); }
}
console.log(JSON.stringify({ tests: tests.length, passed: tests.length - failed, failed, seed: 170017 }));
process.exitCode = failed ? 1 : 0;
