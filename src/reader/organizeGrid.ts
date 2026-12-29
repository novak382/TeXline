import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { renderPdfPageToCanvas, type PdfViewerController } from '../pdf/pdfViewer';
import type { PagePlan } from './readerTypes';
import { OrganizerModel } from './organizeModel';

function read(file: File, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const cancel = () => reader.abort();
    const done = () => signal.removeEventListener('abort', cancel);
    reader.onerror = () => { done(); reject(reader.error); };
    reader.onabort = () => { done(); reject(signal.reason); };
    reader.onload = () => { done(); resolve(new Uint8Array(reader.result as ArrayBuffer)); };
    signal.addEventListener('abort', cancel, {once:true});
    reader.readAsArrayBuffer(file);
  });
}

// The primary viewer owns its PDF. Imports hold at most one extra document,
// scoped to visible thumbnails. No object URL, duplicate primary or standby worker.
export class ImportedPdf {
  private task?: PDFDocumentLoadingTask;
  private source?: File;
  private readonly life = new AbortController();
  has(file: File) { return file === this.source && !!this.task; }
  async get(file: File): Promise<PDFDocumentProxy> {
    const signal = this.life.signal;
    signal.throwIfAborted();
    if (file === this.source && this.task) return this.task.promise;
    await this.release();
    const { getDocument } = await import('../pdf/pdfCompatibility');
    const data = await read(file, signal);
    signal.throwIfAborted();
    this.source = file;
    this.task = getDocument({
      data, cMapUrl: new URL('/pdfjs/cmaps/', location.href).href, cMapPacked: true,
      standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href,
      useSystemFonts: false, disableFontFace: false, useWorkerFetch: false, isEvalSupported: false,
    });
    return this.task.promise;
  }
  private async release() {
    const task = this.task;
    this.task = this.source = undefined;
    if (task) await task.destroy().catch(() => {});
  }
  destroy() {
    this.life.abort();
    return this.release();
  }
}

type Cell = { tile: HTMLElement; leaf: HTMLElement; item: PagePlan[number]; loaded: boolean; };
type Options = {
  host: HTMLElement;
  model: OrganizerModel;
  primary: PDFDocumentProxy;
  viewer: PdfViewerController;
  name: string;
  t: (key: string) => string;
  changed: (move?: boolean) => void;
  blocked: () => boolean;
};

// Grid cells have a fixed row stride, so opening a 5,000-page paper has the
// same initial drawing budget as opening a short paper.
const ROW = 179;
export function mountGrid({host, model, primary, viewer, name, t, changed, blocked}: Options) {
  const cells = new Map<number, Cell>(), life = new AbortController();
  const board = document.createElement('div');
  board.className = 'org-board';
  host.appendChild(board);
  const stop = life.signal;
  let cols = 1, frame = 0, running = false;
  let active: { cell: Cell; controller: AbortController } | undefined;
  let auxiliary: ImportedPdf | undefined;
  let cursor: { pointer: number; page: number; x: number; y: number; currentX: number; currentY: number; moving: boolean } | undefined;
  let insert = -1, panFrame = 0;

  function evict(cell: Cell) {
    if (active?.cell === cell) active.controller.abort();
    const canvas = cell.leaf.querySelector('canvas');
    if (canvas) canvas.width = canvas.height = 0;
    cell.tile.remove();
  }
  async function draw() {
    if (running || stop.aborted || blocked()) return;
    running = true;
    try {
      while (!stop.aborted && !blocked()) {
        let wanted: Cell | undefined, best = Infinity;
        const min = Math.floor(host.scrollTop / ROW), max = Math.floor((host.scrollTop + host.clientHeight) / ROW);
        // Prefer the visible rows. Reuse an already loaded merge source when priorities tie.
        for (const [index, cell] of cells) {
          if (cell.loaded) continue;
          const y = Math.floor(index / cols);
          const reuse = cell.item.source && auxiliary?.has(model.files[cell.item.source - 1]);
          const cost = Math.max(0,min-y,y-max)*100 + Math.abs(y - (min+max)/2) - (reuse ? 5 : 0);
          if (cost < best) { wanted = cell; best = cost; }
        }
        if (!wanted) break;
        const controller = new AbortController(), signal = controller.signal;
        active = { cell: wanted, controller };
        const {source, page, rotation} = wanted.item;
        let pdfPage: PDFPageProxy | undefined;
        try {
          const pdf = source ? await (auxiliary ??= new ImportedPdf()).get(model.files[source-1]) : primary;
          signal.throwIfAborted();
          pdfPage = await pdf.getPage(page);
          signal.throwIfAborted();
          const vp = pdfPage.getViewport({scale:1}), turn = rotation % 180 !== 0;
          const scale = Math.min(108/(turn ? vp.height : vp.width), 127/(turn ? vp.width : vp.height));
          if (!Number.isFinite(scale) || scale <= 0) throw Error('geometry');
          const canvas = await renderPdfPageToCanvas(pdfPage, scale, signal, true, rotation);
          if (signal.aborted) canvas.width = canvas.height = 0;
          else {
            wanted.leaf.replaceChildren(canvas);
            wanted.loaded = true;
          }
        } catch {
          if (!signal.aborted) {
            wanted.loaded = true;
            wanted.leaf.textContent = t('readerPages.previewFailed');
          }
        } finally {
          if (source || !viewer.getPageMeta(page)?.hydrated) pdfPage?.cleanup();
          active = undefined;
        }
      }
    } finally {
      running = false;
    }
  }

  function tile(index: number): Cell {
    const item = model.pages[index];
    const title = (item.source ? model.files[item.source-1].name : name) + ' · ' + t('readerPages.original') + ' ' + item.page;
    const el = document.createElement('div'), leaf = document.createElement('div');
    el.className = 'org-cell';
    el.id = 'org-page-' + index;
    el.dataset.index = String(index);
    el.title = title;
    el.setAttribute('role', 'option');
    el.setAttribute('aria-setsize', String(model.pages.length));
    el.setAttribute('aria-posinset', String(index+1));
    el.setAttribute('aria-label', `${index+1} · ${title}`);
    leaf.className = 'org-leaf';
    const label = document.createElement('div'), num = document.createElement('strong');
    label.className = 'org-label';
    num.textContent = String(index+1);
    label.append(num);
    if (item.rotation) label.append(' ' + item.rotation + '°');
    if (item.source || item.page !== index+1) {
      const source = document.createElement('span');
      source.textContent = item.source ? model.files[item.source-1].name : '←';
      label.append(source,String(item.page));
    }
    el.append(leaf,label);
    board.appendChild(el);
    return { tile: el, leaf, item, loaded:false };
  }

  function paint() {
    if (stop.aborted) return;
    const width = host.clientWidth;
    cols = Math.max(1, Math.min(7, Math.floor(width/133)));
    board.style.height = Math.ceil(model.pages.length/cols) * ROW + 'px';
    const first = Math.max(0, Math.floor(host.scrollTop/ROW)-1) * cols;
    const last = Math.min(model.pages.length,(Math.ceil((host.scrollTop+host.clientHeight)/ROW)+1)*cols);
    for (const [i, old] of cells) {
      if (i < first || i >= last || old.item !== model.pages[i]) {
        evict(old);
        cells.delete(i);
      }
    }
    const selected = new Set(model.selected);
    let needsFile = false;
    for (let i = first; i < last; i++) {
      const cell = cells.get(i) ?? tile(i);
      if (cell.item.source) needsFile = true;
      cells.set(i,cell);
      const el = cell.tile;
      el.setAttribute('aria-setsize', String(model.pages.length));
      el.style.width = 100/cols + '%';
      el.style.left = i%cols*100/cols + '%';
      el.style.top = Math.floor(i/cols)*ROW + 'px';
      el.setAttribute('aria-selected',String(selected.has(i)));
      el.classList.toggle('current',i===model.cursor);
      el.classList.toggle('drop-before',i===insert);
      el.classList.toggle('drop-after',i+1===insert && insert===model.pages.length);
    }
    const here = cells.get(model.cursor);
    if (here) host.setAttribute('aria-activedescendant',here.tile.id);
    else host.removeAttribute('aria-activedescendant');
    if (!needsFile && auxiliary) { void auxiliary.destroy(); auxiliary = undefined; }
    void draw();
  }
  function refresh() {
    if (!frame) frame = requestAnimationFrame(() => { frame=0; paint(); });
  }
  function reveal() {
    paint();
    const offset = Math.floor(model.cursor/cols)*ROW;
    if (offset < host.scrollTop || offset + ROW > host.scrollTop + host.clientHeight) {
      host.scrollTop = offset - Math.max(0, (host.clientHeight-ROW)/2);
      paint();
    }
  }
  function drag() {
    if (!cursor?.moving) return;
    const rect = host.getBoundingClientRect();
    const x = Math.max(0,Math.min(host.clientWidth,cursor.currentX-rect.left));
    const y = Math.max(0,cursor.currentY-rect.top+host.scrollTop);
    insert = Math.min(model.pages.length, Math.floor(y/ROW)*cols+Math.round(x*cols/Math.max(1,host.clientWidth)));
    refresh();
    const dy = cursor.currentY < rect.top+30 ? -10 : cursor.currentY > rect.bottom-30 ? 10 : 0;
    if (dy && !panFrame) panFrame = requestAnimationFrame(() => {
      panFrame = 0;
      if (!cursor?.moving) return;
      const from = host.scrollTop;
      host.scrollTop += dy;
      if (host.scrollTop !== from) drag();
    });
  }
  function stopDrag() {
    if (!cursor) return;
    const pointer = cursor.pointer;
    cursor = undefined;
    insert = -1;
    if (host.hasPointerCapture(pointer)) host.releasePointerCapture(pointer);
    cancelAnimationFrame(panFrame); panFrame = 0;
    board.classList.remove('moving');
    refresh();
  }
  host.addEventListener('pointerdown', e => {
    if (blocked() || !e.isPrimary || e.button !== 0) return;
    const page = (e.target as Element).closest<HTMLElement>('.org-cell');
    if (!page) return;
    host.focus({preventScroll:true});
    cursor = { pointer:e.pointerId,page:Number(page.dataset.index),x:e.clientX,y:e.clientY,
      currentX:e.clientX,currentY:e.clientY,moving:false };
    if (e.isTrusted) host.setPointerCapture(e.pointerId);
  }, {signal:stop});
  host.addEventListener('click', e => {
    // Keyboard / accessibility activation may arrive without pointer events.
    if (blocked() || e.detail !== 0) return;
    const page = (e.target as Element).closest<HTMLElement>('.org-cell');
    if (page) {
      model.pick(Number(page.dataset.index),e.shiftKey,e.ctrlKey || e.metaKey);
      changed();
    }
  }, {signal:stop});
  host.addEventListener('pointermove', e => {
    if (!cursor || e.pointerId !== cursor.pointer || e.pointerType === 'touch') return;
    cursor.currentX=e.clientX; cursor.currentY=e.clientY;
    if (!cursor.moving && Math.hypot(cursor.x-e.clientX,cursor.y-e.clientY)>5) {
      cursor.moving = true; board.classList.add('moving');
      if (!model.selected.includes(cursor.page)) { model.pick(cursor.page, false,false); changed(); }
    }
    drag();
  }, {signal:stop});
  host.addEventListener('pointerup', e => {
    if (!cursor || e.pointerId!==cursor.pointer) return;
    const {moving,page} = cursor, target = insert;
    stopDrag();
    if (blocked()) return;
    if (moving) {
      const rect = host.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
      model.insertBefore(target);
    } else model.pick(page,e.shiftKey,e.ctrlKey || e.metaKey);
    changed(moving);
  }, {signal:stop});
  for (const event of ['pointercancel','lostpointercapture'])
    host.addEventListener(event,stopDrag,{signal:stop});
  host.addEventListener('keydown', e => {
    if (blocked() || e.isComposing || e.altKey) return;
    const next: Record<string,number> = {
      ArrowLeft:-1,ArrowRight:1,ArrowUp:-cols,ArrowDown:cols,
      Home:-model.pages.length,End:model.pages.length,
      PageUp:-Math.max(1,Math.floor(host.clientHeight/ROW))*cols,
      PageDown:Math.max(1,Math.floor(host.clientHeight/ROW))*cols,
    };
    if (e.key === ' ' && (e.ctrlKey || e.metaKey)) model.pick(model.cursor,false,true);
    else if (Object.hasOwn(next,e.key)) {
      model.pick(Math.max(0,Math.min(model.pages.length-1,model.cursor+next[e.key])),e.shiftKey,false);
    } else return;
    e.preventDefault();
    changed(true);
  },{signal:stop});
  host.addEventListener('scroll',refresh,{passive:true,signal:stop});
  const observer = new ResizeObserver(refresh);
  observer.observe(host);
  return {
    paint, reveal,
    release() {
      stopDrag();
      active?.controller.abort();
      if (auxiliary) { void auxiliary.destroy(); auxiliary = undefined; }
    },
    destroy() {
      this.release();
      life.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const cell of cells.values()) evict(cell);
      cells.clear();
    },
  };
}
