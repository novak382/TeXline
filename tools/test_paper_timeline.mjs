import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { EditorState, Transaction } from '@codemirror/state';
import { history, isolateHistory, undo, redo } from '@codemirror/commands';

function load(name) {
  const src = fs.readFileSync(`src/features/collaboration/${name}.ts`, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  Function('exports', outputText)(result);
  return result;
}
const { computeLineDiffHunks, buildMergedFromHunks } = load('hunkDiff');
const { timelineEdit } = load('timelineEdit');

let checked = 0;
function check(a, b) {
  const current = EditorState.create({ doc: a });
  const diff = computeLineDiffHunks(a, b, 0);
  for (const h of diff.hunks) {
    const keepRest = new Map(diff.hunks.filter(x => x !== h).map(x => [x.id, 'base']));
    const expected = buildMergedFromHunks(diff, keepRest);
    const change = timelineEdit(current.doc, h);
    const next = change ? current.update({ changes: change }).newDoc.toString() : current.doc.toString();
    assert.equal(next, expected, JSON.stringify([a, b, h.id]));
    checked++;
  }
}
const edge = ['', '\n', '\n\n', 'a', 'a\n', 'a\nb', 'a\n\nb\n', 'A😀', 'A😄', '中\n文\n', 'a\r\nb'];
for (const a of edge) for (const b of edge) check(a, b);
let seed = 481;
const random = n => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % n;
for (let i = 0; i < 320; i++) {
  const a = Array.from({ length: 20 + random(400) }, (_, j) => `${j} ${edge[random(edge.length)]}`);
  const b = [...a];
  for (let j = 0; j < 8; j++) b.splice(random(b.length), random(4), edge[random(edge.length)]);
  check(a.join('\n'), b.join('\n'));
}
const huge = 'ab\n'.repeat(200000);
check(huge, huge + 'last');

const replace = (a, b, left, right, i = 0) => {
  const initial = EditorState.create({ doc: a, extensions: [history()] });
  const h = computeLineDiffHunks(a, b).hunks[i];
  const span = r => r && ({ start: r[0], end: r[1] });
  const changes = timelineEdit(initial.doc, h, span(left), span(right));
  if (!changes) return;
  let state = initial.update({
    changes, annotations: [Transaction.userEvent.of('input.apply'), isolateHistory.of('full')],
  }).state;
  const result = state.doc.toString();
  const view = {get state() { return state; }, dispatch(tr) { state = tr.state; }};
  assert.ok(undo(view));
  assert.equal(state.doc.toString(), initial.doc.toString());
  assert.ok(redo(view));
  assert.equal(state.doc.toString(), result);
  return result;
};
const current = 'x\nA\nB\nC\nz', past = 'x\nα\nβ\nγ\nz';
assert.equal(replace(current, past, [1, 2]), 'x\nα\nB\nC\nz');
assert.equal(replace(current, past, undefined, [2, 4]), 'x\nA\nβ\nγ\nz');
assert.equal(replace(current, past, [0, 2]), undefined);
assert.equal(replace(current, past, undefined, [1, 6]), undefined);
assert.equal(replace(current, 'x\nz', [1, 3]), 'x\nC\nz');
assert.equal(replace('x\nz', past, undefined, [3, 4]), 'x\nγ\nz');
assert.equal(replace('x\nA\nB', 'x', [2, 3]), 'x\nA');
assert.equal(replace('x', 'x\nA\nB', undefined, [2, 3]), 'x\nB');
assert.equal(replace(current, 'x\nα\nβ\nz', [1, 3]), undefined);
assert.equal(replace(current, 'x\nα\nβ\nz', [1, 3], [2, 3]), 'x\nβ\nC\nz');
assert.equal(replace('x\nA\nB', 'y\nz\nA\nα', undefined, [3, 4], 1), 'x\nA\nα');
console.log('PASS', checked, 'individual timeline restores, 200k-line EOF, partial ranges, undo/redo');
