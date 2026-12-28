import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';

function load(name) {
  const source=readFileSync(new URL('../../src/'+name+'.ts',import.meta.url),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports={};
  Function('exports',code)(exports);
  return exports;
}
const {cubicPath}=load('ui/paperGeometry');
const {layoutScene}=load('features/paperMap/layout');
assert.deepEqual(cubicPath('M1.5 2 h13 C16 2 20 8 31 8',5,3),[6.5,5,6.5,5,19.5,5,19.5,5,21,5,25,11,36,11]);
for (const p of ['M1 2 Z','M1 2 C','M0 0 HNaN','M0 0 H1e300','M0 0 h1 C1 1 1 1 1','M0 0 h1 <script>','M0 0 Q1 2 3 4']) {
  assert.equal(cubicPath(p,0,0),undefined);
}
const nodes = ['document','section','equation','reference','section','figure','table','section','footnote'].map((kind,i)=>({
  kind,id:String(i),startLine:i===2?137:i*32+1,endLine:i*32+30,filePath:'sample.tex',
  title:['Research','方法','x^2','园冶','Results','Canopy','Survey','Discussion','研究范围'][i],
  parentId:!i?undefined:String([1,4,7].includes(i)?0:i<4?1:i<7?4:7),
  label:'object:'+i,level:kind==='section'?1:0
}));
const edges=nodes.slice(1).map(n=>({from:n.parentId,to:n.id,kind:'contains',origin:'structure'}));
edges.push({from:'2',to:'5',kind:'ref',origin:'explicit'},{from:'2',to:'3',kind:'cite',origin:'explicit'});
let n=0;
for(const [w,h] of [[375,650],[788,951],[1296,732],[427,376]]) for (const level of ['overview','relations','source']) {
  for (const selected of nodes) {
    const plan=layoutScene({nodes,edges},selected,level,w,h,0);
    assert.ok(plan.wires.filter(w => w.primary).length <= 1, 'multiple foreground leads');
    for (const wire of plan.wires) {
      const points=cubicPath(wire.path,0,0);
      assert.ok(points,wire.path);
      if (wire.primary) {
        assert.deepEqual(points.slice(0,2),[plan.origin.x,plan.origin.y]);
        assert.deepEqual(points.slice(6,8),[plan.origin.x+13,plan.origin.y]);
      }
      n++;
    }
  }
}
console.log('PASS',n,'shared layout curves, continuous underline and unsupported-path fallback');
