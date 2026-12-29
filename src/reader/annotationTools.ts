import './annotationTools.css';
import { renderMonoSvg } from '../ui/icons';
import { detachLiquidGlassElement } from '../ui/liquidGlass';
import type { PageMeta, PdfViewerController } from '../pdf/pdfViewer';
import { selectionClip, type Clip } from './clippings';
import type { ReaderMark } from './readerTypes';

type Point = [number, number];
type Rect = ReaderMark['boxes'][number];
type Markup = 'highlight'|'underline'|'strike';
type Tool = 'select'|ReaderMark['kind']|'erase';
type Store = { read():string|null; write(s:string):void };
type Sheet = {version:1;imported:boolean;fingerprint?:string;marks:ReaderMark[]};
type Snap = {marks:ReaderMark[]; cost:number};
type Options = {
  desk: HTMLElement; scroll: HTMLElement; viewer: PdfViewerController; id:string;
  t: (key:string)=>string; tip:(key:string)=>void;
  changed:()=>void; save:()=>void; closeOthers:()=>void;
};
const maxChars = 1_500_000, maxMarks = 640, maxPoints = 4096;
const colors = {
  amber:'#edac1c', red:'#e34b54', green:'#159c71', blue:'#2767ed', violet:'#9058e5'
};
const tools:Tool[] = ['select','highlight','underline','strike','note','text','ink','erase'];
const markup = (k:string):k is Markup => k==='highlight'||k==='underline'||k==='strike';
const unit = (v:number) => Math.round(1e6*Math.max(0,Math.min(1,v)))/1e6;
const near = (v:number) => Number.isFinite(v) && v >= 0 && v <= 1;
const turn = (degrees:number) => (degrees%360 + 360)%360;

// Storage and export share the paper's intrinsic orientation. Only the view rotates.
export function inkPoint([x,y]:Point, degrees:number):Point {
  switch (turn(degrees)) {
    case 90: return [1-y,x];
    case 180: return [1-x,1-y];
    case 270: return [y,1-x];
    default: return [x,y];
  }
}

export function inkBox([x,y,w,h]:Rect, degrees:number):Rect {
  const [u,v] = inkPoint([x,y],degrees), [a,b] = inkPoint([x+w,y+h],degrees);
  return [unit(Math.min(u,a)),unit(Math.min(v,b)),unit(Math.abs(a-u)),unit(Math.abs(b-v))];
}

export function inkGroups(clip:Clip, degrees:number, kind:Markup, color:string, excerpts?:Map<number,string>) {
  const byPage = new Map<number,ReaderMark>();
  for (const [page,x,y,w,h] of clip.boxes) {
    // Tiny rounding errors from DOMRect must not push a rectangle outside the page.
    const bottom = unit(y+h), right = unit(x+w);
    const box = inkBox([unit(x),unit(y),right-unit(x),bottom-unit(y)],-degrees);
    if (!box[2] || !box[3]) continue;
    let mark = byPage.get(page);
    if (!mark) {
      mark = {id:crypto.randomUUID(),kind,page,color,text:excerpts?.get(page) ?? (page===clip.page ? clip.text : ''),boxes:[]};
      byPage.set(page,mark);
    }
    mark.boxes.push(box);
  }
  return [...byPage.values()];
}

// Hit-test in physical page proportions. A diagonal stroke's bounding rectangle
// must not erase a neighbouring annotation.
export function inkHit(m:ReaderMark, [x,y]:Point,w:number,h:number,radius=4) {
  if (m.kind!=='ink') return m.boxes.some(([l,t,r,b]) =>
    x>=l-radius/w && x<=l+r+radius/w && y>=t-radius/h && y<=t+b+radius/h);
  const points=m.points!;
  for(let i=1;i<points.length;i++) {
    const a=points[i-1], b=points[i];
    const dx=(b[0]-a[0])*w, dy=(b[1]-a[1])*h;
    const sx=(x-a[0])*w, sy=(y-a[1])*h;
    const t=Math.min(1,Math.max(0,(sx*dx+sy*dy)/(dx*dx+dy*dy || 1)));
    if ((sx-dx*t)**2 + (sy-dy*t)**2 <= (radius+(m.width??1.6)/2)**2) return true;
  }
  return false;
}

function validSheet(sheet:Sheet, pages:number) {
  if (sheet?.version!==1 || typeof sheet.imported!=='boolean' ||
      !Array.isArray(sheet.marks) || sheet.marks.length>maxMarks) return false;
  const ids=new Set<string>();
  return sheet.marks.every(m=>{
    if (!m || typeof m.id!=='string' || !/^[a-z0-9._:-]{1,160}$/i.test(m.id) || ids.has(m.id) ||
        !Number.isSafeInteger(m.page) || m.page<1 || m.page>pages ||
        !['highlight','underline','strike','text','note','ink'].includes(m.kind) ||
        typeof m.color!=='string' || !/^#[0-9a-f]{6}$/i.test(m.color) ||
        typeof m.text!=='string' || m.text.length>4096 ||
        !Array.isArray(m.boxes) || m.boxes.length>360 ||
        !m.boxes.every(b=>Array.isArray(b) && b.length===4 && b.every(near) &&
          b[2]>0 && b[3]>0 && b[0]+b[2]<=1.000002 && b[1]+b[3]<=1.000002) ||
        m.fontSize!==undefined && !(Number.isFinite(m.fontSize) && m.fontSize>=4 && m.fontSize<=144) ||
        m.width!==undefined && !(Number.isFinite(m.width) && m.width>=.1 && m.width<=48)) return false;
    ids.add(m.id);
    if (m.kind!=='ink') return !!m.boxes.length && m.points===undefined;
    return Array.isArray(m.points) && m.points.length>=2 && m.points.length<=maxPoints &&
      m.points.every(p=>Array.isArray(p)&&p.length===2&&p.every(near));
  });
}

// One localStorage transaction per gesture, including all pages of a selection.
// Undo snapshots share unchanged marks. Never evict the user's persisted entries.
export class InkHistory {
  private raw:string|null = null;
  private sheet:Sheet = {version:1, imported:false, marks:[]};
  private past:Snap[] = [];
  private future:Snap[] = [];
  private blocked = false;
  constructor(private store:Store, private pageCount:()=>number, private tip:Options['tip']) {
    this.reload();
  }
  list() { return this.sheet.marks; }
  hasImported() { return this.sheet.imported; }
  fingerprint() { return this.sheet.fingerprint; }
  canUndo() { return !!this.past.length; }
  canRedo() { return !!this.future.length; }
  reload():boolean {
    let s:string|null;
    try { s=this.store.read(); }
    catch { this.blocked=true; this.tip('readerInk.storage'); return false; }
    if (!this.blocked && s===this.raw) return false;
    try {
      if (s!==null && s.length>maxChars) throw Error();
      const sheet:Sheet=s===null ? {version:1,imported:false,marks:[]} : JSON.parse(s);
      if (!validSheet(sheet,this.pageCount())) throw Error();
      this.raw=s; this.sheet=sheet; this.blocked=false;
      this.past.length=this.future.length=0;
      return true;
    } catch {
      this.blocked=true;
      this.tip('readerInk.damaged');
      return false;
    }
  }
  private snapshot():Snap { return {marks:this.list(),cost:this.raw?.length ?? 0}; }
  private push(stack:Snap[], entry:Snap) {
    stack.push(entry);
    let total=0;
    for(let i=stack.length-1;i>=0;i--) {
      total+=stack[i].cost;
      if (total>3_000_000 || stack.length-i>64) { stack.splice(0,i+1); break; }
    }
  }
  private put(marks:ReaderMark[],imported=this.sheet.imported,fingerprint=this.sheet.fingerprint) {
    if (this.blocked) { this.tip('readerInk.damaged'); return false; }
    if (marks.length>maxMarks) { this.tip('readerInk.limit'); return false; }
    const sheet:Sheet={version:1,imported,marks,fingerprint};
    if (!validSheet(sheet,this.pageCount())) { this.tip('readerInk.damaged'); return false; }
    try {
      const raw=JSON.stringify(sheet);
      if (raw.length>maxChars) { this.tip('readerInk.limit'); return false; }
      if (this.store.read()!==this.raw) { this.tip('readerInk.conflict'); return false; }
      if (raw===this.raw) return false;
      this.store.write(raw);
      this.sheet=sheet; this.raw=raw;
      return true;
    } catch { this.tip('readerInk.storage'); return false; }
  }
  importMarks(marks:ReaderMark[],fingerprint?:string) {
    if (this.sheet.imported || !this.put([...marks,...this.list()],true,fingerprint)) return false;
    // Older snapshots predate the detached base document.
    this.past.length=this.future.length=0;
    return true;
  }
  commit(marks:ReaderMark[]) {
    const previous=this.snapshot();
    if (!this.put(marks)) return false;
    this.push(this.past,previous);
    this.future.length=0;
    return true;
  }
  private restore(from:Snap[],to:Snap[]) {
    const previous=this.snapshot(), target=from.at(-1);
    if (!target || !this.put(target.marks)) return false;
    this.push(to,previous); from.pop();
    return true;
  }
  undo() { return this.restore(this.past,this.future); }
  redo() { return this.restore(this.future,this.past); }
  destroy() {
    this.raw=null;
    this.sheet={version:1,imported:false,marks:[]};
    this.past.length=this.future.length=0;
  }
}

const art = {
  select:'<path d="M3 2l10 6-4.1.9L7.2 13zM9 9l3.4 4.4"/>',
  highlight:'<path d="M3 10l2-3 6-5 3 3-5 6-3 2zM5 7l4 4M2 13l2-2"/>',
  underline:'<path d="M4.1 2.5v5a3.9 3.9 0 0 0 7.8 0v-5M2.8 14h10.4"/>',
  strike:'<path d="M11.4 4.2c-.4-2-6.3-2.7-6.7.4-.2 1.4.7 2 2.7 2.8m2.6 1.5c2.4 1 2 3.8-.5 4.4-2 .5-4.7 0-5.2-1.7M2 8h12"/>',
  note:'<path d="M3.8 2.5h8.4q1.3 0 1.3 1.3v5.5l-4.2 4.2H3.8q-1.3 0-1.3-1.3V3.8q0-1.3 1.3-1.3ZM9 13V9h4M5.5 5.8h5"/>',
  text:'<path d="M3 5V3h10v2M8 3v10m-2 0h4"/>',
  ink:'<path d="M2 12.5C6.6 11 12 1.3 8.4 2S.4 17 7 12q4-4 3-1.3c-1 2.6 1.8.3 4 .8"/>',
  erase:'<path d="M5.2 13.5 2 10.3a1.4 1.4 0 0 1 0-2L8.1 2a1.4 1.4 0 0 1 2 0L14 6a1.4 1.4 0 0 1 0 2l-5.5 5.5M5.1 13.5H14M4.3 6l5.9 5.8"/>',
  undo:'<path d="M2 6h7a4 4 0 0 1 0 8H6M5.5 2.5 2 6l3.5 3.5"/>',
  redo:'<path d="M14 6H7a4 4 0 0 0 0 8h3M10.5 2.5 14 6l-3.5 3.5"/>',
  save:'<path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M2.4 10v2q0 1.4 1.4 1.4h8.4q1.4 0 1.4-1.4v-2"/>',
  close:'<path d="m3.5 3.5 9 9m-9 0 9-9"/>',
  remove:'<path d="M2 4.5h12m-8.5 0V2.3h5v2.2m-7 0 .7 8.1a1.2 1.2 0 0 0 1.2 1.1h5.2a1.2 1.2 0 0 0 1.2-1.1l.7-8.1M6.4 7v4M9.6 7v4"/>',
  cancel:'<path d="m3.5 3.5 9 9m-9 0 9-9"/>',
  apply:'<path d="M2.4 8.3 6.3 12 13.6 4"/>'
};
type Action = keyof typeof art;
const html = <K extends keyof HTMLElementTagNameMap>(name:K, cls?:string)=>{
  const el = document.createElement(name);
  if(cls)el.className=cls;
  return el;
};
const svg = <K extends keyof SVGElementTagNameMap>(name:K,attrs:Record<string,number|string>)=>{
  const el=document.createElementNS('http://www.w3.org/2000/svg',name);
  for(const [key,val] of Object.entries(attrs)) el.setAttribute(key,String(val));
  return el;
};
function metrics(meta:PageMeta, rotation:number) {
  return rotation%180 ? {w:meta.heightPt,h:meta.widthPt} : {w:meta.widthPt,h:meta.heightPt};
}
function makeLayer(meta:PageMeta, rotation:number) {
  const {w,h}=metrics(meta,rotation);
  const layer=svg('svg',{
    'class':'ink-layer','viewBox':`0 0 ${meta.widthPt} ${meta.heightPt}`,
    'aria-hidden':'true',preserveAspectRatio:'none',
  });
  const transform = rotation===90 ? `translate(${h} 0) rotate(90)` :
    rotation===180 ? `translate(${w} ${h}) rotate(180)` :
    rotation===270 ? `translate(0 ${w}) rotate(270)` : '';
  const paper=svg('g',{transform});
  layer.append(paper);
  return {layer,paper,w,h};
}

function paintMark(mark:ReaderMark, w:number, h:number) {
  const tag=svg('g',{'data-ink-id':mark.id,'data-ink-kind':mark.kind,fill:mark.color,stroke:'none'});
  if(mark.text) {
    const label=svg('title',{});
    label.textContent=mark.text;
    tag.append(label);
  }
  if (mark.kind==='ink') {
    tag.append(svg('polyline',{
      points:mark.points!.map(([x,y])=>`${x*w},${y*h}`).join(' '),fill:'none',stroke:mark.color,
      'stroke-width':mark.width??1.6,'stroke-linecap':'round','stroke-linejoin':'round'
    }));
  } else if (mark.kind==='text') {
    const [x,y]=mark.boxes[0],size=mark.fontSize??13;
    const block=svg('text',{'font-size':size, 'font-family':'Segoe UI, Microsoft YaHei, sans-serif','xml:space':'preserve'});
    mark.text.split('\n').forEach((line,i)=>{
      const run=svg('tspan',{x:x*w,y:y*h+size+i*size*16/13});
      run.textContent=line;
      block.append(run);
    });
    tag.append(block);
  } else if (mark.kind==='note') {
    const [x,y,l,b]=mark.boxes[0];
    const icon=svg('g',{transform:`translate(${x*w} ${y*h}) scale(${l*w/16} ${b*h/16})`});
    icon.append(svg('path',{d:'M2 0H14Q16 0 16 2V10L10 16H2Q0 16 0 14V2Q0 0 2 0Z'}),
      svg('path',{d:'M10 16V10H16Z',fill:'#fff',opacity:'.62'}),
      svg('path',{d:'M4 5H12M4 8H8',fill:'none',stroke:'#fff','stroke-width':1.2,'stroke-linecap':'round'}));
    tag.append(icon);
  } else {
    let d='';
    for(const [x,y,r,b] of mark.boxes) {
      if (mark.kind==='highlight') d+=`M${x*w} ${y*h}h${r*w}v${b*h}h${-r*w}Z`;
      else d+=`M${x*w} ${(y+(mark.kind==='strike' ? .5 : .95)*b)*h}h${r*w}`;
    }
    tag.append(mark.kind==='highlight' ? svg('path',{d,opacity:.36}) :
      svg('path',{d,stroke:mark.color,'stroke-width':mark.width??1.1,'stroke-linecap':'round'}));
  }
  return tag;
}

// Observe only annotated pages, and mount SVG children only near the viewport.
function overlay(opts:Options, history:InkHistory) {
  const observed=new Map<Element,{meta:PageMeta;layer?:SVGSVGElement;marks:ReaderMark[]; stamp?:string}>();
  const stamp=(m:PageMeta)=>[m.widthPt,m.heightPt,opts.viewer.getReaderRotation()].join(':');
  const paint=(el:Element)=>{
    const item=observed.get(el);
    if(!item || !el.isConnected)return;
    const {layer,paper,w,h}=makeLayer(item.meta,turn(opts.viewer.getReaderRotation()));
    for(const mark of item.marks) paper.append(paintMark(mark,w,h));
    if(item.layer?.isConnected) item.layer.replaceWith(layer);
    else el.append(layer);
    item.layer=layer;
    item.stamp=stamp(item.meta);
  };
  const observer=new IntersectionObserver(changes=>{
    for(const {target,isIntersecting} of changes) {
      const item=observed.get(target);
      if (!item)continue;
      if (isIntersecting) {
        if (!item.layer?.isConnected) paint(target);
      } else { item.layer?.remove(); item.layer=undefined; }
    }
  },{root:opts.scroll,rootMargin:'120px'});
  function refresh() {
    const groups=new Map<number,ReaderMark[]>();
    for (const m of history.list()) {
      const list=groups.get(m.page);
      if(list)list.push(m);else groups.set(m.page,[m]);
    }
    const active=new Set<Element>();
    for (const [page,marks] of groups) {
      const meta=opts.viewer.getPageMeta(page);
      if (!meta)continue;
      const wrap=meta.wrap;
      active.add(wrap);
      const entry=observed.get(wrap);
      if (!entry) {
        observed.set(wrap,{meta,marks});
        observer.observe(wrap);
      } else {
        // Relative SVG geometry follows CSS zoom without re-allocating paths.
        const dirty=entry.stamp!==stamp(meta) || marks.length!==entry.marks.length || marks.some((m,i)=>m!==entry.marks[i]);
        entry.marks=marks; entry.meta=meta;
        if(dirty && entry.layer)paint(wrap);
      }
    }
    for(const [el,item] of observed) if(!active.has(el)) {
      item.layer?.remove();observer.unobserve(el);observed.delete(el);
    }
  }
  return {refresh,destroy(){
    observer.disconnect();
    for(const {layer} of observed.values())layer?.remove();
    observed.clear();
  }};
}

type Draft = {before?:ReaderMark; mark:ReaderMark; item:HTMLElement; field:HTMLTextAreaElement; stale:boolean};
type Stroke = {
  pointerId:number; page:number; rect:DOMRect; rotation:number; width:number; height:number;
  points:Point[]; frame:number; layer:SVGSVGElement; path:SVGPolylineElement; erased:Set<string>;
  host:HTMLElement; tooLong:boolean;
};

export function createAnnotationTools(opts:Options) {
  const {scroll,desk,viewer,t,tip}=opts;
  const key='reader.ink.v1.'+opts.id;
  const allowed=/^[a-f0-9]{64}$/i.test(opts.id);
  const history=new InkHistory({
    read:()=>allowed ? localStorage.getItem(key) : null,
    write:value=>{if(!allowed)throw Error(); localStorage.setItem(key,value);}
  },()=>viewer.getNumPages(),tip);
  const render=overlay(opts,history);
  let mirror:ReturnType<typeof overlay>|undefined;
  function showIn(viewer?:PdfViewerController,scroll?:HTMLElement) {
    mirror?.destroy();
    mirror=viewer && scroll ? overlay({...opts,viewer,scroll},history) : undefined;
    mirror?.refresh();
  }
  render.refresh();
  const openButton=document.getElementById('annotate');
  const bar=html('div','pdf-sel-pill');
  bar.id='ink-bar';
  bar.setAttribute('role','toolbar');
  bar.setAttribute('aria-label',t('readerInk.bar'));
  bar.inert=true;
  desk.append(bar);
  const controls=new Map<Action,HTMLButtonElement>();
  let mode:Tool='highlight', color=colors.amber, draft:Draft|undefined, stroke:Stroke|undefined;
  let opened=false, disposed=false, selectFrame=0;
  const session=new AbortController(), signal=session.signal;
  const active=()=>opened;
  const orient=()=>turn(viewer.getReaderRotation());
  const labels=(key:string)=>t('readerInk.'+key);
  const tool=(name:Action,run:()=>void)=>{
    const b=html('button');
    b.type='button'; b.dataset.inkTool=name;
    b.title=labels(name);
    b.setAttribute('aria-label',b.title);
    b.innerHTML=renderMonoSvg(art[name]);
    b.onclick=run;
    return b;
  };
  const swatches=(selected:string,choose:(next:string)=>void)=>{
    const palette=html('div','ink-swatches');
    palette.setAttribute('role','group');
    palette.setAttribute('aria-label',labels('color'));
    for(const [name,hex] of Object.entries(colors)) {
      const item=html('button');
      item.type='button'; item.title=labels(name); item.setAttribute('aria-label',item.title);
      item.dataset.inkColor=hex;
      item.style.setProperty('--ink-tint',hex);
      item.setAttribute('aria-pressed',String(hex===selected));
      item.onclick=()=>{
        choose(hex);
        for(const b of palette.querySelectorAll('button')) b.setAttribute('aria-pressed',String(b===item));
      };
      palette.append(item);
    }
    return palette;
  };
  const separator=()=>html('i','ink-divider');
  for(const id of tools) {
    const b=tool(id,()=>chooseTool(id)); controls.set(id,b);bar.append(b);
  }
  const palette=swatches(color,next=>{color=next;});
  bar.append(separator(),palette,separator());
  for(const id of ['undo','redo','save','close'] as const) {
    const b=tool(id,()=> {
      if(id==='undo')undo();
      else if(id==='redo')redo();
      else if(id==='save')opts.save();
      else close();
    });
    controls.set(id,b);bar.append(b);
  }
  // Keep selected text intact when activating the toolbar by pointer.
  bar.addEventListener('mousedown',e=>e.preventDefault());
  function sync() {
    controls.get('undo')!.disabled=!history.canUndo();
    controls.get('redo')!.disabled=!history.canRedo();
    for(const id of tools)controls.get(id)!.setAttribute('aria-pressed',String(mode===id));
    bar.classList.toggle('visible',opened && !draft);
    bar.inert=!opened || !!draft;
    openButton?.setAttribute('aria-pressed',String(opened));
    if (opened && !draft) scroll.dataset.inkMode=mode;
    else delete scroll.dataset.inkMode;
  }
  function refresh() {
    render.refresh(); mirror?.refresh(); sync(); opts.changed();
  }
  function put(next:ReaderMark[]) {
    if(!history.commit(next)) return false;
    refresh(); return true;
  }
  function step(back:boolean) {
    if (draft||stroke)return;
    if (back ? history.undo() : history.redo()) refresh();
  }
  function undo(){step(true);}
  function redo(){step(false);}
  function remove(id:string) {
    const rest=history.list().filter(m=>m.id!==id);
    if(rest.length!==history.list().length && put(rest) && draft?.mark.id===id) dismiss();
  }
  function close() {
    if(!opened)return;
    if(selectFrame)cancelAnimationFrame(selectFrame);
    selectFrame=0;
    cancelStroke();
    opened=false;
    dismiss();
    sync();
  }
  function show() {
    opts.closeOthers();
    opened=true;
    sync();
  }
  function toggle() { if (opened) close(); else show(); }
  function chooseTool(next:Tool) {
    if(draft)return;
    cancelStroke();
    mode=next;
    sync();
    if (markup(mode)) useSelection();
    else window.getSelection()?.removeAllRanges();
  }
  function useSelection() {
    if(!active() || !markup(mode) || draft)return;
    const selected=selectionClip(scroll);
    if(!selected)return;
    if (!selected.complete) return tip('readerInk.long');
    applyClip(selected.clip,mode);
  }
  function applyClip(clip:Clip,kind:Markup) {
    if(!clip.boxes.length || clip.boxes.length>360 || clip.text.length>4096) return tip('readerInk.long');
    // Recover each page's selected text separately when the selection still exists.
    const sel=window.getSelection(), parts=new Map<number,string>();
    if(clip.page!==clip.end && sel?.rangeCount && sel.toString().trim()===clip.text.trim()){
      const source=sel.getRangeAt(0);
      for(let page=clip.page;page<=clip.end;page++){
        const text=viewer.getPageMeta(page)?.wrap.querySelector('.pdf-text-layer');
        if(!text || !source.intersectsNode(text))continue;
        const part=source.cloneRange();
        if(page!==clip.page)part.setStart(text,0);
        if(page!==clip.end)part.setEnd(text,text.childNodes.length);
        parts.set(page,part.toString().trim());
      }
    }
    const fresh=inkGroups(clip,orient(),kind,color,parts);
    if(fresh.length!==clip.end-clip.page+1) return tip('readerInk.long');
    if(put([...history.list(),...fresh]))sel?.removeAllRanges();
  }

  function dismiss() {
    if (!draft) return;
    detachLiquidGlassElement(draft.item);
    draft.item.remove();
    draft=undefined;
    sync();
  }
  function fit(mark:ReaderMark,meta:PageMeta) {
    const {w,h}=metrics(meta,orient());
    const [x,y]=mark.boxes[0];
    let width=16,height=16;
    if(mark.kind==='text') {
      const canvas=html('canvas');
      canvas.width=canvas.height=1;
      const ctx=canvas.getContext('2d');
      if(!ctx)return false;
      const size=mark.fontSize??13, lines=mark.text.split('\n');
      ctx.font=size+'px "Segoe UI", "Microsoft YaHei", sans-serif';
      // Match the font and advance budget of the exported FreeText appearance.
      width=Math.ceil(Math.max(1,...lines.map(line=>ctx.measureText(line).width)))+2;
      height=Math.ceil(lines.length*size*16/13);
      canvas.width=canvas.height=0;
    }
    if (width>w || height>h || !w || !h || Math.max(width,height)>4096 || width*height>3_000_000) return false;
    mark.boxes=[[unit(Math.min(x,1-width/w)),unit(Math.min(y,1-height/h)),unit(width/w),unit(height/h)]];
    return true;
  }
  function finish() {
    if (!draft)return;
    const {before,mark,field,stale}=draft;
    if (stale)return tip('readerInk.conflict');
    const next={...mark,text:field.value};
    if (before && next.color===before.color && next.text===before.text) return dismiss();
    if (next.kind==='note' || next.kind==='text') {
      if (!next.text.trim())return field.focus();
      const meta=viewer.getPageMeta(next.page);
      if (!meta || !fit(next,meta))return tip('readerInk.fit');
    }
    const list=history.list();
    if (before && !list.includes(before))return tip('readerInk.conflict');
    if (put(before ? list.map(m=>m===before ? next : m) : [...list,next]))dismiss();
  }
  function compose(mark:ReaderMark,before?:ReaderMark) {
    if (draft) { draft.field.focus(); return; }
    if(!opened)show();
    const item=html('div','pdf-sel-pill visible');
    item.id='ink-editor';
    item.setAttribute('role','dialog');
    item.setAttribute('aria-label',labels(mark.kind));
    const field=html('textarea');
    field.dir='auto';
    field.value=mark.text;
    field.maxLength=4096;
    field.placeholder=labels(mark.kind==='text' || mark.kind==='note' ? mark.kind : 'comment');
    field.setAttribute('aria-label',field.placeholder);
    field.rows=3;
    const row=html('div','ink-edit-row');
    row.append(swatches(mark.color,next=>{mark.color=next;}));
    if(before)row.append(tool('remove',()=>{
      if (draft?.stale)return tip('readerInk.conflict');
      remove(mark.id);
    }));
    row.append(tool('cancel',dismiss),tool('apply',finish));
    item.append(field,row);
    draft={before,mark,item,field,stale:false};
    item.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.isComposing || e.keyCode===229)return;
      if (e.key==='Escape') {e.preventDefault(); dismiss();}
      else if(e.key==='Enter' && (e.ctrlKey||e.metaKey)) {e.preventDefault();finish();}
    });
    sync();
    desk.append(item);
    const page=viewer.getPageMeta(mark.page)?.wrap.getBoundingClientRect();
    const [x,y]=mark.boxes.length ? inkBox(mark.boxes[0],orient()) : inkPoint(mark.points![0],orient());
    const left=page ? page.left+x*page.width : innerWidth/2;
    const top=page ? page.top+y*page.height : innerHeight/2;
    const w=item.offsetWidth,h=item.offsetHeight;
    item.style.left=Math.max(8,Math.min(left-12,innerWidth-w-8))+'px';
    item.style.top=Math.max(44,Math.min(top+h+36>innerHeight ? top-h-8 : top+24,innerHeight-h-8))+'px';
    field.focus({preventScroll:true});
  }
  function edit(id:string) {
    const mark=history.list().find(m=>m.id===id);
    if (mark) compose({...mark},mark);
  }
  function at(e:PointerEvent,rect:DOMRect,rotation:number):Point {
    const [x,y]=inkPoint([unit((e.clientX-rect.left)/rect.width),unit((e.clientY-rect.top)/rect.height)],-rotation);
    return [unit(x),unit(y)];
  }
  function hit(page:number,pt:Point,w:number,h:number,radius:number) {
    const marks=history.list();
    for(let i=marks.length-1;i>=0;i--) {
      const m=marks[i];
      if(m.page===page && inkHit(m,pt,w,h,radius))return m;
    }
    return undefined;
  }
  function cancelStroke() {
    if (!stroke)return;
    const s=stroke;
    stroke=undefined;
    if (s.frame)cancelAnimationFrame(s.frame);
    if(scroll.hasPointerCapture(s.pointerId))scroll.releasePointerCapture(s.pointerId);
    s.layer.remove();
    if(s.erased.size)for(const item of s.host.querySelectorAll('.ink-erasing'))item.classList.remove('ink-erasing');
  }
  function sample(s:Stroke,e:PointerEvent) {
    const pt=at(e,s.rect,s.rotation);
    if (mode==='erase') {
      const target=hit(s.page,pt,s.width,s.height,5);
      if (target && !s.erased.has(target.id)) {
        s.erased.add(target.id);
        s.host.querySelector(`[data-ink-id="${target.id}"]`)?.classList.add('ink-erasing');
      }
      return;
    }
    const prev=s.points.at(-1);
    if (prev && Math.hypot((prev[0]-pt[0])*s.width,(prev[1]-pt[1])*s.height)<.25)return;
    if (s.points.length>=maxPoints) {s.tooLong=true;return;}
    s.points.push(pt);
    if (!s.frame) s.frame=requestAnimationFrame(()=>{
      s.frame=0;
      if (stroke!==s)return;
      // A long stroke should not be serialized from its first point every frame.
      const drawn=s.path.points;
      for(let i=drawn.numberOfItems;i<s.points.length;i++) {
        const point=s.layer.createSVGPoint();
        point.x=s.points[i][0]*s.width;
        point.y=s.points[i][1]*s.height;
        drawn.appendItem(point);
      }
    });
  }
  function begin(e:PointerEvent) {
    if (e.button!==0 || draft || stroke || scroll.classList.contains('grab-mode'))return;
    const el=e.target as Element;
    const tag=el.closest<SVGGElement>('[data-ink-id]');
    if (!opened && !tag)return;
    if(opened && markup(mode))return;
    const host=el.closest<HTMLElement>('.pdf-page-wrap');
    if(!host)return;
    const page=Number(host.dataset.page), meta=viewer.getPageMeta(page);
    const rect=host.getBoundingClientRect(), rotation=orient();
    if (!meta || meta.wrap!==host || !rect.width || !rect.height)return;
    const point=at(e,rect,rotation), {w,h}=metrics(meta,rotation);
    if (!opened || mode==='select') {
      const id=tag?.dataset.inkId ?? hit(page,point,w,h,2)?.id;
      if (id) {e.preventDefault(); e.stopPropagation(); edit(id);}
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (mode==='note'||mode==='text') {
      const [x,y]=point;
      compose({id:crypto.randomUUID(),page,kind:mode,color,boxes:[[x,y,0,0]],text:'',
        ...(mode==='text' ? {fontSize:13} : {})});
      return;
    }
    const {layer,paper}=makeLayer(meta,rotation);
    const path=svg('polyline',{fill:'none',stroke:color,'stroke-width':1.6,'stroke-linecap':'round','stroke-linejoin':'round'});
    paper.append(path);
    host.append(layer);
    stroke={pointerId:e.pointerId,page,rect,rotation,width:w,height:h,points:[],frame:0,layer,path,
      erased:new Set(),host,tooLong:false};
    try {scroll.setPointerCapture(e.pointerId);} catch { /* Synthetic input has no capture owner. */ }
    sample(stroke,e);
  }
  function update(e:PointerEvent) {
    const s=stroke;
    if(!s || e.pointerId!==s.pointerId)return;
    e.preventDefault();
    const points=e.getCoalescedEvents?.();
    if (points?.length)for(const event of points)sample(s,event);
    else sample(s,e);
  }
  function end(e:PointerEvent) {
    const s=stroke;
    if (!s) {
      if (opened && markup(mode) && !draft && e.button===0 && !selectFrame && !scroll.classList.contains('grab-mode')) {
        selectFrame=requestAnimationFrame(()=>{selectFrame=0;useSelection();});
      }
      return;
    }
    if(e.pointerId!==s.pointerId)return;
    e.preventDefault();
    sample(s,e);
    cancelStroke();
    if (s.tooLong)return tip('readerInk.stroke');
    if (mode==='erase') {
      if(s.erased.size)put(history.list().filter(m=>!s.erased.has(m.id)));
      return;
    }
    let l=1,r=0,t=1,b=0;
    const points=s.points;
    if(points.length===1)points.push([...points[0]]);
    for(const [x,y] of points) {l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);}
    const x=unit(l-.8/s.width),y=unit(t-.8/s.height);
    const boxes:Rect[]=[[x,y,unit(unit(r+.8/s.width)-x),unit(unit(b+.8/s.height)-y)]];
    put([...history.list(),{id:crypto.randomUUID(),page:s.page,kind:'ink',color,text:'',points,width:1.6,boxes}]);
  }
  const capture={signal,capture:true};
  scroll.addEventListener('pointerdown',begin,capture);
  scroll.addEventListener('pointermove',update,capture);
  scroll.addEventListener('pointerup',end,capture);
  for(const name of ['pointercancel','lostpointercapture'] as const) scroll.addEventListener(name,e=>{
    if(e.pointerId===stroke?.pointerId)cancelStroke();
  },capture);
  scroll.addEventListener('click',e=>{
    if (opened && !markup(mode) && mode!=='select') {e.preventDefault();e.stopPropagation();}
  },capture);
  scroll.addEventListener('scroll',cancelStroke,{signal,passive:true});
  window.addEventListener('blur',cancelStroke,{signal});
  document.addEventListener('keydown',e=>{
    if (!opened || e.defaultPrevented || draft || e.isComposing || e.keyCode===229 ||
      !(e.ctrlKey || e.metaKey) || e.altKey ||
      (e.target as Element)?.closest?.('textarea,input,[contenteditable]'))return;
    const key=e.key.toLowerCase();
    if (key==='z' || key==='y') {
      e.preventDefault(); e.stopImmediatePropagation();
      if(key==='y' || e.shiftKey)redo(); else undo();
    }
  },capture);
  window.addEventListener('storage',e=>{
    if (e.key!==null && e.key!==key)return;
    if (!history.reload())return;
    cancelStroke();
    if(draft) {draft.stale=true;tip('readerInk.conflict');}
    refresh();
  },{signal});
  function importMarks(marks:ReaderMark[],fingerprint:string) {
    if (draft || stroke || !history.importMarks(marks,fingerprint))return false;
    refresh();return true;
  }
  function repaint() {
    if (disposed)return;
    if (stroke) {
      const {host,rect,rotation}=stroke;
      const next=host.getBoundingClientRect();
      if (!host.isConnected || orient()!==rotation || rect.width!==next.width || rect.height!==next.height ||
          rect.top!==next.top || rect.left!==next.left)cancelStroke();
    }
    render.refresh();mirror?.refresh();
  }
  function destroy() {
    if(disposed)return;
    disposed=true;
    close();
    session.abort();
    render.destroy();mirror?.destroy();
    history.destroy();
    detachLiquidGlassElement(bar);
    bar.remove();
  }
  sync();
  return {toggle,close,active,repaint,marks:()=>history.list(),edit,remove,undo,redo,destroy,applyClip,
    showIn,importMarks,hasImported:()=>history.hasImported(),fingerprint:()=>history.fingerprint()};
}
