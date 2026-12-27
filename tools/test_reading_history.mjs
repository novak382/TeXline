import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { EditorSelection, EditorState } from '@codemirror/state';
function load(name, deps = {}) {
  const code = readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8');
  const {outputText} = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const result = {};
  Function('exports', 'require', outputText)(result, key => {
    assert(Object.hasOwn(deps, key), 'Unexpected dependency ' + key);
    return deps[key];
  });
  return result;
}
const {ReadingHistory, readingPoint, sameLocation} = load('features/article/readingHistory', {
  '@codemirror/state': {EditorSelection},
  '../collaboration/writingPosition': load('features/collaboration/writingPosition'),
});
const {readingCenter} = load('pdf/readingCenter');
const center = {page: 2, fit: 'fitPage', scale: .95, x: .44, y: .37};
const state = EditorState.create({
  doc: 'Title\nsection\nsample\ntext\n',
  selection: EditorSelection.create([EditorSelection.range(7, 6), EditorSelection.range(20, 14)], 1),
  extensions: EditorState.allowMultipleSelections.of(true),
});
const editor = {
  view: {
    state,
    scrollDOM: {scrollTop: 55, scrollLeft: 2, clientWidth: 500},
    documentPadding: {top: 10},
    lineBlockAtHeight: () => ({from: 6, top: 41}),
  },
  isPreambleFolded: () => true,
};
function capture(id) {
  return readingPoint(editor, String(id), {line: 2, endLine: 3, title: 'A', level: 1}, {
    filePath: 'text.tex', label: 'fig', sourceExcerpt: 'z'.repeat(5000), startLine: 8,
  }, 'main.tex', {path: 'test.pdf', center});
}
const sample = capture(1);
assert.equal(sample.offset, 4);
assert.equal(sample.pin.sourceExcerpt.length, 4096);
assert.equal(sample.selection.main.anchor, 20);
assert.equal(sample.selection.main.head, 14);
assert.equal(sample.selection.mainIndex, 1);
assert(!('state' in sample || 'doc' in sample));
assert(sameLocation(sample, capture(1)));
assert(!sameLocation(sample, capture(2)));
assert(!sameLocation(sample, {...sample, pdf:{path: 'test.pdf', center:{...center, x:.57}}}));
assert(!sameLocation(sample, {...sample, pin:null}));
assert(!sameLocation(sample, {...sample, scope:null}));
assert.deepEqual(readingCenter({...center, ignored:true}), center);
for (const value of [null, {}, {...center, x:NaN}, {...center, scale:0}, {...center, fit:'other'}, {...center, page:-1}])
  assert.equal(readingCenter(value), undefined);

const history = new ReadingHistory();
for (let n=0; n<200; n++) { history.remember(capture(n)); history.remember(capture(n)); }
assert.equal(history.size, 64);
let here = capture(200);
const visit = async point => { here = point; return true; };
for (let i=199; i>=136; --i) {
  assert(await history.travel(-1, here, visit));
  assert.equal(here.buffer, String(i));
}
assert.equal(history.can(-1), false);
for (let i=137; i<=200; ++i) {
  assert(await history.travel(1, here, visit));
  assert.equal(here.buffer, String(i));
}
assert.equal(history.can(1), false);
assert.equal(await history.travel(-1, here, async () => false), false);
assert.equal(history.size, 64);
assert(await history.travel(-1, here, async p => {
  assert.equal(await history.travel(1, here, visit), false);
  history.remember(capture(999));
  return visit(p);
}));
assert.equal(here.buffer, '199');
history.remember(here);
assert.equal(history.can(1), false);
history.forget(here.buffer);
assert.equal(history.size, 63);

const edits = new ReadingHistory();
edits.remember(sample);
const insertion = state.update({changes: {from: 0, insert:'one\ntwo\n'}});
edits.remap('1', {startState:state, changes:insertion.changes, state:insertion.state});
assert.equal(sample.selection.main.anchor, 28);
assert.equal(sample.selection.main.head, 22);
assert.equal(sample.selection.mainIndex, 1);
assert.equal(sample.topPosition, 14);
assert.equal(sample.scope.line, 4);
assert.equal(sample.scope.endLine, 5);
const replace = insertion.state.update({changes:{from:0, to:insertion.state.doc.length, insert:'other'}});
edits.remap('1', {startState:insertion.state, changes:replace.changes, state:replace.state});
assert.equal(edits.size,0);

const perf = new ReadingHistory();
for (let i=0; i<64; i++) perf.remember({...capture('stress'), top:i*8});
const before = performance.now();
let doc = state;
for (let n = 0; n < 1000; ++n) {
  const transaction = doc.update({changes:{from: 0, insert:'a'}});
  perf.remap('stress', {startState:doc, changes:transaction.changes, state:transaction.state});
  doc = transaction.state;
}
const elapsed = performance.now()-before;
assert.equal(perf.size,64);
assert(await perf.travel(-1, capture('current'), visit));
assert.equal(here.selection.main.anchor,1020);
console.log('reading: 64 back + 64 forward, dedup/branch/re-entry, reverse selections, section tracking, PDF center, stale replacement OK');
console.log('1000 edits / 64 locations: ' + elapsed.toFixed(2) + ' ms');
