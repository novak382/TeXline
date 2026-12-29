// Pure model QA. Exercises UI state against explicit page/source identities.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const code=readFileSync(new URL('../src/reader/organizeModel.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};
Function('exports',compiled)(exports);
const {OrganizerModel,parseRanges,formatRanges,indices,packSources,splitPlans}=exports;

assert.deepEqual(parseRanges(' １－３、 ５ ， 7-8 ',10),[[0,1,2],[4],[6,7]]);
assert.deepEqual(parseRanges('1,4–6,2',6),[[0],[3,4,5],[1]]);
assert.equal(formatRanges([0,2,3,4,6]),'1, 3–5, 7');
for (const spec of ['','3,','3-6,6','0','-1','1.2','2e2','8,8','2,3,2','1-99999999',
  '1--2','２－１','1-4;6–7','1\n2','  ','01-2,1','11','2-8,4-5']) {
  assert.equal(parseRanges(spec,10),undefined,spec);
}
assert.equal(parseRanges('1,2,3',3,2),undefined);
assert.equal(parseRanges('1-5000',5000)[0].length,5000);
assert.throws(()=>new OrganizerModel(0,[]),/limit/);
assert.throws(()=>new OrganizerModel(5001,[]),/limit/);

const pages=b=>b.pages.map(item=>item.page);
const board=new OrganizerModel(8,[1,2,4]);
assert.deepEqual(board.selected,[1,2,4]);
board.move(-1);
assert.deepEqual(pages(board),[2,3,1,5,4,6,7,8]);
assert.deepEqual(board.selected,[0,1,3]);
board.move(1);
assert.deepEqual(pages(board),indices(8,1));
assert.equal(board.changed,false);
const rotated=new OrganizerModel(3,[1]);
for(let i=0;i<4;i++) rotated.rotate(90);
assert.equal(rotated.changed,false);
rotated.undo();
assert.equal(rotated.changed,true);
rotated.redo();
assert.equal(rotated.changed,false);
board.undo();
assert.deepEqual(pages(board),[2,3,1,5,4,6,7,8]);
board.undo();
assert.equal(board.changed,false);
board.redo();
assert.deepEqual(pages(board),[2,3,1,5,4,6,7,8]);
board.rotate(-90);
assert.deepEqual(board.pages.map(x=>x.rotation),[270,270,0,270,0,0,0,0]);
assert.equal(board.canRedo,false);
board.rotate(90);
assert.ok(board.pages.every(p=>p.rotation===0));
board.remove();
assert.deepEqual(pages(board),[1,4,6,7,8]);
board.select(indices(5));board.remove();
assert.deepEqual(pages(board),[1,4,6,7,8]);
board.pick(1,false,false);
board.pick(3,true,false);
assert.deepEqual(board.selected,[1,2,3]);
board.pick(2,false,true);
assert.deepEqual(board.selected,[1,3]);
board.insertBefore(5);
assert.deepEqual(pages(board),[1,6,8,4,7]);
assert.deepEqual(board.selected,[3,4]);
board.insertBefore(0);
assert.deepEqual(pages(board),[4,7,1,6,8]);
board.insertBefore(1);
board.undo();
assert.deepEqual(pages(board),[1,6,8,4,7]);

const doc=new OrganizerModel(233,[155]);
const id=p=>p.map(group=>group.map(x=>x.page));
assert.deepEqual(id(splitPlans(doc.pages,'1-2,156,230-233',false)),[[1,2],[156],[230,231,232,233]]);
assert.deepEqual(splitPlans(doc.pages,'100',true).map(x=>x.length),[100,100,33]);
assert.equal(splitPlans(doc.pages,'4',true),undefined);
assert.equal(splitPlans(doc.pages,'0',true),undefined);
assert.equal(splitPlans(doc.pages,'1-233',false),undefined);
assert.equal(splitPlans(doc.pages,'1-5,4-7',false),undefined);
assert.equal(splitPlans(doc.pages,'233',true),undefined);
assert.equal(splitPlans(doc.pages,'1x',true),undefined);
assert.equal(splitPlans(doc.pages,'２０',true).length,12);
assert.equal(splitPlans(doc.pages,'５',true).length,47);
const a={name:'a.pdf'},b={name:'b.pdf'},c={name:'c.pdf'};
doc.append([{file:a,count:2},{file:b,count:3},{file:c,count:1}]);
assert.deepEqual(doc.selected,[233,234,235,236,237,238]);
doc.select([233,234]);doc.remove();
const subset=packSources([doc.pages.slice(233),doc.pages.slice(0,2)],doc.files);
assert.deepEqual(subset.others,[b,c]);
assert.deepEqual(subset.plans.map(group=>group.map(x=>x.source)),[[1,1,1,2],[0,0]]);
assert.deepEqual(id(subset.plans),[[1,2,3,1],[1,2]]);
assert.deepEqual(doc.pages.slice(233).map(x=>x.source),[1,1,1,2]);
assert.equal(doc.originalCount,237);
assert.deepEqual(doc.files,[b,c]);
const reordered=packSources([doc.pages.slice(-1),doc.pages.slice(233,234)],doc.files);
assert.deepEqual(reordered.others,[c,b]);
assert.deepEqual(reordered.plans.map(group=>group.map(x=>x.source)),[[1],[2]]);
assert.throws(()=>packSources([doc.pages],[]),/missing/);
doc.undo();doc.undo();
assert.equal(doc.files.length,0);
assert.deepEqual(doc.selected,[155]);
doc.redo();
assert.deepEqual(doc.files,[a,b,c]);
assert.equal(doc.originalCount,239);
doc.undo();
doc.append([{file:c,count:1}]);
assert.equal(doc.pages.at(-1).source,1);
assert.deepEqual(doc.files,[c]);
assert.equal(doc.canRedo,false);
assert.throws(()=>doc.append([{file:b,count:99999}]),/limit/);
assert.throws(()=>doc.append(Array.from({length:31},()=>({file:a,count:1}))),/limit/);
assert.deepEqual(doc.files,[c]);

const large=new OrganizerModel(5000,[4999]);
for(let i=0;i<80;i++)large.rotate(90);
let undoCount=0;
while(large.canUndo) {large.undo();undoCount++;}
assert.equal(undoCount,12);
assert.equal(large.pages.at(-1).rotation,0);

// Independent stable scatter oracle for multi-page drags into all possible gaps.
for(let n=2;n<=8;n++) for(let mask=1;mask<(1<<n);mask++) {
  const take=[],all=indices(n,1);
  for(let k=0;k<n;k++) if(mask>>k&1) take.push(k);
  const isTaken=x=>take.includes(x-1);
  const model=new OrganizerModel(n,take);
  assert.deepEqual(parseRanges(formatRanges(model.selected),n).flat(),take);
  for(let target=0;target<=n;target++) {
    const expected=[...all.filter(x=>!isTaken(x)&&x<=target),...all.filter(isTaken),...all.filter(x=>!isTaken(x)&&x>target)];
    model.insertBefore(target);
    assert.deepEqual(pages(model),expected);
    model.undo();
    assert.deepEqual(pages(model),all);
  }
}
console.log('PASS organizer ranges, selection, rotation, extraction, reordering, merge identities, custom and fixed splits, bounded undo/redo');
