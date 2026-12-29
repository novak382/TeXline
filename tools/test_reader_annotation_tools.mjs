import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const src = fs.readFileSync('src/reader/annotationTools.ts', 'utf8');
const js = ts.transpileModule(src, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const api = {};
Function('exports','require',js)(api,()=>({}));
const { inkPoint, inkBox, inkGroups, InkHistory, inkHit } = api;

for (const [degree, xy, box] of [
  [0, [0.2,0.3], [0.2,0.3,0.4,0.1]],
  [90,[0.7,0.2], [0.6,0.2,0.1,0.4]],
  [180,[0.8,0.7], [0.4,0.6,0.4,0.1]],
  [270,[0.3,0.8], [0.3,0.4,0.1,0.4]],
]) {
  const approx = (a,b)=>assert(a.every((v,i)=>Math.abs(v-b[i])<1e-6),JSON.stringify({a,b}));
  approx(inkPoint([.2,.3],degree),xy);
  approx(inkBox([.2,.3,.4,.1],degree),box);
  approx(inkBox(box,-degree),[.2,.3,.4,.1]);
}
const clip = {page:1,end:2,text:'甲A\n乙',boxes:[[1,.02,.5,.4,.1],[1,.1,.7,.08,.1],[2,.1,.1,.7,.1]]};
const grouped=inkGroups(clip,90,'underline','#2f66ff');
assert.equal(grouped.length,2);
assert.deepEqual(grouped.map(m=>m.page), [1,2]);
assert.equal(grouped[0].boxes.length,2);
assert(Math.abs(grouped[0].boxes[0][0]-.5)<1e-6);
assert(Math.abs(grouped[0].boxes[0][1]-.58)<1e-6);
const one=grouped[0], two=grouped[1];
assert(inkHit(one,[.55,.63],500,800));
assert(!inkHit(one,[.7,.01],500,800));
const line={...one,kind:'ink',points:[[0,0],[1,1]],width:2};
assert(inkHit(line,[.5,.5],500,800));
assert(!inkHit(line,[.5,.55],500,800));
const tap={...line,points:[[.2,.8],[.2,.8]]};
assert(inkHit(tap,[.202,.801],500,800));
assert(!inkHit(tap,[.3,.8],500,800));
const pageText=new Map([[1,'甲A'],[2,'乙']]);
const excerpts=inkGroups(clip,270,'strike','#e34b54',pageText);
assert.deepEqual(excerpts.map(m=>m.text),['甲A','乙']);
const boundary=inkGroups({page:4,end:4,text:'x',boxes:[[4,.9,0,.100001,.02]]},90,'highlight','#159c71');
assert.deepEqual(boundary[0].boxes,[[0,0,.02,.1]]);

let saved=null, fail=false;
const store = {read:()=>saved, write:s=>{if(fail)throw Error('full');saved=s}};
const warnings = [];
const create = ()=>new InkHistory(store,()=>20,key=>warnings.push(key));
const a=create(), b=create();
assert(a.commit(grouped));
assert(!b.commit([one])); // stale, don't trample
assert(b.reload());
assert(!b.canUndo()); // remote changes do not inherit local history
assert.deepEqual(b.list(),grouped);
assert.equal(create().list().length,2);
assert(a.undo());
assert.equal(create().list().length,0);
assert(a.redo()); // cross-page gesture = one transaction
assert.equal(create().list().length,2);
const raw=saved;
fail=true;
assert(!a.undo());
assert.equal(a.list().length,2);
assert.equal(saved,raw);
fail=false;
assert(a.undo());
assert(a.commit([two]));
assert(!a.redo()); // branch after undo
assert(a.importMarks([one]));
assert.equal(a.list().length,2); // import retains local edits
assert(a.commit([]));
assert(create().hasImported()); // empty is intentional
assert.equal(create().list().length,0);
assert(!a.importMarks([one])); // cannot resurrect removed exported marks
assert(a.undo());
assert.deepEqual(a.list(),[one,two]);
assert(a.hasImported());
assert(a.redo());
assert(a.hasImported());

const c=create();
assert(!c.commit([one,one]));
assert(!c.commit([{...one,page:0}]));
assert(!c.commit([{...one,boxes:[[.7,.9,.7,.1]]}]));
assert(!c.commit([{...one,color:'url(bad)'}]));
assert(!c.commit([{...one,kind:'ink',points:[[NaN,1],[0,1]]}]));
assert(!c.commit([{...one,kind:'text',text:'a'.repeat(10000)}]));
assert(!c.commit([{...one,page:21}]));
assert(!c.commit([{...one,kind:'ink',points:Array(4097).fill([.1,.1])}]));
assert(!c.commit([{...one,id:'unsafe]'}]));
assert(!c.commit([{...one,width:.05}]));
assert(!c.commit(Array.from({length:641},(_,i)=>({...one,id:'m'+i}))));
assert.equal(c.list().length,0);
saved='{bad';
const broken=create();
assert(!broken.commit([one]));
assert.equal(saved,'{bad');
assert(warnings.length>1);
saved=null;
const many=create();
for(let i=0;i<86;i++)assert(many.commit([{...one,text:String(i)}]));
let count=0;
while(many.undo())count++;
assert(count>=1&&count<=64);
const types=['highlight','underline','strike','text','note','ink'];
const six=types.map((kind,i)=>({...kind==='ink'?line:one,id:'mark.'+i,kind,text:'中文、x²\n' + kind}));
assert(many.commit(six));
const reopened=create();
assert.deepEqual(reopened.list(),six);
const recolored=six.map((m,i)=>i===4?{...m,color:'#159c71'}:m);
assert(reopened.commit(recolored));
assert(reopened.undo());
assert.deepEqual(create().list(),six);
assert(reopened.redo());
assert.deepEqual(create().list(),recolored);
assert(many.reload());
assert(!many.canUndo());
assert(!many.canRedo());
many.destroy();
assert.deepEqual(many.list(),[]);
assert.deepEqual(create().list(),recolored);
console.log('Reader annotation geometry, transactions, conflicts, import, invalid records, rollback and history bounds passed');
