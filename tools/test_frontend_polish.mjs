import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function load(file) {
  const src = fs.readFileSync('src/'+file+'.ts','utf8');
  const js = ts.transpileModule(src, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports = {};
  const win = {clearTimeout,setTimeout:(f,n)=>n<1000?setTimeout(f,n):setTimeout(f,n).unref()};
  Function('exports','require','window',js)(exports,()=>({getMaxHydratedPdfPages:()=>6}),win);
  return exports;
}

const {parsePageNumber} = load('ui/pdfReadingDock');
for (const n of ['1e1','3.1','+1','0xA','1/2','4foo','','-0','0','12 3','200','①','²','1\n2'])
  assert.equal(parsePageNumber(n,156),undefined,n);
assert.equal(parsePageNumber('  １５６  ',156),156);
assert.equal(parsePageNumber('0002',4),2);
assert.equal(parsePageNumber('１',0),undefined);

const {matchCommands} = load('ui/paletteResults');
const commands = [
  {label:'Open PDF',keywords:'reader pdf open'},
  {label:'Reader',keywords:'pdf'},
  {label:'PDF Reader',keywords:'viewer',shortcut:'Ctrl+R'},
  {label:'资料/第一章.tex',keywords:'source'},
];
assert.deepEqual(matchCommands(commands,'ＰＤＦ Reader'),[commands[2],commands[0],commands[1]]);
assert.deepEqual(matchCommands(commands,'ctrl+R'),[commands[2]]);
assert.deepEqual(matchCommands(commands,'资料\\第一章'),[commands[3]]);
assert.deepEqual(matchCommands(commands,'  '),commands);
console.log('Page validation and palette passed');

const {bufferDirectories} = load('ui/bufferLabels');
const examples = ['D:\\手稿\\A\\tex\\main.tex', 'D:/手稿/B/tex/main.tex','C:/手稿/b/tex/MAIN.tex',
  'D:/pdf/other.tex','D:/results/main.tex',''];
const dirs = bufferDirectories(examples.map(filePath=>({filePath})));
assert.deepEqual(examples.map(path=>dirs.get(path)),['A/tex/','D:/手稿/B/tex/','C:/手稿/b/tex/',undefined,'results/',undefined]);
console.log('Minimal directory disambiguation passed');

const {PdfViewerController} = load('pdf/pdfViewer');
function fixture(texts) {
  const reads = [], jumps = [];
  const v = Object.assign(Object.create(PdfViewerController.prototype), {
    doc:{numPages:texts.length,async getPage(p) {
      return {async getTextContent() {
        reads.push(p);
        await new Promise(f=>setTimeout(f,1));
        return {items:[{str:texts[p-1]}]};
      }};
    }},
    findCache:{query:'',pages:[],idx:-1,total:0}, findChars:0, findGen:0,
    pageCache:new Map(), findTextCache:new Map(), pages:[], getCurrentPageNumber:()=>2,
    goToPage:n=>jumps.push(n), scrollEl:{querySelectorAll:()=>[]},
  });
  return {v,reads,jumps};
}
const pages = ['one term','term and term','no','term','term term'];
{
  const {v,reads} = fixture(pages);
  const sequence = [v.findText('TERM'),v.findText('term'),v.findText('Term'),v.findText('term',-1)];
  const first = (await Promise.all(sequence)).at(-1);
  assert.deepEqual([first.matches,first.currentIdx,first.currentPage],[6,3,2],'rapid Next / Next / Previous lost a step');
  assert.equal(reads.length,5,'single extraction per page');
  const next = await v.findText('term');
  assert.equal(next.currentIdx,4);
  assert.equal(next.currentPage,4);
  assert.equal(reads.length,5);
}
{
  const {v,reads} = fixture(pages);
  const p = v.findText('term', -1);
  const backwards = Array.from({length:9},()=>v.findText('term',-1));
  await p;
  assert.equal((await Promise.all(backwards)).at(-1).currentIdx,6,'reverse wrap');
  assert.equal(reads.length,5);
}
{
  const {v,reads,jumps} = fixture(pages);
  let didQueue = false, pending;
  const first = v.findText('term',1,hits=>{
    if (!didQueue && hits) { didQueue=true; pending=v.findText('term',1); }
  });
  await first;
  assert.equal((await pending).currentIdx,3);
  assert.deepEqual(reads,[2,3,4,5,1]);
  v.clearFindHighlights();
  v.dropPageText(); // Force an asynchronous scan so the second query can interrupt it.
  const cancelled = v.findText('one');
  const fresh = await v.findText('no');
  assert.equal((await cancelled).cancelled, true);
  assert.equal(fresh.currentPage,3);
  assert.equal(jumps.at(-1),3);
}
{
  const {v} = fixture(pages);
  const pending = v.findText('term',1);
  v.clearFindHighlights();
  assert.equal((await pending).cancelled,true);
  assert.equal(v.findCache.total,0);
  assert.equal((await v.findText('zz')).matches,0);
}
{
  const {v} = fixture(['unrelated','图 论 efﬁcient','图论']);
  assert.equal((await v.findText('图论')).matches,2);
  assert.equal((await v.findText('efficient')).matches,1);
}
console.log('Concurrent PDF navigation, cancellation, Chinese and ligature search passed');
