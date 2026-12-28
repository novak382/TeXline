import { cubicPath, paperStrokes } from './paperGeometry';
import './paperSurface.css';

type PaperRoot = Window & {
  __TEXLINE_PAPER__?: boolean;
  __TEXLINE_PLATFORM__?: string;
  webkit?: { messageHandlers?: { texline?: { postMessage(message: unknown): void } } };
};
export const nativePaper = typeof window !== 'undefined' && !!(window as PaperRoot).__TEXLINE_PAPER__;
const tablet = nativePaper && (window as PaperRoot).__TEXLINE_PLATFORM__ === 'ipados';
const channel = nativePaper ? (window as PaperRoot).webkit?.messageHandlers?.texline : undefined;
const send = (data: object) => channel?.postMessage({ paperSurface: data });
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.documentElement.classList.contains('reduce-motion') ||
  !!document.querySelector('#shell.reduce-motion');
type Frame = { el: HTMLElement; settling?: number; timeouts?: number; transferred?: boolean; map: boolean; fallback?: () => void; anchor?: () => DOMRect | {left:number;top:number;bottom:number}|null|undefined };
let map: Frame | undefined, lens: Frame | undefined, current: Frame | undefined;
let revision = 0, paint = 0, guard = 0, leave = 0;
let events: AbortController | undefined;
let resize: ResizeObserver | undefined, media: MutationObserver | undefined;
let size = '';
let last = '', pending = false, needsInk = false;
let travel: number[] | undefined;
// Only remember geometry and the opaque layout ID while a projection lives.
let projected: { id:string; x:number; y:number } | undefined;
let gliding = 0;
let prior: Map<string, DOMRect> | undefined;
let contact: ReturnType<typeof bindContact> | undefined;
const pathFor = (f?: Frame) => f?.map ? f.el.closest('.pm-scene')?.querySelector<SVGSVGElement>('.pm-connections') : null;
function restore(f?: Frame) {
  if (!f) return;
  f.el.removeAttribute('data-paper-ink');
  pathFor(f)?.removeAttribute('data-paper-wires');
}

// The native host is click-through. Observe only the active element, never
// capture touches, and let the editor own its real drag and click behavior.
function bindContact(f: Frame, signal: AbortSignal) {
  const { el } = f;
  // MediaQueryList.matches follows the live system setting. No change
  // listener or new query object is needed per touchpad sample.
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const shell = document.querySelector('#shell');
  const opts = { signal, passive:true };
  let press: AbortController | undefined;
  let hover = false, amount = 0, dx = 0, dy = 0, frame = 0;
  let sent = '';
  const flush = () => {
    frame = 0;
    if (current !== f || pending || document.hidden || el.dataset.paperInk !== 'live') return;
    const key = [amount,!!press,hover,dx,dy].join('/');
    if (sent === key || (!sent && !amount && !press && !hover)) return;
    sent = key;
    send({action:'contact',revision,amount,pressed:!!press,hover,dx,dy});
  };
  const queue = () => {
    if (frame || el.dataset.paperInk !== 'live') return;
    if (!sent && !amount && !press && !hover) return;
    frame = requestAnimationFrame(flush);
  };
  const release = () => {
    press?.abort();
    press = undefined;
    dx = dy = 0;
  };
  const reset = () => {
    release();
    hover = false;
    amount = 0;
    queue();
  };
  const clear = (keepZoom = false) => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    sent = '';
    hover = false;
    if (!keepZoom) amount = 0;
    release();
  };
  signal.addEventListener('abort',() => clear(),{once:true});
  window.addEventListener('blur',reset,opts);
  window.addEventListener('texline-glass-zoom', e => {
    const detail = (e as CustomEvent).detail;
    const value = detail?.amount;
    if (!Number.isFinite(value)) return;
    release();
    hover = false;
    const quiet = motion.matches || document.documentElement.classList.contains('reduce-motion') ||
      shell?.classList.contains('reduce-motion');
    amount = value === 0 || quiet ? 0 : Math.min(1,Math.max(-1,value));
    if (detail.coalesced === true) {
      // The gesture driver is already in its display tick. Deferring again
      // would leave native wire endpoints a frame behind their web labels.
      if (frame) cancelAnimationFrame(frame);
      flush();
    } else queue();
  },opts);
  el.addEventListener('pointerenter', e => {
    if (amount || e.pointerType === 'touch' || reduced()) return;
    hover = true;
    queue();
  },opts);
  el.addEventListener('pointerleave', () => { hover = false; queue(); },opts);
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary || amount || reduced() || el.dataset.paperInk !== 'live') return;
    release();
    press = new AbortController();
    const capture = {signal:press.signal,passive:true,capture:true};
    const {pointerId,clientX,clientY} = e;
    const end = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      if (event.type === 'pointercancel') hover = false;
      release();
      queue();
    };
    if (f.map && !el.closest('.pm-scene[data-pm-rail]')) {
      window.addEventListener('pointermove', event => {
        if (event.pointerId !== pointerId) return;
        dx = Math.round(16 * Math.tanh((event.clientX-clientX)/22))/8;
        dy = Math.round(16 * Math.tanh((event.clientY-clientY)/22))/8;
        queue();
      },capture);
    }
    window.addEventListener('pointerup',end,capture);
    window.addEventListener('pointercancel',end,capture);
    window.addEventListener('lostpointercapture',end,capture);
    window.addEventListener('scroll',reset,capture);
    queue();
  },opts);
  return {clear,queue};
}

function stop() {
  events?.abort(); events = undefined;
  contact = undefined;
  media?.disconnect(); media = undefined;
  resize?.disconnect(); resize = undefined;
  cancelAnimationFrame(paint);
  clearTimeout(guard);
  paint = guard = 0;
  gliding = 0;
  pending = needsInk = false;
  last = '';
  restore(current);
  current = undefined;
}

function drop(reason = 'closed') {
  if (current && reason !== 'closed') {
    window.dispatchEvent(new CustomEvent('texline-ink-fallback',{detail:{reason,revision}}));
  }
  const fallback = current?.fallback;
  stop();
  prior = projected = undefined;
  fallback?.();
  travel = undefined;
  clearTimeout(leave);
  send({ action:'hide', revision: ++revision, reduce: reduced() });
}

// A search sheet or a contextual menu belongs above the selected item.
// Relinquish the native plane until WebKit removes it, retaining no pixels.
function reconcile() {
  if (!current) return;
  if (document.hidden || document.querySelector('.pm-panel[data-find],.pm-actions')) {
    contact?.clear();
    cancelAnimationFrame(paint);
    clearTimeout(guard);
    paint = guard = 0;
    pending = false;
    gliding = 0;
    projected = undefined;
    last = '';
    restore(current);
    send({action:'hide',revision:++revision,reduce:true});
  } else raster(true);
}

function trace(svg: SVGSVGElement) {
  if (svg.dataset.paperWires !== 'live') return;
  const selected: number[] = [];
  for (let i=0; i<svg.children.length; i++) {
    if (svg.children[i].classList.contains('pm-traced')) selected.push(i);
  }
  send({action:'trace',revision,selected});
}

function raster(invalidate = false) {
  needsInk ||= invalidate;
  if (paint || !current || gliding) return;
  paint = requestAnimationFrame(() => {
    paint = 0;
    const f = current;
    if (!f || !f.el.isConnected || f.el.hidden || f.el.inert) return drop('inactive');
    if (document.hidden && f.map && !tablet && !last) return drop('hidden');
    if (document.hidden || document.querySelector('.pm-panel[data-find],.pm-actions')) return reconcile();
    const el = f.el, r = el.getBoundingClientRect();
    // Only a map's vectors use absolute viewport geometry. Reuse live
    // formula ink when tiling windows or raising a keyboard on the same
    // display. A changed backing density still needs a fresh snapshot.
    const {innerWidth,innerHeight,devicePixelRatio} = window;
    const extent = [r.width,r.height,devicePixelRatio,f.map ? innerWidth : 0,f.map ? innerHeight : 0].join('/');
    // Native point scale uses viewport width. Recheck that conversion
    // even when a page zoom leaves CSS ink bounds and density unchanged.
    const key = r.left + '/' + r.top + '/' + innerWidth + '/' + extent;
    needsInk ||= extent !== size;
    size = extent;
    const body = el.querySelector<HTMLElement>('.preview-content');
    if (r.width*r.height > 525000) return drop('budget');
    if (document.querySelector('.modal-backdrop.visible,.popover.visible,.pm-actions')) return drop('menu');
    const clipped = !r.width || !r.height || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight;
    const overflow = body && (body.scrollWidth > body.clientWidth+1 || body.scrollHeight > body.clientHeight+1);
    if (clipped || overflow) {
      // WebKit may publish the old scroll extents for a draft-to-canvas swap.
      // Re-measure only the active lens. Never project truly scrollable ink.
      if (!f.map && (f.settling ?? 0) < 2) {
        f.settling = (f.settling ?? 0) + 1;
        raster(true);
        return;
      }
      return drop(clipped ? 'bounds' : 'overflow');
    }
    f.settling = 0;
    const rect = { x:r.left, y:r.top, w:r.width, h:r.height, viewport:innerWidth, height:innerHeight };
    if (el.dataset.paperInk === 'gliding') {
      if (projected && Math.hypot(projected.x-r.left-r.width/2,projected.y-r.top-r.height/2) > 38 && !reduced()) {
        // Native completion is the only sync point. Do not photograph or
        // paint the destination glyphs while the old formula is in flight.
        gliding = ++revision;
        pending = true;
        const token = gliding;
        send({action:'glide',revision:token,...rect});
        clearTimeout(guard);
        guard = window.setTimeout(() => {
          if (current !== f || gliding !== token) return;
          gliding = 0;
          projected = undefined;
          raster(true);
        }, 620);
        return;
      }
    }
    if (!needsInk && last === key) return;
    if (!needsInk && !pending && !f.map && last && el.dataset.paperInk === 'live') {
      last = key;
      if (projected) { projected.x=r.left+r.width/2; projected.y=r.top+r.height/2; }
      send({action:'track',revision,...rect});
      return;
    }
    last = key;
    needsInk = false;
    const svg = pathFor(f);
    const lines = svg ? paperStrokes(svg) : [];
    if (!lines) return drop('geometry');
    pending = true;
    clearTimeout(guard);
    const anchor = f.anchor?.();
    const dark = f.map ? document.documentElement.classList.contains('theme-dark') : el.dataset.paper === 'night';
    el.dataset.paperInk = dark ? 'night' : 'day';
    // From source the new header may become visible one frame before
    // native ownership. Its lead must appear with it. Swift strips the
    // outgoing gutter from the snapshot before drawing the single path.
    if (svg && svg.dataset.paperWires === 'capture' && f.transferred) svg.removeAttribute('data-paper-wires');
    else if (svg && !tablet) svg.dataset.paperWires = 'capture';
    const rev = ++revision;
    const pictures = Array.from(el.querySelectorAll('.pm-media img,.pm-media canvas'), image => {
      const b = image.getBoundingClientRect();
      return {x:(b.left-r.left)/r.width,y:(b.top-r.top)/r.height,w:b.width/r.width,h:b.height/r.height};
    });
    contact?.clear(true);
    send({action:'show',revision:rev, ...rect, map:f.map, rail:f.map && !!el.closest('.pm-scene[data-pm-rail]'),
      lines, pictures, ...(travel ? {travel} : {}), dark, reduce: reduced(),
      ax:anchor?.left ?? r.left+r.width/2, ay:anchor?.bottom ?? r.top+r.height/2});
    travel = undefined;
    guard = window.setTimeout(() => {
      if (revision !== rev || !pending || f !== current) return;
      if (f.map || f.timeouts) return drop('timeout');
      f.timeouts = 1;
      pending = false;
      send({action:'handoff',revision:++revision});
      raster(true);
    }, tablet ? 2400 : 850);
  });
}

function use(f?: Frame) {
  clearTimeout(leave);
  // Invalidate outstanding reads, retaining the last complete native frame
  // during the synchronous switch and the incoming WebKit capture.
  if (current && current !== f && (pending || current.el.dataset.paperInk === 'live')) {
    send({action:'handoff',revision:++revision});
  }
  if (!f) {
    // Disposing one map scene and mounting the next are a single transaction.
    stop();
    leave = window.setTimeout(drop, reduced() ? 0 : 85);
    return;
  }
  if (f === current) return;
  stop();
  current = f;
  const el = f.el;
  // The gesture driver may have already advanced to the next live scene.
  // Its capture bounds must stay unscaled until WebKit has returned the ink.
  if (f.map) el.dataset.paperInk = 'waiting';
  const id = map?.el.dataset.kind === 'equation' ? map.el.dataset.pmNode : undefined;
  const follows = id && projected?.id === id && !reduced();
  if (follows) {
    el.dataset.paperInk = 'gliding';
    const svg = pathFor(f);
    if (svg) svg.dataset.paperWires = 'capture';
  }
  events = new AbortController();
  const { signal } = events;
  contact = bindContact(f,signal);
  let retries = 0;
  window.addEventListener('texline-ink', e => {
    const data = (e as CustomEvent).detail;
    if (data?.revision !== revision || (!pending && data.ok)) return;
    if (!el.isConnected) return drop();
    if (data.reason === 'arrived') {
      if (gliding !== data.revision) return;
      gliding = 0;
      f.transferred = true;
      projected = undefined;
      clearTimeout(guard);
      raster(true);
      return;
    }
    if (!data.ok && (data.reason === 'viewport' || data.reason === 'snapshot') && retries < 2) {
      // UIKit may still be dismissing the keyboard. Never replay old geometry.
      // A normal resize supersedes this one-shot retry, as does a new scene.
      clearTimeout(guard);
      pending = false;
      restore(f);
      last = '';
      send({action:data.reason === 'snapshot' ? 'handoff' : 'hide',revision:++revision,reduce:true});
      const token = revision;
      guard = window.setTimeout(() => {
        if (current === f && token === revision && !document.hidden) raster(true);
      }, ++retries === 1 ? 100 : 320);
      return;
    }
    if (!data.ok) return drop(data.reason ?? 'rejected');
    retries = 0;
    f.timeouts = 0;
    f.transferred = false;
    clearTimeout(guard); pending = false;
    const r = el.getBoundingClientRect();
    projected = id ? {id,x:r.left+r.width/2,y:r.top+r.height/2} : undefined;
    el.dataset.paperInk = 'live';
    contact?.queue();
    const svg = pathFor(f);
    if (svg) {
      svg.dataset.paperWires = 'live';
      if (svg.querySelector('.pm-traced')) trace(svg);
    }
  }, { signal });
  const theme = new MutationObserver(() => raster(true));
  theme.observe(document.documentElement,{attributes:true,attributeFilter:['class']});
  signal.addEventListener('abort', () => theme.disconnect(),{once:true});
  window.addEventListener('texline-appearance', () => raster(true), { signal });
  window.addEventListener('resize', () => raster(), { signal });
  window.addEventListener('pagehide', () => drop(), { signal });
  document.addEventListener('visibilitychange', reconcile, { signal });
  const panel = document.querySelector('.pm-panel');
  if (panel) {
    const sheets = new MutationObserver(reconcile);
    sheets.observe(panel,{attributes:true,attributeFilter:['data-find'],childList:true});
    signal.addEventListener('abort', () => sheets.disconnect(), {once:true});
  }
  resize = new ResizeObserver(() => raster());
  resize.observe(el);
  if (f.map) {
    const wires = pathFor(f);
    // The native foreground clears the outgoing line gutter. Keep the SVG
    // live while UIKit reflows the editor after keyboard dismissal.
    if (wires) {
      if (!tablet) wires.dataset.paperWires = 'capture';
      const highlights = new MutationObserver(() => trace(wires));
      highlights.observe(wires, {subtree:true,attributes:true,attributeFilter:['class']});
      signal.addEventListener('abort', () => highlights.disconnect(),{once:true});
    }
    media = new MutationObserver(() => raster(true));
    media.observe(el,{ childList:true, subtree:true, characterData:true });
    el.addEventListener('load', () => raster(true), {signal,capture:true});
    el.addEventListener('texline-math-fit', () => raster(true), {signal});
    el.closest('.pm-scene')?.addEventListener('click', e => {
      const node = (e.target as HTMLElement).closest<HTMLElement>('[data-pm-node]');
      if (!node || node === el || reduced()) return;
      const svg = pathFor(f);
      const link = Array.from(svg?.querySelectorAll('path') ?? []).find(p =>
        (p.dataset.pmFrom === node.dataset.pmNode && p.dataset.pmTo === el.dataset.pmNode) ||
        (p.dataset.pmTo === node.dataset.pmNode && p.dataset.pmFrom === el.dataset.pmNode));
      if (!link || !svg || link.dataset.origin === 'inferred') return;
      const r = svg.getBoundingClientRect();
      travel = cubicPath(link.getAttribute('d') || '',r.left,r.top);
      // Edge semantics can run opposite to the order of the drawn path.
      const b = el.getBoundingClientRect();
      const distance = (x:number,y:number) => Math.hypot(x-b.left-b.width/2, y-b.top-b.height/2);
      if (travel && distance(travel[0],travel[1]) > distance(travel[travel.length-2],travel[travel.length-1])) {
        const reversed: number[] = [];
        for (let i=travel.length-2; i>=0; i-=2) reversed.push(travel[i],travel[i+1]);
        travel = reversed;
      }
    },{signal,capture:true});
  } else {
    const style = new MutationObserver(() => raster());
    style.observe(el,{attributes:true,attributeFilter:['style','hidden','inert']});
    signal.addEventListener('abort', () => style.disconnect(),{once:true});
  }
  if (follows && f.map && el.closest('.paper-map[data-level=source]') && el.querySelector('.pm-media[data-source-key]')) {
    // The source card is a destination outline. Do not fly into it for
    // a single frame while CodeMirror lays out the real formula anchor.
    restore(f);
    el.dataset.paperBare = '';
    gliding = -1;
    guard = window.setTimeout(() => {
      if (current !== f || gliding !== -1) return;
      gliding = 0;
      delete el.dataset.paperBare;
      el.dataset.paperInk = 'gliding';
      raster(true);
    }, 260);
  } else raster(true);
}

// Keep a single layout's visible rectangles only during the synchronous swap.
function positions(el: HTMLElement) {
  const boxes = new Map<string,DOMRect>();
  const scene = el.closest('.pm-scene');
  if (scene && !reduced()) for (const n of scene.querySelectorAll<HTMLElement>('[data-pm-node]')) {
    if (boxes.size >= 48) break;
    boxes.set(n.dataset.pmNode!,n.getBoundingClientRect());
  }
  return boxes;
}

export function projectMap(el:HTMLElement, fallback: () => () => void) {
  let release: (() => void) | undefined;
  const f = map = {el,map:true,fallback: () => { if (el.isConnected) release ??= fallback(); }};
  if (lens) el.dataset.paperBare = '';
  const scene = el.closest('.pm-scene');
  if (scene && prior && !reduced()) {
    const next = positions(el);
    for (const n of scene.querySelectorAll<HTMLElement>('[data-pm-node]')) {
      if (n === el) continue;
      const old = prior.get(n.dataset.pmNode!), r = next.get(n.dataset.pmNode!);
      if (!r) continue;
      const dx = old ? (old.left+old.width/2-r.left-r.width/2) : 0;
      const dy = old ? (old.top+old.height/2-r.top-r.height/2) : 0;
      const k = Math.min(1, 38/Math.max(1,Math.hypot(dx,dy)));
      n.animate([{transform:'translate('+dx*k+'px,'+dy*k+'px)',opacity:old ? .65 : 0},
        {transform:'none',opacity:1}],{duration:235,easing:'cubic-bezier(.2,.76,.22,1)'});
    }
  }
  prior = undefined;
  use(lens ?? f);
  return () => {
    release?.();
    if (f === map) {
      delete el.dataset.paperBare;
      prior = positions(el);
      map = undefined;
      use(lens);
      queueMicrotask(() => { if (!map) { prior = undefined; travel = undefined; } });
    }
  };
}
export function projectFormula(el:HTMLElement, anchor: Frame['anchor']) {
  const f = lens = {el,anchor,map:false};
  if (map) map.el.dataset.paperBare = '';
  use(f);
  return () => {
    if (lens === f) { lens = undefined; if (map) delete map.el.dataset.paperBare; use(map); }
  };
}
