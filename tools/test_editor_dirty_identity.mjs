import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { EditorState, Text } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';

// Use the product methods with real immutable Text values, independent of any
// DOM shims. The oracle is the literal string last saved, not the equality path.
const src = ts.createSourceFile('latexEditor.ts', fs.readFileSync('src/editor/latexEditor.ts', 'utf8'),
  ts.ScriptTarget.ES2022, true);
const cls = src.statements.find(s => ts.isClassDeclaration(s) &&
  s.members.some(m => ts.isMethodDeclaration(m) && m.name.getText() === 'isDirty'));
const methods = cls.members.filter(m => m.name && ['markSaved', 'isDirty'].includes(m.name.getText()));
assert.equal(methods.length, 2);
const code = ts.transpileModule('class Subject {' + methods.map(m => m.getText()).join('\n') + '}', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const editor = Function(code + '\nreturn new Subject()')();
const view = editor.view = {
  state: EditorState.create({ doc: '甲甲\nB', extensions: history() }),
  dispatch(tr) { view.state = tr.state; },
};
let expected, checks = 0;
editor.callbacks = { onSavePointChange: compare };
function compare(value = editor.isDirty()) {
  const dirty = view.state.doc.toString() !== expected;
  assert.equal(value, dirty);
  assert.equal(editor.isDirty(), dirty);
  checks += 2;
}
function save(doc = view.state.doc) {
  expected = doc?.toString();
  editor.markSaved(doc);
}
save();
const original = view.state.doc;
view.state = view.state.update({ changes: { from: 0, to: 1, insert: '乙' } }).state;
const revised = view.state.doc;
compare();
assert.ok(undo(view)); compare();
assert.ok(redo(view)); compare();
save(original); save(revised); save(null); save(original);
save(Text.of(['乙甲', 'B']));
save(Text.of(['乙甲B', ''])); // Same length, same line count, different break.
for (const initial of ['', 'a', '文Ω', 'e\u0301', 'é', 'x\n\ny', '👩‍🔬', '甲\n乙\n丙']) {
  view.state = EditorState.create({ doc: initial, extensions: history() });
  compare(); save();
  // A save may return after more typing; its captured save point wins.
  const snapshot = view.state.doc;
  view.state = view.state.update({ changes: { from: 0, insert: '🧪' } }).state;
  save(snapshot);
  assert.ok(undo(view)); compare();
  assert.ok(redo(view)); compare(); save();
  assert.ok(undo(view)); compare();
}
const lines = Array.from({ length: 100000 }, (_, i) => '第' + i + '行中文 $A = B$');
const saved = Text.of(lines), current = Text.of(lines.slice());
view.state = EditorState.create({ doc: current });
editor.savedDoc = saved;
let comparisons = 0;
const eq = current.eq;
current.eq = function (other) { ++comparisons; return eq.call(this, other); };
for (let n = 0; n < 3; ++n) assert.equal(editor.isDirty(), false);
console.log(JSON.stringify({ checks, lines: current.lines, reads: 3, comparisons }));
assert.equal(comparisons, 1, 'Repeated same-pair equality scans during one update');
editor.savedDoc = saved.replace(0, 1, Text.of(['另']));
assert.equal(editor.isDirty(), true, 'Changed save point with unchanged active document');
editor.savedDoc = saved;
assert.equal(editor.isDirty(), false);
console.log('PASS dirty/save-point identity, undo, redo, Unicode and 100k lines');
