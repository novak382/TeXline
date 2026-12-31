// Loaded by verify_reader_plus.py in an isolated application copy only.
const bridge = window.chrome.webview;
const post = message => bridge.postMessage(message);
const report = {test:config.test, frames:[], errors:[], ok:false};
const q = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
function check(ok, reason) { if (!ok) throw Error(reason); }
async function until(test, reason, timeout=7000) {
  const end = performance.now()+timeout;
  do {
    const value = test();
    if (value) return value;
    await wait(40);
  } while (performance.now() < end);
  throw Error(reason+' (notice '+(q('#notice')?.dataset.key || '-')+')');
}
function call(command,match) {
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{end();reject(Error('no reply: '+command.slice(0,5)));},5500);
    function end(){ clearTimeout(timeout);bridge.removeEventListener('message',listener); }
    function listener(e){ if(match(e.data)){end();resolve(e.data);} }
    bridge.addEventListener('message',listener);
    post(command);
  });
}
async function snap(index,delay=230) {
  if (delay) await wait(delay);
  const id = String(index).padStart(2,'0');
  const start=performance.now();
  const reply=await call('snap:'+id, m=>['captured','capture-error'].includes(m?.reader));
  check(reply.reader==='captured','capture '+id);
  report.frames.push({id, start, done:performance.now()});
}
let frame=30;
async function animate(n=7) {
  if (config.record) for(let i=0;i<n;i++) await snap(frame++,0);
}
async function write(id,op,fields={},expected='') {
  const ack=await call('out:'+JSON.stringify({id,op,...fields}), m=>m?.reader==='output' && m.id===id);
  check(expected ? !ack.ok && ack.code===expected : ack.ok, op+' returned '+ack.code);
}
async function finishReport() {
  const bytes = new TextEncoder().encode(JSON.stringify(report,null,2));
  const id=crypto.randomUUID();
  check(bytes.length<60000,'report too long');
  await write(id,'begin',{name:'ui.json',type:'json',bytes:bytes.length});
  await write(id,'data',{data:btoa(String.fromCharCode(...bytes))});
  await write(id,'finish');
}
async function checkGuard() {
  const id=crypto.randomUUID();
  await write(id,'begin',{name:'guard.json',type:'json',bytes:2},'exists');
  await write(id,'begin',{name:'abort.json',type:'json',bytes:2});
  await write(id,'data',{data:'ew=='});
  await write(id,'abort');
  await write(id,'begin',{name:'abort.json',type:'json',bytes:2});
  await write(id,'data',{data:'ew=='});
  await write(id,'finish',{},'invalid');
}
const visible = selector => !!q(selector)?.classList.contains('visible');
function click(selector) {
  let el=q(selector);
  if(/^#(split|organize|save|print|region|layout|rotate|annotate)$/.test(selector) &&
      (!el?.getClientRects().length || el.closest('[hidden],[inert]') || getComputedStyle(el).visibility==='hidden')) {
    click('#more');
    const command=selector==='#annotate'?'readerInk.bar':'readerPro.'+selector.slice(1);
    el=q('[data-cmd="'+command+'"]');
  }
  check(el && !el.disabled && !el.closest('[hidden],[inert]'), 'unavailable '+selector);
  el.click();
}
function input(selector,value) {
  const el=q(selector);
  check(el && !el.disabled, 'no input '+selector);
  el.focus();
  el.value=value;
  el.dispatchEvent(new Event('input',{bubbles:true}));
}
function press(selector,key,ctrlKey=false) {
  q(selector).dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey,bubbles:true,cancelable:true}));
}
function pointer(el,type,pt) {
  el.dispatchEvent(new PointerEvent('pointer'+type,{isPrimary:true,pointerId:1,button:0,
    pointerType:'mouse',buttons:type==='up'?0:1,bubbles:true,cancelable:true,clientX:pt[0],clientY:pt[1]}));
}
function bounds(selector) {
  const b=q(selector).getBoundingClientRect();
  check(b.width>1 && b.height>1 && b.top>=-1 && b.left>=-1 && b.right<=innerWidth+1 &&
    b.bottom<=innerHeight+1,'outside viewport '+selector+' '+[b.left,b.top,b.right,b.bottom]);
}
const page1='#scroll .pdf-page-wrap[data-page="1"]';
const point=(fx,fy)=>{
  const a=q(page1).getBoundingClientRect(), b=q('#scroll').getBoundingClientRect();
  const x=Math.max(a.left,b.left), y=Math.max(a.top,b.top);
  const w=Math.min(a.right,b.right)-x, h=Math.min(a.bottom,b.bottom)-y;
  check(w>40 && h>40,'page 1 not visible');
  return [x+fx*w,y+fy*h];
};
async function saved() {
  let confirmed=false;
  await until(()=>{
    if(config.prune && ['extract','split'].includes(config.test) && !confirmed &&
        q('#r-prompt #r-confirm')?.getClientRects().length && !q('#r-prompt input')?.getClientRects().length) {
      confirmed=true;
      click('#r-confirm');
    }
    return q('#notice')?.dataset.key==='readerPro.saved';
  },'native export',23000);
  report.confirmedPruning=confirmed;
}

async function browse() {
  click('#contents');
  await until(()=>visible('#drawer'),'drawer');
  click('#thumbs');
  await animate();
  await until(()=>all('#items .r-thumb canvas').some(c=>c.width>10),'thumbnails');
  await snap(1);
  const count=all('#items .r-thumb canvas').filter(c=>c.width>0).length;
  check(count<=32,'thumbnail cache '+count);
  report.thumbnailCanvases=count;
  if(report.pages>1) {
    click('#items .r-thumb[data-page="2"]');
    await until(()=>q('#emb-page-input').value==='2','thumbnail navigation');
  }
  if(visible('#drawer'))click('#hideDrawer');
  await until(()=>!visible('#drawer'),'drawer close');
  click('#search');
  input('#query',config.term);
  press('#query','Enter');
  await until(()=>q('#hits').textContent.includes('/'),'search hits',14000);
  click('#results');
  await until(()=>q('#match-list button[data-page]'),'result list');
  await snap(2);
  check(all('#match-list button[data-page]').some(el=>el.dataset.page==='1'),'missing page 1 search result');
  click('#match-list button[data-page="1"]');
  await until(()=>q('#emb-page-input').value==='1','result jump');
  const rail=q('#match-list .r-strip');
  if(Number(q('#hits').textContent.split('/')[1])>1){
    const first=q('#hits').textContent;
    press('#query','Enter');
    await until(()=>q('#hits').textContent!==first,'next result');
    check(rail===q('#match-list .r-strip'),'next result recreated list');
    check(Number(q('#match-list [aria-current]').dataset.index)+1===Number(q('#hits').textContent.split('/')[0]),'active search row');
    click('#up');
    await until(()=>q('#hits').textContent===first && q('#emb-page-input').value==='1','previous result');
  }
  if(visible('#find'))click('#hideFind');
  await wait(260);
  check(!rail.isConnected,'search list disposed');
  const box=()=>q(page1).getBoundingClientRect();
  const before=box().width/box().height;
  click('#rotate');
  await until(()=>Math.abs(box().height/box().width-before)<.02, 'rotation');
  await snap(3);
  for (let i=0;i<3;i++){click('#rotate');await wait(210);}
  await until(()=>Math.abs(box().width/box().height-before)<.02,'rotation reset');
  for (const [i,mode] of ['facing','single','continuous'].entries()) {
    click('#layout');
    const item='[data-cmd="readerPro.'+mode+'"]';
    await until(()=>q(item),'layout '+mode);
    click(item);
    await snap(4+i,360);
    if(mode==='facing' && report.pages>1){
      const r=q('#scroll .pdf-page-wrap[data-page="2"]').getBoundingClientRect();
      check(r.left>=box().right-1 && r.left<innerWidth,'facing page placement');
    }
  }
  click('#split');
  await animate();
  const second='#r-secondary .pdf-scroll';
  await until(()=>q(second+' .pdf-page-wrap canvas')?.width>5 && q('.r-split-page input')?.value,'second view');
  await wait(380);
  const previous=q('#scroll').scrollTop;
  const target=String(Math.min(156,report.pages));
  input('.r-split-page input',target);
  press('.r-split-page input','Enter');
  await until(()=>q(second+' .pdf-page-wrap[data-page="'+target+'"] canvas')?.width>5,'second view jump');
  await snap(7);
  check(Math.abs(q('#scroll').scrollTop-previous)<2,'split changed primary scroll');
  click('#split');
  await until(()=>!q(second+' canvas'),'second view retained canvas');
  press('#scroll','F11');
  await until(()=>q('#reader').classList.contains('full'),'F11');
  await snap(8);
  press('#scroll','Escape');
  await until(()=>!q('#reader').classList.contains('full'),'Escape from fullscreen');
}

function selectTerm(layer,term) {
  const walker=document.createTreeWalker(layer,NodeFilter.SHOW_TEXT);
  let n, text='';
  const nodes=[];
  while((n=walker.nextNode())){ nodes.push([n,text.length]);text+=n.textContent; }
  const index=text.toLowerCase().indexOf(term.toLowerCase());
  check(index>=0 && term.length,'first-page term absent');
  const start=nodes.filter(x=>x[1]<=index).pop(), end=nodes.filter(x=>x[1]<index+term.length).pop();
  const range=document.createRange();
  range.setStart(start[0],index-start[1]);range.setEnd(end[0],index+term.length-end[1]);
  const selection=getSelection();
  selection.removeAllRanges();selection.addRange(range);
  return range.getBoundingClientRect();
}
async function ink() {
  const layer=await until(()=>q(page1+' .pdf-text-layer span')?.closest('.pdf-text-layer'),'text layer');
  const rect=selectTerm(layer, config.term);
  getSelection().removeAllRanges();
  q('#scroll').scrollTop+=rect.top-innerHeight*.46;
  await wait(250);
  click('#annotate');
  await until(()=>visible('#ink-bar'),'annotation bar');
  await animate();
  await snap(1);
  bounds('#ink-bar');
  const tool=name=>click('#ink-bar [data-ink-tool="'+name+'"]');
  const mark=name=>q(page1+' [data-ink-id][data-ink-kind="'+name+'"]');
  const colors=all('#ink-bar [data-ink-color]');
  check(colors.length>=3,'color palette');
  for(const [i,kind] of ['highlight','underline','strike'].entries()) {
    tool(kind); colors[i].click();
    selectTerm(layer,config.term);
    pointer(layer,'up',point(.4,.46));
    await until(()=>mark(kind),'missing '+kind);
    if(!i)await snap(2);
  }
  const edit='#ink-editor textarea';
  const apply=()=>click('#ink-editor [data-ink-tool="apply"]');
  for(const [i,kind] of ['note','text'].entries()) {
    tool(kind);
    pointer(q(page1),'down',i ? point(.23,.67) : point(.72,.42));
    await until(()=>q(edit),kind+' input');
    input(edit,i?'公式 · Fig. 2':'Check notation');
    if(!i){ await snap(3);bounds('#ink-editor'); }
    apply();
    await until(()=>mark(kind),'missing '+kind);
  }
  tool('select');
  pointer(mark('note'),'down',point(.72,.42));
  await until(()=>q(edit)?.value==='Check notation','edit note');
  input(edit,'Rechecked · 已核对');apply();
  await until(()=>!q(edit),'note dialog close');
  tool('ink');
  const path=i=>point(.4+i*.01,.56+.016*Math.sin(i*.4));
  pointer(q(page1),'down',path(0));
  for(let i=1;i<30;i++){
    pointer(q(page1),'move',path(i));
    if(i%5===0)await animate(1);
  }
  pointer(q(page1),'up',path(30));
  await until(()=>mark('ink'),'freehand');
  await snap(4);
  press('#scroll','z',true);
  await until(()=>!mark('ink'),'undo');
  press('#scroll','y',true);
  await until(()=>mark('ink'),'redo');
  tool('erase');
  pointer(q(page1),'down',path(12));pointer(q(page1),'up',path(12));
  await until(()=>!mark('ink'),'eraser');
  tool('undo');
  await until(()=>mark('ink'),'undo eraser');
  check(all(page1+' [data-ink-id]').length===6,'expected six marks');
  tool('save');
  await saved();
}

async function region() {
  click('#region');
  const plane=await until(()=>q('.reader-region-plane'),'selection plane');
  pointer(plane,'down',point(.16,.18));
  for(let i=1;i<=7;i++){
    pointer(plane,'move',point(.16+.095*i,.18+.072*i));
    await animate(1);
  }
  await snap(1);
  pointer(plane,'up',point(.825,.684));
  await until(()=>q('.reader-region-tools .reader-region-preview')?.width>10,'region raster');
  await animate();
  await snap(2);
  bounds('.reader-region-tools');
  report.crop=q('.reader-region-tools > div:first-child span').textContent.split('×').map(Number);
  for(const action of ['ask','copy','save','excerpt','close'])
    check(q('.reader-region-tools [data-action="'+action+'"]'),'missing region action '+action);
  click('.reader-region-tools [data-action="save"]');
  await saved();
  check(!q('.reader-region-plane,.reader-region-preview'),'leaked region overlay');
}

function appendix() {
  // Minimal valid one-page fixture, generated independently of the Reader's PDF writer.
  let pdf='%PDF-1.4\n', offsets=[];
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 150 180] /Resources << >> >>'];
  objects.forEach((s,i)=>{
    offsets.push(String(pdf.length).padStart(10,'0')+' 00000 n \n');
    pdf+=(i+1)+' 0 obj\n'+s+'\nendobj\n';
  });
  const xref=pdf.length;
  pdf+='xref\n0 4\n0000000000 65535 f \n'+offsets.join('')+
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return new File([pdf],'Appendix.pdf',{type:'application/pdf'});
}
async function organize() {
  click('#organize');
  await until(()=>q('#org-grid .org-cell[data-index="0"]'),'organize');
  await animate();
  await snap(1);
  const action=key=>click('[data-org-action="'+key+'"]');
  const count=()=>Number(q('#org-count').textContent.split('/')[1]);
  const choose=page=>input('#org-range',String(page));
  check(count()===report.pages,'organizer page count');
  choose(0);
  check(q('#org-range').getAttribute('aria-invalid')==='true' && q('[data-org-action="save"]').disabled,'invalid range not blocked');
  choose(1);
  check(q('#org-grid .org-cell[data-index="0"]').getAttribute('aria-selected')==='true','range selection');
  switch(config.test) {
    case 'reorder':
      action('rotate');action('right');
      check(q('#org-range').value==='2','move page');
      action('delete');check(count()===report.pages-1,'delete');
      action('undo');check(count()===report.pages,'restore');
      action('redo');check(count()===report.pages-1,'redo delete');
      action('undo');
      await snap(2);
      action('save');break;
    case 'split':
      action('split');
      input('#org-parts',report.pages===2?'1, 2':'1, 2-'+report.pages);
      await snap(2);
      action('exportSplit');break;
    case 'extract':
      choose(2);await snap(2);action('extract');break;
    case 'merge': {
      const transfer=new DataTransfer();transfer.items.add(appendix());
      const files=q('#org-files');files.files=transfer.files;
      files.dispatchEvent(new Event('change',{bubbles:true}));
      await until(()=>count()===report.pages+1,'append one PDF');
      await snap(2);action('save');break;
    }
  }
  if(config.prune && ['extract','split'].includes(config.test)){
    const requested=config.test==='split'?'exportSplit':'extract';
    await until(()=>q('#r-prompt')?.open || q('#notice')?.dataset.key==='readerPro.saved','export guard');
    if(q('#r-prompt')?.open){
      check(!q('#r-prompt input'),'expected a link warning');
      click('#r-prompt button[value=cancel]');
      const button='[data-org-action="'+requested+'"]';
      await until(()=>!q('#r-prompt') && q(button)?.getClientRects().length && !q(button).disabled,'dismiss export without writing');
      check(q('#notice')?.dataset.key!=='readerPro.saved' && count()===report.pages,'cancel changed pages');
      report.cancelledPruning=true;
      action(requested);
    }
  }
  await saved();
  if(report.cancelledPruning)check(report.confirmedPruning,'retry requires confirmation');
  if(q('#r-organize'))action('close');
  await until(()=>!q('#r-organize'),'close organizer');
}

async function printTest() {
  // Inspect the actual print document before handoff; never invoke the system dialog.
  const proto=HTMLIFrameElement.prototype;
  const desc=Object.getOwnPropertyDescriptor(proto,'contentWindow');
  window.print=()=>{throw Error('unexpected top-level print');};
  const images=[];
  Object.defineProperty(proto,'contentWindow',{...desc,get(){
    const win=desc.get.call(this);
    if(win)win.print=()=>{
      win.dispatchEvent(new win.Event('beforeprint'));
      for(const el of win.document.images)images.push([el.naturalWidth,el.naturalHeight]);
      win.dispatchEvent(new win.Event('afterprint'));
    };
    return win;
  }});
  click('#print');
  await until(()=>q('#r-prompt input'),'print range');
  input('#r-prompt input',report.pages>1?'1-2':'1');
  await snap(1);
  click('#r-confirm');
  await until(()=>images.length && !q('.reader-print-frame'),'print frame not released',15000);
  report.printImages=images;
  check(images.length===Math.min(report.pages,2) && images.every(([w,h])=>w>30 && h>30),'bad print raster');
}
async function verify() {
  window.addEventListener('error',e=>report.errors.push(String(e.message)));
  window.addEventListener('unhandledrejection',e=>report.errors.push(String(e.reason)));
  await until(()=>q('#reader')?.dataset.ready && q(page1+' canvas')?.width>5,'first page',15000);
  report.readyAtMs=performance.now();
  report.viewport=[innerWidth,innerHeight,devicePixelRatio];
  report.pages=Number(q('#emb-page-total').textContent.replace(/\D/g,''));
  check(report.pages>0,'missing total');
  check(document.documentElement.lang.startsWith(config.lang),'wrong UI language');
  check(!q('.cm-editor') && !performance.getEntriesByType('resource').some(e=>/\/(codemirror|katex|index|main)-/i.test(e.name)), 'editor loaded');
  await snap(0);
  switch(config.test){
    case 'browse':await browse();break;
    case 'ink':await ink();break;
    case 'region':await region();break;
    case 'print':await printTest();break;
    case 'copy':await checkGuard();click('#save');await saved();break;
    default:await organize();
  }
  await snap(9);
  report.finalCanvases=all('canvas').filter(c=>c.width && c.height).length;
  check(!report.errors.length,'runtime errors '+report.errors.join(' | '));
  report.ok=true;
}
verify().catch(async err=>{
  report.error=String(err.stack || err);
  const e=document.createElement('pre');
  e.style.cssText='position:fixed;z-index:99999;top:0;left:0;padding:12px;color:red;background:white;white-space:pre-wrap;max-width:100vw';
  e.textContent=report.error;
  document.body.append(e);
  await snap(99);
}).finally(async()=>{
  try { await finishReport(); }
  finally { post('close'); }
});
