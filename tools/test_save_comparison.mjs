import assert from 'node:assert/strict';
import {EditorState,Text} from '@codemirror/state';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const api={};
Function('exports',ts.transpileModule(readFileSync('src/editor/saveComparison.ts','utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText)(api);
const check=new api.SaveComparison();
let seed=37219;
const pick=n=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)%n;
let state=EditorState.create({doc:'é $\\alpha$ 引用 👩‍🔬\n'.repeat(256)}),saved=state.doc;
let ref=saved.toString();
function change(changes){
  const tx=state.update({changes});
  let lo=tx.newDoc.length,hi=0;
  tx.changes.iterChangedRanges((_a,_b,c,d)=>{lo=Math.min(lo,c);hi=Math.max(hi,d)});
  if(tx.docChanged)check.observe(state.doc,tx.newDoc,saved,lo,hi);
  state=tx.state;
  for(let k=0;k<2;k++)assert.equal(check.dirty(state.doc,saved),state.doc.toString()!==ref);
}
for(let j=0;j<4500;j++){
  if(j%17===0){saved=state.doc;ref=saved.toString();}
  const old=state.doc,pos=pick(old.length+1),val=['','\\','文','aa','{x}','\n','🏁'][pick(7)];
  const end=Math.min(old.length,pos+pick(5));
  change([{from:pos,to:end,insert:val}]);
  if(j%3===0)change([{from:pos,to:pos+val.length,insert:old.sliceString(pos,end)}]);
  if(j%11===0)change([{from:0,insert:'x'},{from:state.doc.length,insert:'z'}]);
  if(j%29===0){saved=old;ref=old.toString();}
  if(j%53===0){
    const restored=Text.of(['x'+ref.slice(1).split('\n')[0],...ref.split('\n').slice(1)]);
    assert.equal(check.dirty(restored,saved),restored.toString()!==ref);
    assert.equal(check.dirty(restored,null),true);
  }
}
const large=Text.of(Array(100000).fill('Long test 中文'));
const trial=new api.SaveComparison(),edit=large.replace(100020,100021,Text.of(['z']));
trial.observe(large,edit,large,100020,100021);
assert.ok(trial.dirty(edit,large));
const undo=edit.replace(100020,100021,large.slice(100020,100021));
trial.observe(edit,undo,large,100020,100021);
assert.equal(trial.dirty(undo,large),false);
assert.equal(trial.dirty(undo,edit),true);
console.log('PASS save points, Unicode, 4500 mixed edits, inverse edits, async saves and independent snapshots');
