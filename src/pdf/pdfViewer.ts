import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PdfPaperColor, PdfFitMode } from '../bridge/nativeBridge';
import type { Lang } from '../ui/i18n';
import { PdfLinkHoverPopover, PdfResolvedDest, mountPdfLinkLayer } from './pdfLinkPreview';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export function openAuthenticPdfTask(filePath: string): pdfjsLib.PDFDocumentLoadingTask {
  return pdfjsLib.getDocument({
    url: `https://texline.pdf/file?path=${encodeURIComponent(filePath)}&t=${Date.now()}`,
    cMapUrl: new URL('/pdfjs/cmaps/', window.location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('/pdfjs/standard_fonts/', window.location.href).href,
    useSystemFonts: false, disableFontFace: false, useWorkerFetch: false, isEvalSupported: false,
  });
}

export async function renderPdfPageToCanvas(page: pdfjsLib.PDFPageProxy, scale: number): Promise<HTMLCanvasElement> {
  const dpr = Math.max(1, window.devicePixelRatio || 1), vp = page.getViewport({ scale: scale * dpr });
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(vp.width)); cv.height = Math.max(1, Math.round(vp.height));
  cv.style.width = `${Math.round(vp.width / dpr)}px`; cv.style.height = `${Math.round(vp.height / dpr)}px`;
  const ctx = cv.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: ctx, viewport: vp, canvas: cv } as any).promise;
  return cv;
}

export interface PdfViewerCallbacks {
  onInverseSync: (page: number, xPt: number, yPt: number) => void;
  onStatusChange: (currentPage: number, numPages: number, zoomPercent: number) => void;
  onHistoryChange?: (canBack: boolean) => void;
  onOpenExternalUrl?: (url: string) => void;
  getLang?: () => Lang;
  isOverlaySuppressed?: () => boolean;
}
export interface PageMeta {
  pageNum: number; wrap: HTMLDivElement; canvas: HTMLCanvasElement;
  widthPt: number; heightPt: number; scale: number;
  textLayer?: pdfjsLib.TextLayer | null;
}

export class PdfViewerController {
  private doc: pdfjsLib.PDFDocumentProxy | null = null;
  private pageCache = new Map<number, pdfjsLib.PDFPageProxy>();
  private currentPath = '';
  private pages: PageMeta[] = [];
  private fitMode: PdfFitMode = 'fitWidth';
  private manualScale = 1.15;
  private activeScale = 1.15;
  private renderToken = 0;
  private loadToken = 0;
  private resizeTimer: number | null = null;
  private historyStack: number[] = [];
  private findCache: { query: string; pages: number[]; idx: number } = { query: '', pages: [], idx: -1 };
  private grabMode = false;
  private destroyed = false;
  private loupeTask: pdfjsLib.RenderTask | null = null;
  private loupeReqId = 0;
  private linkPopover: PdfLinkHoverPopover;
  private ro: ResizeObserver;
  private onScroll: () => void;
  private onWheel: (ev: WheelEvent) => void;
  private onScrollMouseDown: (ev: MouseEvent) => void;
  private onWinMouseMove: (ev: MouseEvent) => void;
  private onWinMouseUp: () => void;

  constructor(private container: HTMLElement, private scrollEl: HTMLElement, private callbacks: PdfViewerCallbacks) {
    this.linkPopover = new PdfLinkHoverPopover(container, {
      getLang: () => this.callbacks.getLang?.() || 'zh',
      getDoc: () => this.doc,
      getPage: (p) => this.getCachedPage(this.doc!, p),
      getScale: () => this.activeScale,
      isSuppressed: () => this.grabMode || Boolean(this.callbacks.isOverlaySuppressed?.()),
      onJumpDest: (dest) => this.goToDest(dest),
    });
    this.onScroll = () => { this.linkPopover.hideNow(); this.reportCurrentPage(); };
    this.onWheel = (ev: WheelEvent) => { if (ev.ctrlKey) { ev.preventDefault(); this.linkPopover.hideNow(); void this.setZoom(this.activeScale * (ev.deltaY < 0 ? 1.1 : 1 / 1.1)); } };
    this.scrollEl.addEventListener('scroll', this.onScroll, { passive: true });
    this.scrollEl.addEventListener('wheel', this.onWheel, { passive: false });

    let dragging = false, sx = 0, sy = 0, ol = 0, ot = 0;
    this.onScrollMouseDown = (ev: MouseEvent) => {
      this.linkPopover.hideNow();
      if (!this.grabMode || ev.button !== 0 || ev.ctrlKey) return;
      dragging = true; sx = ev.clientX; sy = ev.clientY; ol = this.scrollEl.scrollLeft; ot = this.scrollEl.scrollTop; ev.preventDefault();
    };
    this.onWinMouseMove = (ev: MouseEvent) => { if (dragging) { this.scrollEl.scrollLeft = ol - (ev.clientX - sx); this.scrollEl.scrollTop = ot - (ev.clientY - sy); } };
    this.onWinMouseUp = () => { dragging = false; };
    this.scrollEl.addEventListener('mousedown', this.onScrollMouseDown);
    window.addEventListener('mousemove', this.onWinMouseMove);
    window.addEventListener('mouseup', this.onWinMouseUp);

    this.ro = new ResizeObserver(() => {
      if (this.destroyed || this.fitMode === 'actual' || !this.doc) return;
      if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => { if (!this.destroyed) void this.renderAllPages(true, false); }, 130);
    });
    this.ro.observe(this.scrollEl);
  }

  destroy(): void {
    this.destroyed = true; this.renderToken++; this.loadToken++; this.cancelLoupe();
    this.cancelAllTextLayers(); this.linkPopover.destroy();
    if (this.resizeTimer) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; }
    this.ro.disconnect();
    this.scrollEl.removeEventListener('scroll', this.onScroll);
    this.scrollEl.removeEventListener('wheel', this.onWheel);
    this.scrollEl.removeEventListener('mousedown', this.onScrollMouseDown);
    window.removeEventListener('mousemove', this.onWinMouseMove);
    window.removeEventListener('mouseup', this.onWinMouseUp);
    this.pageCache.clear(); this.doc?.destroy(); this.doc = null; this.pages = [];
  }

  private cancelAllTextLayers(): void {
    for (const p of this.pages) {
      if (p.textLayer) { try { p.textLayer.cancel(); } catch { /* ignore */ } p.textLayer = null; }
    }
  }

  hideLinkPreview(): void { this.linkPopover.hideNow(); }
  isLinkPreviewVisible(): boolean { return this.linkPopover.isVisible(); }
  getPageMeta(pageNum: number): PageMeta | undefined { return this.pages.find((p) => p.pageNum === pageNum); }

  async demoHoverLink(destHint?: string): Promise<{ shown: boolean; linkCount: number; destName: string }> {
    const links = Array.from(this.scrollEl.querySelectorAll<HTMLElement>('.pdf-link-hot[data-has-dest="1"]'));
    if (!links.length) return { shown: false, linkCount: 0, destName: '' };
    const chosen = (destHint ? links.find((el) => (el.dataset.destName || '').toLowerCase().includes(destHint.toLowerCase())) : null) || links[0];
    const rawDest = (chosen as any).__texlineDest;
    if (!rawDest) return { shown: false, linkCount: links.length, destName: chosen.dataset.destName || '' };
    const shown = await this.linkPopover.showForDest(chosen, rawDest);
    return { shown, linkCount: links.length, destName: chosen.dataset.destName || '' };
  }

  demoClickLink(destHint?: string): boolean {
    const links = Array.from(this.scrollEl.querySelectorAll<HTMLElement>('.pdf-link-hot[data-has-dest="1"]'));
    const chosen = (destHint ? links.find((el) => (el.dataset.destName || '').toLowerCase().includes(destHint.toLowerCase())) : null) || links[0];
    if (!chosen) return false;
    chosen.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  }

  goToDest(dest: PdfResolvedDest): void {
    const meta = this.pages.find((p) => p.pageNum === dest.pageNum);
    if (!meta) return;
    this.linkPopover.hideNow();
    this.pushHistory();
    const yCss = dest.yPt !== null
      ? Math.max(0, Math.min(meta.wrap.clientHeight - 24, (meta.heightPt - dest.yPt) * meta.scale))
      : 16;
    const targetTop = Math.max(0, meta.wrap.offsetTop + yCss - Math.min(140, this.scrollEl.clientHeight * 0.24));
    this.scrollEl.scrollTo({ top: targetTop, behavior: this.scrollBehavior() });
    const box = document.createElement('div');
    box.className = 'pdf-synctex-highlight';
    Object.assign(box.style, {
      left: '14px',
      top: `${Math.max(4, yCss - 4)}px`,
      width: `${Math.max(80, meta.wrap.clientWidth - 28)}px`,
      height: '24px',
    });
    meta.wrap.appendChild(box);
    window.setTimeout(() => box.remove(), 1250);
  }

  setPaperColor(color: PdfPaperColor): void { this.container.classList.remove('tint-white', 'tint-warm', 'tint-cool', 'tint-sage', 'tint-night'); this.container.classList.add(`tint-${color}`); }
  setMouseTool(mode: 'select' | 'grab'): void { this.grabMode = mode === 'grab'; this.scrollEl.classList.toggle('grab-mode', this.grabMode); if (this.grabMode) this.linkPopover.hideNow(); }
  getFitMode(): PdfFitMode { return this.fitMode; }
  getActiveScale(): number { return this.activeScale; }
  getNumPages(): number { return this.pages.length; }
  getCurrentPath(): string { return this.currentPath; }
  getScrollTop(): number { return this.scrollEl.scrollTop; }
  setScrollTop(top: number): void { this.scrollEl.scrollTop = Math.max(0, Math.min(Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight), top)); this.reportCurrentPage(); }
  async setFitMode(mode: PdfFitMode): Promise<void> { this.fitMode = mode; if (mode === 'actual') this.manualScale = 1.0; if (this.doc) await this.renderAllPages(true, false); }
  async setZoom(scale: number): Promise<void> { this.fitMode = 'actual'; this.manualScale = Math.max(0.4, Math.min(3.5, scale)); if (this.doc) await this.renderAllPages(true, false); }
  zoomIn(): void { void this.setZoom(this.activeScale * 1.15); }
  zoomOut(): void { void this.setZoom(this.activeScale / 1.15); }

  canGoBack(): boolean { return this.historyStack.length > 0; }
  pushHistory(): void {
    const top = this.scrollEl.scrollTop;
    if (!this.historyStack.length || Math.abs(this.historyStack[this.historyStack.length - 1] - top) > 30) {
      this.historyStack.push(top); if (this.historyStack.length > 30) this.historyStack.shift();
      this.callbacks.onHistoryChange?.(true);
    }
  }
  private scrollBehavior(): ScrollBehavior {
    return (document.documentElement.classList.contains('reduce-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth';
  }
  goBack(): boolean {
    if (!this.historyStack.length) return false;
    this.scrollEl.scrollTo({ top: this.historyStack.pop()!, behavior: this.scrollBehavior() });
    this.callbacks.onHistoryChange?.(this.historyStack.length > 0);
    return true;
  }
  goToPage(pageNum: number, instant = false): void {
    if (!this.pages.length) return;
    this.pushHistory();
    const meta = this.pages[Math.max(1, Math.min(pageNum, this.pages.length)) - 1];
    if (meta) this.scrollEl.scrollTo({ top: Math.max(0, meta.wrap.offsetTop - 16), behavior: instant ? 'auto' : this.scrollBehavior() });
  }
  getCurrentPageNumber(): number {
    if (!this.pages.length) return 0;
    const mid = this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.35;
    let cur = 1; for (const p of this.pages) { if (p.wrap.offsetTop <= mid) cur = p.pageNum; else break; }
    return cur;
  }
  getPageMetaAtPoint(clientX: number, clientY: number): PageMeta | null {
    for (const p of this.pages) { const r = p.wrap.getBoundingClientRect(); if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) return p; }
    return null;
  }
  cancelLoupe(): void {
    this.loupeReqId++;
    if (this.loupeTask) { try { this.loupeTask.cancel(); } catch { /* ignore */ } this.loupeTask = null; }
  }

  async renderVectorLoupe(clientX: number, clientY: number, targetCanvas: HTMLCanvasElement, mag = 2.5): Promise<{ ok: boolean; pageNum: number }> {
    if (!this.doc || this.destroyed) return { ok: false, pageNum: 0 };
    const meta = this.getPageMetaAtPoint(clientX, clientY);
    if (!meta) { this.cancelLoupe(); return { ok: false, pageNum: 0 }; }
    const reqId = ++this.loupeReqId;
    if (this.loupeTask) { try { this.loupeTask.cancel(); } catch { /* ignore */ } this.loupeTask = null; }
    const rect = meta.wrap.getBoundingClientRect(), relX = clientX - rect.left, relY = clientY - rect.top;
    let page = this.pageCache.get(meta.pageNum);
    if (!page) {
      try { page = await this.doc.getPage(meta.pageNum); if (reqId !== this.loupeReqId || this.destroyed) return { ok: false, pageNum: meta.pageNum }; this.pageCache.set(meta.pageNum, page); }
      catch { return { ok: false, pageNum: meta.pageNum }; }
    }
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const tw = Math.max(1, Math.round((targetCanvas.clientWidth || 240) * dpr)), th = Math.max(1, Math.round((targetCanvas.clientHeight || 170) * dpr));
    if (targetCanvas.width !== tw || targetCanvas.height !== th) { targetCanvas.width = tw; targetCanvas.height = th; }
    const ctx = targetCanvas.getContext('2d', { alpha: false }), off = document.createElement('canvas');
    off.width = tw; off.height = th; const offCtx = off.getContext('2d', { alpha: false });
    if (!ctx || !offCtx) return { ok: false, pageNum: meta.pageNum };
    offCtx.fillStyle = '#ffffff'; offCtx.fillRect(0, 0, tw, th);
    const zs = meta.scale * mag * dpr, vp = page.getViewport({ scale: zs });
    const tx = tw / 2 - (relX / meta.scale) * zs, ty = th / 2 - (relY / meta.scale) * zs;
    const task = page.render({ canvasContext: offCtx, viewport: vp, transform: [1, 0, 0, 1, tx, ty], canvas: off } as any);
    this.loupeTask = task;
    try {
      await task.promise;
      if (reqId !== this.loupeReqId || this.destroyed) return { ok: false, pageNum: meta.pageNum };
      ctx.drawImage(off, 0, 0);
      return { ok: true, pageNum: meta.pageNum };
    } catch { return { ok: false, pageNum: meta.pageNum }; }
    finally { if (this.loupeTask === task) this.loupeTask = null; }
  }

  clearFindHighlights(): void {
    this.findCache = { query: '', pages: [], idx: -1 };
    this.scrollEl.querySelectorAll('.pdf-find-hit').forEach((n) => n.classList.remove('pdf-find-hit', 'is-current'));
  }

  private applyFindSpanHighlights(needle: string, activePage: number): void {
    this.scrollEl.querySelectorAll('.pdf-find-hit').forEach((n) => n.classList.remove('pdf-find-hit', 'is-current'));
    if (!needle) return;
    for (const meta of this.pages) {
      const spans = meta.wrap.querySelectorAll<HTMLElement>('.pdf-text-layer span');
      let markedActive = false;
      for (const sp of spans) {
        if ((sp.textContent || '').toLowerCase().includes(needle)) {
          sp.classList.add('pdf-find-hit');
          if (meta.pageNum === activePage && !markedActive) { sp.classList.add('is-current'); markedActive = true; }
        }
      }
    }
  }

  async findText(query: string, direction: 1 | -1 = 1): Promise<{ matches: number; currentIdx: number; currentPage: number; firstPage: number }> {
    const needle = query.trim().toLowerCase();
    const doc = this.doc;
    if (!doc || !needle) { this.clearFindHighlights(); return { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0 }; }
    let pages = this.findCache.pages;
    if (this.findCache.query !== needle) {
      pages = [];
      for (let p = 1; p <= doc.numPages; p++) {
        if (this.doc !== doc || this.destroyed) return { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0 };
        const tc = await (await this.getCachedPage(doc, p)).getTextContent();
        if (this.doc !== doc || this.destroyed) return { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0 };
        if (tc.items.map((it: any) => it.str || '').join('').toLowerCase().includes(needle)) pages.push(p);
      }
      this.findCache = { query: needle, pages, idx: -1 };
    }
    if (!pages.length) { this.applyFindSpanHighlights('', 0); return { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0 }; }
    const nextIdx = this.findCache.idx < 0
      ? (direction > 0 ? 0 : pages.length - 1)
      : (this.findCache.idx + direction + pages.length) % pages.length;
    this.findCache.idx = nextIdx;
    const targetPage = pages[nextIdx];
    this.applyFindSpanHighlights(needle, targetPage);
    this.goToPage(targetPage);
    return { matches: pages.length, currentIdx: nextIdx + 1, currentPage: targetPage, firstPage: pages[0] };
  }

  clear(emptyMessage = ''): void {
    this.renderToken++; this.loadToken++; this.cancelLoupe(); this.cancelAllTextLayers(); this.linkPopover.hideNow();
    this.historyStack = []; this.callbacks.onHistoryChange?.(false);
    this.findCache = { query: '', pages: [], idx: -1 };
    this.currentPath = ''; this.pageCache.clear();
    this.doc?.destroy(); this.doc = null; this.pages = [];
    this.scrollEl.innerHTML = `<div class="pdf-empty"><span>${emptyMessage}</span></div>`;
    this.callbacks.onStatusChange(0, 0, Math.round(this.activeScale * 100));
  }

  async loadPdf(filePath: string): Promise<boolean> {
    if (!filePath) { this.clear(); return false; }
    const loadId = ++this.loadToken, prevScrollTop = this.scrollEl.scrollTop;
    const isReload = filePath.toLowerCase() === this.currentPath.toLowerCase() && this.pages.length > 0;
    this.currentPath = filePath;
    this.findCache = { query: '', pages: [], idx: -1 };
    if (!isReload) { this.historyStack = []; this.callbacks.onHistoryChange?.(false); }
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    try {
      loadingTask = pdfjsLib.getDocument({
        url: `https://texline.pdf/file?path=${encodeURIComponent(filePath)}&t=${Date.now()}`,
        cMapUrl: new URL('/pdfjs/cmaps/', window.location.href).href, cMapPacked: true,
        standardFontDataUrl: new URL('/pdfjs/standard_fonts/', window.location.href).href,
        useSystemFonts: false, disableFontFace: false, useWorkerFetch: false, isEvalSupported: false,
      });
      const nextDoc = await loadingTask.promise;
      if (loadId !== this.loadToken || this.destroyed) { nextDoc.destroy().catch(() => {}); return false; }
      const prevDoc = this.doc; this.cancelLoupe(); this.linkPopover.hideNow(); this.pageCache.clear(); this.doc = nextDoc;
      try { await this.renderAllPages(isReload, isReload); } finally { if (prevDoc && prevDoc !== nextDoc) prevDoc.destroy().catch(() => {}); }
      if (isReload && !this.destroyed && loadId === this.loadToken) this.setScrollTop(prevScrollTop);
      this.reportCurrentPage(); return true;
    } catch (err) { loadingTask?.destroy().catch(() => {}); console.error('PDF load failed:', err); return false; }
  }

  private async getCachedPage(doc: pdfjsLib.PDFDocumentProxy, pageNum: number): Promise<pdfjsLib.PDFPageProxy> {
    if (doc === this.doc) { const hit = this.pageCache.get(pageNum); if (hit) return hit; }
    const page = await doc.getPage(pageNum);
    if (doc === this.doc) this.pageCache.set(pageNum, page);
    return page;
  }

  private computeScale(baseW: number, baseH: number): number {
    const availW = Math.max(200, this.scrollEl.clientWidth - 44), availH = Math.max(200, this.scrollEl.clientHeight - 40);
    if (this.fitMode === 'fitWidth') return Math.max(0.45, Math.min(2.8, availW / baseW));
    if (this.fitMode === 'fitContent') return Math.max(0.45, Math.min(2.8, (availW / baseW) * 1.16));
    if (this.fitMode === 'fitPage') return Math.max(0.4, Math.min(2.8, Math.min(availW / baseW, availH / baseH)));
    return this.manualScale;
  }

  private createPageNode(pageNum: number, cssW: number, cssH: number, dpr: number, scale: number, widthPt: number, heightPt: number): PageMeta {
    const wrap = document.createElement('div'); wrap.className = 'pdf-page-wrap';
    wrap.style.width = `${cssW}px`; wrap.style.height = `${cssH}px`; wrap.dataset.page = String(pageNum);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(cssW * dpr)); canvas.height = Math.max(1, Math.round(cssH * dpr));
    canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`; wrap.appendChild(canvas);
    const meta: PageMeta = { pageNum, wrap, canvas, widthPt, heightPt, scale };
    const inv = (ev: MouseEvent) => { const r = wrap.getBoundingClientRect(); this.callbacks.onInverseSync(pageNum, (ev.clientX - r.left) / meta.scale, (ev.clientY - r.top) / meta.scale); };
    wrap.addEventListener('click', (ev) => { if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); inv(ev); } });
    wrap.addEventListener('dblclick', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (!ev.ctrlKey && !ev.metaKey && target?.closest('.pdf-text-layer span')) return;
      ev.preventDefault();
      inv(ev);
    });
    return meta;
  }

  private async renderPageToOffscreen(page: pdfjsLib.PDFPageProxy, cssW: number, cssH: number, scale: number, dpr: number): Promise<HTMLCanvasElement> {
    const off = document.createElement('canvas');
    off.width = Math.max(1, Math.round(cssW * dpr)); off.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = off.getContext('2d', { alpha: false });
    if (ctx) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, off.width, off.height); await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: scale * dpr }), canvas: off } as any).promise; }
    return off;
  }

  private async attachInteractiveLayers(doc: pdfjsLib.PDFDocumentProxy, page: pdfjsLib.PDFPageProxy, meta: PageMeta, token: number): Promise<void> {
    if (token !== this.renderToken || this.destroyed || !meta.wrap.isConnected) return;
    // 1. Transparent PDF.js TextLayer (100% authentic TeX canvas underneath, zero pixel alteration)
    if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
    meta.wrap.querySelector('.pdf-text-layer')?.remove();
    const tlHost = document.createElement('div');
    tlHost.className = 'pdf-text-layer textLayer';
    tlHost.style.setProperty('--scale-factor', String(meta.scale));
    meta.wrap.appendChild(tlHost);
    try {
      const vpCss = page.getViewport({ scale: meta.scale });
      const tl = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container: tlHost,
        viewport: vpCss,
      });
      meta.textLayer = tl;
      await tl.render();
    } catch { /* ignore cancelled text layer */ }
    if (token !== this.renderToken || this.destroyed || !meta.wrap.isConnected) return;

    // 2. Hyperlink Layer (click jump + cropped authentic TeX hover preview)
    await mountPdfLinkLayer({
      doc, page, wrap: meta.wrap, scale: meta.scale,
      popover: this.linkPopover,
      onJumpDest: (d) => this.goToDest(d),
      onOpenExternal: (u) => this.callbacks.onOpenExternalUrl?.(u),
      isSuppressed: () => this.grabMode || Boolean(this.callbacks.isOverlaySuppressed?.()),
    });
  }

  private async renderAllPages(preserveScroll: boolean, doubleBuffer: boolean): Promise<void> {
    const doc = this.doc; if (!doc || this.destroyed) return;
    const token = ++this.renderToken, prevTop = this.scrollEl.scrollTop, numPages = doc.numPages;
    this.linkPopover.hideNow();
    const firstPage = await this.getCachedPage(doc, 1);
    if (token !== this.renderToken || this.destroyed) return;
    const baseVp = firstPage.getViewport({ scale: 1.0 }), scale = this.computeScale(baseVp.width, baseVp.height);
    this.activeScale = scale; const dpr = Math.max(1, window.devicePixelRatio || 1);

    if (doubleBuffer && this.pages.length === numPages && numPages > 0) {
      const cur = Math.max(1, Math.min(numPages, this.getCurrentPageNumber() || 1)), order: number[] = [], seen = new Set<number>();
      for (const p of [cur, cur - 1, cur + 1, cur + 2, cur - 2]) if (p >= 1 && p <= numPages && !seen.has(p)) { seen.add(p); order.push(p); }
      for (let p = 1; p <= numPages; p++) if (!seen.has(p)) { seen.add(p); order.push(p); }
      for (const p of order) {
        if (token !== this.renderToken || this.destroyed) return;
        const page = p === 1 ? firstPage : await this.getCachedPage(doc, p);
        if (token !== this.renderToken || this.destroyed) return;
        const vp1 = page.getViewport({ scale: 1.0 }), cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
        const off = await this.renderPageToOffscreen(page, cssW, cssH, scale, dpr);
        if (token !== this.renderToken || this.destroyed) return;
        const meta = this.pages[p - 1]; if (!meta) continue;
        await new Promise<void>((res) => window.requestAnimationFrame(() => {
          if (token === this.renderToken && !this.destroyed) {
            meta.wrap.style.width = `${cssW}px`; meta.wrap.style.height = `${cssH}px`;
            meta.canvas.width = off.width; meta.canvas.height = off.height;
            meta.canvas.style.width = `${cssW}px`; meta.canvas.style.height = `${cssH}px`;
            meta.canvas.getContext('2d', { alpha: false })?.drawImage(off, 0, 0);
            meta.widthPt = vp1.width; meta.heightPt = vp1.height; meta.scale = scale;
          }
          res();
        }));
        await this.attachInteractiveLayers(doc, page, meta, token);
      }
      if (token === this.renderToken && !this.destroyed) { if (preserveScroll) this.setScrollTop(prevTop); else this.reportCurrentPage(); }
      return;
    }

    this.cancelAllTextLayers();
    const frag = document.createDocumentFragment(), nextPages: PageMeta[] = [], pageObjs: pdfjsLib.PDFPageProxy[] = [];
    for (let p = 1; p <= numPages; p++) {
      if (token !== this.renderToken || this.destroyed) return;
      const page = p === 1 ? firstPage : await this.getCachedPage(doc, p);
      if (token !== this.renderToken || this.destroyed) return;
      const vp1 = page.getViewport({ scale: 1.0 }), cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
      const meta = this.createPageNode(p, cssW, cssH, dpr, scale, vp1.width, vp1.height);
      const off = await this.renderPageToOffscreen(page, cssW, cssH, scale, dpr);
      if (token !== this.renderToken || this.destroyed) return;
      meta.canvas.getContext('2d', { alpha: false })?.drawImage(off, 0, 0);
      frag.appendChild(meta.wrap); nextPages.push(meta); pageObjs.push(page);
    }
    if (token !== this.renderToken || this.destroyed) return;
    await new Promise<void>((res) => window.requestAnimationFrame(() => {
      if (token === this.renderToken && !this.destroyed) {
        this.scrollEl.innerHTML = ''; this.scrollEl.appendChild(frag); this.pages = nextPages;
        if (preserveScroll) this.setScrollTop(prevTop); else this.reportCurrentPage();
      }
      res();
    }));
    for (let i = 0; i < nextPages.length; i++) {
      if (token !== this.renderToken || this.destroyed) return;
      await this.attachInteractiveLayers(doc, pageObjs[i], nextPages[i], token);
    }
  }

  highlightSyncBox(pageNum: number, xPt: number, yPt: number, wPt: number, hPt: number): void {
    const meta = this.pages.find((p) => p.pageNum === pageNum); if (!meta) return;
    this.pushHistory();
    const s = meta.scale, left = Math.max(4, xPt * s - 4), height = Math.max(16, hPt * s + 6), top = Math.max(4, (yPt - hPt) * s - 3);
    const box = document.createElement('div'); box.className = 'pdf-synctex-highlight';
    Object.assign(box.style, { left: `${Math.max(4, left - 6)}px`, top: `${top}px`, width: `${Math.min(meta.wrap.clientWidth - left - 6, Math.max(96, wPt * s + 8))}px`, height: `${height}px` });
    meta.wrap.appendChild(box); window.setTimeout(() => box.remove(), 1400);
    this.scrollEl.scrollTo({ top: Math.max(0, meta.wrap.offsetTop + top - this.scrollEl.clientHeight * 0.35), behavior: this.scrollBehavior() });
  }

  private reportCurrentPage(): void {
    this.callbacks.onStatusChange(this.pages.length ? this.getCurrentPageNumber() : 0, this.pages.length, Math.round(this.activeScale * 100));
  }
}
