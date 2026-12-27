// Source anchors and Reading Trail adversarial fixtures. Expectations are marked by hand.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as cm from '@codemirror/state';

const file = name => readFileSync(new URL('../src/' + name + '.ts', import.meta.url), 'utf8');
function moduleText(code, exports = {}, deps = {}) {
  const compiled = ts.transpileModule(code, {compilerOptions:{target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}});
  Function('exports','require',compiled.outputText)(exports, key => {
    assert(Object.hasOwn(deps, key), 'unknown dependency ' + key);
    return deps[key];
  });
  return exports;
}
const writing = moduleText(file('features/collaboration/writingPosition'));
const {lineAnchor, relocateLines} = writing;
const {ReadingHistory, readingPoint} = moduleText(file('features/article/readingHistory'), {}, {
  '@codemirror/state': cm, '../collaboration/writingPosition': writing
});
const {WorkspaceMemoryManager} = moduleText(file('features/collaboration/workspaceMemory'));
const src = (...lines) => cm.Text.of(lines);
const check = (title, got, target) => {
  console.log(JSON.stringify({title, target, got}));
  try { assert.deepEqual(got, target); } catch { process.exitCode = 1; }
};

const d = src('begin','left','original','right','more','stuff','tail');
const moved = src('begin','left','new text','right','more','stuff','original','tail');
check('rewrite line 3 then transplant old text to 7', relocateLines(moved, lineAnchor(d,3)), [3]);
const repeated = src('a','b','c','a','b','c');
check('identical contexts cannot choose', relocateLines(repeated, lineAnchor(repeated,2)), [0]);
check('same sentence, unrelated project fragment', relocateLines(src('other','deep','original','content'), lineAnchor(d,3)), [0]);
check('rewrite after 420 Chinese lines', relocateLines(src(...Array(420).fill('中文'),...moved.toString().split('\n')), lineAnchor(d,3)), [423]);
const chapter = src('\\section{甲}','left','foo','right','\\section{乙}','left','foo','right');
const topology = { filePath:'C:\\project\\work.tex', sections: [
  {title:'甲',line:1,endLine:4,level:1,filePath:'C:\\project\\work.tex'},
  {title:'乙',line:5,endLine:8,level:1,filePath:'C:\\project\\work.tex'}
] };
const contextual = writing.relocateWithStructure ?? ((doc, _context, ...tokens)=>relocateLines(doc, ...tokens));
check('duplicate sentence with different chapter identity', contextual(chapter, topology, lineAnchor(chapter,7,topology)), [7]);
check('same paper name but different project', contextual(chapter, {...topology, filePath:'C:\\other\\work.tex'},lineAnchor(chapter,7,topology)), [0]);
const state = cm.EditorState.create({doc:d, selection:cm.EditorSelection.single(d.line(3).to - 2, d.line(3).from + 1)});
function point(buffer='work', current=state, pin=null) {
  const editor={view:{state:current,scrollDOM:{scrollTop:11,scrollLeft:0,clientWidth:624},
    documentPadding:{top:0},lineBlockAtHeight:()=>({from:0,top:0})},isPreambleFolded:()=>false};
  return readingPoint(editor, buffer, null, pin);
}
const movedProof = src('other','next','appendix','left','original','right','end');
const history = new ReadingHistory();
history.remember(point());
history.remap('work',state.update({changes:{from:0,to:d.length,insert:movedProof}}));
let dest;
await history.travel(-1,point('other'),async p=>{dest=p.selection.main;return true});
check('reverse selection after whole proof moved to appendix', dest ? [dest.anchor, dest.head] : [], [movedProof.line(5).to - 2, movedProof.line(5).from + 1]);
let writes=0;
const store = new WorkspaceMemoryManager({async invoke(name) {
  if (name === 'store.readJson') return {exists:false,status:'missing'};
  if (name === 'store.writeJson' && ++writes === 1) throw Error('simulated lock');
}});
store.patch('a.tex',{cursorLine:3});
await store.flush();
await store.flush();
check('retry history snapshot after temporary write failure',writes,2);

const spaced = src('heading','','中文段落','','conclusion');
check('paragraph between blank lines', relocateLines(src('abstract','heading','','中文段落','','conclusion'),lineAnchor(spaced,3)),[4]);
const label = 'eq:curvature';
const obj = { filePath:topology.filePath, objects:[
  {filePath:topology.filePath, label, startLine:2,endLine:4}
] };
const relocatedObj = { filePath:topology.filePath, objects:[
  {filePath:topology.filePath, label, startLine:4, endLine:6}
] };
const shiftedEquation = src('appendix','other','','\\begin{equation}', 'original','\\end{equation}');
check('unique object, exact row, changed surrounding lines', contextual(shiftedEquation,relocatedObj,lineAnchor(d,3,obj)), [5]);
check('path slashes and Windows case', contextual(chapter,{...topology,filePath:'c:/PROJECT/work.TEX'},lineAnchor(chapter,7,topology)),[7]);
check('changed label with stable body',contextual(d,{filePath:topology.filePath,objects:[{...obj.objects[0],label:'eq:changed'}]},lineAnchor(d,3,obj)),[3]);
const migrated = src('begin','left','rewritten','right','appendix','left','original','right');
const copiedBlock = { filePath:topology.filePath, objects:[
  ...obj.objects, {filePath:topology.filePath,label:'eq:copy',startLine:6,endLine:8}
]};
check('old three-line block copied under a different equation key', contextual(migrated,copiedBlock,lineAnchor(d,3,obj)), [3]);
check('moved key with both neighbours and a rewritten centre', contextual(
  src('begin','left','original','right','appendix','left','rewritten','right'),
  {...copiedBlock,objects:copiedBlock.objects.map((v,i) => ({...v,label:i ? label : 'eq:copy'}))},lineAnchor(d,3,obj)), [7]);
const marker = lineAnchor(d,3,obj);
check('source text and labels are not persisted in anchor',marker.includes('original')||marker.includes(label)||marker.length>144,false);

const atStart = cm.EditorState.create({doc:d, selection:cm.EditorSelection.single(d.line(3).from)});
const insertionHistory = new ReadingHistory(), prefix='前言\n'.repeat(405);
insertionHistory.remember(point('work',atStart));
insertionHistory.remap('work', atStart.update({changes:{from:d.line(3).from,insert:prefix}}));
let inserted;
await insertionHistory.travel(-1,point('away'),async p=>{inserted=p.selection.main.head;return true});
check('insertion exactly at column 0 follows the original line',inserted,d.line(3).from+prefix.length);
const appText = file('main');
const methods = appText.slice(appText.indexOf('  private restoreWritingPosition('),appText.indexOf('  private renderResume('));
const {Resume} = moduleText("const mapKey = (p:string) => p.toLowerCase(); const {relocateWithStructure,relocateLines}=require('writing'); export class Resume {\n"+methods+"\n}", {}, {writing});
function resume(source,state) {
  const visits=[];
  const app=Object.assign(new Resume(), {
    currentFilePath:topology.filePath, docGeneration:6, lastKnownSha256:'disk', focusMode:true,
    editor:{view:{state:{doc:source}}, setCursorPosition(...args){visits.push(args)},jumpToLine(){},getCurrentLineCol(){return {line:1}}},
    writingStructure(){return {filePath:this.currentFilePath}}
  });
  app.restoreWritingPosition({filePath:topology.filePath, cursorLine:3, cursorCol:2, sourceSha:'old', ...state}, 6);
  return visits;
}
check('restore must not fall back to stale line on ambiguity',resume(repeated,{cursorAnchor:lineAnchor(repeated,2)}),[]);
check('discarded dirty buffer cannot supply a position for equal disk hash',
  resume(repeated,{snapshotDirty:true,sourceSha:'disk',cursorAnchor:lineAnchor(d,3)}),[]);
check('explicit old filename after split or rename', resume(d,{filePath:'moved.tex',sourceSha:'disk'}),[]);
check('unchanged bytes keep exact saved position', resume(d,{sourceSha:'disk'}), [[3,2]]);
check('external rewrite keeps context in editor', resume(moved,{cursorAnchor:lineAnchor(d,3)}), [[3,2]]);

const pinText = file('features/article/pinnedRefPanel');
const matchSource = pinText.slice(pinText.indexOf('  public matchTheorem('),pinText.indexOf('  public setAuxLabels('));
const {Pin} = moduleText("export class Pin {\n"+matchSource+"\n}");
const pinned = Object.assign(new Pin(), {target:{filePath:'A.tex',label:'main',startLine:5}});
const theorem={filePath:'A.tex', label:'main',startLine:11};
check('deleted object cannot rebind in another file',pinned.matchTheorem([{...theorem,filePath:'B.tex'}]),null);
check('duplicate labels are unresolved',pinned.matchTheorem([theorem,{...theorem,startLine:20}]), null);
check('moved unique label',pinned.matchTheorem([theorem]),theorem);

const disk={revision:0,data:undefined};
const bridge = { async invoke(method,params){
  if(method==='store.readJson') return disk.revision ?
    {exists:true,status:'ok',data:structuredClone(disk.data),sha256:String(disk.revision)} :
    {exists:false,status:'missing'};
  if(method==='store.writeJson'){
    if(params.expectedSha256 && params.expectedSha256!==(disk.revision?String(disk.revision):'__ABSENT__'))
      throw Error('Store file changed concurrently');
    disk.data=structuredClone(params.data);disk.revision++;
    return {ok:true};
  }
  throw Error('Unexpected bridge method');
}};
const windowOne = new WorkspaceMemoryManager(bridge), windowTwo = new WorkspaceMemoryManager(bridge);
await windowOne.load(); await windowTwo.load();
windowOne.patch('A.tex',{cursorLine:14,snapshotDirty:true});
windowTwo.patch('B.tex',{cursorLine:33});
await windowOne.flush();await windowTwo.flush();
windowTwo.patch('A.tex',{pdfPage:5});
await windowTwo.flush();
const reboot = new WorkspaceMemoryManager(bridge);
await reboot.load();
check('stale windows must not erase unrelated projects',[reboot.get('A.tex')?.cursorLine,reboot.get('A.tex')?.pdfPage,reboot.get('B.tex')?.cursorLine],[14,5,33]);
check('dirty flag persists',reboot.get('A.tex')?.snapshotDirty,true);
const busy = new WorkspaceMemoryManager({async invoke(method,params){
  if (method==='store.readJson') return {exists:true,status:'parse_error'};
  throw Error('Unexpected write');
}});
busy.patch('work.tex',{cursorLine:9}); await busy.flush();
check('damaged store retains local position in memory',busy.get('work.tex').cursorLine,9);

const long = cm.Text.of(Array.from({length:100000},(_,n)=>'行 '+n+'，中文段落及 English text'));
const longStart=cm.EditorState.create({doc:long,selection:cm.EditorSelection.single(long.line(73001).from+1)});
const longAfter=long.replace(0,0,cm.Text.of([...Array(501).fill('摘要'),'']));
const longHistory=new ReadingHistory(); longHistory.remember(point('work',longStart));
const tx=longStart.update({changes:{from:0,to:long.length,insert:longAfter}});
const tick=performance.now();
longHistory.remap('work',tx);
const editMs=performance.now()-tick, stamp=performance.now();
let longPos=-1;
await longHistory.travel(-1,point('away'),async p=>{longPos=p.selection.main.head;return true},()=>longAfter);
check('100k lazy whole-document recovery',longPos,longAfter.line(73502).from+1);
console.log(JSON.stringify({rewriteEditMs:editMs,lazyJumpMs:performance.now()-stamp}));

const inPlace = new ReadingHistory();
const changedSelection=point();
inPlace.remember(changedSelection);
inPlace.remap('work',state.update({changes:{from:0,to:d.length,insert:moved}}));
let changed;
await inPlace.travel(-1,point('away'),async p=>{changed=p.selection.main;return true},()=>moved);
check('stale range collapses before typing after external rewrite',
  changed ? [changed.empty,moved.lineAt(changed.head).number] : null,[true,3]);

const grouped = new ReadingHistory();
for (let n=0;n<64;n++) {
  const from=long.line(460+n).from;
  const initial=cm.EditorState.create({doc:long,selection:cm.EditorSelection.single(from + 2)});
  grouped.remember(point('work',initial));
}
const batch=performance.now();
grouped.remap('work',tx);
const batchEdit=performance.now()-batch, batchStart=performance.now();
let loc=point('other'), resolutionCalls=0;
const recovered=[];
for(let n=0;n<64;n++) await grouped.travel(-1,loc,async p=>{
  recovered.push(longAfter.lineAt(p.selection.main.head).number);
  loc=p;
  return true;
},()=>{resolutionCalls++;return longAfter});
check('100k grouped trail resolves once', [resolutionCalls,recovered.length,recovered[0],recovered[63]], [1,64,1024,961]);
console.log(JSON.stringify({batchEditMs:batchEdit,batchJumpMs:performance.now()-batchStart}));

let unlocked=false,attempts=0;
const protectedStore = new WorkspaceMemoryManager({async invoke(name,params) {
  if(name==='store.readJson') return unlocked?{exists:false,status:'missing'}:{exists:true,status:'parse_error'};
  attempts++; return {ok:true};
}});
protectedStore.patch('broken.tex',{cursorLine:6});await protectedStore.flush();
check('corrupt store not overwritten',attempts,0);
unlocked=true; await protectedStore.flush();
check('deferred location survives lock',attempts,1);
const third = new WorkspaceMemoryManager(bridge), fourth = new WorkspaceMemoryManager(bridge);
third.patch('C.tex',{cursorLine:5}); fourth.patch('D.tex',{cursorLine:19});
await Promise.all([third.flush(), fourth.flush()]);
const restarted = new WorkspaceMemoryManager(bridge);
await restarted.load();
check('simultaneous compare-and-swap across projects',
  [restarted.get('C.tex')?.cursorLine,restarted.get('D.tex')?.cursorLine],[5,19]);

// Unchanged endpoints alone do not authorize reselecting new interior text.
const range = cm.EditorState.create({doc:d, selection:cm.EditorSelection.single(d.line(2).from,d.line(5).to)});
const rangeHistory = new ReadingHistory();
rangeHistory.remember(point('work',range));
rangeHistory.remap('work',range.update({changes:{from:0,to:d.length,insert:moved}}));
let staleRange;
await rangeHistory.travel(-1,point('other'),async p=>{staleRange=p.selection.main;return true},()=>moved);
check('changed selection interior',staleRange?.empty,true);
