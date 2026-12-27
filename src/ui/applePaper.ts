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
  !!document.querySelector('#shell.reduce-motion');
type Frame = { el: HTMLElement; map: boolean; fallback?: () => void; anchor?: () => DOMRect | {left:number;top:number;bottom:number}|null|undefined };
let map: Frame | undefined, lens: Frame | undefined, current: Frame | undefined;
let revision = 0, paint = 0, guard = 0, leave = 0;
let events: AbortController | undefined;
let resize: ResizeObserver | undefined, media: MutationObserver | undefined;
let size = '';
let last = '', pending = false, needsInk = false;
let travel: number[] | undefined;
let prior: Map<string, DOMRect> | undefined;
const pathFor = (f?: Frame) => f?.map ? f.el.closest('.pm-scene')?.querySelector<SVGSVGElement>('.pm-connections') : null;
function restore(f?: Frame) {
  if (!f) return;
  f.el.removeAttribute('data-paper-ink');
  pathFor(f)?.removeAttribute('data-paper-wires');
}

function stop() {
  events?.abort(); events = undefined;
  media?.disconnect(); media = undefined;
  resize?.disconnect(); resize = undefined;
  cancelAnimationFrame(paint);
  clearTimeout(guard);
  paint = guard = 0;
  pending = needsInk = false;
  last = '';
  restore(current);
  current = undefined;
}

function drop(reason = 'closed') {
  if (current && tablet && reason !== 'closed') {
    window.dispatchEvent(new CustomEvent('texline-ink-fallback',{detail:{reason,revision}}));
  }
  const fallback = current?.fallback;
  stop();
  prior = undefined;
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
    cancelAnimationFrame(paint);
    clearTimeout(guard);
    paint = guard = 0;
    pending = false;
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
  if (paint || !current) return;
  paint = requestAnimationFrame(() => {
    paint = 0;
    const f = current;
    if (!f || !f.el.isConnected || f.el.hidden || f.el.inert) return drop('inactive');
    if ((tablet && document.hidden) || document.querySelector('.pm-panel[data-find],.pm-actions')) return reconcile();
    const el = f.el, r = el.getBoundingClientRect();
    const key = [r.left,r.top,r.width,r.height,innerWidth,innerHeight].join('/');
    const extent = [r.width,r.height,innerWidth,innerHeight].join('/');
    needsInk ||= extent !== size;
    size = extent;
    const body = el.querySelector<HTMLElement>('.preview-content');
    if (!r.width || !r.height || r.width*r.height > 525000 ||
        r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight ||
        (body && (body.scrollWidth > body.clientWidth+1 || body.scrollHeight > body.clientHeight+1)) ||
        document.hidden || document.querySelector('.modal-backdrop.visible,.popover.visible,.pm-actions')) return drop('bounds');
    const rect = { x:r.left, y:r.top, w:r.width, h:r.height, viewport:innerWidth, height:innerHeight };
    if (!needsInk && last === key) return;
    if (!needsInk && !pending && !f.map && last && el.dataset.paperInk === 'live') {
      last = key;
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
    if (svg && !tablet) svg.dataset.paperWires = 'capture';
    const rev = ++revision;
    const pictures = Array.from(el.querySelectorAll('.pm-media img,.pm-media canvas'), image => {
      const b = image.getBoundingClientRect();
      return {x:(b.left-r.left)/r.width,y:(b.top-r.top)/r.height,w:b.width/r.width,h:b.height/r.height};
    });
    send({action:'show',revision:rev, ...rect, map:f.map, lines, pictures, ...(travel ? {travel} : {}), dark, reduce: reduced(),
      ax:anchor?.left ?? r.left+r.width/2, ay:anchor?.bottom ?? r.top+r.height/2});
    travel = undefined;
    guard = window.setTimeout(() => { if (revision===rev && pending) drop('timeout'); }, tablet ? 2400 : 850);
  });
}

function use(f?: Frame) {
  clearTimeout(leave);
  // WebKit paints the incoming glyphs while capturing their foreground.
  // Relinquish the previous projection before that paint, keeping its glass.
  if (current && current !== f && (current.map || f?.map) && (pending || current.el.dataset.paperInk === 'live')) {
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
  events = new AbortController();
  const { signal } = events;
  let retries = 0;
  window.addEventListener('texline-ink', e => {
    const data = (e as CustomEvent).detail;
    if (data?.revision !== revision || (!pending && data.ok)) return;
    if (!el.isConnected) return drop();
    if (!data.ok && (data.reason === 'viewport' || data.reason === 'snapshot') && retries < 2) {
      // UIKit may still be dismissing the keyboard. Never replay old geometry.
      // A normal resize supersedes this one-shot retry, as does a new scene.
      clearTimeout(guard);
      pending = false;
      restore(f);
      last = '';
      send({action:'hide',revision:++revision,reduce:true});
      const token = revision;
      guard = window.setTimeout(() => {
        if (current === f && token === revision && !document.hidden) raster(true);
      }, ++retries === 1 ? 100 : 320);
      return;
    }
    if (!data.ok) return drop(data.reason ?? 'rejected');
    retries = 0;
    clearTimeout(guard); pending = false;
    el.dataset.paperInk = 'live';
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
  window.addEventListener('resize', () => raster(true), { signal });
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
  raster(true);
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
