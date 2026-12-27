import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');
const { history, undo, redo } = require('@codemirror/commands');
function load(name, deps = {}) {
  const source = readFileSync('src/features/' + name + '.ts', 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const result = {};
  Function('exports', 'require', outputText)(result, id => deps[id] ?? require(id));
  return result;
}
const scan = load('paperMap/texScan');
const { sourceBytesExtension, sourceBytes, sourceBreaks } = load('../editor/sourceBytes');
const plan = load('collaboration/bibRenamePlan', {
  '../paperMap/texScan': scan, './bibEntry': load('collaboration/bibEntry'),
  './bibRenameScan': load('collaboration/bibRenameScan', { '../paperMap/texScan': scan }),
});
const root = 'C:/test/main.tex', child = 'C:/test/ch.tex', bib = 'C:/test/lib.bib', appendix = 'C:/test/app.tex';
const doc = key => ({
  [root]: `\\newcommand{\\source}{\\cite{${key}}}\n\\input{ch}\n\\input{app}\n\\bibliography{lib}`,
  [child]: `\\source{} and \\cite[pp.~2--4]{${key}} % \\cite{old}\n`.repeat(25),
  [appendix]: `% header\n\\newcommand{\\appendixRef}{\\cite{${key}}}\n`,
  [bib]: `@article{${key},\n title={Old},\n year={2020}}\n`,
});
const disk = doc('old'), expected = doc('new');
const draft = 'Unsaved 中文\n';
const bytes = (file, text) => file === bib ? text.replace('\n', '\r\n').replace('}}\n', '}}\r') : text.replaceAll('\n', '\r\n');
const snapshot = (source, withHistory = true) => {
  const state = EditorState.create({ doc: source, extensions: [sourceBytesExtension(source), withHistory ? history() : []] });
  return { state, currentVersion: 0, savedDoc: state.doc, scrollTop: 0, scopeRange: null };
};
function el(tag) {
  return {
    tag, style: {}, nodes: [], value: '', focus() {}, setAttribute() {},
    append(...children) { this.nodes.push(...children); },
    set textContent(value) { this.value = value; this.nodes = []; },
    get textContent() { return this.value + this.nodes.map(n => typeof n === 'string' ? n : n.textContent).join(''); },
  };
}
globalThis.document = { createElement: el };
async function exercise(mode) {
  const ui = new Map();
  let open = true, generation = 1, seq = 2;
  const active = { id: '1', filePath: root, stateSnap: null };
  const inactive = { id: '2', filePath: child, lastKnownSha256: 'hash', stateSnap: snapshot(disk[child], mode !== 'noHistory') };
  const edit = initial => ({ ...initial, currentVersion: initial.currentVersion + 1,
    state: initial.state.update({ changes: { from: 0, insert: draft } }).state });
  inactive.stateSnap = edit(inactive.stateSnap);
  const firstState = inactive.stateSnap;
  const tabs = [active, inactive];
  const editor = {
    live: snapshot(disk[root]), getDocVersion: () => editor.live.currentVersion,
    captureBufferState: () => editor.live, restoreBufferState: snap => { editor.live = snap; },
    createBufferSnapshot: snapshot,
    view: {
      get state() { return editor.live.state; },
      dispatch(tx) {
        if (mode === 'silentDispatch') return;
        assert.equal(tx.startState, editor.live.state);
        editor.live = { ...editor.live, state: tx.state, currentVersion: editor.live.currentVersion + 1 };
      },
    },
  };
  let readCount = 0, stages = 0;
  const bridge = {
    async invoke(op, { path, renameProjectDir }) {
      assert.equal(op, 'file.read', 'no file writes allowed');
      assert.equal(renameProjectDir, 'C:\\test');
      const file = plan.slashPath(path);
      assert.ok(Object.hasOwn(disk, file));
      readCount++;
      const last = readCount === 8;
      if (last && mode === 'simultaneous') inactive.stateSnap = edit(inactive.stateSnap);
      if (last && mode === 'generation') generation++;
      if (last && mode === 'excludedConflict') inactive.dirtyExtState = { add: 1, del: 0, sha256:'changed' };
      const content = mode === 'dynamic' && file === child ? '\\cite{#1}' : disk[file];
      return { ok:true, content: bytes(file, content), hasBom:true,
        sha256:last && mode === 'simultaneous' ? 'changed' : 'hash' };
    },
  };
  if (mode === 'dynamic') inactive.stateSnap = snapshot('Safe text\n\\cite{#1}');
  const module = load('collaboration/bibRename', {
    '../../bridge/nativeBridge': { bridge },
    '../../bridge/platform': { IS_WINDOWS: true, dirnamePath: () => 'C:/test' },
    '../../editor/reviewExtension': { reviewStateField: {} }, './bibRenamePlan': plan,
    '../../ui/i18n': { t: k => k },
    '../../ui/dom': {
      createModalShell: opts => ({ box: el('box'), backdrop: el('backdrop'),
        isOpen: () => open, close: () => { open = false; opts.onClose(); } }),
      qs: (_, selector) => { const node = el(selector); ui.set(selector, node); return node; }, escHtml: s => s,
    },
  });
  const host = {
    root, active: '1', buffers: tabs, editor, currentSha: () => 'hash', current: () => generation === 1,
    create: () => ({ id: String(++seq) }), stage() { if (++stages === 2 && mode === 'undoFailure') throw Error('undo failed'); },
  };
  const result = module.renameBibliographyKey(host, bib, 'old', disk[bib]);
  await new Promise(resolve => setImmediate(resolve));
  const key = ui.get('#br-key'), ok = ui.get('#br-ok'), cancel = ui.get('#br-cancel');
  if (mode === 'dynamic') {
    assert.equal(key.disabled, true);
    assert.match(ui.get('#br-status').textContent, /bib\.rename\.complex .*ch\.tex:2:1/);
    cancel.onclick();
    assert.equal(await result, false);
    return;
  }
  key.value = 'new';
  key.oninput();
  assert.equal(ok.disabled, false, ui.get('#br-status').textContent);
  if (mode === 'preview') {
    const rows = ui.get('#br-list').nodes;
    assert.equal(rows.length, 4);
    const row = rows.find(n => n.nodes[0].textContent.startsWith('ch.tex'));
    row.open = true;
    row.ontoggle();
    const page = row.nodes[1];
    assert.equal(page.nodes.length, 13);
    assert.match(page.textContent, /2:\d+\s+\\source\{\} and \\cite\[pp\.~2--4\]\{old → new\}/);
    page.nodes[0].nodes.at(-1).onclick();
    assert.match(page.textContent, /13–24 \/ 25/);
    page.nodes[0].nodes.at(-1).onclick();
    assert.match(page.textContent, /25–25 \/ 25/);
    assert.match(page.textContent, /26:\d+/);
    key.value = 'newer'; key.oninput();
    assert.match(page.textContent, /old → newer/);
    key.value = 'new'; key.oninput();
    page.nodes[0].nodes[0].onclick();
    assert.match(page.textContent, /13–24 \/ 25/);
  }
  if (mode === 'inactiveGeneration') inactive.stateSnap = { ...inactive.stateSnap, currentVersion: 3 };
  if (mode === 'activeGeneration') editor.live.currentVersion++;
  if (mode === 'cancelDuringCheck') {
    const applying = ok.onclick();
    cancel.onclick();
    await applying;
  } else await ok.onclick();
  if (['preview','undoFailure','undoConflict','undoAll'].includes(mode)) {
    assert.equal(tabs.length, 4);
    assert.equal(stages, 1);
    const changed = tabs.map(tab => {
      const file = plan.slashPath(tab.filePath);
      const state = (tab.stateSnap ?? editor.live).state;
      if (tab !== active && tab !== inactive) assert.equal(tab.lastKnownHasBom, true);
      const prefix = tab === inactive ? draft : '';
      assert.equal(state.doc.toString(), prefix + expected[file]);
      let undone, redone;
      assert.ok(undo({ state, dispatch: tx => { undone = tx.state; } }));
      assert.equal(undone.doc.toString(), prefix + disk[file]);
      assert.ok(redo({ state: undone, dispatch: tx => { redone = tx.state; } }));
      assert.equal(redone.doc.toString(), state.doc.toString());
      if (tab !== active && tab !== inactive) {
        for (const [version, text] of [[state, expected[file]], [undone, disk[file]], [redone, expected[file]]]) {
          assert.equal(sourceBytes(version.doc, version.field(sourceBreaks)), bytes(file, text));
        }
      }
      return state.doc;
    });
    if (mode === 'undoConflict') inactive.stateSnap = edit(inactive.stateSnap);
    cancel.onclick();
    if (mode === 'undoConflict' || mode === 'undoFailure') {
      assert.equal(open, true);
      assert.equal(cancel.disabled, true);
      assert.equal(tabs.length, 4);
      for (let i = 0; i < tabs.length; i++) {
        const content = (tabs[i].stateSnap ?? editor.live).state.doc.toString();
        const extra = i === 1 && mode === 'undoConflict' ? draft : '';
        assert.equal(content, extra + changed[i].toString());
      }
      await ok.onclick();
      assert.equal(await result, true);
      return;
    }
    assert.equal(stages, 2);
  } else {
    assert.equal(stages, 0);
    if (open) cancel.onclick();
  }
  assert.equal(await result, false);
  assert.deepEqual(tabs, [active, inactive]);
  assert.equal(editor.live.state.doc.toString(), disk[root]);
  assert.equal(inactive.stateSnap.state.doc.toString(), (mode === 'simultaneous' ? draft : '') + firstState.state.doc.toString());
}
for (const mode of ['preview','dynamic','undoAll','undoConflict','undoFailure','simultaneous','activeGeneration',
  'inactiveGeneration','generation','excludedConflict','noHistory','silentDispatch','cancelDuringCheck']) {
  await exercise(mode);
  console.log('PASS in-memory CodeMirror transaction:', mode);
}
