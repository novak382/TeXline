import { attachPreviewGlass } from '../../src/ui/liquidGlass';
import { mountScene } from '../../src/features/paperMap/scene';
import type { PaperGraph, PaperNode, PaperLevel } from '../../src/features/paperMap/types';
import './demo.css';

declare const PAPER: PaperGraph & {lines:string[]};
const root = document.documentElement;
const stage = document.querySelector<HTMLElement>('.map-stage')!;
const host = stage.querySelector<HTMLElement>('.map-graph')!;
const source = stage.querySelector<HTMLElement>('.map-code')!;
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.atlas-pick button'));
const reset = stage.querySelector<HTMLButtonElement>('.map-reset')!;
const hint = stage.querySelector<HTMLElement>('.map-hint')!;
const levels:PaperLevel[] = ['overview','relations','source'];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const home = PAPER.nodes.find(n=>n.startLine===137)!;
const lang = () => root.lang.startsWith('zh') ? 'zh' : 'en';
let selected = home, level = 1, page = 0, visible = false;
let scene:ReturnType<typeof mountScene>|undefined;
let size = '', frame = 0, timer = 0;
let animations:Animation[] = [];

function snippet() {
  source.replaceChildren();
  source.scrollTop=0;
  if(level!==2) return;
  const first = selected.startLine;
  const from = Math.max(1,first-3);
  for(let i=from;i<=Math.min(first+8,PAPER.lines.length);i++){
    const line = PAPER.lines[i-1];
    if(line==='%') continue;
    const row = document.createElement('div');
    if (i===first) row.className='map-current';
    const num = document.createElement('span');
    num.textContent = String(i);
    const code = document.createElement('code');
    for(const part of line.split(/(\\ref\{[^}]*\}|\\[a-zA-Z]+|\\\[|\\\])/g)){
      const target = part.startsWith('\\ref{') && PAPER.nodes.find(n=>n.label===part.slice(5,-1));
      if(target) {
        const link = document.createElement('button');
        link.textContent = part;
        link.onclick = ()=>go(target,2);
        code.append(link);
      } else if(part.startsWith('\\')){
        const cmd = document.createElement('b');
        cmd.textContent=part;
        code.append(cmd);
      } else code.append(part);
    }
    row.append(num,code);
    source.append(row);
  }
}

function connectSource() {
  const start = source.querySelector('.map-current span')!;
  const end = host.querySelector('.pm-port')!;
  const a = start.getBoundingClientRect(), b = end.getBoundingClientRect(), s = stage.getBoundingClientRect();
  const x = a.right-s.left, y = a.bottom-s.top-3;
  const u = b.left-s.left+b.width/2, v = b.top-s.top+b.height/2;
  // Stay in the gutter when stacked. On wide screens follow the baseline
  // into the map, with a horizontal tangent at both ends.
  const route = stage.querySelector<SVGPathElement>('.map-route path')!;
  const dock = host.offsetLeft;
  const rail = Math.min(12,u-12);
  route.setAttribute('d',dock > 32 ?
    'M'+x+' '+y+' H'+(dock-32)+' C'+(dock+10)+' '+y+' '+(u-36)+' '+v+' '+u+' '+v :
    'M'+x+' '+y+' h8 Q'+(x+15)+' '+y+' '+(x+15)+' '+(y+8)+' V164'+
    ' C'+(x+15)+' 194 '+rail+' 178 '+rail+' 218 V'+(v-18)+' Q'+rail+' '+v+' '+u+' '+v);
}
function stop() {
  animations.forEach(a=>a.cancel());
  animations=[];
}
function motion(initial:boolean,prev?:DOMRect){
  if(reduced.matches) return;
  const run=(el:Element,keys:Keyframe[],duration:number,delay=0,easing='cubic-bezier(.22,.72,.24,1)')=>
    animations.push(el.animate(keys,{duration,delay,easing,fill:'backwards'}));
  const lead=level===2?160:0;
  if(prev && level!==2) {
    const next = scene!.selected.getBoundingClientRect();
    const x = Math.max(-110,Math.min(110,prev.x+prev.width/2-next.x-next.width/2));
    const y = Math.max(-85,Math.min(85,prev.y+prev.height/2-next.y-next.height/2));
    const layer = host.firstElementChild as HTMLElement;
    layer.style.transformOrigin = (scene!.selected.offsetLeft+next.width/2)+'px '+(scene!.selected.offsetTop+next.height/2)+'px';
    const k = level===0 ? 1.13 : .87;
    run(layer,[{transform:'translate('+x+'px,'+y+'px) scale('+k+')'},{transform:'none'}],395);
  }
  const paths=stage.querySelectorAll<SVGPathElement>('.pm-connections path, .map-route path');
  for(const p of paths){
    const route = p.parentElement!.classList.contains('map-route');
    if(route && level!==2) continue;
    const primary = p.hasAttribute('data-pm-link');
    p.setAttribute('pathLength','1');
    run(p,[{strokeDasharray:'1 1',strokeDashoffset:1},{strokeDasharray:'1 1',strokeDashoffset:0}],
      route?310:initial?660:415,route?0:lead+(primary?0:initial?185:65));
  }
  for(const node of host.querySelectorAll<HTMLElement>('.pm-node:not(.pm-focus),circle')){
    run(node,[{opacity:0},{opacity:1}],initial?320:235,lead+(initial?330:140));
  }
  const card = scene!.selected;
  // Expand the glass first. The number and its path share fixed coordinates.
  for(const el of host.querySelectorAll('.pm-surface,.pm-lens,.pm-media'))
    run(el,[{opacity:0,transform:'scale(.89)'},{opacity:1,transform:'scale(1.018)',offset:.74},{transform:'scale(1)'}],355,lead);
  run(card,[{opacity:0},{opacity:1}],150,lead);
}
function render(animate=false,initial=false,keyboard=false){
  cancelAnimationFrame(frame);
  clearTimeout(timer);
  timer=0;
  stop();
  const prev = animate && !initial ? scene?.selected.getBoundingClientRect() : undefined;
  scene?.dispose();
  scene=undefined;
  if(!visible) return;
  stage.dataset.level=levels[level];
  tabs.forEach((t,i)=>t.setAttribute('aria-pressed',String(i===level)));
  const zh=lang()==='zh';
  hint.textContent=level===2 ? (zh?'点按气泡返回关系图':'Select the bubble to return') :
    (zh?'点按节点探索 · 点按气泡查看源码':'Select a node to explore · Open the bubble for source');
  snippet();
  const width=host.clientWidth,height=host.clientHeight;
  size=stage.clientWidth+'x'+stage.clientHeight;
  scene=mountScene(host,{graph:PAPER,selected,level:levels[level],width,height,page,lang:lang(),
    onActivate:node=>go(node,level===2?1:2),
    onSelect:node=>go(node,level===0?1:level),
    onPage:delta=>go(selected,level,page+delta)});
  if(level===2) connectSource();
  // Dots have the same target as their labels. Keep decorative junctions inert.
  const dots = host.querySelectorAll<SVGCircleElement>('.pm-connections circle');
  for (const dot of dots) {
    const cx = dot.cx.baseVal.value, cy = dot.cy.baseVal.value;
    let best = 22, neighbor:HTMLButtonElement|undefined;
    for (const button of host.querySelectorAll<HTMLButtonElement>('.pm-node:not(.pm-focus)')) {
      const x = button.offsetLeft, y = button.offsetTop;
      const d = Math.hypot(Math.max(x-cx,0,cx-x-button.offsetWidth),Math.max(y-cy,0,cy-y-button.offsetHeight));
      if (d<best) {best=d;neighbor=button}
    }
    if(neighbor){
      dot.style.pointerEvents='auto';
      dot.style.cursor='pointer';
      dot.onclick=()=>neighbor?.click();
    }
  }
  if(keyboard) scene.selected.focus({preventScroll:true});
  if(animate) motion(initial,prev);
}
function go(node:PaperNode,next:number,nextPage=0,replay=false){
  const keyboard = !!stage.querySelector(':focus-visible:not(.map-reset):not(#open-still)');
  selected=node;
  level=Math.min(2,Math.max(0,next));
  page=nextPage;
  if(!visible) {
    tabs.forEach((t,i)=>t.setAttribute('aria-pressed',String(i===level)));
    return;
  }
  if(reduced.matches || !scene) return render(false,false,keyboard);
  if(timer) return; // pointer, keyboard and pinch events coalesce into the latest target
  stop();
  const lines=stage.querySelectorAll<SVGPathElement>('.pm-connections path,[data-level=source] .map-route path');
  for(const line of lines) {
    line.setAttribute('pathLength','1');
    animations.push(line.animate([{strokeDasharray:'1 1',strokeDashoffset:0},
      {strokeDasharray:'1 1',strokeDashoffset:1}],{duration:128,easing:'ease-in',fill:'forwards'}));
  }
  animations.push(host.firstElementChild!.animate([{opacity:1},{opacity:0}],{duration:130,fill:'forwards'}));
  timer=window.setTimeout(()=>{timer=0;render(true,replay,keyboard)},128);
}
tabs.forEach((btn,i)=>btn.onclick=()=>go(selected,i));
reset.onclick=()=>go(home,1,0,true);
stage.addEventListener('keydown',e=>{
  if(e.altKey||e.ctrlKey||e.metaKey)return;
  if(e.key==='Escape') go(home,1);
  else if(['+','=','-'].includes(e.key))go(selected,level+(e.key==='-'?-1:1));
  else return;
  e.preventDefault();
});
// Leave normal wheel and one-finger scrolling to the page.
let lastZoom=-Infinity;
stage.addEventListener('wheel',e=>{
  if(!e.ctrlKey||!e.deltaY) return;
  e.preventDefault();
  if(e.timeStamp-lastZoom>285){
    go(selected,level-Math.sign(e.deltaY));
    lastZoom=e.timeStamp;
  }
},{passive:false});
let distance=0;
function separation(t:TouchList) {
  return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY);
}
stage.addEventListener('touchstart',e=>{distance=e.touches.length===2?separation(e.touches):0},{passive:true});
stage.addEventListener('touchmove',e=>{
  if(e.touches.length!==2||!distance)return;
  if(e.cancelable)e.preventDefault();
  const ratio=separation(e.touches)/distance;
  if(ratio>1.18||ratio<.84){
    go(selected,level+(ratio>1?1:-1));
    distance=separation(e.touches);
  }
},{passive:false});

function refresh(){
  if(!visible)return;
  cancelAnimationFrame(frame);
  frame=requestAnimationFrame(()=>render());
}
new ResizeObserver(()=>{
  if(size!==stage.clientWidth+'x'+stage.clientHeight)refresh();
}).observe(stage);
new MutationObserver(refresh).observe(root,{attributes:true,attributeFilter:['class','lang']});
reduced.addEventListener('change',refresh);
document.fonts.ready.then(()=>{if(visible&&level===2)connectSource()});
new IntersectionObserver(([entry])=>{
  if(visible===entry.isIntersecting)return;
  visible=entry.isIntersecting;
  render(visible,true);
  if(!visible)source.replaceChildren();
},{rootMargin:'60px'}).observe(stage);

// Use the app's direct source/target evidence, including the second hop.
function trace(target:EventTarget|null) {
  const node=target instanceof Element ? target.closest<HTMLElement>('.pm-node:not(.selected)') : null;
  const id=node?.dataset.pmNode;
  for(const path of host.querySelectorAll<SVGPathElement>('[data-pm-from],[data-pm-to]')){
    path.classList.toggle('map-traced',!!id && (path.dataset.pmFrom===id || path.dataset.pmTo===id));
  }
}
host.addEventListener('pointerover',e=>trace(e.target));
host.addEventListener('pointerleave',()=>trace(null));
host.addEventListener('focusin',e=>trace(e.target));
host.addEventListener('focusout',()=>trace(null));

// Generate only the settled formula bubble's optical maps, never on scroll.
const formula=document.querySelector<HTMLElement>('.formula-stage .lens')!;
let release:(()=>void)|undefined, lensFrame=0;
function updateGlass(){
  cancelAnimationFrame(lensFrame);
  lensFrame=requestAnimationFrame(()=>{
    release?.();
    release=attachPreviewGlass(formula,root.classList.contains('theme-dark'));
  });
}
const resizeLens=new ResizeObserver(updateGlass);
const themeLens=new MutationObserver(updateGlass);
new IntersectionObserver(([entry])=>{
  if(entry.isIntersecting){
    resizeLens.observe(formula);
    themeLens.observe(root,{attributes:true,attributeFilter:['class']});
  } else {
    resizeLens.disconnect();
    themeLens.disconnect();
    cancelAnimationFrame(lensFrame);
    release?.();
    release=undefined;
  }
}).observe(formula);
