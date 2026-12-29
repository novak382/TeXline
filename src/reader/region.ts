import type { PdfViewerController } from '../pdf/pdfViewer';
import { monoIcon, renderMonoSvg } from '../ui/icons';
import { t as translate } from '../ui/i18n';
import { detachLiquidGlassElement, syncLiquidGlassElement } from '../ui/liquidGlass';
import type { Clip } from './clippings';
import { glyph } from './glyphs';
import { boxForDrag, withSource, type RegionBox } from './regionGeometry';
import { capturePage } from './regionRender';
import './region.css';

export { printReader } from './regionRender';

interface RegionOptions {
  desk: HTMLElement;
  scroll: HTMLElement;
  viewer: PdfViewerController;
  name: string;
  t: (key:string)=>string;
  tip: (key:string)=>void;
  save?: (png:Blob,page:number)=>Promise<void>;
  ask?: (png:Blob,page:number)=>void;
  excerpt?: (clip:Clip)=>void;
  closed: ()=>void;
  compact?: boolean;
}

interface Drag {
  id:number;
  page:number;
  startX:number;
  startY:number;
  wrap:HTMLElement;
  bounds:DOMRect;
}

const clamp = (n:number,lo:number,hi:number) => Math.max(lo,Math.min(hi,n));
const icon = {
  copy: renderMonoSvg('<rect x="5.1" y="5.2" width="8.7" height="8.7" rx="1.7"/><path d="M10.8 5V3.8a1.7 1.7 0 0 0-1.7-1.7H3.9a1.7 1.7 0 0 0-1.7 1.7v5.3a1.7 1.7 0 0 0 1.7 1.7h1"/>'),
  save: glyph.save,
  excerpt: renderMonoSvg('<path d="M12.8 6.5V3.8a1.6 1.6 0 0 0-1.6-1.6H4.1a1.6 1.6 0 0 0-1.6 1.6v8.5a1.6 1.6 0 0 0 1.6 1.6H7M5 5h5M5 7.7h2.5M11.8 8.9v5.3M9.1 11.6h5.4"/>'),
  ask: monoIcon('agent'),
  close: monoIcon('close'),
};

export function startRegion(opts:RegionOptions):()=>void {
  const { desk,scroll,viewer,t,tip } = opts;
  const root = new AbortController(), {signal} = root;
  const doc = viewer.getReaderDocument(), rotation = viewer.getReaderRotation();
  const view = scroll.getBoundingClientRect();
  const plane = document.createElement('div');
  plane.className = 'reader-region-plane';
  plane.setAttribute('aria-label',t('readerRegion.capture'));
  plane.setAttribute('role','region');
  plane.tabIndex = -1;
  Object.assign(plane.style,{left:view.left+'px',top:view.top+'px',width:view.width+'px',height:view.height+'px'});
  const bounds = document.createElement('div');
  bounds.className = 'reader-region-bounds';
  bounds.hidden = true;
  plane.append(bounds);
  desk.append(plane);
  const originalFocus = document.activeElement;
  plane.focus({preventScroll:true});
  viewer.hideLinkPreview();
  const popup = document.createElement('aside');
  popup.className = 'reader-region-tools pdf-sel-pill';
  popup.setAttribute('aria-label',t('readerRegion.capture'));
  const preview = opts.compact ? undefined : document.createElement('canvas');
  if (preview) preview.className = 'reader-region-preview';
  let task: AbortController|undefined, drag: Drag|undefined, shown: Drag|undefined;
  let active = false, frame = 0, pick: HTMLButtonElement|undefined;
  function clear() {
    task?.abort();
    task = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    pick = undefined;
    shown = undefined;
    if (drag && plane.hasPointerCapture(drag.id)) plane.releasePointerCapture(drag.id);
    drag = undefined;
    plane.removeAttribute('aria-busy');
    bounds.hidden = true;
    if (popup.isConnected) {
      detachLiquidGlassElement(popup);
      popup.remove();
    }
    popup.classList.remove('visible');
    popup.replaceChildren();
    if (preview) preview.width = preview.height = 0;
  }
  function close() {
    if (signal.aborted) return;
    const hasFocus = document.activeElement === plane || popup.contains(document.activeElement);
    root.abort();
    clear();
    plane.remove();
    if (hasFocus && !active) {
      const focus = originalFocus instanceof HTMLElement && originalFocus.isConnected &&
        originalFocus !== document.body ? originalFocus : scroll;
      focus.focus({preventScroll:true});
    }
    opts.closed();
  }
  function valid(d:Drag) {
    if (signal.aborted || !d.wrap.isConnected || viewer.getReaderDocument() !== doc ||
        viewer.getReaderRotation() !== rotation || Number(d.wrap.dataset.page) !== d.page) return false;
    const current = d.wrap.getBoundingClientRect();
    return Math.abs(current.height-d.bounds.height)<1 && Math.abs(current.width-d.bounds.width)<1 &&
      Math.abs(current.left-d.bounds.left)<1 && Math.abs(current.top-d.bounds.top)<1;
  }
  function draw(d:Drag,x:number,y:number) {
    const b = d.bounds;
    const region = boxForDrag(b,d.startX,d.startY,x,y);
    bounds.hidden = !region;
    if (!region) return;
    Object.assign(bounds.style,{
      left:(b.left-view.left+region[0]*b.width)+'px', top:(b.top-view.top+region[1]*b.height)+'px',
      width:(region[2]*b.width)+'px', height:(region[3]*b.height)+'px',
    });
    return region;
  }
  function action(name:keyof typeof icon, run:()=>void) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = name;
    button.title = t('readerRegion.' + name);
    button.setAttribute('aria-label',button.title);
    button.innerHTML = icon[name];
    if (name === 'copy') {
      button.append(document.createTextNode(button.title));
      pick = button;
    }
    button.onclick = () => {
      if (signal.aborted || active) return;
      if (!shown || !valid(shown)) return close();
      active = true;
      close();
      scroll.focus({preventScroll:true});
      run();
    };
    return button;
  }
  function show(d:Drag,box:RegionBox,png:Blob,width:number,height:number) {
    shown = d;
    const page = d.page;
    const name = opts.name.split(/[\\/]/).pop() || '';
    const source = translate('readerWeb.reference',{pages:page,name});
    const tagged = withSource(png,source);
    const copy = async () => {
      try {
        await navigator.clipboard.write([new ClipboardItem({
          'image/png':tagged,
          'text/plain':new Blob([source],{type:'text/plain'}),
        })]);
        tip('readerRegion.copied');
      } catch { tip('readerRegion.copyFailed'); }
    };
    const excerpt = () => opts.excerpt?.({page,end:page,
      text:t('readerRegion.region')+' · '+width+' × '+height,boxes:[[page,...box]]});
    const save = async () => {
      try { await opts.save?.(tagged,page); }
      catch { tip('readerRegion.failed'); }
    };
    // Only visible pixels go to the Codex confirmation sheet. Its caller
    // controls the message and any source label the user chooses to disclose.
    const header = document.createElement('div');
    const folio = document.createElement('strong');
    folio.textContent = page + '_';
    const pixels = document.createElement('span');
    pixels.textContent = width+' × '+height;
    header.append(folio,pixels,action('close',()=>{}));
    const footer = document.createElement('footer');
    footer.append(action('copy',copy));
    if (opts.save) footer.append(action('save',save));
    if (opts.excerpt) footer.append(action('excerpt',excerpt));
    if (opts.ask) footer.append(action('ask',()=>opts.ask?.(png,page)));
    if (preview) popup.append(header,preview,footer);
    else {
      popup.append(footer);
      if (pick) pick.title = source + ' · ' + pixels.textContent;
    }
    desk.append(popup);
    popup.classList.add('visible');
    const r = bounds.getBoundingClientRect();
    const w = popup.offsetWidth, h = popup.offsetHeight;
    const top = Math.max(8,view.top+8), right = Math.min(innerWidth,view.right)-8, end = Math.min(innerHeight,view.bottom)-8;
    let x = r.left+r.width/2-w/2, y = r.bottom+10;
    if (y+h>end) {
      if (r.top-h-10>top) y = r.top-h-10;
      else {
        x = r.right+10+w<right ? r.right+10 : r.left-w-10;
        y = r.top + (r.height-h)/2;
      }
    }
    popup.style.left = clamp(x,Math.max(8,view.left+8),right-w)+'px';
    popup.style.top = clamp(y,top,end-h)+'px';
    syncLiquidGlassElement(popup);
    pick?.focus({preventScroll:true});
  }

  plane.addEventListener('pointerdown',e => {
    if (!e.isPrimary || e.button !== 0 || !doc) return;
    e.preventDefault();
    clear();
    const wrap = document.elementsFromPoint(e.clientX,e.clientY)
      .find(el=>el.classList.contains('pdf-page-wrap') && scroll.contains(el)) as HTMLElement|undefined;
    const page = Number(wrap?.dataset.page);
    if (!wrap || !Number.isInteger(page) || page < 1 || page > doc.numPages) return;
    scroll.scrollTo({left:scroll.scrollLeft,top:scroll.scrollTop,behavior:'instant'});
    if (e.isTrusted) plane.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId,page,startX:e.clientX,startY:e.clientY,wrap,bounds:wrap.getBoundingClientRect()};
  },{signal});
  let x = 0, y = 0;
  plane.addEventListener('pointermove',e=>{
    if (e.pointerId !== drag?.id) return;
    x = e.clientX; y = e.clientY;
    if (!frame) frame = requestAnimationFrame(()=>{
      frame = 0;
      if (drag) draw(drag,x,y);
    });
  },{signal});
  plane.addEventListener('pointercancel',e=>{ if (e.pointerId === drag?.id) clear(); },{signal});
  plane.addEventListener('lostpointercapture',e=>{ if (e.pointerId === drag?.id) clear(); },{signal});
  plane.addEventListener('pointerup',async e=>{
    if (!doc || !drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = undefined;
    if (!valid(d)) return close();
    const box = draw(d,e.clientX,e.clientY);
    if (!box) return clear();
    const capture = task = new AbortController();
    plane.setAttribute('aria-busy','true');
    try {
      const result = await capturePage(doc,d.page,rotation,box,capture.signal,preview);
      if (capture.signal.aborted) return;
      if (!valid(d)) return close();
      plane.removeAttribute('aria-busy');
      show(d,box,result.blob,result.width,result.height);
    } catch (err) {
      if (capture.signal.aborted) return;
      close();
      tip(err instanceof Error && err.message==='readerRegion.denied' ? err.message : 'readerRegion.failed');
    }
  },{signal});
  plane.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();close();},{signal});
  document.addEventListener('pointerdown',e=>{
    if (!plane.contains(e.target as Node) && !popup.contains(e.target as Node)) close();
  },{capture:true,signal});
  document.addEventListener('keydown',e=>{
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Tab') {
      if (!shown) return close();
      e.preventDefault();
      const buttons = Array.from(popup.querySelectorAll('button'));
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(i+(e.shiftKey ? -1 : 1)+buttons.length)%buttons.length]?.focus({preventScroll:true});
      return;
    }
    if (e.key === 'Escape' || (pick && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key==='Escape') close();
      else pick?.click();
    }
  },{capture:true,signal});
  // A smooth page jump can still be settling when capture is armed.
  // Once coordinates have been picked, invalidate only if the page moved.
  scroll.addEventListener('scroll',()=>{
    const target = drag || shown;
    if (target && !valid(target)) close();
  },{passive:true,signal});
  const resize = new ResizeObserver(() => {
    const now = scroll.getBoundingClientRect();
    if (Math.abs(now.width-view.width) >= 1 || Math.abs(now.height-view.height) >= 1 ||
        Math.abs(now.left-view.left) >= 1 || Math.abs(now.top-view.top) >= 1) close();
  });
  resize.observe(scroll);
  signal.addEventListener('abort',()=>resize.disconnect(),{once:true});
  window.addEventListener('resize',close,{signal});
  if (!doc || !view.width || !view.height) queueMicrotask(close);
  else tip('readerRegion.draw');
  return close;
}
