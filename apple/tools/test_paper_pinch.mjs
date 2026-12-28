// Run the gesture entry from the bundled Swift script with a deterministic
// animation clock. AppKit, hit testing and actual native ink are tested by
// test_mac.py paper, not by this model of the gesture's DOM boundary.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const swift = readFileSync(new URL('../Shared/AppleInteractions.swift',import.meta.url),'utf8');
const script = swift.match(/static let script = #"""([\s\S]+?)\bconst observe =/);
assert.ok(script, 'Apple gesture entry moved');
const names = ['overview','relations','source'];
const makeStyle = () => {
  const values = new Map();
  return {values, setProperty:(k,v)=>values.set(k,v), removeProperty:k=>values.delete(k)};
};
for (const reduced of [false,true]) {
  const focus = {dataset:{pmNode:'eq:walk'},style:makeStyle(),offsetLeft:20,offsetTop:20,offsetWidth:240,offsetHeight:80};
  const indicator = {style:makeStyle()};
  const neighbour = {style:makeStyle(),offsetTop:5,get offsetLeft(){
    if (!this.measured) assert.equal(focus.style.values.has('--paper-pivot'),false,'read before first write');
    this.measured=true; return 8;
  }};
  const scene = {style:makeStyle(),querySelectorAll:()=>[focus,neighbour],querySelector:()=>focus,hasAttribute:()=>false};
  const root = {
    style:makeStyle(),dataset:{level:'relations'},isConnected:true,
    querySelector:s=>s==='.pm-focus'?focus:s==='.pm-scene'?scene:s==='.pm-scale'?indicator:null,
    removeAttribute(name){ if(name==='data-tracking') delete this.dataset.tracking; }
  };
  let time = 0, id = 0, amount = 0;
  const frames = new Map();
  const win = Object.assign(new EventTarget(),{__TEXLINE_PAPER__:true});
  win.addEventListener('texline-glass-zoom',e=>{amount=e.detail.amount;});
  win.addEventListener('texline-paper-step',e=>{
    root.dataset.level = names[names.indexOf(root.dataset.level) + e.detail];
  });
  runInNewContext(script[1]+'})();',{
    location:{protocol:'texline-app:',hostname:'app'},window:win,
    document:{getElementById:()=>null,elementFromPoint:()=>({closest:()=>scene}),
              querySelector:s=>s==='.paper-map'?root:null},
    CustomEvent:class extends Event {constructor(type,{detail}){super(type);this.detail=detail;}},
    requestAnimationFrame(fn){frames.set(++id,fn);return id;},
    cancelAnimationFrame:key=>frames.delete(key),
    performance:{now:()=>time},matchMedia:()=>({matches:reduced})
  });
  function gesture(kind,scale=1,draw=true) {
    win.__texlineGesture(kind,55,88,scale);
    assert.ok(frames.size <= (reduced ? 0 : 1));
    if (!draw) return;
    time+=24;
    for(const [key,fn] of [...frames]) if(frames.delete(key)) fn(time);
    assert.ok(Number.isFinite(amount) && Math.abs(amount)<=1);
  }
  function sweep(from,to,count=16) {
    for(let i=1;i<=count;i++) gesture('change',from+(to-from)*i/count);
  }
  function settled(level) {
    assert.equal(root.dataset.level,level);
    assert.equal(amount,0);
    assert.equal(frames.size,0);
    assert.equal(root.dataset.tracking,undefined);
    assert.equal(root.style.values.has('--paper-progress'),false);
    assert.equal(indicator.style.values.has('--paper-progress'),false);
    assert.equal(scene.style.values.has('--paper-scale'),false);
  }
  gesture('begin');
  gesture('change',1.04);
  const midpoint = amount;
  assert.equal(root.style.values.has('--paper-progress'),false);
  assert.equal(indicator.style.values.has('--paper-progress'),!reduced);
  sweep(1.04,1.08);
  if (!reduced) assert.ok(midpoint>0 && amount>midpoint);
  sweep(1.08,0.94);
  if (!reduced) assert.ok(amount<0);
  gesture('cancel');
  settled('relations');

  gesture('begin');
  sweep(1,0.76);
  assert.equal(root.dataset.level,reduced?'relations':'overview');
  gesture('cancel');
  settled('relations');

  for (const [target,destination] of [[0.8,'overview'],[1.75,'source'],[0.57,'overview'],[1.25,'relations']]) {
    gesture('begin');
    sweep(1,target,38);
    if(destination==='source') assert.notEqual(root.dataset.level,'source','no editor navigation before release');
    gesture('end');
    settled(destination);
  }
  // A queued frame must not act on a replacement selection or survive blur.
  gesture('begin');
  gesture('change',1.26,false);
  focus.dataset.pmNode='eq:new';
  gesture('end');
  settled('relations');
  gesture('begin');
  for(const scale of [NaN,Infinity,0,-1,1.05,1.12,1.3]) gesture('change',scale,false);
  win.dispatchEvent(new Event('blur'));
  settled('relations');
  console.log('PASS pinch progress, reversal, cancel, source commit and invalidation, reduced motion',reduced);
}

// The regular PDF zoom stream must not be consumed by the map.
{
  let openings = 0, wheels = 0;
  const page = {isConnected:true, getBoundingClientRect:()=>({width:500,height:760})};
  const scroll = {id:'emb-pdf-scroll', contains:p=>p===page, clientWidth:820,clientHeight:800,
    getClientRects:()=>[{}],dispatchEvent:()=>{wheels++}};
  const hit = {closest:s=>s==='.pdf-page-wrap'?page:s==='#pdf-scroll,#emb-pdf-scroll'?scroll:null};
  const win = Object.assign(new EventTarget(),{__TEXLINE_PLATFORM__:'ipados',__TEXLINE_PAPER__:true});
  win.addEventListener('texline-pdf-overview',()=>openings++);
  runInNewContext(script[1]+'})();',{
    location:{protocol:'texline-app:',hostname:'app'},window:win,Event,WheelEvent:class {},
    document:{getElementById:()=>({classList:{contains:k=>k==='pad-reading'}}),elementFromPoint:()=>hit}
  });
  const pinch = (scale,end='end') => {
    win.__texlineGesture('begin',50,240,1);
    win.__texlineGesture('change',50,240,scale);
    win.__texlineGesture(end,50,240,scale);
  };
  pinch(.84); pinch(.5,'cancel');
  assert.equal(openings,0);
  pinch(.51); assert.equal(openings,1);
  scroll.clientHeight=600; pinch(.5);
  assert.equal(openings,1); assert.equal(wheels,4);
  console.log('PASS iPad fitted sheet pinch, cancel, normal PDF zoom and oversize-page guard');
}
