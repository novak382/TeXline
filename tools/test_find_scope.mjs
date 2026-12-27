import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { EditorState, StateField } from '@codemirror/state';
import * as commands from '@codemirror/commands';
import * as search from '@codemirror/search';

function load(name, deps = {}) {
  const src = fs.readFileSync('src/ui/' + name + '.ts', 'utf8');
  const code = ts.transpileModule(src, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const out = {};
  Function('exports', 'require', code)(out, key => {
    assert.ok(key in deps, key);
    return deps[key];
  });
  return out;
}

const engine = load('findScope');
const { CustomFindBarController } = load('findBar', {
  '@codemirror/search': search, '@codemirror/commands': commands, './findScope': engine,
  './icons': {}, './i18n': { tr: (_, k) => k }, './liquidGlass': {}, './findBar.css': {},
  '../editor/latexEditor': {}, '../editor/reviewExtension': { reviewStateField: StateField.define({ create: () => null, update: v => v }) }, '../features/beamer/beamerParser': {},
});
const makeState = (doc, readonly = false) => EditorState.create({
  doc, extensions: [commands.history(), search.search(), EditorState.readOnly.of(readonly)],
});
const viewOf = doc => {
  const view = { state: makeState(doc) };
  view.dispatch = value => {
    view.state = value.startState ? value.state : view.state.update(value).state;
  };
  return view;
};
const barOf = (doc, needle, rep, range = null, flags = {}) => {
  const view = viewOf(doc);
  return Object.assign(Object.create(CustomFindBarController.prototype), {
    view, findInput: { value: needle }, replaceInput: { value: rep }, ...flags,
    scope: range ? 'section' : 'file', ranges: range ? { section: range } : {},
    getLang: () => 'en', scheduleCountUpdate() {},
  });
};

for (const n of [5, 209000]) {
  const head = 'note convergence\n', tail = '\n\\section{Hidden}\nconvergence', inside = '\\section{Visible}\n' + 'z'.repeat(n) + ' convergence convergence';
  const full = head + inside + tail;
  const range = { from: head.length, to: head.length + inside.length };
  for (const [query, rep, result, flags] of [
    ['convergence', '\\text', '\\text', {}],
    ['CONVERGENCE', 'v', 'v', { wholeWord: true }],
    ['(conver)(gence)', '$2-$1-$$-$&', 'gence-conver-$-convergence', { regexp: true }],
  ]) {
    const bar = barOf(full, query, rep, range, flags);
    const count = engine.matchCount(bar.targets(), bar.buildQuery());
    assert.equal(count.total, 2);
    await bar.move(true);
    assert.equal(bar.view.state.selection.main.to, range.to);
    await bar.move(false);
    assert.equal(bar.view.state.selection.main.from, head.length + inside.indexOf('convergence'));
    bar.runReplaceAll();
    assert.equal(bar.view.state.doc.toString(), head + inside.replaceAll('convergence', () => result) + tail);
    assert.ok(commands.undo(bar.view));
    assert.equal(bar.view.state.doc.toString(), full);
  }
  console.log('PASS protected hidden header and tail, count, wrap, literal TeX, whole word, regex captures, undo', n);
}

{
  const bar = barOf('aa aa aa aa', 'aa', 'bb', { from: 3, to: 8 });
  bar.scope = 'selection'; bar.ranges.selection = bar.ranges.section;
  await bar.move(false);
  bar.replaceOne();
  assert.equal(bar.view.state.doc.toString(), 'aa bb aa aa');
  bar.runReplaceAll();
  assert.equal(bar.view.state.doc.toString(), 'aa bb bb aa');
  const span = { from: 3, to: 8 };
  const change = bar.view.state.changes([{ from: 3, to: 5, insert: 'pppp' }, { from:6, to:8, insert:'\n' }]);
  assert.deepEqual(engine.remap(span, change), { from: 3, to: 9 });
  assert.equal(engine.intersection(span, {from:8,to:10}), undefined);
  assert.equal(engine.lineRange(bar.view.state.doc, 3, 8), undefined);
  console.log('PASS selection, isolated replace one, remap, invalid range stays empty');
}
{
  const bar = barOf('İ a1 文', 'a1', 'v', {from:2,to:4});
  bar.runReplaceAll();
  assert.equal(bar.view.state.doc.toString(), 'İ v 文');
  for (const query of ['(', '1\\s+文', 'İ\\s+a', 'a1\\s+文']) {
    const guarded = barOf('İ a1 文', query, 'bad', {from:2,to:4}, {regexp:true});
    guarded.runReplaceAll();
    assert.equal(guarded.view.state.doc.toString(),'İ a1 文');
  }
  console.log('PASS invalid regex, UTF-16 and multi-line boundary rejection');
}
{
  const bar = barOf('left X', 'X', 'After');
  const snap = { state: makeState('dirty X X'), savedDoc: makeState('X X').doc, currentVersion: 7 };
  const active = { id:'a' }, other = { id:'b', stateSnap:snap };
  const staged = [], errors = [];
  bar.bufferId = active.id;
  bar.scope = 'all';
  bar.stage = b => staged.push(b.id);
  bar.app = {
    activeBufferId: active.id, openBuffers: [active,other],
    editor: { getVisibleScope: () => null }, renderBufferTabs() {}, showToast: e => errors.push(e),
  };
  const count = engine.matchCount(bar.targets(),bar.buildQuery());
  assert.equal(count.total,3);
  assert.equal(engine.navigate(bar.targets(), bar.buildQuery(), true).target.buffer.id, 'b');
  bar.runReplaceAll();
  assert.equal(bar.view.state.doc.toString(), 'left After');
  assert.equal(snap.state.doc.toString(), 'dirty After After');
  assert.equal(snap.currentVersion, 8);
  assert.equal(other.dirtySinceCompile,true);
  assert.deepEqual(staged, ['b']);
  assert.ok(commands.undo(bar.view));
  const inactive = viewOf('');
  inactive.state = snap.state;
  assert.ok(commands.undo(inactive));
  assert.equal(inactive.state.doc.toString(), 'dirty X X');
  assert.equal(inactive.state.doc.eq(snap.savedDoc), false);
  other.stateSnap.state = makeState('X', true);
  bar.runReplaceAll();
  assert.equal(bar.view.state.doc.toString(), 'left X');
  assert.equal(other.stateSnap.state.doc.toString(),'X');
  assert.deepEqual(errors,['findReadOnly']);
  console.log('PASS all open buffers, reverse navigation, one undo per document, prior dirty state, read-only cancellation');
}
