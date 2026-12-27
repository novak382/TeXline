import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');
const { history, undo } = require('@codemirror/commands');
const { performance } = globalThis;
function load(path, deps = {}) {
  const src = readFileSync(path, 'utf8');
  const {outputText} = ts.transpileModule(src, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}});
  const mod = {};
  Function('exports', 'require', outputText)(mod, id => deps[id] ?? require(id));
  return mod;
}
const scan = load('src/features/paperMap/texScan.ts');
const refactor = load('src/features/collaboration/bibRenameScan.ts', { '../paperMap/texScan': scan });
const bibEntry = load('src/features/collaboration/bibEntry.ts');
const plan = load('src/features/collaboration/bibRenamePlan.ts', {
  '../paperMap/texScan': scan, './bibEntry': bibEntry, './bibRenameScan': refactor,
});
const { planBibRename, checkKey, RenameBlocked } = plan;
const root = 'C:/x/main.tex', bib = 'C:/x/lib.bib', old = 'old:1', next = 'new.2026';
const definitions = '@book{ old:1 , title={A {Title}, crossref={old:1}},year=1990 }\n' +
  '@article(other, title = "Text", author="P.", crossref = {old:1}, related = "old:1,third")\n' +
  '@comment{ @book{old:1,year=2000} }\n% @book{old:1,year=2000}';
const tex = String.raw`\documentclass{article}
\newcommand{\Fake}{\cite{old:1}}
\addbibresource[location=local]{lib.bib}
\begin{document}
\input{chap/a}
\input bare
\import{imported/}{b}
% \cite{old:1}
\verb|\cite{old:1}|
\begin{verbatim}\cite{old:1}\end{verbatim}
\iffalse\cite{old:1}\fi
\\cite{old:1}
\parencite[pp.~32--35]{ old:1 ,jones2022 }
\textcites(pre)(post)[see][p.~2]{old:1}[at]{another,%
  old:1}
\citeauthor*{old:1}
\cite{old:11}
\label{old:1}
\volcite{2}[p.~4]{old:1}
\nocite{*}
\end{document}
\cite{old:1}`;
const files = {
  [root]: tex, [bib]: definitions, 'C:/x/chap/a.tex': '\\citep{old:1}',
  'C:/x/bare.tex': '\\input{chap/a.tex}', 'C:/x/imported/b.tex': '\\subimport{deep/}{child}',
  'C:/x/imported/deep/child.tex': '\\cite{old:1}', 'C:/x/unrelated.tex': '\\cite{old:1}',
};
const getPlan = (texts, selected = bib) => planBibRename(root, selected, old, async filePath => {
  if (texts[filePath] === undefined) throw new RenameBlocked('unreadable');
  return { filePath, text: texts[filePath] };
});
const parsed = await getPlan(files);
assert.equal(parsed.targets.length, 4);
assert.equal(parsed.count, 11);
const changed = Object.fromEntries(parsed.targets.map(f => [f.filePath, f.spans.slice().reverse().reduce((s, span) =>
  s.slice(0,span.from) + next + s.slice(span.to), f.text)]));
assert.equal(changed[root], tex.replace('\\Fake}{\\cite{old:1}', '\\Fake}{\\cite{new.2026}')
  .replace(' old:1 ', ' new.2026 ').replace('2]{old:1}', '2]{new.2026}')
  .replace('  old:1}', '  new.2026}').replace('author*{old:1}', 'author*{new.2026}').replace('4]{old:1}', '4]{new.2026}'));
assert.equal(changed[bib], definitions.replace(' old:1 ,', ' new.2026 ,').replace('crossref = {old:1}', 'crossref = {new.2026}').replace('related = "old:1,', 'related = "new.2026,'));
assert.equal(changed['C:/x/chap/a.tex'], '\\citep{new.2026}');
assert.ok(!changed['C:/x/unrelated.tex']);
assert.throws(() => checkKey(parsed, old, 'JONES2022'), /duplicate/);
assert.throws(() => checkKey(parsed, old, 'other'), /duplicate/);
assert.throws(() => checkKey(parsed, old, 'bad }'), /invalid/);
checkKey(parsed, old, '胡2026');
for (const [source, reason] of [
  ['\\input{../secret}', /complex/], ['\\input{missing}', /unreadable/], ['\\input{\\file}', /complex/],
  ['\\cite{\\old}', /complex/], ['\\cite[missing{old:1}', /complex/],
  ['\\mycustomcite[page]{old:1}', /complex/], ['% !TeX root = ../book.tex\n\\cite{old:1}', /root/],
  ['\\bibitem{old:1}', /ambiguous/], ['\\bibliography{other}', /root/], ['\\cite{OLD:1}', /ambiguous/],
]) await assert.rejects(getPlan({...files,[root]:source}), reason);
await assert.rejects(getPlan(files, 'C:/x/../lib.bib'), /root/);
await assert.rejects(getPlan({...files, [bib]: definitions + '\n@article{old:1,title={Dup}}'}), /ambiguous/);
await assert.rejects(getPlan({...files, [bib]: '@article{old:1,title={oops}'}), /complex/);
const start = performance.now();
const large = await getPlan({...files, [root]: '\\cite{old:1}\n'.repeat(30000)});
assert.equal(large.count, 30003);
console.log('Cross-file key plan passed, 30k citations', (performance.now()-start).toFixed(2), 'ms');

// Real CodeMirror states with private buffers and a fake bridge that denies all writes.
const snap = text => {
  const state = EditorState.create({doc:text,extensions:[history()]});
  return {state, savedDoc:state.doc, currentVersion:0, scrollTop:0, scopeRange:null};
};
const fixture = async (mode) => {
  const child = 'C:/x/chap/a.tex';
  const db = {...files};
  const rootTab = { id:'1',filePath:root, lastKnownSha256:'hash', stateSnap:null };
  const childTab = { id:'2',filePath:child,lastKnownSha256:'hash',stateSnap:snap(files[child]) };
  childTab.stateSnap.state = childTab.stateSnap.state.update({changes:{from:0,insert:'private draft\n'}}).state;
  const editor = {
    live:snap(tex), createBufferSnapshot:snap, captureBufferState:() => editor.live,
    restoreBufferState:s => { editor.live = s; },
    view:{
      get state() { return editor.live.state; },
      dispatch(tx) {
        assert.equal(tx.startState, editor.live.state);
        editor.live = {...editor.live,state:tx.state};
        if (mode === 'dispatchError') throw Error('Reject');
      },
    },
  };
  let seq = 2;
  const host = {
    root, active:'1', buffers:[rootTab,childTab], editor, current:() => true, currentSha:() => 'hash',
    create:() => ({ id:String(++seq) }), stage() { if (mode === 'stageError') throw Error('Stage failed'); },
  };
  const rows = [];
  const elems = new Map();
  const el = () => ({focus(){}, append(row){rows.push(row);}, style:{}, value:''});
  const ui = {
    createModalShell(opts) {
      let open = true;
      return { box:{setAttribute() {}},backdrop:{style:{}},isOpen:()=>open, close:()=>{ open = false; opts.onClose(); } };
    },
    escHtml:s=>s, qs:(_,id)=>{const e=el();elems.set(id,e);return e;},
  };
  globalThis.document = { createElement: el };
  let io = 0;
  const bridge = {
    async invoke(op,{path,renameProjectDir}) {
      assert.equal(op,'file.read');
      assert.equal(renameProjectDir,'C:\\x');
      path = plan.slashPath(path);
      assert.ok(Object.hasOwn(db,path));
      return {ok:true,content:db[path],sha256:++io > 6 && mode === 'staleDisk' ? 'new' : 'hash'};
    },
  };
  const module = load('src/features/collaboration/bibRename.ts', {
    '../../bridge/nativeBridge':{bridge},
    '../../bridge/platform':{dirnamePath:()=> 'C:/x', IS_WINDOWS:true},
    '../../ui/dom':ui, '../../ui/i18n':{t:k=>k}, '../../editor/reviewExtension':{reviewStateField:{}},
    './bibRenamePlan':plan,
  });
  const response = module.renameBibliographyKey(host,bib,old,definitions);
  await new Promise(r=>setImmediate(r));
  const key=elems.get('#br-key'), ok=elems.get('#br-ok'), cancel=elems.get('#br-cancel');
  key.value=next;key.oninput();
  assert.equal(ok.disabled,false,elems.get('#br-status').textContent);
  if (mode === 'staleBuffer') childTab.stateSnap.state=childTab.stateSnap.state.update({changes:{from:0,insert:'!' }}).state;
  const before = childTab.stateSnap.state.doc.toString();
  await ok.onclick();
  if (mode === 'undo' || mode === 'commit') {
    assert.equal(host.buffers.length,4,elems.get('#br-status').textContent);
    assert.equal(editor.live.state.doc.toString(),changed[root]);
    assert.equal(childTab.stateSnap.state.doc.toString(),'private draft\n'+changed[child]);
    const book = host.buffers.find(b=>plan.slashPath(b.filePath)===bib);
    assert.equal(book.stateSnap.state.doc.toString(),changed[bib]);
    if (mode === 'commit') {
      await ok.onclick();
      assert.equal(await response,true);
      for(const tab of host.buffers) {
        const state = (tab.stateSnap ?? editor.live).state;
        let undone;
        assert.ok(undo({state,dispatch:tx=>{undone=tx.state.doc.toString();}}));
        assert.equal(undone,tab===childTab ? before : db[plan.slashPath(tab.filePath)]);
      }
      return;
    }
  }
  cancel.onclick();
  assert.equal(await response,false);
  assert.equal(host.buffers.length,2);
  assert.equal(editor.live.state.doc.toString(),tex);
  assert.equal(childTab.stateSnap.state.doc.toString(),before);
};
for (const mode of ['staleDisk','staleBuffer','dispatchError','stageError','undo','commit']) await fixture(mode);
console.log('Rename transaction passed, four buffers / dirty tab / per-file undo / group undo / stale disk / stale buffer / dispatch failure');
