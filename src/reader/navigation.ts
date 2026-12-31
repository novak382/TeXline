import { foldPdfText, joinPdfText, renderPdfPageToCanvas, type PdfViewerController } from '../pdf/pdfViewer';
import './navigation.css';

type Row = { button: HTMLButtonElement; controller: AbortController; started: boolean };

// One running job. Keep the viewport and one extra row on either side.
function strip(list: HTMLElement, count: number, active: number, stride: number,
    make: (index: number, button: HTMLButtonElement) => void,
    paint: (index: number, button: HTMLButtonElement, signal: AbortSignal) => Promise<void>,
    horizontal = false) {
  const size = horizontal ? 'clientWidth' : 'clientHeight';
  const scroll = horizontal ? 'scrollLeft' : 'scrollTop';
  const offset = horizontal ? 'left' : 'top';
  const rail = document.createElement('section');
  rail.className = 'r-strip';
  // Stay below the layout engine's height limit for very frequent terms.
  const step = Math.min(stride, 16_000_000 / Math.max(1,count));
  rail.style[horizontal ? 'width' : 'height'] = count * step + 'px';
  list.replaceChildren(rail);
  const mounted = new Map<number, Row>();
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let frame = 0, busy = false, initial = true;
  let cursor = Math.max(0, Math.min(active,count-1)), center = cursor;

  function dispose(row: Row) {
    row.controller.abort();
    const canvas = row.button.querySelector('canvas');
    if (canvas) canvas.width = canvas.height = 0;
    row.button.remove();
  }
  async function drain() {
    if (busy) return;
    busy = true;
    try {
      while (!signal.aborted) {
        let next = -1;
        for (const [i,row] of mounted)
          if (!row.started && (next < 0 || Math.abs(i-center) < Math.abs(next-center))) next = i;
        const row = mounted.get(next);
        if (!row) break;
        row.started = true;
        // Page failures must not disable navigation or block later rows.
        try { await paint(next,row.button,row.controller.signal); }
        catch { if (!row.controller.signal.aborted) row.button.classList.add('unavailable'); }
      }
    } finally { busy = false; }
  }
  function rove(index: number) {
    cursor = index;
    for (const [i,row] of mounted) {
      const tab = i === index ? 0 : -1;
      if (row.button.tabIndex !== tab) row.button.tabIndex = tab;
    }
  }
  function factor(height:number) {
    return step === stride ? 1 : (count*stride-height) / Math.max(1,list.scrollHeight-height);
  }
  function layout() {
    const height = list[size];
    if (!height || !count || signal.aborted) return;
    const span = height / stride;
    const ratio = factor(height);
    if (initial) {
      initial = false;
      list[scroll] = ((cursor+.5)*stride-height/2) / ratio;
    }
    const top = list[scroll];
    const start = top * ratio / stride;
    center = start + span/2 - .5;
    const lo = Math.max(0, Math.floor(start) - 1);
    const hi = Math.min(count, Math.ceil(start + span) + 1);
    const focused = rail.contains(document.activeElement);
    for (const [i,row] of mounted) {
      if (i < lo || i >= hi) {
        dispose(row);
        mounted.delete(i);
      }
    }
    let following: HTMLButtonElement | null = null;
    for (let i = hi-1; i >= lo; --i) {
      let row = mounted.get(i);
      if (!row) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.index = String(i);
        make(i, button);
        rail.insertBefore(button, following);
        row = { button, controller:new AbortController(), started:false };
        mounted.set(i,row);
      }
      if (!row.button.style[offset] || step < stride)
        row.button.style[offset] = (step === stride ? i*stride : top + (i-start)*stride) + 'px';
      following = row.button;
    }
    rove(mounted.has(cursor) ? cursor : Math.max(lo, Math.min(hi-1, Math.round(center))));
    if (focused && !rail.contains(document.activeElement)) mounted.get(cursor)?.button.focus({preventScroll:true});
    void drain();
  }
  const schedule = () => {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(() => { frame = 0; layout(); });
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(list);
  list.addEventListener('scroll', schedule, {signal, passive:true});
  if (horizontal) list.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    event.preventDefault();
    list.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1);
  }, {signal, passive:false});
  rail.addEventListener('focusin', event => {
    if (event.target instanceof HTMLButtonElement) rove(Number(event.target.dataset.index));
  }, {signal});
  rail.addEventListener('keydown', event => {
    if (event.altKey || event.isComposing) return;
    const span = Math.max(1, Math.floor(list[size]/stride));
    const targets: Record<string,number> = {ArrowDown:cursor+1, ArrowUp:cursor-1,
      PageDown:cursor+span, PageUp:cursor-span, Home:0, End:count-1};
    if (horizontal) Object.assign(targets,{ArrowLeft:cursor-1,ArrowRight:cursor+1});
    if (!Object.hasOwn(targets,event.key)) return;
    event.preventDefault();
    const target = Math.max(0,Math.min(count-1,targets[event.key]));
    reveal(target);
    mounted.get(target)?.button.focus({preventScroll:true});
  }, {signal});
  function reveal(target:number){
    if(signal.aborted || target<0 || target>=count)return;
    const y = target*stride;
    const h = list[size];
    const ratio = factor(h);
    if (y < list[scroll]*ratio) list[scroll] = y / ratio;
    else if (y+stride > list[scroll]*ratio+h) list[scroll] = (y+stride-h) / ratio;
    rove(target);
    layout();
  }
  layout();
  return Object.assign(() => {
    lifecycle.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    for (const row of mounted.values()) dispose(row);
    mounted.clear();
    rail.remove();
  }, {reveal});
}

export function thumbnails(list:HTMLElement,viewer:PdfViewerController,current:number,t:(key:string)=>string,
    go:(p:number)=>void,organize?:(pages:number[])=>void, horizontal=false):()=>void {
  const doc = viewer.getReaderDocument();
  if (!doc) return () => {};
  const selection = new Set<number>();
  const footer = document.createElement('button');
  footer.id = 'arrange-selected';
  footer.type = 'button';
  footer.title = t('readerPro.pickPages');
  if (organize) {
    footer.onclick = () => organize([...selection].sort((a,b) => a-b));
    list.parentElement!.append(footer);
  }
  let anchor = Math.max(1, Math.min(current,doc.numPages));
  function label() {
    footer.textContent = t('readerPro.organize') + (selection.size ? ' · ' + selection.size : '');
  }
  label();
  function select(page:number, range:boolean, additive:boolean) {
    if (range) {
      if (!additive) selection.clear();
      for (let i=Math.min(anchor,page); i<=Math.max(anchor,page); ++i) selection.add(i);
    } else {
      anchor = page;
      if (!selection.delete(page)) selection.add(page);
    }
    for (const b of list.querySelectorAll<HTMLButtonElement>('.r-thumb'))
      b.setAttribute('aria-pressed',String(selection.has(Number(b.dataset.page))));
    label();
  }
  const stop = strip(list, doc.numPages, current-1, horizontal ? 94 : 188, (i,b) => {
    const page = i+1;
    b.className = 'r-thumb';
    b.dataset.page = String(page);
    if (current === page) b.setAttribute('aria-current','page');
    const leaf = document.createElement('span');
    leaf.className = 'r-leaf';
    const num = document.createElement('span');
    num.textContent = String(page);
    b.append(leaf,num);
    if (!organize) {
      b.onclick = () => go(page);
      return;
    }
    b.setAttribute('aria-pressed',String(selection.has(page)));
    b.setAttribute('aria-keyshortcuts','Space');
    const pick = document.createElement('span');
    pick.className = 'r-pick';
    pick.title = t('readerPro.pickPages');
    b.append(pick);
    b.onclick = e => {
      if (pick.contains(e.target as Node) || e.ctrlKey || e.metaKey || e.shiftKey)
        select(page,e.shiftKey,e.ctrlKey || e.metaKey);
      else go(page);
    };
    b.onkeydown = e => {
      if (e.key !== ' ') return;
      e.preventDefault();
      if (!e.repeat) select(page,e.shiftKey,e.ctrlKey || e.metaKey);
    };
  }, async (i,b,signal) => {
    const page = await doc.getPage(i+1);
    try {
      signal.throwIfAborted();
      const delta = viewer.getReaderRotation();
      const view = page.getViewport({scale:1, rotation:(page.rotate+delta+360)%360});
      const scale = horizontal ? Math.min(76/view.width,98/view.height) : Math.min(196/view.width,146/view.height);
      if (!(scale > 0 && Number.isFinite(scale))) return;
      const cv = await renderPdfPageToCanvas(page,scale,signal,true,delta);
      if (signal.aborted || viewer.getReaderDocument() !== doc) cv.width = cv.height = 0;
      else {
        cv.style.height = 'auto';
        b.firstElementChild!.append(cv);
      }
    } finally {
      if (!viewer.getPageMeta(i+1)?.hydrated) page.cleanup();
    }
  }, horizontal);
  const pane = viewer.getPageMeta(anchor)?.wrap.closest('.pdf-scroll');
  let frame = 0;
  function sync() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const page = viewer.getCurrentPageNumber();
      if (page < 1 || current === page) return;
      current = page;
      list.querySelector('.r-thumb[aria-current]')?.removeAttribute('aria-current');
      list.querySelector('.r-thumb[data-page="' + page + '"]')?.setAttribute('aria-current','page');
    });
  }
  pane?.addEventListener('scroll', sync, {passive:true});
  return () => {
    pane?.removeEventListener('scroll', sync);
    cancelAnimationFrame(frame);
    stop();
    footer.remove();
    selection.clear();
  };
}

export type ResultRows = (()=>void) & {select?:(index:number)=>void};
export function resultRows(list:HTMLElement,viewer:PdfViewerController,text:string,active:number,
    jump:(n:number)=>void):ResultRows {
  const doc = viewer.getReaderDocument();
  const groups = viewer.readerMatches();
  const last = groups.at(-1);
  const query = text.trim();
  const needle = foldPdfText(query);
  if (!doc || !last || !needle) return () => {};
  function group(i:number) {
    let a = 0, b = groups.length;
    while (b-a > 1) {
      const mid = (a+b) >>> 1;
      if (groups[mid].before <= i) a = mid;
      else b = mid;
    }
    return groups[a];
  }
  // Only the last page, with bounded offsets. Huge layers keep a query-only row.
  let cached: { page:number; raw:string; positions:number[]; starts:number[] } | undefined;
  function snippet(b: HTMLButtonElement, offset: number) {
    if (!cached) return;
    const {raw,positions,starts} = cached;
    const start = starts[offset];
    if (start === undefined) return;
    const left = positions[start], right = positions[start+needle.length-1]+1;
    const mark = document.createElement('mark');
    mark.textContent = raw.slice(left,right);
    let from = Math.max(0,left-12), to = Math.min(raw.length,right+32);
    if (/[\uDC00-\uDFFF]/.test(raw.charAt(from))) --from;
    if (/[\uDC00-\uDFFF]/.test(raw.charAt(to))) ++to;
    b.lastElementChild!.replaceChildren((from ? '…' : '') + raw.slice(from,left),
      mark, raw.slice(right,to) + (to < raw.length ? '…' : ''));
  }
  const stop = strip(list, last.before+last.count, active, 52, (i,b) => {
    const page = group(i).page;
    b.className = 'r-result';
    b.dataset.page = String(page);
    if (active === i) b.setAttribute('aria-current','true');
    const num = document.createElement('span');
    num.textContent = String(page);
    const body = document.createElement('span');
    body.textContent = query.slice(0,128);
    b.append(num,body);
    b.onclick = () => {
      active=i;
      list.querySelector('.r-result[aria-current]')?.removeAttribute('aria-current');
      b.setAttribute('aria-current','true');
      jump(i);
    };
  }, async (i,b,signal) => {
    if (b.querySelector('mark')) return;
    const {page,before} = group(i);
    if (cached?.page !== page) {
      const proxy = await doc.getPage(page);
      try {
        signal.throwIfAborted();
        const tc = await proxy.getTextContent();
        signal.throwIfAborted();
        if (doc !== viewer.getReaderDocument()) return;
        let length = 0;
        for (const run of tc.items) {
          if ('str' in run) length += run.str.length + Number(!!run.hasEOL);
          if (length > 200_000) break;
        }
        const raw = length <= 200_000 ? joinPdfText(tc.items) : '';
        const positions:number[] = [], starts:number[] = [];
        const folded = foldPdfText(raw, positions);
        for (let j=folded.indexOf(needle); j!==-1; j=folded.indexOf(needle,j+needle.length)) starts.push(j);
        cached = {page,raw,positions,starts};
      } finally { if (!viewer.getPageMeta(page)?.hydrated) proxy.cleanup(); }
    }
    // Resolve adjacent hits in the same pass, even across a page boundary.
    for (const row of list.querySelectorAll<HTMLButtonElement>('.r-result')) {
      if (row.dataset.page === String(page) && !row.querySelector('mark'))
        snippet(row, Number(row.dataset.index)-before);
    }
  });
  // Keep the mounted rows, thumbnail-sized text cache and keyboard focus
  // while stepping through matches of this query.
  return Object.assign(() => { stop(); cached = undefined; }, {
    select(index:number){
      if(active===index)return;
      active=index;
      list.querySelector('.r-result[aria-current]')?.removeAttribute('aria-current');
      stop.reveal(index);
      list.querySelector('.r-result[data-index="'+index+'"]')?.setAttribute('aria-current','true');
    }
  });
}
