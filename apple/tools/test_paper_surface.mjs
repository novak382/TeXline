// Run the actual bridge module against a deterministic event loop. No WebKit,
// native graphics or wall-clock timing is simulated by the assertions here.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';

const events = [], frames = new Map(), timers = new Map(), observing = new Set();
let seq = 0, reduced = false;
const enqueue = queue => fn => {queue.set(++seq,fn);return seq;};
function drain(queue) {
  for(const [id,fn] of [...queue]) if(queue.delete(id)) fn();
}
class Observer {
  constructor(fn) { this.fn=fn; }
  observe() { observing.add(this); }
  disconnect() { observing.delete(this); }
}
const doc = Object.assign(new EventTarget(), {
  documentElement:{classList:{contains:()=>false}},
  querySelector:()=>null,
  hidden:false
});
const win = Object.assign(new EventTarget(),{
  __TEXLINE_PAPER__:true,
  innerWidth:1440,innerHeight:900,devicePixelRatio:1,
  webkit:{messageHandlers:{texline:{postMessage(p){events.push(structuredClone(p.paperSurface));}}}},
  setTimeout:enqueue(timers)
});
const runtime = {
  window:win,document:doc,matchMedia:()=>({matches:reduced}),
  ResizeObserver:Observer,MutationObserver:Observer,
  requestAnimationFrame:enqueue(frames),cancelAnimationFrame:id=>frames.delete(id),
  clearTimeout:id=>timers.delete(id),
  require:()=>({})
};
const code = ts.transpileModule(readFileSync(new URL('../../src/ui/applePaper.ts',import.meta.url),'utf8'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function load() {
  const exports={};
  Function('exports',...Object.keys(runtime),code)(exports,...Object.values(runtime));
  return exports;
}
win.__TEXLINE_PAPER__=false;
assert.equal(load().nativePaper,false);
assert.equal(observing.size,0);
win.__TEXLINE_PAPER__=true;
const {projectFormula,projectMap,nativePaper} = load();
assert.ok(nativePaper);
const el = () => Object.assign(new EventTarget(),{
  isConnected:true, dataset:{paper:'white'}, top:200,width:180,
  getBoundingClientRect() {return {top:this.top,left:110,right:110+this.width,bottom:this.top+60,width:this.width,height:60};},
  removeAttribute(name){if(name==='data-paper-ink') delete this.dataset.paperInk;},
  closest:()=>null,querySelector:()=>null,querySelectorAll:()=>[]
});
const ack=(revision,ok=true)=>win.dispatchEvent(Object.assign(new Event('texline-ink'),{detail:{revision,ok}}));
function change() { for(const o of observing) o.fn(); drain(frames); }
function checkEmpty() {
  assert.deepEqual([observing.size,frames.size,timers.size],[0,0,0]);
}
let first=el(), second=el();
let release=projectFormula(first,()=>({left:12,bottom:25,top:17}));
drain(frames);
const a=events.at(-1);
assert.equal(a.ax,12);
assert.equal(a.ay,25);
release();
release=projectFormula(second);
drain(frames);
const b=events.at(-1);
ack(a.revision);
assert.notEqual(second.dataset.paperInk,'live');
ack(b.revision);
assert.equal(second.dataset.paperInk,'live');
assert.equal(events.filter(e=>e.action==='hide').length,0);
// Live resize and iPad keyboard changes can emit repeated viewport
// notifications without changing any formula glyphs or the display density.
const resizing = events.length;
for(let n=0;n<48;n++) {
  win.innerHeight -= 1;
  win.dispatchEvent(new Event('resize'));
  drain(frames);
  if(events.at(-1).action==='show') ack(events.at(-1).revision);
}
assert.equal(events.slice(resizing).filter(e=>e.action==='show').length,0);
assert.equal(events.length,resizing);
win.innerWidth--;
win.dispatchEvent(new Event('resize'));
drain(frames);
assert.equal(events.at(-1).action,'track');
assert.equal(events.at(-1).viewport,win.innerWidth);
second.top++;
win.dispatchEvent(new Event('resize'));
drain(frames);
assert.equal(events.at(-1).action,'track');
assert.equal(events.at(-1).height,win.innerHeight);
assert.equal(events.at(-1).revision,b.revision);
const before=events.length;
for(let i=0;i<30;i++){
  second.top++;
  for(const o of [...observing].slice(-1)) o.fn();
}
drain(frames);
assert.equal(events.length,before+1);
assert.equal(events.at(-1).action,'track');
assert.equal(events.at(-1).revision,b.revision);
assert.equal('lines' in events.at(-1),false);
win.devicePixelRatio=2;
win.dispatchEvent(new Event('resize'));
drain(frames);
assert.equal(events.at(-1).action,'show');
ack(events.at(-1).revision);
assert.equal(second.dataset.paperInk,'live');
second.width=270;
change();
assert.equal(events.at(-1).action,'show');
ack(events.at(-1).revision,false);
assert.equal(second.dataset.paperInk,undefined);
release();
drain(timers);
checkEmpty();
const rejectViewport = () => win.dispatchEvent(Object.assign(new Event('texline-ink'),{
  detail:{revision:events.at(-1).revision,ok:false,reason:'viewport'}
}));
for (const scenario of ['recover','cancel','exhaust']) {
  const item=el(), stop=projectFormula(item);
  drain(frames);
  rejectViewport();
  assert.equal(events.at(-1).action,'hide');
  if(scenario==='cancel') stop();
  item.top=320;
  drain(timers); drain(frames);
  if(scenario!=='cancel') {
    assert.equal(events.at(-1).y,320);
    if (scenario==='recover') {
      ack(events.at(-1).revision);
      assert.equal(item.dataset.paperInk,'live');
    } else {
      rejectViewport(); drain(timers); drain(frames);
      rejectViewport();
      assert.equal(item.dataset.paperInk,undefined);
      assert.equal(timers.size,0);
      assert.equal(frames.size,0);
    }
    stop(); drain(timers);
  }
  checkEmpty();
}
let page=el(), fallback=0;
const map=projectMap(page,()=>{fallback++;return ()=>fallback--;});
drain(frames);ack(events.at(-1).revision);
assert.equal(page.dataset.paperInk,'live');
win.innerHeight++;
win.dispatchEvent(new Event('resize'));
drain(frames);
assert.equal(events.at(-1).action,'show');
assert.equal(events.at(-1).height,win.innerHeight);
ack(events.at(-1).revision);
assert.equal(page.dataset.paperInk,'live');
const zoom = amount => win.dispatchEvent(Object.assign(new Event('texline-glass-zoom'), {detail:{amount}}));
const pointer = (target,type,x=110,id=1) => {
  const event = Object.assign(new Event(type,{cancelable:true}),{
    button:0,isPrimary:true,pointerId:id,pointerType:'mouse',clientX:x,clientY:250
  });
  assert.ok(target.dispatchEvent(event));
};
const showing = events.at(-1), start = events.length;
pointer(page,'pointerenter');
drain(frames);
assert.equal(events.at(-1).hover,true);
pointer(page,'pointerdown');
for (let i=1;i<=100;i++) pointer(win,'pointermove',110+i);
pointer(win,'pointerup',110,2);
drain(frames);
assert.equal(events.at(-1).pressed,true);
assert.equal(events.at(-1).dx,2);
assert.equal(events.length,start+2);
win.dispatchEvent(new Event('scroll'));
drain(frames);
assert.equal(events.at(-1).pressed,false);
assert.equal(events.at(-1).dx,0);
pointer(page,'pointerdown');drain(frames);
pointer(win,'pointercancel');drain(frames);
assert.equal(events.at(-1).pressed,false);
pointer(page,'pointerdown');drain(frames);
pointer(win,'pointerup');drain(frames);
assert.equal(events.at(-1).pressed,false);
const atPinch = events.length;
for (let i=1;i<=90;i++) zoom(i/100);
zoom(NaN);
drain(frames);
assert.equal(events.length,atPinch+1);
assert.equal(events.at(-1).amount,0.9);
zoom(-2);drain(frames);
assert.equal(events.at(-1).amount,-1);
zoom(-1);drain(frames);
assert.equal(events.length,atPinch+2);
zoom(0);drain(frames);
assert.equal(events.at(-1).amount,0);
for (const amount of [.25,0]) {
  win.dispatchEvent(Object.assign(new Event('texline-glass-zoom'),{detail:{amount,coalesced:true}}));
  assert.equal(events.at(-1).amount,amount);
  assert.equal(frames.size,0);
}
for (const packet of events.slice(start)) {
  assert.equal(packet.action,'contact');
  assert.equal(packet.revision,showing.revision);
  assert.ok(!('lines' in packet || 'pictures' in packet));
}
pointer(page,'pointerdown');
doc.hidden=true;
doc.dispatchEvent(new Event('visibilitychange'));
drain(frames);
assert.equal(events.at(-1).action,'hide');
assert.equal(page.dataset.paperInk,undefined);
doc.hidden=false;
doc.dispatchEvent(new Event('visibilitychange'));
drain(frames);ack(events.at(-1).revision);
assert.equal(page.dataset.paperInk,'live');
const handoff = projectFormula(first);
drain(frames);ack(events.at(-1).revision);
assert.equal(page.dataset.paperBare,'');
assert.equal(page.dataset.paperInk,undefined);
assert.equal(first.dataset.paperInk,'live');
handoff();
drain(frames);ack(events.at(-1).revision);
assert.equal(page.dataset.paperBare,undefined);
assert.equal(page.dataset.paperInk,'live');
map();drain(timers);
checkEmpty();
const afterRelease=events.length;
pointer(page,'pointerdown');
pointer(win,'pointermove',180);
zoom(0.6);
drain(frames);
assert.equal(events.length,afterRelease);
checkEmpty();
// A new read-only level can be entered before the pinch ends. Preserve
// its latest preview scale even if the new foreground arrived mid-gesture.
const newPage=el(), stopPage=projectMap(newPage,()=>{throw Error('unexpected fallback');});
assert.equal(newPage.dataset.paperInk,'waiting');
zoom(.3);drain(frames);
ack(events.at(-1).revision);drain(frames);
assert.equal(events.at(-1).amount,.3);
stopPage();drain(timers);checkEmpty();
for(const invalid of ['oversize','offscreen','timeout','hidden']) {
  page=el();
  if(invalid==='oversize') page.width=1600;
  if(invalid==='offscreen') page.top=-10;
  if(invalid==='hidden') doc.hidden=true;
  const leave=projectMap(page,()=>{fallback++;return ()=>fallback--;});
  drain(frames);drain(timers);
  assert.equal(page.dataset.paperInk,undefined);
  assert.equal(fallback,1);
  doc.hidden=false;
  leave();drain(timers);
  assert.equal(fallback,0);
  checkEmpty();
}
// A late Mac screenshot or a stale WebKit scroll measurement must not
// permanently demote a freshly typeset formula to the web fallback.
for (const reason of ['overflow','snapshot','timeout','permanent']) {
  const item = el(), content = {scrollHeight:147,clientHeight:147,scrollWidth:323,clientWidth:323};
  item.querySelector = () => content;
  if (reason==='overflow' || reason==='permanent') content.scrollHeight=208;
  const finish=projectFormula(item);
  drain(frames);
  const original=events.at(-1).revision;
  if (reason==='snapshot') {
    win.dispatchEvent(Object.assign(new Event('texline-ink'),{detail:{revision:original,ok:false,reason}}));
    assert.equal(events.at(-1).action,'handoff');
  }
  if (reason==='overflow') content.scrollHeight=147;
  drain(timers); drain(frames);
  if(reason==='permanent') {
    drain(frames);
    assert.equal(events.at(-1).action,'hide');
    assert.equal(item.dataset.paperInk,undefined);
  } else {
    assert.equal(events.at(-1).action,'show');
    ack(original);
    assert.notEqual(item.dataset.paperInk,'live');
    ack(events.at(-1).revision);
    assert.equal(item.dataset.paperInk,'live');
  }
  finish(); drain(timers); checkEmpty();
}
// Reuse the same equation across overview, relations and source. No
// foreground capture while the moving glass is between its two anchors.
for(const mode of ['arrive','interrupt','timeout']) {
  const equation=el(), target=el();
  equation.dataset.kind='equation'; equation.dataset.pmNode='n2';
  target.top=420;
  const unmap=projectMap(equation,()=>{throw Error('unexpected fallback');});
  drain(frames);ack(events.at(-1).revision);
  const unproject=projectFormula(target);
  assert.equal(target.dataset.paperInk,'gliding');
  drain(frames);
  const glide=events.at(-1);
  assert.equal(glide.action,'glide');
  change();
  assert.equal(events.at(-1),glide);
  if (mode==='interrupt') unproject();
  if (mode==='timeout') drain(timers);
  win.dispatchEvent(Object.assign(new Event('texline-ink'),{detail:{revision:glide.revision,ok:true,reason:'arrived'}}));
  drain(frames);
  assert.equal(events.at(-1).action,'show');
  assert.equal(events.at(-1).map,mode==='interrupt');
  ack(events.at(-1).revision);
  if(mode!=='interrupt') {
    assert.equal(target.dataset.paperInk,'live');
    unproject();
  }
  unmap();drain(timers);checkEmpty();
}
reduced=true;
const done=projectFormula(first);
drain(frames);
assert.equal(events.at(-1).reduce,true);
ack(events.at(-1).revision);
const atRest=events.length;
pointer(first,'pointerenter');pointer(first,'pointerdown');zoom(0.6);
drain(frames);
assert.equal(events.length,atRest);
done();drain(timers);
ack(events.at(-2).revision);
assert.equal(first.dataset.paperInk,undefined);
checkEmpty();
win.__TEXLINE_PLATFORM__='ipados';
const ipad=load();
const padItem=el();
doc.hidden=true;
const closePad=ipad.projectMap(padItem,()=>{throw Error('suspended tablet must resume on visibility');});
drain(frames);
doc.hidden=false;
doc.dispatchEvent(new Event('visibilitychange'));
drain(frames);
ack(events.at(-1).revision);
assert.equal(padItem.dataset.paperInk,'live');
const oldRevision=events.at(-1).revision;
const returnToMap=ipad.projectFormula(first);
assert.equal(events.at(-1).action,'handoff');
assert.deepEqual(Object.keys(events.at(-1)).sort(),['action','revision']);
ack(oldRevision);
assert.equal(padItem.dataset.paperInk,undefined);
drain(frames);ack(events.at(-1).revision);
assert.equal(first.dataset.paperInk,'live');
returnToMap();
assert.equal(events.at(-1).action,'handoff');
drain(frames);ack(events.at(-1).revision);
assert.equal(padItem.dataset.paperInk,'live');
closePad();drain(timers);
checkEmpty();
assert.ok(events.every(e=>!('source' in e || 'formula' in e || 'graph' in e)));
console.log('PASS projection ownership, stale replies, scroll coalescing, size invalidation, timeout, fallback and cleanup');
console.log('PASS glass contact, bounded drag, continuous zoom, release, reduced motion and no extra snapshots');
console.log('PASS 48 viewport-only lens resizes without recapture, position tracking and density/map invalidation');
