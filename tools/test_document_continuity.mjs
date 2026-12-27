import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { history, isolateHistory, undo, redo } from '@codemirror/commands';

// Load only the pure alignment and change construction routines, without a
// browser, file watchers or a configured editor profile.
function load(file) {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  Function('exports', outputText)(result);
  return result;
}
const { computeLineDiffHunks, buildMergedFromHunks } = load('src/features/collaboration/hunkDiff.ts');
const { externalChangeSet } = load('src/editor/externalSync.ts');

function check(base, target) {
  const diff = computeLineDiffHunks(base, target);
  assert.equal(buildMergedFromHunks(diff, new Map()), target);
  assert.equal(buildMergedFromHunks(diff, new Map(diff.hunks.map(h => [h.id, 'base']))), base);
  const state = EditorState.create({ doc: base });
  const changes = externalChangeSet(state, state.toText(target), diff);
  assert.equal(changes.apply(state.doc).toString(), target);
  return diff;
}
const edge = ['', '\n', '\n\n', 'a', 'a\n', 'a\nb', 'a\n\nb\n', 'A😀', 'A😄', '中\n文\n'];
for (const a of edge) for (const b of edge) check(a, b);
let seed = 321;
const random = n => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % n;
for (let run = 0; run < 320; run++) {
  const a = Array.from({ length: 330 + random(620) }, () => edge[random(edge.length)].replaceAll('\n', ''));
  const b = [...a];
  b.unshift('start'); b.push('end');
  for (let i = 0; i < 28; ++i) {
    const k = random(b.length);
    b.splice(k, random(3), ...Array.from({length: random(3)}, () => a[random(a.length)]));
  }
  const diff = check(a.join('\n'), b.join('\n'));
  assert.ok(diff.addedLines + diff.removedLines <= 114);
}
const original = Array.from({length: 20000}, (_, i) => '中文段落 ' + i);
const next = [...original];
next.unshift('摘要', ''); next[10002] = '定理 ' + next[10002]; next.push('附录');
const text = original.join('\n'), target = next.join('\n');
const diff = check(text, target);
assert.deepEqual([diff.hunks.length, diff.removedLines, diff.addedLines], [3,1,4]);
const from = text.indexOf('中文段落 10000'), to = from + '中文段落 10000'.length;
let state = EditorState.create({doc: text, selection: EditorSelection.single(to, from), extensions: [history()]});
const changes = externalChangeSet(state, state.toText(target), diff);
let changed = 0;
changes.iterChanges((from, to) => { changed += to - from; });
assert.equal(changed, 0, 'only the three inserted fragments should touch the document');
state = state.update({changes, selection: state.selection.map(changes, 1),
  annotations: [Transaction.userEvent.of('input.externalSync'), isolateHistory.of('full')]}).state;
const selected = () => state.sliceDoc(state.selection.main.from, state.selection.main.to);
assert.equal(selected(), '中文段落 10000');
assert.ok(state.selection.main.anchor > state.selection.main.head);
const editor = {get state() { return state; }, dispatch(tr) { state = tr.state; }};
assert.ok(undo(editor));
assert.equal(state.doc.toString(), text);
assert.equal(selected(), '中文段落 10000');
assert.ok(redo(editor));
assert.equal(state.doc.toString(), target);
assert.equal(selected(), '中文段落 10000');
check('old\n'.repeat(5000), 'new\n'.repeat(5000));
const huge = 'ab\n'.repeat(200000);
const tail = computeLineDiffHunks(huge, huge + 'last');
assert.equal(buildMergedFromHunks(tail, new Map()), huge + 'last');
assert.equal(buildMergedFromHunks(tail, new Map([[tail.hunks[0].id, 'base']])), huge);
console.log('PASS 200k-line review merge and reject');
console.log('PASS external sync, 100 boundary pairs, 320 seeded edits, 20k lines, selection, undo and redo');
