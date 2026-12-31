import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as commands from '@codemirror/commands';

// Use the real CM state, decorations, transaction filters and history. Only
// rendering and transport require the separate hidden-desktop exercise.
const src = fs.readFileSync('src/features/agent/liveWriting.ts','utf8');
const diff={};
Function('exports',ts.transpileModule(fs.readFileSync('src/features/collaboration/hunkDiff.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText)(diff);
const code = ts.transpileModule(src+'\nexport {layer,place,commit,Suggestion,Ink,receipt,edits};', {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText;
const api = {};
Function('exports','require',code)(api,key=>({
  '../collaboration/hunkDiff':diff,
  '@codemirror/state':state,'@codemirror/view':view,'@codemirror/commands':commands
}[key]||{}));
const {layer,place,commit,Suggestion,Ink}=api;
const {EditorState,Transaction}=state;
const doc='abcXYZdef';
function start(from=3,to=6,extensions=[]){
  const widget=new Suggestion({},()=>{},()=>{});
  const s=EditorState.create({doc,selection:{anchor:from,head:to},extensions:[commands.history(),layer,...extensions]});
  return s.update({effects:place.of({widget,from,to,ink:new Ink('draft',true),preserveSelection:false})}).state;
}
const slot=s=>s.field(layer).slot;
const change=(s,changes,spec={})=>s.update({changes,...spec}).state;
const type=from=>({from,insert:'!'});
for(let i=0;i<=doc.length;i++){
  const next=change(start(),type(i)), target=slot(next);
  if(i>3&&i<6)assert.equal(target,undefined);
  else{
    assert.equal(next.sliceDoc(target.from,target.to),'XYZ');
    assert.equal(next.field(layer).decorations.size,2);
  }
  const anchor=slot(change(start(3,3),type(i)));
  assert.equal(anchor?.from,i===3?undefined:i<3?4:3);
  for(let j=i+1;j<=doc.length;j++){
    const replaced=change(start(),{from:i,to:j,insert:'中文'});
    const mapped=slot(replaced);
    if(i<6&&j>3)assert.equal(mapped,undefined);
    else assert.equal(replaced.sliceDoc(mapped.from,mapped.to),'XYZ');
  }
}
assert.equal(slot(change(start(),type(0),{userEvent:'input.externalSync'})),undefined);
assert.equal(slot(change(start(),type(9),{annotations:Transaction.remote.of(true)})),undefined);
assert.equal(slot(change(start(),[type(0),type(4),type(9)])),undefined);
let s=start();
for(const delta of ['a','a\nb','a\nbc']){
  s=s.update({effects:place.of({...slot(s),ink:new Ink(delta,true)})}).state;
  assert.equal(s.doc.toString(),doc);
  assert.equal(commands.undoDepth(s),0);
}
s=change(s,[{from:0,insert:'中文\n'},type(8)],{selection:{anchor:1},userEvent:'input.type.compose'});
const edited=s.doc.toString(), target=slot(s);
assert.equal(s.sliceDoc(target.from,target.to),'XYZ');
s=s.update({effects:place.of(null)}).state;
s=commit(s,target,'α\r\nβ').state;
assert.equal(s.doc.toString(),edited.replace('XYZ','α\nβ'));
assert.equal(s.selection.main.head,1);
assert.equal(commands.undoDepth(s),2);
const editor={get state(){return s;},dispatch:tx=>{s=tx.state;}};
assert.ok(commands.undo(editor));
assert.equal(s.doc.toString(),edited);
assert.ok(commands.undo(editor));
assert.equal(s.doc.toString(),doc);
const moved=start().update({selection:{anchor:9,head:7}}).state;
const applied=commit(moved,slot(moved),'A').state;
assert.equal(applied.selection.main.anchor,7);
assert.equal(applied.selection.main.head,5);
const filtered=start(3,6,[EditorState.transactionFilter.of(tx=>tx.docChanged?[]:tx)]);
assert.equal(commit(filtered,slot(filtered),'blocked'),null);
const main=fs.readFileSync('src/main.ts','utf8');
const method=main.slice(main.indexOf('private syncActiveBufferMeta('),main.indexOf('public renderBufferTabs()'));
const js=ts.transpileModule('class App {'+method+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const app=Function(js+'; return new App();')();
let active=start();
const buffer={};
app.getActiveBuffer=()=>buffer;
app.endWriting=()=>{active=active.update({effects:place.of(null)}).state;};
app.editor={captureBufferState:()=>({state:active})};
app.syncActiveBufferMeta(false);
assert.ok(slot(active),'metadata update retains active session');
app.syncActiveBufferMeta(true);
assert.equal(slot(buffer.stateSnap.state),undefined,'tab snapshot cannot restore a stale projection');
assert.equal(buffer.stateSnap.state.doc.toString(),doc);
console.log('Live Writing passed: anchors, overlaps, remote sync, projection, selection, one-step undo, filters');

function applyTurn(before,after){
  let current=EditorState.create({doc:before,extensions:[commands.history(),api.receipt]});
  const view={get state(){return current;},dispatch:tx=>{current=tx.state;}};
  view.dispatch(commit(current,{from:0,to:current.doc.length,preserveSelection:true},after));
  assert.equal(current.doc.toString(),after);
  return view;
}
const before='A 12\n% untouched\nB 13',after='A 15\n% untouched\nB 22';
const live=applyTurn(before,after);
assert.equal(live.state.field(api.receipt).length,2);
live.dispatch(live.state.update({changes:[{from:0,insert:'前\n'},{from:7,insert:'🎓'},{from:after.length,insert:'后'}]}));
const mine=live.state.doc.toString();
assert.ok(api.withdrawWriting(live));
assert.equal(live.state.doc.toString(),mine.replace('15','12').replace('22','13'));
assert.ok(!api.withdrawWriting(live));
assert.ok(commands.undo(live));
assert.equal(live.state.doc.toString(),mine);
for(const spec of [
  {changes:{from:3,to:4,insert:'!'}},
  {changes:{from:after.length-1,insert:'!'}},
  {changes:{from:after.length-1,to:after.length}},
  {changes:type(0),userEvent:'input.externalSync'},
  {changes:type(0),annotations:Transaction.remote.of(true)}
]){
  const target=applyTurn(before,after);
  target.dispatch(target.state.update(spec));
  const changed=target.state;
  assert.ok(!api.withdrawWriting(target));
  assert.equal(target.state,changed);
}
const deletion=applyTurn('abc','ac');
deletion.dispatch(deletion.state.update({changes:type(1)}));
assert.ok(!api.withdrawWriting(deletion));
const huge=applyTurn('x'.repeat(270000),'b');
assert.ok(!api.lastWriting(huge));
let seed=2048;
function next(){seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed;}
const random=()=>Array.from({length:next()%38},()=>['%',' ', '文','α','😀','😁','\n','\\','{','}'][next()%10]).join('');
for(let n=0;n<700;n++){
  const a=random(), b=random();
  if(a===b)continue;
  const target=applyTurn(a,b);
  for(const e of api.edits(a,b))assert.equal(e.insert.isWellFormed(),true);
  assert.ok(api.withdrawWriting(target));
  assert.equal(target.state.doc.toString(),a);
}
console.log('Live Writing 2 passed: selective undo, touched and stale ranges, capped history, randomized Unicode');

// Whole-block revisions follow their target but must never include intervening manual work.
const again=applyTurn(before,after);
assert.deepEqual(api.lastWriting(again).block,{from:0,to:after.length});
again.dispatch(again.state.update({changes:{from:0,insert:'中文\n'}}));
assert.deepEqual(api.lastWriting(again).block,{from:3,to:3+after.length});
again.dispatch(again.state.update({changes:{from:10,insert:'*'}}));
assert.equal(api.lastWriting(again).block,undefined);
assert.ok(api.withdrawWriting(again));
assert.equal(again.state.doc.toString(),'中文\nA 12\n% *untouched\nB 13');
const bounded=applyTurn('x','A'.repeat(24577));
assert.ok(api.lastWriting(bounded));
assert.equal(api.lastWriting(bounded).block,undefined);
console.log('Revision context passed: bounded target, unrelated edits and safe withdrawal');

function guardModule(path, modules={}) {
  const api={};
  const body=ts.transpileModule(fs.readFileSync(path,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText;
  Function('exports','require',body)(api,key=>modules[key]);
  return api;
}
const {safeDirectEdit}=guardModule('src/features/agent/writingFidelity.ts',{
  '../paperMap/texScan':guardModule('src/features/paperMap/texScan.ts')
});
const sample=String.raw`See \eqref{eq:a} and \citep[pp.~3--4]{a,b}.
\begin{align}x&=0\label{eq:a}\end{align}% preserve
`;
assert.ok(safeDirectEdit(sample,sample.replace('See','参见').replace('0','\\frac{1}{2}')));
assert.ok(safeDirectEdit('A','Test \\$ and \\% and $1+\\{x\\}$ 中文 🌱'));
assert.ok(safeDirectEdit('','\\[a+\\frac12\\]'));
for(const bad of [sample.replace('eq:a','eq:b'),sample.replace('{a,b}','{b}'),
  sample.replace('% preserve',''),sample.replace('end{align}','end{array}'),
  sample.replace('label{eq:a}','label{eq:d}'),sample.replace('pp.~3','pp.~5'),
  ...['\\input{other}','\\write18{test}','\\begin{align}','\\cite{key}','$$','\\[x\\)',
    '$x','} {','\u0000','\udfff','```tex```'].map(x=>sample+x)]){
  assert.equal(safeDirectEdit(sample,bad),false,bad);
}
console.log('Direct edit protection passed');
