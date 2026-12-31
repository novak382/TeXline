// Node integration test. In-process PDF.js parser, content streams and page matrices.
// The viewport DOM is a geometry harness. No UI or memory claims from this file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import ts from 'typescript';

const viewer = fs.readFileSync('src/pdf/pdfViewer.ts', 'utf8') + '\nexport { recordBreaks };';
const js = ts.transpileModule(viewer, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = {};
const win = { devicePixelRatio: 2, clearTimeout, removeEventListener(){}, setTimeout(fn, ms) {
  const id = setTimeout(fn, ms);
  if (ms > 1000) id.unref();
  return id;
} };
function group() {
  return { children:[], style:{}, appendChild(el) { this.children.push(el); },
    replaceChildren(frag) { this.children = frag.children; } };
}
const dom = { createElement:group, createDocumentFragment:group };
Function('exports', 'require', 'window', 'document', js)(mod, () => ({ IS_WINDOWS:true, getMaxHydratedPdfPages: () => 6 }), win, dom);
const { PdfViewerController, rotateReaderPoint, readerFitScale, captureGeometry,
  MAX_PAGE_CANVAS_PIXELS, computeCappedRenderDpr, foldPdfText, joinPdfText, recordBreaks } = mod;
const close = (x, y) => assert(Math.abs(x-y) < 1e-7, x + ' != ' + y);

const input = await PDFDocument.create();
const font = await input.embedFont(StandardFonts.Helvetica);
for (const angle of [0,90,180,270,0]) {
  const page = input.addPage([640, 900]);
  page.setCropBox(20, 50, 600, 800);
  page.setRotation(degrees(angle));
  if (input.getPageCount()===5) page.node.set(PDFName.of('UserUnit'),PDFNumber.of(2.5));
  page.drawText('outer sample\nboundary test.', {x:100, y:790, size:16, lineHeight:24, font});
}
const data = await input.save();
const doc = await getDocument({data, useSystemFonts:false, isEvalSupported:false,
  standardFontDataUrl:process.cwd().replaceAll('\\','/')+'/node_modules/pdfjs-dist/standard_fonts/'}).promise;
try {
  for (let i=1; i<=doc.numPages; i++) {
    const page = await doc.getPage(i);
    const original = page.getViewport({scale:1});
    if (i===5) assert.equal(original.width,1500);
    for (const angle of [0,90,180,270]) {
      const {cssVp, vp} = captureGeometry(page, 1.22, angle);
      for (const [x,y] of [[20,50],[620,850],[74.4,131.9]]) {
        const [ox,oy] = original.convertToViewportPoint(x,y);
        const [u,v] = rotateReaderPoint(ox/original.width,oy/original.height,angle);
        const [rx,ry] = cssVp.convertToViewportPoint(x,y);
        close(rx,u*cssVp.width); close(ry,v*cssVp.height);
        const [dx,dy] = vp.convertToViewportPoint(x,y);
        close(dx,u*vp.width); close(dy,v*vp.height);
        const undo = rotateReaderPoint(u,v,-angle);
        close(ox,undo[0]*original.width); close(oy,undo[1]*original.height);
      }
    }
    const lines = [], strings = [];
    for await (const chunk of recordBreaks(page,lines))
      for (const item of chunk.items) if ('str' in item) strings.push(item.str);
    for (const j of lines) strings[j]+='\n';
    const joined = joinPdfText((await page.getTextContent()).items);
    assert.equal(strings.join(''),joined);
    assert.equal(foldPdfText(joined),'outer sample boundary test.');
  }
  assert.equal(foldPdfText(joinPdfText([{str:'测'},{str:'',hasEOL:true},{str:'试'}])),'测试');
  const hits = [];
  const stage=group(), pages = Array.from({length:5},(_,j)=>({pageNum:j+1,
    wrap:{style:{},isConnected:true,offsetHeight:400,offsetTop:Math.floor(j/2)*412,querySelector:()=>null},
    widthPt:600,heightPt:800,canvas:{style:{}}}));
  const v=Object.assign(Object.create(PdfViewerController.prototype), {
    readerLayout:'facing', readerRotation:0, readerFocus:1, currentPath:'current',
    doc, pages, zoomStageEl:stage, pageCache:new Map(), renderToken:1, loadToken:0,
    findCache:{query:'',pages:[],idx:-1,total:0},findChars:0,findGen:0,findTextCache:new Map(),
    scrollEl:{scrollTop:0, clientHeight:470, clientWidth:1050, style:{},querySelectorAll:()=>[]},
    fitMode:'fitWidth',callbacks:{},goToPage:n=>hits.push(n),
  });
  // Metadata may differ from the first page. Enforce the actual aggregate
  // budget before starting any overlapping paint, even on mixed-size books.
  {
    let calls=0, active=0, peak=0, large=false, fail=false;
    const book={};
    const test=Object.assign(Object.create(PdfViewerController.prototype),{
      doc:book,renderToken:1,activeScale:1,inFlight:new WeakMap(),rasters:new Map(),
      pages:[1,2,3,4].map(pageNum=>({pageNum,hydrated:false})),
      getCachedPage:async (_d,p)=>({getViewport:()=>({width:400,height:p===2 && large?8000:600})}),
      async hydratePage(_doc,m) {
        calls++;peak=Math.max(peak,++active);
        await Promise.resolve();active--;
        if(fail && m.pageNum===2)throw Error('invalid stream');
      },
    });
    const run=()=>test.hydrateLanding(book,1,[1,2,3,4]);
    win.devicePixelRatio=1;
    test.inFlight.set(test.pages[0],{});await run();assert.equal(calls,0);
    test.inFlight.delete(test.pages[0]);
    await run();assert.equal(peak,3);assert.equal(calls,3);
    large=true;await run();assert.equal(calls,3);
    large=false;win.devicePixelRatio=2;await run();assert.equal(calls,3);
    win.devicePixelRatio=1;
    const stale=run();test.renderToken++;await stale;assert.equal(calls,3);
    test.renderToken=1;test.hydrateDirty=true;await run();assert.equal(calls,3);
    test.hydrateDirty=false;fail=true;await assert.rejects(run(),/invalid stream/);
    assert.equal(active,0);assert.equal(calls,6);
    win.devicePixelRatio=2;
  }
  // A prefetched raster must still scroll into view and acquire text on a find.
  const pending = {pageNum:5,hydrated:true,wrap:{offsetTop:824,offsetHeight:400}};
  const revealed=[];
  const lens=Object.assign(Object.create(PdfViewerController.prototype),{
    currentPath:'current',pages:[...pages.slice(0,4),pending],scrollEl:{scrollTop:0,clientHeight:470},
    callbacks:{},goToPage:(n,instant)=>revealed.push([n,instant]),applyFindSpanHighlights(){},
  });
  win.getSelection=()=>({isCollapsed:true});
  assert.equal(lens.needsInteraction(pending),false);
  lens.scrollEl.scrollTop=320;
  assert.equal(lens.needsInteraction(pending),true);
  lens.scrollEl.scrollTop=0;
  win.getSelection=()=>({isCollapsed:false});
  assert.equal(lens.needsInteraction(pending),true);
  win.getSelection=()=>null;
  lens.revealFindHit('boundary',5,0);
  assert.deepEqual(revealed,[[5,true]]);
  assert.equal(lens.needsInteraction(pending),true);
  v.arrangeReader();
  assert.deepEqual(stage.children.map(row=>row.children.length),[2,2,1]);
  await v.ensurePageGeometry(doc,pages[0],1);
  assert.deepEqual(pages.slice(0,2).map(p=>[p.widthPt,p.heightPt]),[[600,800],[800,600]]);
  close(pages[0].scale,pages[1].scale);
  assert.equal(pages[0].scale,(1050-48-13)/1400);
  v.activateReader(2);
  assert.equal(v.getCurrentPageNumber(),2);
  assert.deepEqual(v.getWindowPageOrder().order.slice(0,2),[2,1]);
  v.readerLayout='single';
  v.arrangeReader();
  v.activateReader(5);
  assert.deepEqual(pages.filter(p=>p.wrap.style.display!=='none').map(p=>p.pageNum),[5]);
  assert.deepEqual(v.getWindowPageOrder().order,[5]);
  v.scrollEl.scrollTop=0;
  v.scrollEl.scrollHeight=470;
  v.readerPageStep(-1);
  assert.equal(hits.at(-1),4);
  v.scrollEl.scrollTop=0;
  Object.assign(v,{wheelUntil:0,wheelDelta:0,lastEdge:0});
  const ev={deltaMode:0,deltaY:-2,deltaX:0,preventDefault(){}};
  const seen=hits.length;
  v.singlePageWheel(ev);
  assert.equal(hits.length,seen);
  v.singlePageWheel({...ev,deltaY:-100});
  assert.equal(hits.at(-1),4);
  v.singlePageWheel({...ev,deltaY:-100});
  assert.equal(hits.length,seen+1);
  assert.equal((await v.findText('sampleboundary')).matches,0);
  assert.equal((await v.findText('sample boundary')).matches,5);
  assert.deepEqual(v.readerMatches().map(g=>g.before),[0,1,2,3,4]);
  v.goToReaderHit(2);
  assert.equal(hits.at(-1),3);
  v.goToReaderHit(9);
  assert.equal(hits.at(-1),3);
  const runs=[], jumps=[];
  let busy=0, peak=0;
  const delay=ms=>new Promise(r=>setTimeout(r,ms));
  const probe=Object.assign(Object.create(PdfViewerController.prototype), {
    doc:{numPages:7},findGen:0,findChars:0,findTextCache:new Map(),findCache:{query:''},
    scrollEl:v.scrollEl,getCurrentPageNumber:()=>5,applyFindSpanHighlights(){},
    revealFindHit(needle,p,rank){jumps.push([needle,p,rank]);this.activeFindPage=p;this.activeFindRank=rank;},
    getCachedPage:async(_,p)=>({async getTextContent(){
      runs.push(p);peak=Math.max(peak,++busy);await delay(p===5?25:3);busy--;
      return {items:[{str:'x y '+p+(p===5?' y':'')}]};
    }})
  });
  const oldQuery=probe.findText('x');
  await delay(1);
  const replacement=probe.findText('y',-1);
  assert.equal((await oldQuery).cancelled,true);
  const answer=await replacement;
  assert.deepEqual(jumps,[['y',5,1]]);
  assert.equal(answer.currentIdx,6);
  assert.equal(answer.matches,8);
  assert.equal(peak,2);
  assert.equal(runs.filter(i=>i===5).length,1);
  assert.equal(probe.findReads.size,0);
  assert.deepEqual(probe.readerMatches().map(h=>h.page),[1,2,3,4,5,6,7]);
  probe.rememberPageText(5,'x');
  assert.equal(probe.findChars,[...probe.findTextCache.values()].join('').length);
  probe.dropPageText();
  const stale=probe.findText('new');
  await delay(1);
  probe.clearFindHighlights();probe.dropPageText();
  assert.ok((await stale).cancelled);
  assert.equal(probe.findChars,0);
  assert.equal(jumps.length,1);
  const split=Object.assign(Object.create(PdfViewerController.prototype),{
    loadToken:0, renderAllPages:async()=>{}, readerRotation:0,
  });
  assert.equal(await split.loadSharedFrom(v),true);
  assert.equal(split.getReaderDocument(),doc);
  assert.equal(split.borrowed,true);
  assert.equal(await split.loadSharedFrom(split),false);
  assert.equal(await split.loadReaderBytes(new Uint8Array(12)),false);
  const noop=()=>{};
  Object.assign(split,{
    cancelCandidate:noop, dropPageText:noop, clearSyncBox:noop, clearAiInspectionReticle:noop,
    nextRender:noop, cancelLoupe:noop, cancelPendingZoomGesture:noop, hideZoomHudNow:noop,
    scrollRaf:null, hydrateRaf:null, opticalStage:{destroy:noop}, linkPopover:{destroy:noop},
    cancelAllTextLayers:noop, ro:{disconnect:noop}, pageCache:new Map(), pages:[],
    scrollEl:{removeEventListener:noop,replaceChildren:noop},
  });
  split.destroy();
  assert.equal(split.getReaderDocument(),undefined);
  assert.equal((await v.getReaderDocument().getPage(5)).pageNumber,5);
  assert.equal((await doc.getPage(5)).destroyed,false);
} finally { await doc.destroy(); }

for (const [w,h] of [[110000,120000],[110000,100],[595,842],[4800,3800],[9000,19000]]) {
  const dpr = computeCappedRenderDpr(w,h,2);
  assert(Math.floor(w*dpr)*Math.floor(h*dpr) <= MAX_PAGE_CANVAS_PIXELS);
  assert(Math.max(w,h)*dpr<=16384);
  const s = readerFitScale(736,878,w,h,{widthPt:432,heightPt:764});
  assert(Math.round(s*w)+Math.round(s*432)+12<=736);
  assert(Math.round(s*Math.max(764,h))<=878);
}
console.log('PASS Reader PDF.js mixed /Rotate + crop + /UserUnit, 4 view turns, EOL and Han search, paired fit, single, document borrowing, oversized page limits');
