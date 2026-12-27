import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PdfPaperColor, PdfFitMode } from '../bridge/nativeBridge';
import { buildPdfResourceUrl, getMaxHydratedPdfPages } from '../bridge/platform';
import type { Lang } from '../ui/i18n';
import { PdfLinkHoverPopover, PdfLinkPinRequest, PdfResolvedDest, mountPdfLinkLayer } from './pdfLinkPreview';
export type { PdfLinkPinRequest, PdfResolvedDest };
import { PdfOpticalStage, type OpticalBuildDelta, type OpticalImpactSummary } from './pdfOpticalStage';
export type { OpticalImpactSummary };
import type { CiteClickRequest } from './pointToCiteUi';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const PDF_MIN_ZOOM_SCALE = 0.4;
export const PDF_MAX_ZOOM_SCALE = 3.5;
export const PDF_ZOOM_COMMIT_IDLE_MS = 140;
export const PDF_ZOOM_HUD_FADE_MS = 480;
export const MAX_PAGE_CANVAS_PIXELS = 6_500_000;

export type ScrollDirection = 1 | -1;

export function computeCappedRenderDpr(
  cssW: number,
  cssH: number,
  dpr: number,
  maxPixels = MAX_PAGE_CANVAS_PIXELS
): number {
  const safeDpr = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
  const safeW = Math.max(1, Number.isFinite(cssW) ? cssW : 1);
  const safeH = Math.max(1, Number.isFinite(cssH) ? cssH : 1);
  const budgetDpr = Math.sqrt(Math.max(1, maxPixels) / (safeW * safeH));
  return Math.max(0.25, Math.min(safeDpr, budgetDpr));
}

export function buildPredictivePageOrder(
  minPage: number,
  maxPage: number,
  curPage: number,
  dir: ScrollDirection
): number[] {
  const order: number[] = [];
  if (maxPage < minPage) return order;
  const cur = Math.max(minPage, Math.min(maxPage, Math.trunc(curPage)));
  for (let p = minPage; p <= maxPage; p++) order.push(p);

  const rank = (p: number): number => {
    const d = (p - cur) * dir;
    if (d === 0) return 0;
    if (d === 1) return 1;
    if (d === 2) return 2;
    if (d > 2) return 2 * d - 2;
    return 2 * (-d) + 1;
  };

  order.sort((a, b) => rank(a) - rank(b) || a - b);
  return order;
}

export interface PdfContentBounds {
  leftPt: number;
  rightPt: number;
  baseWidthPt: number;
  /** Maximum absolute ink width in PDF points across mixed-orientation sampled pages. */
  maxContentWidthPt?: number;
  /** Maximum absolute page width in PDF points across sampled pages. */
  maxPageWidthPt?: number;
}

export interface FitContentLayout {
  scale: number;
  centerRatio: number;
}

export function computeFitContentLayout(
  availW: number,
  baseW: number,
  minFit: number,
  maxFit = 2.8,
  bounds: PdfContentBounds | null = null,
): FitContentLayout {
  const safeBase = Math.max(1, Number.isFinite(baseW) ? baseW : 595);
  const safeAvail = Math.max(120, Number.isFinite(availW) ? availW : 600);
  const fitWidthScale = Math.max(minFit, Math.min(maxFit, safeAvail / safeBase));
  if (!bounds || !Number.isFinite(bounds.leftPt) || !Number.isFinite(bounds.rightPt) || !Number.isFinite(bounds.baseWidthPt) || bounds.baseWidthPt <= 0) {
    return { scale: fitWidthScale, centerRatio: 0.5 };
  }
  const norm = safeBase / bounds.baseWidthPt;
  const leftPt = Math.max(0, Math.min(safeBase, bounds.leftPt * norm));
  const rightPt = Math.max(leftPt, Math.min(safeBase, bounds.rightPt * norm));
  const rawW = rightPt - leftPt;
  const maxPageW = Math.max(safeBase, Number.isFinite(bounds.maxPageWidthPt) ? bounds.maxPageWidthPt! : safeBase);
  const widestFitWidthScale = Math.max(minFit, Math.min(maxFit, safeAvail / maxPageW));
  // Ignore degenerate/sparse pages so we never zoom wildly onto a page number, and fall back to fitWidth on tight-margin pages.
  if (rawW < safeBase * 0.22 || rawW >= safeBase * 0.94) {
    return { scale: widestFitWidthScale, centerRatio: 0.5 };
  }
  const absContentW = Math.max(rawW, Number.isFinite(bounds.maxContentWidthPt) ? bounds.maxContentWidthPt! : 0);
  const refW = absContentW > rawW ? maxPageW : safeBase;
  const padPt = Math.min(20, Math.max(10, refW * 0.025));
  const targetW = Math.min(refW, absContentW + padPt * 2);
  const contentScale = Math.max(widestFitWidthScale, Math.min(maxFit, safeAvail / targetW));
  const rawCenter = ((leftPt + rightPt) * 0.5) / safeBase;
  const centerRatio = Math.max(0.15, Math.min(0.85, rawCenter));
  return { scale: contentScale, centerRatio };
}

export function clampPdfZoomScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1.0;
  return Math.max(PDF_MIN_ZOOM_SCALE, Math.min(PDF_MAX_ZOOM_SCALE, scale));
}

export function computeWheelZoomFactor(deltaY: number, deltaMode = 0): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  let dy = deltaY;
  if (deltaMode === 1) dy *= 33;
  else if (deltaMode === 2) dy *= 300;
  // Discrete mouse wheel notches arrive with |dy| >= 48 (typically 100 or 120);
  // trackpad pinch gestures emit fine-grained sub-48px deltas at 60/120Hz.
  if (deltaMode !== 0 || Math.abs(dy) >= 48) {
    const notches = Math.max(-2, Math.min(2, dy / 100));
    return Math.pow(1.1, -notches);
  }
  return Math.exp(-Math.max(-18, Math.min(18, dy)) * 0.008);
}

export interface CursorAnchoredTransformInput {
  oldRatio: number;
  newRatio: number;
  oldTx: number;
  oldTy: number;
  vpX: number;
  vpY: number;
  stageOffsetX: number;
  stageOffsetY: number;
  scrollLeft: number;
  scrollTop: number;
}

export interface CursorAnchoredTransformOutput {
  tx: number;
  ty: number;
  ratio: number;
}

export function computeCursorAnchoredTransform(
  input: CursorAnchoredTransformInput
): CursorAnchoredTransformOutput {
  const safeOldRatio = input.oldRatio > 0 ? input.oldRatio : 1;
  const visStageX = input.stageOffsetX - input.scrollLeft + input.oldTx;
  const visStageY = input.stageOffsetY - input.scrollTop + input.oldTy;
  const ux = (input.vpX - visStageX) / safeOldRatio;
  const uy = (input.vpY - visStageY) / safeOldRatio;
  return {
    tx: input.oldTx + (safeOldRatio - input.newRatio) * ux,
    ty: input.oldTy + (safeOldRatio - input.newRatio) * uy,
    ratio: input.newRatio,
  };
}

export interface CommitAnchoredScrollInput {
  pageContentLeft: number;
  pageContentTop: number;
  newPageWidth: number;
  newPageHeight: number;
  fracX: number;
  fracY: number;
  vpX: number;
  vpY: number;
  maxScrollLeft: number;
  maxScrollTop: number;
}

export function computeCommitAnchoredScroll(
  input: CommitAnchoredScrollInput
): { scrollLeft: number; scrollTop: number } {
  const rawLeft = input.pageContentLeft + input.fracX * input.newPageWidth - input.vpX;
  const rawTop = input.pageContentTop + input.fracY * input.newPageHeight - input.vpY;
  return {
    scrollLeft: Math.max(0, Math.min(Math.max(0, input.maxScrollLeft), rawLeft)),
    scrollTop: Math.max(0, Math.min(Math.max(0, input.maxScrollTop), rawTop)),
  };
}

interface ActiveZoomGesture {
  baseScale: number;
  targetScale: number;
  ratio: number;
  tx: number;
  ty: number;
  stageOffsetX: number;
  stageOffsetY: number;
  lastClientX: number;
  lastClientY: number;
}

interface ZoomAnchorPoint {
  pageNum: number;
  fracX: number;
  fracY: number;
  vpX: number;
  vpY: number;
  hasVisualRect: boolean;
  fallbackScrollTopRatio: number;
}

export function openAuthenticPdfTask(filePath: string, preview = false): pdfjsLib.PDFDocumentLoadingTask {
  return pdfjsLib.getDocument({
    url: buildPdfResourceUrl(filePath, preview),
    cMapUrl: new URL('/pdfjs/cmaps/', window.location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('/pdfjs/standard_fonts/', window.location.href).href,
    useSystemFonts: false, disableFontFace: false, useWorkerFetch: false, isEvalSupported: false,
  });
}

export async function renderPdfPageToCanvas(page: pdfjsLib.PDFPageProxy, scale: number, signal?: AbortSignal, thumbnail = false): Promise<HTMLCanvasElement> {
  signal?.throwIfAborted();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const cssVp = page.getViewport({ scale });
  const renderDpr = computeCappedRenderDpr(cssVp.width, cssVp.height, dpr);
  const vp = page.getViewport({ scale: scale * renderDpr });
  const cv = document.createElement('canvas');
  cv.width = renderDpr < dpr ? Math.max(1, Math.floor(vp.width)) : Math.max(1, Math.round(vp.width));
  cv.height = renderDpr < dpr ? Math.max(1, Math.floor(vp.height)) : Math.max(1, Math.round(vp.height));
  cv.style.width = `${Math.round(cssVp.width)}px`; cv.style.height = `${Math.round(cssVp.height)}px`;
  // Short-lived thumbnails should not allocate a GPU surface per page.
  const ctx = cv.getContext('2d', thumbnail ? { alpha: false, willReadFrequently: true } : { alpha: false })!;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
  const task = page.render({ canvasContext: ctx, viewport: vp, canvas: cv } as any);
  const stop = () => task.cancel();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await task.promise;
    signal?.throwIfAborted();
    return cv;
  } catch (error) {
    cv.width = cv.height = 0;
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

export interface PdfViewerCallbacks {
  onInverseSync: (page: number, xPt: number, yPt: number) => void;
  onSyncCancel?: () => void;
  onSyncBeam?: (scroll: HTMLElement, anchor: HTMLElement, width: number, dir: 'forward' | 'inverse', offset: number) => (() => void) | undefined;
  onPointToCite?: (req: CiteClickRequest) => void;
  onOpticalDeltaChange?: (delta: OpticalBuildDelta, hasReflow: boolean) => void;
  onStatusChange: (currentPage: number, numPages: number, zoomPercent: number) => void;
  onHistoryChange?: (canBack: boolean) => void;
  onReadingJump?: () => void;
  onFindReset?: () => void;
  onOpenExternalUrl?: (url: string) => void;
  onPinLinkDest?: (req: PdfLinkPinRequest) => void;
  onPageGeometryChange?: (pageNum: number, meta: PageMeta) => void;
  onPagesRebuilt?: () => void;
  getLang?: () => Lang;
  isOverlaySuppressed?: () => boolean;
  isHoverPreviewEnabled?: () => boolean;
}
export interface AiInspectionReticleSpec {
  action: 'aim' | 'inspect' | 'capture' | 'answer' | 'clear';
  page: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  cropYFrac?: number;
  cropHFrac?: number;
  scroll?: boolean;
  buildGen?: number;
}

export interface PageMeta {
  pageNum: number; wrap: HTMLDivElement; canvas: HTMLCanvasElement;
  widthPt: number; heightPt: number; scale: number;
  viewport?: pdfjsLib.PageViewport;
  textLayer?: pdfjsLib.TextLayer | null;
  hydrated?: boolean;
  stale?: boolean;
  geometryVerified?: boolean;
  lastUsedSeq?: number;
}

interface PdfFindPage { page: number; count: number; before: number }

// PDF extraction often splits a Chinese word into different text runs and
// inserts spacing between ideographs. Keep real Latin word boundaries.
function foldPdfText(raw: string, positions?: number[]): string {
  if (!positions && !/[^\x20-\x7e]|  /u.test(raw)) return raw.toLowerCase();
  let result = '', space = -1, han = false;
  for (let i = 0; i < raw.length;) {
    const ch = String.fromCodePoint(raw.codePointAt(i)!);
    const at = i;
    i += ch.length;
    if (ch === '\u00ad' || ch === '\u200b') continue;
    if (/\s/u.test(ch)) { if (space < 0) space = at; continue; }
    const isHan = /\p{Script=Han}/u.test(ch);
    if (space >= 0 && !(han && isHan)) {
      result += ' ';
      positions?.push(space);
    }
    space = -1;
    han = isHan;
    const folded = (ch >= '\ufb00' && ch <= '\ufb06' ? ch.normalize('NFKC') : ch).toLowerCase();
    result += folded;
    if (positions) for (let j = 0; j < folded.length; j++) positions.push(at + Math.min(j, ch.length - 1));
  }
  return result;
}

export class PdfViewerController {
  private static readonly MAX_HYDRATED_PAGES = getMaxHydratedPdfPages();
  private static readonly MAX_PAGE_CACHE = 36;
  private doc: pdfjsLib.PDFDocumentProxy | null = null;
  private pageCache = new Map<number, pdfjsLib.PDFPageProxy>();
  private currentPath = '';
  private logicalDocId = '';
  private pages: PageMeta[] = [];
  private fitMode: PdfFitMode = 'fitWidth';
  private manualScale = 1.15;
  private activeScale = 1.15;
  private renderToken = 0;
  private loadToken = 0;
  private pendingLoad?: pdfjsLib.PDFDocumentLoadingTask;

  // Only the unpublished candidate belongs to this slot. The visible PDF
  // remains usable while a replacement reads its first page.
  private cancelCandidate(): void {
    const task = this.pendingLoad;
    this.pendingLoad = undefined;
    if (task) void task.destroy().catch(() => {});
  }
  private pageUseSeq = 0;
  private contentBounds: PdfContentBounds | null = null;
  private contentBoundsDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private zoomStageEl: HTMLDivElement | null = null;
  private zoomHudEl: HTMLDivElement | null = null;
  private zoomHudTimer: number | null = null;
  private scrollRaf: number | null = null;
  private scrollDir: ScrollDirection = 1;
  private lastScrollTop = 0;
  private zoomRaf: number | null = null;
  private zoomCommitTimer: number | null = null;
  private zoomGesture: ActiveZoomGesture | null = null;
  private hydrateRaf: number | null = null;
  private hydratePromise: Promise<void> | null = null;
  private hydrateDirty = false;
  private hydrateReqSeq = 0;
  private hydrateDoneSeq = 0;
  private resizeTimer: number | null = null;
  private historyStack: number[] = [];
  private findCache = { query: '', pages: [] as PdfFindPage[], idx: -1, total: 0 };
  private activeFindRank = 0;
  private pendingFindReveal = 0;
  private drawnFind?: WeakMap<HTMLElement, number>;
  private findGen = 0;
  private findTextCache = new Map<number, string>();
  private findChars = 0;
  private findExpiry = 0;

  private dropPageText(): void {
    window.clearTimeout(this.findExpiry);
    this.findTextCache.clear();
    this.findChars = 0;
  }
  private rememberPageText(page: number, text: string): void {
    // Limit both retained UTF-16 payload and per-entry overhead.
    if (text.length > 131072) return;
    while (this.findChars + text.length > 1048576 || this.findTextCache.size >= 512) {
      const first = this.findTextCache.keys().next().value!;
      this.findChars -= this.findTextCache.get(first)!.length;
      this.findTextCache.delete(first);
    }
    this.findTextCache.set(page, text);
    this.findChars += text.length;
  }
  private activeFindQuery = '';
  private activeFindPage = 0;
  private grabMode = false;
  private pointToCiteArmed = false;
  private destroyed = false;
  private opticalStage: PdfOpticalStage;
  private pendingOpticalToken = -1;
  private blinkActive = false;
  private onionDiffActive = false;
  private splitCompareActive = false;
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
    this.opticalStage = new PdfOpticalStage({
      isReduceMotion: () => this.isReduceMotion(),
      isNightMode: () => this.container.classList.contains('tint-night'),
      maxSnapshots: 10,
    });
    this.linkPopover = new PdfLinkHoverPopover(container, {
      getLang: () => this.callbacks.getLang?.() || 'zh',
      getDoc: () => this.doc,
      getPage: (p) => this.getCachedPage(this.doc!, p),
      getScale: () => this.activeScale,
      isSuppressed: () => this.grabMode || this.pointToCiteArmed || Boolean(this.callbacks.isOverlaySuppressed?.()) || this.callbacks.isHoverPreviewEnabled?.() === false,
      onJumpDest: (dest) => this.goToDest(dest),
      ...(this.callbacks.onPinLinkDest ? { onPinDest: (req) => this.callbacks.onPinLinkDest?.(req) } : {}),
    });
    this.onScroll = () => {
      this.linkPopover.hideNow();
      if (this.scrollRaf !== null || this.destroyed) return;
      this.scrollRaf = window.requestAnimationFrame(() => {
        this.scrollRaf = null;
        if (this.destroyed) return;
        const top = this.scrollEl.scrollTop;
        const dy = top - this.lastScrollTop;
        if (Math.abs(dy) >= 2) {
          this.scrollDir = dy > 0 ? 1 : -1;
          this.lastScrollTop = top;
        }
        this.reportCurrentPage();
        this.scheduleHydrateWindow();
        this.opticalStage.syncActiveOverlays(this.pages);
      });
    };
    this.onWheel = (ev: WheelEvent) => {
      if (!ev.ctrlKey) {
        if (this.zoomGesture) this.commitZoomGestureNow();
        return;
      }
      ev.preventDefault();
      this.linkPopover.hideNow();
      this.handleCtrlWheelZoom(ev);
    };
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
      if (this.destroyed || this.fitMode === 'actual' || this.zoomGesture || !this.doc) return;
      if (this.scrollEl.clientWidth < 120 || this.scrollEl.clientHeight < 120) return;
      if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        this.resizeTimer = null;
        if (!this.destroyed && this.fitMode !== 'actual' && !this.zoomGesture && this.scrollEl.clientWidth >= 120) {
          void this.renderAllPages(true, false);
        }
      }, 130);
    });
    this.ro.observe(this.scrollEl);
  }

  destroy(): void {
    this.cancelCandidate();
    this.dropPageText();
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    this.destroyed = true; this.renderToken++; this.loadToken++; this.pendingOpticalToken = -1; this.cancelLoupe();
    this.cancelPendingZoomGesture(true, true);
    this.hideZoomHudNow(true);
    if (this.scrollRaf !== null) { window.cancelAnimationFrame(this.scrollRaf); this.scrollRaf = null; }
    this.opticalStage.destroy();
    this.blinkActive = false; this.onionDiffActive = false; this.splitCompareActive = false;
    if (this.hydrateRaf !== null) { window.cancelAnimationFrame(this.hydrateRaf); this.hydrateRaf = null; }
    this.cancelAllTextLayers(); this.linkPopover.destroy();
    if (this.resizeTimer) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; }
    this.ro.disconnect();
    this.scrollEl.removeEventListener('scroll', this.onScroll);
    this.scrollEl.removeEventListener('wheel', this.onWheel);
    this.scrollEl.removeEventListener('mousedown', this.onScrollMouseDown);
    window.removeEventListener('mousemove', this.onWinMouseMove);
    window.removeEventListener('mouseup', this.onWinMouseUp);
    this.zoomStageEl = null;
    this.pageCache.clear(); void this.doc?.destroy().catch(() => {}); this.doc = null;
    for (const p of this.pages) p.canvas.width = p.canvas.height = 0;
    this.pages = [];
    this.scrollEl.replaceChildren();
  }

  private isReduceMotion(): boolean {
    return Boolean(
      document.documentElement?.classList?.contains('reduce-motion') ||
      this.scrollEl?.closest?.('.reduce-motion') ||
      (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
    );
  }

  private getPageOffsetTop(wrap: HTMLElement): number {
    if (this.zoomStageEl && wrap.offsetParent === this.zoomStageEl) {
      return this.zoomStageEl.offsetTop + wrap.offsetTop;
    }
    return wrap.offsetTop;
  }

  private showZoomHud(scale: number): void {
    if (this.destroyed) return;
    if (this.zoomHudTimer !== null) {
      window.clearTimeout(this.zoomHudTimer);
      this.zoomHudTimer = null;
    }
    if (!this.zoomHudEl || !this.zoomHudEl.isConnected) {
      const hud = document.createElement('div');
      hud.className = 'pdf-zoom-hud';
      hud.setAttribute('aria-hidden', 'true');
      this.container.appendChild(hud);
      this.zoomHudEl = hud;
    }
    const label = `${Math.round(scale * 100)}%`;
    if (this.zoomHudEl.textContent !== label) this.zoomHudEl.textContent = label;
    this.zoomHudEl.classList.add('visible');
    const dockZoom = this.container.querySelector<HTMLElement>('.pdf-dock-zoom');
    if (dockZoom) {
      if (dockZoom.textContent !== label) dockZoom.textContent = label;
      dockZoom.classList.add('is-zoom-active');
    }
  }

  private scheduleZoomHudHide(): void {
    if (this.destroyed) return;
    if (this.zoomHudTimer !== null) {
      window.clearTimeout(this.zoomHudTimer);
    }
    this.zoomHudTimer = window.setTimeout(() => {
      this.zoomHudTimer = null;
      this.zoomHudEl?.classList.remove('visible');
      this.container.querySelector<HTMLElement>('.pdf-dock-zoom')?.classList.remove('is-zoom-active');
    }, PDF_ZOOM_HUD_FADE_MS);
  }

  private hideZoomHudNow(removeNode = false): void {
    if (this.zoomHudTimer !== null) {
      window.clearTimeout(this.zoomHudTimer);
      this.zoomHudTimer = null;
    }
    this.zoomHudEl?.classList.remove('visible');
    this.container.querySelector<HTMLElement>('.pdf-dock-zoom')?.classList.remove('is-zoom-active');
    if (removeNode && this.zoomHudEl) {
      this.zoomHudEl.remove();
      this.zoomHudEl = null;
    }
  }

  private cancelPendingZoomGesture(clearTransform = true, hideHud = false): void {
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    if (this.zoomRaf !== null) {
      window.cancelAnimationFrame(this.zoomRaf);
      this.zoomRaf = null;
    }
    this.zoomGesture = null;
    if (clearTransform && this.zoomStageEl) {
      this.zoomStageEl.classList.remove('is-zooming');
      this.zoomStageEl.style.transform = '';
      this.zoomStageEl.style.transformOrigin = '';
      this.zoomStageEl.style.transition = '';
    }
    if (hideHud) {
      this.hideZoomHudNow(false);
    }
  }

  private applyZoomStageTransformNow(): void {
    if (this.zoomRaf !== null) {
      window.cancelAnimationFrame(this.zoomRaf);
      this.zoomRaf = null;
    }
    const g = this.zoomGesture;
    if (!g || !this.zoomStageEl) return;
    if (this.isReduceMotion()) {
      this.zoomStageEl.style.transition = 'none';
    }
    this.zoomStageEl.style.transform = `translate3d(${g.tx.toFixed(3)}px, ${g.ty.toFixed(3)}px, 0) scale(${g.ratio.toFixed(6)})`;
    this.showZoomHud(g.targetScale);
    this.callbacks.onStatusChange(
      this.pages.length ? this.getCurrentPageNumber() : 0,
      this.pages.length,
      Math.round(g.targetScale * 100),
    );
  }

  private scheduleZoomStagePaint(): void {
    if (this.zoomRaf !== null || this.destroyed) return;
    this.zoomRaf = window.requestAnimationFrame(() => {
      this.zoomRaf = null;
      if (this.destroyed || !this.zoomGesture) return;
      this.applyZoomStageTransformNow();
    });
  }

  private scheduleZoomCommit(): void {
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
    }
    this.zoomCommitTimer = window.setTimeout(() => {
      this.zoomCommitTimer = null;
      this.commitZoomGestureNow();
    }, PDF_ZOOM_COMMIT_IDLE_MS);
  }

  private handleCtrlWheelZoom(ev: WheelEvent): void {
    if (this.destroyed || !this.doc || !this.pages.length || !this.zoomStageEl) return;

    const factor = computeWheelZoomFactor(ev.deltaY, ev.deltaMode);
    if (factor === 1) return;

    const scrollRect = this.scrollEl.getBoundingClientRect();
    const vpX = ev.clientX - scrollRect.left;
    const vpY = ev.clientY - scrollRect.top;

    let g = this.zoomGesture;
    if (!g) {
      this.clearAiInspectionReticle();
      const initialNext = clampPdfZoomScale(this.activeScale * factor);
      if (Math.abs(initialNext - this.activeScale) < 1e-4) return;
      if (this.resizeTimer !== null) {
        window.clearTimeout(this.resizeTimer);
        this.resizeTimer = null;
      }
      const stageRect = this.zoomStageEl.getBoundingClientRect();
      const stageOffsetX = (stageRect.left - scrollRect.left) + this.scrollEl.scrollLeft;
      const stageOffsetY = (stageRect.top - scrollRect.top) + this.scrollEl.scrollTop;
      g = {
        baseScale: this.activeScale,
        targetScale: this.activeScale,
        ratio: 1,
        tx: 0,
        ty: 0,
        stageOffsetX,
        stageOffsetY,
        lastClientX: ev.clientX,
        lastClientY: ev.clientY,
      };
      this.zoomGesture = g;
      this.zoomStageEl.classList.add('is-zooming');
      this.zoomStageEl.style.transformOrigin = '0 0';
      if (this.isReduceMotion()) {
        this.zoomStageEl.style.transition = 'none';
      }
    }

    const nextTarget = clampPdfZoomScale(g.targetScale * factor);
    const nextRatio = nextTarget / g.baseScale;
    const xform = computeCursorAnchoredTransform({
      oldRatio: g.ratio,
      newRatio: nextRatio,
      oldTx: g.tx,
      oldTy: g.ty,
      vpX,
      vpY,
      stageOffsetX: g.stageOffsetX,
      stageOffsetY: g.stageOffsetY,
      scrollLeft: this.scrollEl.scrollLeft,
      scrollTop: this.scrollEl.scrollTop,
    });

    g.targetScale = nextTarget;
    g.ratio = xform.ratio;
    g.tx = xform.tx;
    g.ty = xform.ty;
    g.lastClientX = ev.clientX;
    g.lastClientY = ev.clientY;

    this.showZoomHud(g.targetScale);
    this.scheduleZoomStagePaint();
    this.scheduleZoomCommit();
  }

  private captureZoomAnchor(clientX: number, clientY: number): ZoomAnchorPoint | null {
    if (!this.pages.length) return null;
    const scrollRect = this.scrollEl.getBoundingClientRect();
    const vpX = clientX - scrollRect.left;
    const vpY = clientY - scrollRect.top;

    let anchorMeta: PageMeta | null = null;
    let bestDist = Infinity;
    for (const p of this.pages) {
      const r = p.wrap.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const dx = clientX < r.left ? r.left - clientX : (clientX > r.right ? clientX - r.right : 0);
      const dy = clientY < r.top ? r.top - clientY : (clientY > r.bottom ? clientY - r.bottom : 0);
      if (dx === 0 && dy === 0) {
        anchorMeta = p;
        break;
      }
      const dist = dy * 1000 + dx;
      if (dist < bestDist) {
        bestDist = dist;
        anchorMeta = p;
      }
    }
    if (!anchorMeta) {
      const cur = this.getCurrentPageNumber() || 1;
      anchorMeta = this.pages[cur - 1] || this.pages[0] || null;
    }
    if (!anchorMeta) return null;

    const visRect = anchorMeta.wrap.getBoundingClientRect();
    const hasVisualRect = visRect.width > 0 && visRect.height > 0 && scrollRect.width > 0 && scrollRect.height > 0;
    const fracX = hasVisualRect ? (clientX - visRect.left) / visRect.width : 0.5;
    const fracY = hasVisualRect ? (clientY - visRect.top) / visRect.height : 0.5;
    const maxTop = Math.max(1, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    return {
      pageNum: anchorMeta.pageNum,
      fracX,
      fracY,
      vpX,
      vpY,
      hasVisualRect,
      fallbackScrollTopRatio: this.scrollEl.scrollTop / maxTop,
    };
  }

  private commitZoomGestureNow(): void {
    const g = this.zoomGesture;
    if (!g) return;
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    if (this.zoomRaf !== null) {
      this.applyZoomStageTransformNow();
    }
    const targetScale = g.targetScale;
    const anchor = this.captureZoomAnchor(g.lastClientX, g.lastClientY);
    const scaleChanged = Math.abs(targetScale - this.activeScale) >= 1e-4;

    this.cancelPendingZoomGesture(true, false);

    if (!scaleChanged || !this.doc || this.destroyed) {
      this.showZoomHud(this.activeScale);
      this.scheduleZoomHudHide();
      this.reportCurrentPage();
      return;
    }

    this.showZoomHud(targetScale);
    this.scheduleZoomHudHide();
    void this.setZoom(targetScale, anchor || undefined);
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
    const doc = this.doc;
    const meta = this.pages.find((p) => p.pageNum === dest.pageNum);
    if (!doc || !meta) return;
    this.cancelPendingZoomGesture(true, true);
    const token = this.renderToken;
    this.linkPopover.hideNow();
    this.callbacks.onReadingJump?.();
    this.pushHistory();
    void (async () => {
      if (!meta.geometryVerified) await this.ensurePageGeometry(doc, meta, token);
      if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
      const yCss = dest.yPt !== null
        ? Math.max(0, Math.min(meta.wrap.clientHeight - 24, (meta.heightPt - dest.yPt) * meta.scale))
        : 16;
      const targetTop = Math.max(0, this.getPageOffsetTop(meta.wrap) + yCss - Math.min(140, this.scrollEl.clientHeight * 0.24));
      this.scrollEl.scrollTo({ top: targetTop, behavior: this.scrollBehavior() });
      this.scheduleHydrateWindow();
      const box = document.createElement('div');
      box.className = 'pdf-link-destination';
      Object.assign(box.style, {
        left: '14px',
        top: `${Math.max(4, yCss - 4)}px`,
        width: `${Math.max(80, meta.wrap.clientWidth - 28)}px`,
        height: '24px',
      });
      meta.wrap.appendChild(box);
      window.setTimeout(() => box.remove(), 1250);
    })();
  }

  setPaperColor(color: PdfPaperColor): void {
    this.container.classList.remove('tint-white', 'tint-warm', 'tint-cool', 'tint-sage', 'tint-night');
    this.container.classList.add(`tint-${color}`);
    if (this.onionDiffActive || this.blinkActive || this.splitCompareActive) this.opticalStage.syncActiveOverlays(this.pages);
  }
  setMouseTool(mode: 'select' | 'grab'): void { this.grabMode = mode === 'grab'; this.scrollEl.classList.toggle('grab-mode', this.grabMode); if (this.grabMode) this.linkPopover.hideNow(); }
  setPointToCiteArmed(armed: boolean): void {
    this.pointToCiteArmed = armed;
    this.scrollEl.classList.toggle('cite-pick-mode', armed);
    if (armed) this.linkPopover.hideNow();
  }
  isPointToCiteArmed(): boolean { return this.pointToCiteArmed; }
  setBlinkMode(active: boolean): boolean {
    this.blinkActive = this.opticalStage.setBlinkMode(active, this.pages);
    return this.blinkActive;
  }
  setOnionDiffMode(active: boolean): boolean {
    this.onionDiffActive = this.opticalStage.setOnionDiffMode(active, this.pages);
    if (this.onionDiffActive) this.splitCompareActive = false;
    return this.onionDiffActive;
  }
  setSplitCompareMode(active: boolean, initialRatio?: number): boolean {
    this.splitCompareActive = this.opticalStage.setSplitCompareMode(active, this.pages, initialRatio);
    if (this.splitCompareActive) this.onionDiffActive = false;
    return this.splitCompareActive;
  }
  setSplitRatio(ratio: number): void { this.opticalStage.setSplitRatio(ratio); }
  isBlinkActive(): boolean { return this.blinkActive; }
  isOnionDiffActive(): boolean { return this.onionDiffActive; }
  isSplitCompareActive(): boolean { return this.splitCompareActive; }
  hasOpticalReflow(): boolean { return this.opticalStage.hasReflow(); }
  getOpticalBuildDelta(): OpticalBuildDelta { return this.opticalStage.getBuildDelta(); }
  getOpticalImpactSummary(targetPages?: number[]): OpticalImpactSummary {
    return this.opticalStage.getOpticalImpactSummary(targetPages);
  }
  getCurrentViewSummary(): { page: number; totalPages: number; zoom: number; stale: boolean } {
    const totalPages = this.pages.length;
    const page = totalPages > 0 ? this.getCurrentPageNumber() : 0;
    const shownScale = this.zoomGesture ? this.zoomGesture.targetScale : this.activeScale;
    const meta = page > 0 ? this.pages[page - 1] : undefined;
    return {
      page,
      totalPages,
      zoom: Math.round(shownScale * 100),
      stale: Boolean(totalPages === 0 || !meta || meta.stale || !meta.hydrated),
    };
  }
  hasAiInspectionReticle(): boolean { return Boolean(this.aiReticleNodes?.length); }
  hasPreviousBuild(): boolean { return this.opticalStage.getBuildDelta().hasPrevBuild; }
  getFitMode(): PdfFitMode { return this.fitMode; }
  getActiveScale(): number { return this.activeScale; }
  getNumPages(): number { return this.pages.length; }
  getCurrentPath(): string { return this.currentPath; }
  getScrollTop(): number { return this.scrollEl.scrollTop; }
  setScrollTop(top: number): void {
    if (this.zoomGesture) this.cancelPendingZoomGesture(true, true);
    const clamped = Math.max(0, Math.min(Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight), top));
    const dy = clamped - this.lastScrollTop;
    if (Math.abs(dy) >= 2) this.scrollDir = dy > 0 ? 1 : -1;
    this.lastScrollTop = clamped;
    this.scrollEl.scrollTop = clamped;
    this.reportCurrentPage();
    this.scheduleHydrateWindow();
  }
  getPerfStats(): { totalPages: number; hydratedPages: number; maxHydratedCap: number; activeCanvases: number } {
    let hydratedPages = 0, activeCanvases = 0;
    for (const p of this.pages) {
      if (p.hydrated) hydratedPages++;
      if (p.canvas.width > 0 && p.canvas.height > 0) activeCanvases++;
    }
    return { totalPages: this.pages.length, hydratedPages, maxHydratedCap: PdfViewerController.MAX_HYDRATED_PAGES, activeCanvases };
  }
  async setFitMode(mode: PdfFitMode): Promise<void> {
    this.clearAiInspectionReticle();
    if (this.zoomGesture) this.cancelPendingZoomGesture(true, true);
    if (mode === 'actual' && this.resizeTimer !== null) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; }
    this.fitMode = mode;
    if (mode === 'actual') this.manualScale = 1.0;
    if (this.doc) {
      if (mode === 'fitContent' && this.contentBoundsDoc !== this.doc) {
        await this.ensureContentBoundsMeasured(this.doc, this.loadToken);
      }
      await this.renderAllPages(true, false);
    }
  }
  async setZoom(scale: number, anchor?: ZoomAnchorPoint): Promise<void> { this.clearAiInspectionReticle(); if (this.zoomGesture) this.cancelPendingZoomGesture(true, true); if (this.resizeTimer !== null) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; } this.fitMode = 'actual'; this.manualScale = clampPdfZoomScale(scale); if (this.doc) await this.renderAllPages(true, false, false, anchor); }
  zoomIn(): void { void this.setZoom(this.activeScale * 1.15); }
  zoomOut(): void { void this.setZoom(this.activeScale / 1.15); }

  getReadingCenter(): import('./readingCenter').PdfReadingCenter | undefined {
    const viewport = this.scrollEl.getBoundingClientRect();
    if (!this.doc || !this.pages.length || !viewport.width || !viewport.height) return;
    const x = viewport.left + this.scrollEl.clientWidth / 2;
    const y = viewport.top + this.scrollEl.clientHeight / 2;
    let page = this.getCurrentPageNumber();
    // The status indicator samples the upper third. The reader may be looking
    // one page further down or across a gap at a low zoom.
    let box = this.pages[page - 1]?.wrap.getBoundingClientRect();
    while (box && box.bottom < y && page < this.pages.length) box = this.pages[page++]?.wrap.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    return { page, x: (x - box.left) / box.width, y: (y - box.top) / box.height,
      fit: this.fitMode, scale: this.activeScale };
  }

  async restoreReadingCenter(center: import('./readingCenter').PdfReadingCenter): Promise<void> {
    const doc = this.doc;
    if (!doc || !this.pages.length) return;
    this.cancelPendingZoomGesture(true, true);
    if (center.fit === 'actual' && (this.fitMode !== 'actual' || Math.abs(center.scale - this.activeScale) > .0001))
      await this.setZoom(center.scale);
    else if (this.fitMode !== center.fit) await this.setFitMode(center.fit);
    if (this.doc !== doc || this.destroyed) return;
    const page = this.pages[Math.min(this.pages.length, center.page) - 1], token = this.renderToken;
    if (!page) return;
    if (!page.geometryVerified) await this.ensurePageGeometry(doc, page, token);
    if (this.doc !== doc || this.destroyed || token !== this.renderToken || !page.wrap.isConnected) return;
    const box = page.wrap.getBoundingClientRect(), viewport = this.scrollEl.getBoundingClientRect();
    if (!box.width || !box.height) return;
    this.scrollEl.scrollTo({
      left: this.scrollEl.scrollLeft + box.left - viewport.left + center.x * box.width - this.scrollEl.clientWidth / 2,
      top: this.scrollEl.scrollTop + box.top - viewport.top + center.y * box.height - this.scrollEl.clientHeight / 2,
      behavior: 'instant',
    });
    this.reportCurrentPage();
    this.scheduleHydrateWindow();
  }

  canGoBack(): boolean { return this.historyStack.length > 0; }
  pushHistory(): void {
    const top = this.scrollEl.scrollTop;
    if (!this.historyStack.length || Math.abs(this.historyStack[this.historyStack.length - 1] - top) > 30) {
      this.historyStack.push(top); if (this.historyStack.length > 30) this.historyStack.shift();
      this.callbacks.onHistoryChange?.(true);
    }
  }
  private scrollBehavior(): ScrollBehavior {
    return this.isReduceMotion() ? 'auto' : 'smooth';
  }
  goBack(): boolean {
    if (!this.historyStack.length) return false;
    this.cancelPendingZoomGesture(true, true);
    this.scrollEl.scrollTo({ top: this.historyStack.pop()!, behavior: this.scrollBehavior() });
    this.callbacks.onHistoryChange?.(this.historyStack.length > 0);
    return true;
  }
  goToPage(pageNum: number, instant = false): void {
    if (!this.pages.length) return;
    this.cancelPendingZoomGesture(true, true);
    if (!instant && pageNum !== this.getCurrentPageNumber()) this.callbacks.onReadingJump?.();
    this.pushHistory();
    const meta = this.pages[Math.max(1, Math.min(pageNum, this.pages.length)) - 1];
    if (meta) {
      const targetTop = Math.max(0, this.getPageOffsetTop(meta.wrap) - 16);
      if (instant) {
        const dy = targetTop - this.lastScrollTop;
        if (Math.abs(dy) >= 2) this.scrollDir = dy > 0 ? 1 : -1;
        this.lastScrollTop = targetTop;
        this.scrollEl.scrollTop = targetTop;
        this.reportCurrentPage();
      } else {
        this.scrollEl.scrollTo({ top: targetTop, behavior: this.scrollBehavior() });
      }
      this.scheduleHydrateWindow();
    }
  }
  getCurrentPageNumber(): number {
    const n = this.pages.length;
    if (!n) return 0;
    const mid = this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.35;
    let lo = 0, hi = n - 1, ans = 0;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (this.getPageOffsetTop(this.pages[m].wrap) <= mid) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    return this.pages[ans].pageNum;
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
    const effScale = meta.scale * (this.zoomGesture ? this.zoomGesture.ratio : 1);
    const doc = this.doc;
    let page = this.pageCache.get(meta.pageNum);
    if (!page) {
      try { page = await this.getCachedPage(doc, meta.pageNum, reqId); }
      catch { return { ok: false, pageNum: meta.pageNum }; }
      if (reqId !== this.loupeReqId || this.destroyed || doc !== this.doc) return { ok: false, pageNum: meta.pageNum };
    }
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const tw = Math.max(1, Math.round((targetCanvas.clientWidth || 240) * dpr)), th = Math.max(1, Math.round((targetCanvas.clientHeight || 170) * dpr));
    if (targetCanvas.width !== tw || targetCanvas.height !== th) { targetCanvas.width = tw; targetCanvas.height = th; }
    const ctx = targetCanvas.getContext('2d', { alpha: false });
    if (!ctx) return { ok: false, pageNum: meta.pageNum };
    const off = document.createElement('canvas');
    let task: pdfjsLib.RenderTask | undefined;
    try {
      off.width = tw; off.height = th;
      const offCtx = off.getContext('2d', { alpha: false });
      if (!offCtx) return { ok: false, pageNum: meta.pageNum };
      offCtx.fillStyle = '#ffffff'; offCtx.fillRect(0, 0, tw, th);
      const zs = effScale * mag * dpr, vp = page.getViewport({ scale: zs });
      const tx = tw / 2 - (relX / effScale) * zs, ty = th / 2 - (relY / effScale) * zs;
      task = page.render({ canvasContext: offCtx, viewport: vp, transform: [1, 0, 0, 1, tx, ty], canvas: off } as any);
      this.loupeTask = task;
      await task.promise;
      if (reqId !== this.loupeReqId || this.destroyed || doc !== this.doc) return { ok: false, pageNum: meta.pageNum };
      ctx.drawImage(off, 0, 0);
      return { ok: true, pageNum: meta.pageNum };
    } catch { return { ok: false, pageNum: meta.pageNum }; }
    finally {
      if (this.loupeTask === task) this.loupeTask = null;
      off.width = off.height = 0;
    }
  }

  clearFindHighlights(): void {
    this.findGen++;
    this.findCache = { query: '', pages: [], idx: -1, total: 0 };
    this.activeFindQuery = ''; this.activeFindPage = 0;
    this.activeFindRank = this.pendingFindReveal = 0;
    this.drawnFind = undefined;
    this.callbacks?.onFindReset?.();
    this.scrollEl.querySelectorAll('.pdf-find-hit').forEach(n => n.remove());
  }

  // PDF.js exposes the same item sequence in getTextContent and TextLayer,
  // including spaces with no painted glyph. Map a hit back to those text
  // nodes only for mounted pages. Do not split spans or alter copy/selection.
  private applyFindSpanHighlightsForPage(meta: PageMeta, needle: string, activePage: number): void {
    const layer = meta.textLayer;
    const host = meta.wrap.querySelector<HTMLElement>('.pdf-text-layer');
    if (!needle || !host || !layer?.textContentItemsStr?.length) return;
    const current = meta.pageNum === activePage ? this.activeFindRank : -1;
    const key = current;
    if (this.drawnFind?.get(host) === key) return;
    host.querySelectorAll('.pdf-find-hit').forEach(n => n.remove());
    const items = layer.textContentItemsStr, spans = layer.textDivs;
    const positions: number[] = [];
    const text = foldPdfText(items.join(''), positions);
    const parent = host.getBoundingClientRect();
    if (!parent.width || !parent.height) return;
    const scaleX = host.offsetWidth / parent.width, scaleY = host.offsetHeight / parent.height;
    const range = document.createRange();
    const frag = document.createDocumentFragment();
    // Keep even very common single-character queries bounded. Cycle through
    // all matches, centering the window of painted marks on the selected one.
    let item = 0, offset = 0, ordinal = 0, marks = 0;
    const first = Math.max(0, current - 96);
    for (let pos = text.indexOf(needle); pos >= 0 && ordinal < first + 192;
        pos = text.indexOf(needle, pos + needle.length), ordinal++) {
      if (ordinal < first || (marks >= 256 && ordinal !== current)) continue;
      const start = positions[pos], end = positions[pos + needle.length - 1] + 1;
      while (item < items.length && offset + items[item].length <= start) offset += items[item++].length;
      let base = offset;
      // A font switch often creates adjacent text runs in a single word.
      // Join only touching boxes on the same baseline, never across hits.
      let last: { left: number; right: number; top: number; bottom: number } | undefined;
      const paint = (box: NonNullable<typeof last>) => {
        const mark = document.createElement('i');
        mark.className = 'pdf-find-hit' + (ordinal === current ? ' is-current' : '');
        mark.setAttribute('aria-hidden', 'true');
        mark.style.cssText = `left:${(box.left - parent.left) * scaleX}px;top:${(box.top - parent.top) * scaleY}px;width:${(box.right - box.left) * scaleX}px;height:${(box.bottom - box.top) * scaleY}px`;
        frag.appendChild(mark);
      };
      for (let i = item; i < items.length && base < end && marks < 320; base += items[i++].length) {
        const node = spans[i]?.firstChild;
        if (!node || node.nodeType !== Node.TEXT_NODE) continue;
        const lo = Math.max(0, start - base), hi = Math.min(end - base, node.textContent?.length || 0);
        if (lo >= hi || (marks >= 256 && ordinal !== current)) continue;
        range.setStart(node, lo);
        range.setEnd(node, hi);
        const rect = range.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const tolerance = rect.height * 0.2;
        if (last && Math.abs(last.top - rect.top) < tolerance && Math.abs(last.bottom - rect.bottom) < tolerance &&
            rect.left <= last.right + tolerance && rect.right >= last.left - tolerance) {
          last.left = Math.min(last.left, rect.left);
          last.right = Math.max(last.right, rect.right);
          last.top = Math.min(last.top, rect.top);
          last.bottom = Math.max(last.bottom, rect.bottom);
        } else {
          if (last) paint(last);
          last = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }
        marks++;
      }
      if (last) paint(last);
    }
    host.appendChild(frag);
    (this.drawnFind ??= new WeakMap()).set(host, key);
    if (current >= 0) this.revealFindMark(meta);
  }

  private revealFindMark(meta: PageMeta): void {
    if (!meta || this.pendingFindReveal !== meta.pageNum) return;
    const mark = meta.wrap.querySelector('.pdf-find-hit.is-current');
    if (!mark) return;
    this.pendingFindReveal = 0;
    const box = this.scrollEl.getBoundingClientRect(), r = mark.getBoundingClientRect();
    const dy = r.top < box.top + 44 || r.bottom > box.bottom - 64 ? r.top - box.top - box.height * 0.35 : 0;
    const dx = r.left < box.left + 12 || r.right > box.right - 12 ? r.left - box.left - box.width * 0.3 : 0;
    if (dy || dx) this.scrollEl.scrollBy({ top: dy, left: dx, behavior: 'instant' });
  }

  private applyFindSpanHighlights(needle: string, activePage: number): void {
    if (!needle) {
      this.scrollEl.querySelectorAll('.pdf-find-hit').forEach(n => n.remove());
      this.drawnFind = undefined;
      return;
    }
    for (const meta of this.pages) {
      if (meta.hydrated) this.applyFindSpanHighlightsForPage(meta, needle, activePage);
    }
    if (activePage) this.revealFindMark(this.pages[activePage - 1]);
  }

  async findText(query: string, direction: 1 | -1 = 1, progress?: (hits: number) => void) {
    const doc = this.doc, needle = foldPdfText(query.trim());
    const empty = { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0, cancelled: false };
    if (!doc || !needle) { this.clearFindHighlights(); return empty; }
    const gen = ++this.findGen;
    const stale = () => gen !== this.findGen || doc !== this.doc || this.destroyed;
    const cancelled = { ...empty, cancelled: true };
    const reveal = (page: number, rank: number) => {
      this.callbacks?.onReadingJump?.();
      this.activeFindQuery = needle;
      this.activeFindPage = this.pendingFindReveal = page;
      this.activeFindRank = rank;
      if (!this.pages?.[page - 1]?.hydrated) this.goToPage(page, true);
      this.applyFindSpanHighlights(needle, page);
    };
    window.clearTimeout(this.findExpiry);
    try {
      if (this.findCache.query !== needle) {
        const pages: PdfFindPage[] = [];
        this.findCache = { query: '', pages: [], idx: -1, total: 0 };
        this.activeFindQuery = ''; this.activeFindPage = this.pendingFindReveal = 0;
        this.applyFindSpanHighlights('', 0);
        const start = this.getCurrentPageNumber() || 1;
        let slice = performance.now(), total = 0;
        for (let i = 0; i < doc.numPages; ++i) {
          const p = (start - 1 + direction * i + doc.numPages) % doc.numPages + 1;
          if (stale()) return cancelled;
          let text = this.findTextCache.get(p);
          if (text === undefined) {
            const page = await this.getCachedPage(doc, p);
            if (stale()) return cancelled;
            const tc = await page.getTextContent();
            if (stale()) return cancelled;
            text = foldPdfText(tc.items.map(it => 'str' in it ? it.str : '').join(''));
            this.rememberPageText(p, text);
          }
          let count = 0;
          for (let j = text.indexOf(needle); j !== -1; j = text.indexOf(needle, j + needle.length)) ++count;
          if (count) {
            pages.push({ page: p, count, before: 0 });
            total += count;
            if (pages.length === 1) { reveal(p, direction > 0 ? 0 : count - 1); progress?.(count); }
          }
          if (performance.now() - slice >= 12) {
            progress?.(total);
            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
            slice = performance.now();
          }
        }
        if (stale()) return cancelled;
        pages.sort((a,b) => a.page - b.page);
        let before = 0;
        for (const page of pages) { page.before = before; before += page.count; }
        this.findCache = { query: needle, pages, idx: pages.findIndex(p => p.page === this.activeFindPage), total };
      } else if (this.findCache.total) {
        const cache = this.findCache, pages = cache.pages;
        let rank = this.activeFindRank + direction;
        if (rank < 0 || rank >= pages[cache.idx].count) {
          cache.idx = (cache.idx + direction + pages.length) % pages.length;
          rank = direction > 0 ? 0 : pages[cache.idx].count - 1;
        }
        reveal(pages[cache.idx].page, rank);
      }
      const { pages, idx, total } = this.findCache;
      if (idx < 0) return empty;
      return { matches: total, currentIdx: pages[idx].before + this.activeFindRank + 1, currentPage: pages[idx].page, firstPage: pages[0].page, cancelled: false };
    } catch (error) {
      if (stale()) return cancelled;
      throw error;
    } finally {
      if (gen === this.findGen || !this.activeFindQuery) {
        window.clearTimeout(this.findExpiry);
        if (!this.destroyed && this.findTextCache.size) this.findExpiry = window.setTimeout(() => this.dropPageText(), 45000);
      }
    }
  }

  clear(emptyMessage = ''): void {
    this.cancelCandidate();
    this.dropPageText();
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    this.renderToken++; this.loadToken++; this.pendingOpticalToken = -1; this.clearFindHighlights(); this.hydrateDirty = false; this.cancelLoupe(); this.cancelAllTextLayers(); this.linkPopover.hideNow();
    this.cancelPendingZoomGesture(true, true);
    this.hideZoomHudNow(false);
    this.scrollDir = 1; this.lastScrollTop = 0;
    if (this.scrollRaf !== null) { window.cancelAnimationFrame(this.scrollRaf); this.scrollRaf = null; }
    this.opticalStage.clear();
    this.blinkActive = false; this.onionDiffActive = false; this.splitCompareActive = false;
    this.callbacks.onOpticalDeltaChange?.(this.opticalStage.getBuildDelta(), false);
    if (this.hydrateRaf !== null) { window.cancelAnimationFrame(this.hydrateRaf); this.hydrateRaf = null; }
    this.historyStack = []; this.callbacks.onHistoryChange?.(false);
    this.currentPath = ''; this.logicalDocId = ''; this.pageCache.clear();
    this.contentBounds = null; this.contentBoundsDoc = null;
    void this.doc?.destroy().catch(() => {}); this.doc = null;
    for (const p of this.pages) p.canvas.width = p.canvas.height = 0;
    this.pages = [];
    this.zoomStageEl = null;
    this.scrollEl.innerHTML = '';
    const emptyEl = document.createElement('div');
    emptyEl.className = 'pdf-empty';
    const emptySpan = document.createElement('span');
    emptySpan.textContent = emptyMessage;
    emptyEl.appendChild(emptySpan);
    this.scrollEl.appendChild(emptyEl);
    this.callbacks.onStatusChange(0, 0, Math.round(this.activeScale * 100));
  }

  isSameDocument(filePath: string, logicalDocId?: string): boolean {
    if (!this.pages.length) return false;
    return logicalDocId && this.logicalDocId
      ? logicalDocId.toLowerCase() === this.logicalDocId.toLowerCase()
      : filePath.toLowerCase() === this.currentPath.toLowerCase();
  }

  async load(filePath: string, opts?: { opticalReveal?: boolean; logicalDocId?: string }): Promise<boolean> {
    return this.loadPdf(filePath, opts);
  }

  async loadPdf(filePath: string, opts?: { opticalReveal?: boolean; logicalDocId?: string }): Promise<boolean> {
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    if (this.destroyed) return false;
    if (!filePath) { this.clear(); return false; }
    this.cancelCandidate();
    this.cancelPendingZoomGesture(true, true);
    const loadId = ++this.loadToken;
    const isReload = this.isSameDocument(filePath, opts?.logicalDocId);
    const logicalDocId = opts?.logicalDocId || (isReload ? this.logicalDocId : '');
    const prevPagesCount = this.pages.length;
    // Search stays usable on the visible document until a replacement is committed.
    if (!isReload) { this.scrollDir = 1; this.lastScrollTop = 0; this.historyStack = []; this.callbacks.onHistoryChange?.(false); }
    try {
      const loadingTask = this.pendingLoad = openAuthenticPdfTask(filePath);
      const nextDoc = await loadingTask.promise;
      if (loadId !== this.loadToken || this.destroyed) return false;
      this.cancelPendingZoomGesture(true, true);
      if (this.fitMode === 'fitContent') {
        await this.ensureContentBoundsMeasured(nextDoc, loadId);
        if (loadId !== this.loadToken || this.destroyed) return false;
      }
      // Keep the live document (including links and scroll) intact until staging succeeds.
      const staged = isReload && prevPagesCount !== nextDoc.numPages
        ? await this.stageReflow(nextDoc, loadId) : null;
      if (loadId !== this.loadToken || this.destroyed) return false;
      this.currentPath = filePath;
      this.logicalDocId = logicalDocId;
      const wantOptical = isReload && opts?.opticalReveal !== false;
      if (wantOptical) {
        this.opticalStage.capturePreviousBuild(filePath, this.pages, prevPagesCount, logicalDocId);
        this.opticalStage.setCurrentPageCount(nextDoc.numPages);
      } else {
        this.opticalStage.clear();
        this.blinkActive = false;
        this.onionDiffActive = false;
        this.splitCompareActive = false;
      }
      this.dropPageText();
      this.clearFindHighlights();
      const prevDoc = this.doc; this.cancelLoupe(); this.linkPopover.hideNow(); this.pageCache.clear();
      if (this.contentBoundsDoc !== nextDoc) {
        this.contentBounds = null;
        this.contentBoundsDoc = null;
      }
      this.pendingLoad = undefined;
      this.doc = nextDoc;
      try {
        if (staged) staged(wantOptical);
        else await this.renderAllPages(isReload, isReload, wantOptical);
      } finally { if (prevDoc && prevDoc !== nextDoc) prevDoc.destroy().catch(() => {}); }
      if (this.destroyed || loadId !== this.loadToken) return false;
      this.callbacks.onOpticalDeltaChange?.(this.opticalStage.getBuildDelta(), this.opticalStage.hasReflow());
      this.reportCurrentPage(); return true;
    } catch (err) {
      if (loadId === this.loadToken && !this.destroyed) {
        this.cancelCandidate();
        console.error('PDF load failed:', err);
      }
      return false;
    }
  }

  private async stageReflow(doc: pdfjsLib.PDFDocumentProxy, id: number): Promise<((optical: boolean) => void) | null> {
    const base = (await doc.getPage(1)).getViewport({ scale: 1 });
    while (!this.destroyed && id === this.loadToken) {
      const scale = this.computeScale(base.width, base.height);
      const prev = this.getCurrentPageNumber() || 1;
      const anchor = Math.min(prev, doc.numPages);
      const prepared = new Map<number, { page: pdfjsLib.PDFPageProxy; canvas: HTMLCanvasElement }>();
      const prepare = async (n: number) => {
        const page = await doc.getPage(n);
        const vp = page.getViewport({ scale });
        const canvas = await this.renderPageToOffscreen(page, Math.round(vp.width), Math.round(vp.height), scale, Math.max(1, window.devicePixelRatio || 1));
        prepared.set(n, { page, canvas });
        return Math.max(1, Math.round(vp.height));
      };
      const discard = () => {
        for (const { canvas } of prepared.values()) canvas.width = canvas.height = 0;
        prepared.clear();
      };
      // Cover even a bottom-clamped viewport after the former last page disappears.
      await prepare(anchor);
      for (const dir of [-1, 1]) {
        let remaining = this.scrollEl.clientHeight || 720;
        for (let n = anchor + dir; remaining > 0 && n >= 1 && n <= doc.numPages; n += dir) {
          if (this.destroyed || id !== this.loadToken) { discard(); return null; }
          remaining -= await prepare(n);
        }
      }
      if (this.destroyed || id !== this.loadToken) { discard(); return null; }
      if (prev !== this.getCurrentPageNumber() || scale !== this.computeScale(base.width, base.height)) { discard(); continue; }
      const old = this.pages[prev - 1];
      const delta = (this.scrollEl.scrollTop - this.getPageOffsetTop(old.wrap)) / old.scale;
      const stage = document.createElement('div');
      stage.className = 'pdf-zoom-stage';
      const pages: PageMeta[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const item = prepared.get(n);
        const vp = item?.page.getViewport({ scale: 1 }) || base;
        const meta = this.createPageNode(n, Math.round(vp.width * scale), Math.round(vp.height * scale), scale, vp.width, vp.height);
        if (item) {
          item.canvas.style.cssText = meta.canvas.style.cssText;
          meta.wrap.replaceChild(item.canvas, meta.canvas);
          meta.canvas = item.canvas;
          meta.viewport = item.page.getViewport({ scale });
          meta.geometryVerified = meta.hydrated = true;
          meta.stale = false;
        }
        pages.push(meta);
        stage.appendChild(meta.wrap);
      }
      return optical => {
        const token = ++this.renderToken;
        this.clearAiInspectionReticle();
        this.pendingOpticalToken = -1;
        this.cancelAllTextLayers();
        this.activeScale = scale;
        this.pages = pages;
        this.zoomStageEl = stage;
        this.scrollEl.replaceChildren(stage);
        this.scrollEl.scrollTop = this.getPageOffsetTop(pages[anchor - 1].wrap) + delta * scale;
        this.alignHorizontalForFitContent();
        this.callbacks.onPagesRebuilt?.();
        for (const [n, item] of prepared) {
          const meta = pages[n - 1];
          meta.lastUsedSeq = ++this.pageUseSeq;
          this.opticalStage.onPageReloaded(meta, meta.canvas, optical);
          void this.attachInteractiveLayers(doc, item.page, meta, token).catch(() => {});
        }
        this.scheduleHydrateWindow();
      };
    }
    return null;
  }

  private async getCachedPage(doc: pdfjsLib.PDFDocumentProxy, pageNum: number, loupeRequest?: number): Promise<pdfjsLib.PDFPageProxy> {
    if (doc === this.doc) {
      const hit = this.pageCache.get(pageNum);
      if (hit) return hit;
    }
    const page = await doc.getPage(pageNum);
    if (doc === this.doc && !this.destroyed && (loupeRequest === undefined || loupeRequest === this.loupeReqId)) {
      if (this.pageCache.has(pageNum)) return page;
      if (this.pageCache.size >= PdfViewerController.MAX_PAGE_CACHE) {
        const oldestKey = this.pageCache.keys().next().value;
        if (oldestKey !== undefined && oldestKey !== pageNum) {
          const oldP = this.pageCache.get(oldestKey);
          this.pageCache.delete(oldestKey);
          try { oldP?.cleanup(); } catch { /* ignore */ }
        }
      }
      this.pageCache.set(pageNum, page);
    }
    return page;
  }

  private async ensureContentBoundsMeasured(doc: pdfjsLib.PDFDocumentProxy, expectedLoadToken: number): Promise<void> {
    if (this.destroyed || this.contentBoundsDoc === doc || expectedLoadToken !== this.loadToken) return;
    if (typeof document === 'undefined') return;
    const total = doc.numPages;
    if (total <= 0) return;
    const samplePages = Array.from(new Set([
      Math.max(1, Math.min(total, this.getCurrentPageNumber() || 1)),
      1,
      Math.min(total, 2),
      Math.min(total, Math.max(1, Math.ceil(total * 0.5))),
    ])).slice(0, 3);
    let unionLeft = Infinity;
    let unionRight = -Infinity;
    let baseWidthPt = 0;
    let maxContentWidthPt = 0;
    let maxPageWidthPt = 0;
    const sampleW = 220;
    for (const pNum of samplePages) {
      if (this.destroyed || expectedLoadToken !== this.loadToken) return;
      try {
        const page = await this.getCachedPage(doc, pNum);
        if (this.destroyed || expectedLoadToken !== this.loadToken) return;
        const vp1 = page.getViewport({ scale: 1.0 });
        if (!baseWidthPt) baseWidthPt = vp1.width;
        if (vp1.width > maxPageWidthPt) maxPageWidthPt = vp1.width;
        const s = sampleW / Math.max(1, vp1.width);
        const w = Math.max(16, Math.round(vp1.width * s));
        const h = Math.max(16, Math.round(vp1.height * s));
        const off = document.createElement('canvas');
        off.width = w; off.height = h;
        const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!ctx) continue;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: s }), canvas: off } as any).promise;
        if (this.destroyed || expectedLoadToken !== this.loadToken) return;
        const data = ctx.getImageData(0, 0, w, h).data;
        const y0 = Math.floor(h * 0.02);
        const y1 = Math.max(y0 + 1, Math.ceil(h * 0.98));
        let minX = w;
        let maxX = -1;
        for (let y = y0; y < y1; y++) {
          const rowOff = y * w * 4;
          for (let x = 0; x < minX; x++) {
            const i = rowOff + x * 4;
            if (data[i] < 246 || data[i + 1] < 246 || data[i + 2] < 246) { minX = x; break; }
          }
          for (let x = w - 1; x > maxX; x--) {
            const i = rowOff + x * 4;
            if (data[i] < 246 || data[i + 1] < 246 || data[i + 2] < 246) { maxX = x; break; }
          }
          if (minX === 0 && maxX === w - 1) break;
        }
        if (maxX >= minX) {
          const lPt = Math.max(0, (minX / w) * vp1.width);
          const rPt = Math.min(vp1.width, ((maxX + 1) / w) * vp1.width);
          if (rPt - lPt >= vp1.width * 0.22) {
            const scaleToBase = baseWidthPt / Math.max(1, vp1.width);
            unionLeft = Math.min(unionLeft, lPt * scaleToBase);
            unionRight = Math.max(unionRight, rPt * scaleToBase);
            maxContentWidthPt = Math.max(maxContentWidthPt, rPt - lPt);
          }
        }
      } catch { /* ignore individual page scan failure */ }
    }
    if (this.destroyed || expectedLoadToken !== this.loadToken) return;
    this.contentBoundsDoc = doc;
    this.contentBounds = (baseWidthPt > 0 && unionRight > unionLeft)
      ? { leftPt: unionLeft, rightPt: unionRight, baseWidthPt, maxContentWidthPt, maxPageWidthPt }
      : null;
  }

  private alignHorizontalForFitContent(): void {
    if (this.fitMode !== 'fitContent' || !this.pages.length) return;
    const maxScrollLeft = Math.max(0, this.scrollEl.scrollWidth - this.scrollEl.clientWidth);
    if (maxScrollLeft <= 0) {
      this.scrollEl.scrollLeft = 0;
      return;
    }
    const cur = this.getCurrentPageNumber() || 1;
    const meta = this.pages[cur - 1] || this.pages[0];
    if (!meta) return;
    const scrollRect = this.scrollEl.getBoundingClientRect();
    const wrapRect = meta.wrap.getBoundingClientRect();
    const pageLeft = (wrapRect.left - scrollRect.left) + this.scrollEl.scrollLeft;
    const pageW = wrapRect.width || parseFloat(meta.wrap.style.width) || 0;
    const layout = computeFitContentLayout(this.scrollEl.clientWidth, meta.widthPt, 0.25, 2.8, this.contentBounds);
    const targetLeft = Math.round(pageLeft + pageW * layout.centerRatio - this.scrollEl.clientWidth * 0.5);
    this.scrollEl.scrollLeft = Math.max(0, Math.min(maxScrollLeft, targetLeft));
  }

  private computeScale(baseW: number, baseH: number): number {
    const isEmb = this.scrollEl.classList.contains('emb-pdf-scroll');
    const padX = isEmb ? 12 : 48;
    const minFit = isEmb ? 0.25 : 0.45;
    const availW = Math.max(120, this.scrollEl.clientWidth - padX), availH = Math.max(120, this.scrollEl.clientHeight - (isEmb ? 4 : 40));
    let nextScale: number;
    if (this.fitMode === 'fitWidth') nextScale = Math.max(minFit, Math.min(2.8, availW / baseW));
    else if (this.fitMode === 'fitContent') {
      const contentAvailW = Math.max(120, this.scrollEl.clientWidth - (isEmb ? 8 : 32));
      nextScale = computeFitContentLayout(contentAvailW, baseW, minFit, 2.8, this.contentBounds).scale;
    }
    else if (this.fitMode === 'fitPage') nextScale = Math.max(minFit, Math.min(2.8, Math.min(availW / baseW, availH / baseH)));
    else nextScale = this.manualScale;
    this.scrollEl.classList.toggle('pdf-fit-content', this.fitMode === 'fitContent');
    this.scrollEl.classList.toggle('pdf-fit-width', this.fitMode === 'fitWidth' || this.fitMode === 'fitPage' || baseW * nextScale <= this.scrollEl.clientWidth - 4);
    return nextScale;
  }

  private createPageNode(pageNum: number, cssW: number, cssH: number, scale: number, widthPt: number, heightPt: number): PageMeta {
    const wrap = document.createElement('div'); wrap.className = 'pdf-page-wrap';
    wrap.style.width = `${cssW}px`; wrap.style.height = `${cssH}px`; wrap.dataset.page = String(pageNum);
    const canvas = document.createElement('canvas');
    canvas.width = 0; canvas.height = 0;
    canvas.style.width = `${cssW}px`; canvas.style.height = `${cssH}px`; wrap.appendChild(canvas);
    const meta: PageMeta = { pageNum, wrap, canvas, widthPt, heightPt, scale, hydrated: false, stale: true, geometryVerified: pageNum === 1, lastUsedSeq: 0 };
    const inv = (ev: MouseEvent) => {
      const r = wrap.getBoundingClientRect();
      const effScale = meta.scale * (this.zoomGesture ? this.zoomGesture.ratio : 1);
      this.callbacks.onInverseSync(pageNum, (ev.clientX - r.left) / effScale, (ev.clientY - r.top) / effScale);
    };
    const citeAt = (ev: MouseEvent, destName?: string) => {
      const r = wrap.getBoundingClientRect();
      const effScale = meta.scale * (this.zoomGesture ? this.zoomGesture.ratio : 1);
      this.callbacks.onPointToCite?.({
        page: pageNum,
        xPt: (ev.clientX - r.left) / effScale,
        yPt: (ev.clientY - r.top) / effScale,
        clientX: ev.clientX,
        clientY: ev.clientY,
        destName,
      });
    };
    wrap.addEventListener('click', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        citeAt(ev);
        return;
      }
      if (this.pointToCiteArmed && ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        ev.stopPropagation();
        citeAt(ev);
        return;
      }
      if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); inv(ev); }
    });
    wrap.addEventListener('dblclick', (ev) => {
      // Modifier clicks already handle SyncTeX or Point to Cite above.
      if (ev.defaultPrevented || ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey ||
          ev.altKey || this.grabMode || this.pointToCiteArmed || this.callbacks.isOverlaySuppressed?.()) return;
      if (ev.target instanceof Element && ev.target.closest('.pdf-link-hot, a, button, input, textarea, [contenteditable=true]')) return;
      ev.preventDefault();
      inv(ev);
    });
    return meta;
  }

  private async renderPageToOffscreen(page: pdfjsLib.PDFPageProxy, cssW: number, cssH: number, scale: number, dpr: number): Promise<HTMLCanvasElement> {
    const renderDpr = computeCappedRenderDpr(cssW, cssH, dpr);
    const off = document.createElement('canvas');
    off.width = renderDpr < dpr ? Math.max(1, Math.floor(cssW * renderDpr)) : Math.max(1, Math.round(cssW * renderDpr));
    off.height = renderDpr < dpr ? Math.max(1, Math.floor(cssH * renderDpr)) : Math.max(1, Math.round(cssH * renderDpr));
    const ctx = off.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, off.width, off.height);
      try { await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: scale * renderDpr }), canvas: off } as any).promise; }
      catch (err) { off.width = off.height = 0; throw err; }
    }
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

    if (!tlHost.isConnected) return;
    if (this.activeFindQuery) {
      this.drawnFind?.delete(tlHost);
      this.applyFindSpanHighlightsForPage(meta, this.activeFindQuery, this.activeFindPage);
    }

    // 2. Hyperlink Layer (click jump + cropped authentic TeX hover preview + Ctrl+Shift+Click Point-to-Cite)
    await mountPdfLinkLayer({
      doc, page, wrap: meta.wrap, scale: meta.scale,
      popover: this.linkPopover,
      isCurrent: () => token === this.renderToken && !this.destroyed && meta.wrap.isConnected,
      onJumpDest: (d) => this.goToDest(d),
      onOpenExternal: (u) => this.callbacks.onOpenExternalUrl?.(u),
      onPointToCiteLink: (destName, ev) => {
        const r = meta.wrap.getBoundingClientRect();
        const effScale = meta.scale * (this.zoomGesture ? this.zoomGesture.ratio : 1);
        this.callbacks.onPointToCite?.({
          page: meta.pageNum,
          xPt: (ev.clientX - r.left) / effScale,
          yPt: (ev.clientY - r.top) / effScale,
          clientX: ev.clientX,
          clientY: ev.clientY,
          destName: destName || undefined,
        });
      },
      isPointToCiteArmed: () => this.pointToCiteArmed,
      isSuppressed: () => this.grabMode || this.pointToCiteArmed || Boolean(this.callbacks.isOverlaySuppressed?.()) || this.callbacks.isHoverPreviewEnabled?.() === false,
    });
  }

  private getWindowPageOrder(bufferPages = 2): { order: number[]; keepSet: Set<number> } {
    const n = this.pages.length;
    if (!n) return { order: [], keepSet: new Set() };
    const viewTop = this.scrollEl.scrollTop, viewH = this.scrollEl.clientHeight || 720;
    const loY = viewTop - viewH * 0.25, hiY = viewTop + viewH * 1.25;
    const cur = this.getCurrentPageNumber() || 1;
    let firstVis = cur, lastVis = cur;
    for (let i = Math.max(0, cur - 3); i < n; i++) {
      const wrap = this.pages[i].wrap;
      const top = this.getPageOffsetTop(wrap), bot = top + (wrap.offsetHeight || parseFloat(wrap.style.height) || 800);
      if (bot >= loY && top <= hiY) {
        if (i + 1 < firstVis) firstVis = i + 1;
        if (i + 1 > lastVis) lastVis = i + 1;
      } else if (top > hiY) break;
    }
    for (let i = Math.min(n - 1, cur - 1); i >= 0; i--) {
      const wrap = this.pages[i].wrap;
      const top = this.getPageOffsetTop(wrap), bot = top + (wrap.offsetHeight || parseFloat(wrap.style.height) || 800);
      if (bot >= loY && top <= hiY) { if (i + 1 < firstVis) firstVis = i + 1; }
      else if (bot < loY) break;
    }
    const minP = Math.max(1, firstVis - bufferPages), maxP = Math.min(n, lastVis + bufferPages);
    const keepSet = new Set<number>();
    for (let p = minP; p <= maxP; p++) keepSet.add(p);
    const order = buildPredictivePageOrder(minP, maxP, cur, this.scrollDir);
    return { order, keepSet };
  }

  private evictFarPages(keepSet: Set<number>): void {
    const hydrated = this.pages.filter((p) => p.hydrated);
    if (hydrated.length <= PdfViewerController.MAX_HYDRATED_PAGES) return;
    const evictable = hydrated.filter((p) => !keepSet.has(p.pageNum))
      .sort((a, b) => (a.lastUsedSeq || 0) - (b.lastUsedSeq || 0));
    const sel = window.getSelection();
    const hasSel = Boolean(sel && !sel.isCollapsed);
    let excess = hydrated.length - PdfViewerController.MAX_HYDRATED_PAGES;
    for (const meta of evictable) {
      if (excess <= 0) break;
      const textEl = meta.wrap.querySelector('.pdf-text-layer');
      const pinTextForSelection = Boolean(hasSel && textEl && sel!.containsNode(textEl, true));
      if (!pinTextForSelection) {
        if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
        textEl?.remove();
      }
      meta.wrap.querySelector('.pdf-link-layer')?.remove();
      meta.canvas.width = 0; meta.canvas.height = 0;
      meta.viewport = undefined;
      meta.hydrated = false; meta.stale = true;
      if (meta.pageNum === this.aiReticlePage) this.clearAiInspectionReticle();
      excess--;
    }
  }

  private async ensurePageGeometry(doc: pdfjsLib.PDFDocumentProxy, meta: PageMeta, token: number): Promise<void> {
    if (meta.geometryVerified || token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const page = await this.getCachedPage(doc, meta.pageNum);
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const scale = this.activeScale, vp1 = page.getViewport({ scale: 1.0 });
    const cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
    const geomChanged = Math.abs(meta.widthPt - vp1.width) > 0.5 || Math.abs(meta.heightPt - vp1.height) > 0.5 || Math.abs(meta.scale - scale) > 0.001;
    meta.widthPt = vp1.width; meta.heightPt = vp1.height; meta.scale = scale; meta.viewport = page.getViewport({ scale }); meta.geometryVerified = true;
    if (geomChanged) {
      meta.wrap.style.width = `${cssW}px`; meta.wrap.style.height = `${cssH}px`;
      meta.canvas.style.width = `${cssW}px`; meta.canvas.style.height = `${cssH}px`;
      this.callbacks.onPageGeometryChange?.(meta.pageNum, meta);
    }
  }

  private async hydratePage(doc: pdfjsLib.PDFDocumentProxy, meta: PageMeta, token: number): Promise<void> {
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1), scale = this.activeScale;
    const page = await this.getCachedPage(doc, meta.pageNum);
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const vp1 = page.getViewport({ scale: 1.0 }), cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
    const geomChanged = Math.abs(meta.widthPt - vp1.width) > 0.5 || Math.abs(meta.heightPt - vp1.height) > 0.5 || Math.abs(meta.scale - scale) > 0.001;
    const obsolete = () => token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected ||
      (this.hydrateDirty && Math.abs(this.getCurrentPageNumber() - meta.pageNum) > 3);
    if (obsolete()) return;
    const off = await this.renderPageToOffscreen(page, cssW, cssH, scale, dpr);
    if (obsolete()) { off.width = off.height = 0; return; }
    meta.wrap.style.width = `${cssW}px`; meta.wrap.style.height = `${cssH}px`;
    meta.canvas.width = off.width; meta.canvas.height = off.height;
    meta.canvas.style.width = `${cssW}px`; meta.canvas.style.height = `${cssH}px`;
    meta.canvas.getContext('2d', { alpha: false })?.drawImage(off, 0, 0);
    off.width = off.height = 0;
    meta.widthPt = vp1.width; meta.heightPt = vp1.height; meta.scale = scale; meta.viewport = page.getViewport({ scale });
    meta.hydrated = true; meta.stale = false; meta.geometryVerified = true; meta.lastUsedSeq = ++this.pageUseSeq;
    const isCompileOptical = token === this.pendingOpticalToken;
    this.opticalStage.onPageReloaded(meta, meta.canvas, isCompileOptical);
    if (geomChanged) this.callbacks.onPageGeometryChange?.(meta.pageNum, meta);
    await this.attachInteractiveLayers(doc, page, meta, token);
  }

  private scheduleHydrateWindow(): void {
    if (!this.doc || !this.pages.length || this.destroyed) return;
    if (this.hydrateRaf !== null) return;
    this.hydrateRaf = window.requestAnimationFrame(() => {
      this.hydrateRaf = null;
      void this.ensureVisibleWindowHydrated(this.renderToken);
    });
  }

  private async runHydrateLoop(): Promise<void> {
    // Always yield one microtask so `this.hydratePromise = this.runHydrateLoop()` commits before `finally` can clear it
    await Promise.resolve();
    try {
      while (this.hydrateDirty && !this.destroyed && this.doc && this.pages.length) {
        const passSeq = this.hydrateReqSeq;
        this.hydrateDirty = false;
        const token = this.renderToken;
        const doc = this.doc;
        const { order, keepSet } = this.getWindowPageOrder(2);
        let interrupted = false;
        for (const p of order) {
          if (token !== this.renderToken || this.destroyed || doc !== this.doc || this.hydrateDirty) {
            interrupted = true;
            break;
          }
          const meta = this.pages[p - 1];
          if (!meta) continue;
          if (meta.hydrated && !meta.stale) { meta.lastUsedSeq = ++this.pageUseSeq; continue; }
          await this.hydratePage(doc, meta, token);
          if (token !== this.renderToken || this.destroyed || doc !== this.doc) {
            interrupted = true;
            break;
          }
          this.evictFarPages(keepSet);
          if (this.hydrateDirty) { interrupted = true; break; }
        }
        if (!interrupted && token === this.renderToken && !this.destroyed && doc === this.doc) {
          this.evictFarPages(keepSet);
          if (passSeq > this.hydrateDoneSeq) this.hydrateDoneSeq = passSeq;
        }
      }
    } finally {
      this.hydratePromise = null;
      if (this.hydrateDirty && !this.destroyed && this.doc && this.pages.length) {
        this.hydratePromise = this.runHydrateLoop();
      }
    }
  }

  public async ensureVisibleWindowHydrated(expectedToken = this.renderToken): Promise<void> {
    if (!this.doc || !this.pages.length || this.destroyed || expectedToken !== this.renderToken) return;
    const reqSeq = ++this.hydrateReqSeq;
    this.hydrateDirty = true;
    while (!this.destroyed && expectedToken === this.renderToken && this.hydrateDoneSeq < reqSeq) {
      if (!this.hydratePromise) {
        if (!this.hydrateDirty) break;
        this.hydratePromise = this.runHydrateLoop();
      }
      await this.hydratePromise;
    }
  }

  private async renderAllPages(
    preserveScroll: boolean,
    doubleBuffer: boolean,
    opticalReveal = false,
    zoomAnchor?: ZoomAnchorPoint
  ): Promise<void> {
    const doc = this.doc; if (!doc || this.destroyed) return;
    this.clearAiInspectionReticle();
    if (this.zoomGesture) this.cancelPendingZoomGesture(true, true);
    const token = ++this.renderToken, prevTop = this.scrollEl.scrollTop, numPages = doc.numPages;
    this.pendingOpticalToken = opticalReveal ? token : -1;
    if (!opticalReveal) this.opticalStage.cancelTransientAnimations();
    if (this.hydrateRaf !== null) { window.cancelAnimationFrame(this.hydrateRaf); this.hydrateRaf = null; }
    this.linkPopover.hideNow();

    const canResizeInPlace =
      !doubleBuffer &&
      !opticalReveal &&
      this.pages.length === numPages &&
      numPages > 0 &&
      this.zoomStageEl !== null &&
      this.zoomStageEl.isConnected &&
      this.pages[0].geometryVerified;

    if (canResizeInPlace) {
      const scale = this.computeScale(this.pages[0].widthPt, this.pages[0].heightPt);
      this.activeScale = scale;
      for (const meta of this.pages) {
        const cssW = Math.round(meta.widthPt * scale);
        const cssH = Math.round(meta.heightPt * scale);
        meta.wrap.style.width = `${cssW}px`;
        meta.wrap.style.height = `${cssH}px`;
        meta.canvas.style.width = `${cssW}px`;
        meta.canvas.style.height = `${cssH}px`;
        meta.scale = scale;
        meta.viewport = (meta.viewport && typeof meta.viewport.clone === 'function')
          ? meta.viewport.clone({ scale })
          : undefined;
        meta.stale = true;
        if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
        meta.wrap.querySelector('.pdf-text-layer')?.remove();
        meta.wrap.querySelector('.pdf-link-layer')?.remove();
      }
      if (zoomAnchor) {
        const anchorMeta = this.pages[zoomAnchor.pageNum - 1];
        if (anchorMeta && zoomAnchor.hasVisualRect) {
          const newRect = anchorMeta.wrap.getBoundingClientRect();
          const scrollRect = this.scrollEl.getBoundingClientRect();
          const pageContentLeft = (newRect.left - scrollRect.left) + this.scrollEl.scrollLeft;
          const pageContentTop = (newRect.top - scrollRect.top) + this.scrollEl.scrollTop;
          const maxScrollLeft = Math.max(0, this.scrollEl.scrollWidth - this.scrollEl.clientWidth);
          const maxScrollTop = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
          const nextScroll = computeCommitAnchoredScroll({
            pageContentLeft,
            pageContentTop,
            newPageWidth: newRect.width || Math.round(anchorMeta.widthPt * scale),
            newPageHeight: newRect.height || Math.round(anchorMeta.heightPt * scale),
            fracX: zoomAnchor.fracX,
            fracY: zoomAnchor.fracY,
            vpX: zoomAnchor.vpX,
            vpY: zoomAnchor.vpY,
            maxScrollLeft,
            maxScrollTop,
          });
          this.scrollEl.scrollLeft = nextScroll.scrollLeft;
          this.scrollEl.scrollTop = nextScroll.scrollTop;
        } else {
          const maxTop = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
          this.scrollEl.scrollTop = Math.max(0, Math.min(maxTop, zoomAnchor.fallbackScrollTopRatio * maxTop));
        }
      } else if (preserveScroll) {
        this.scrollEl.scrollTop = Math.max(0, Math.min(Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight), prevTop));
        this.alignHorizontalForFitContent();
      } else {
        this.alignHorizontalForFitContent();
      }
      const { keepSet } = this.getWindowPageOrder(1);
      for (const meta of this.pages) {
        if (!keepSet.has(meta.pageNum) && (meta.canvas.width > 0 || meta.canvas.height > 0)) {
          meta.canvas.width = 0;
          meta.canvas.height = 0;
          meta.hydrated = false;
        }
      }
      this.callbacks.onPagesRebuilt?.();
      this.reportCurrentPage();
      await this.ensureVisibleWindowHydrated(token);
      if (this.pendingOpticalToken === token) this.pendingOpticalToken = -1;
      return;
    }

    const firstPage = await this.getCachedPage(doc, 1);
    if (token !== this.renderToken || this.destroyed) return;
    const baseVp = firstPage.getViewport({ scale: 1.0 }), scale = this.computeScale(baseVp.width, baseVp.height);
    this.activeScale = scale;
    const defCssW = Math.round(baseVp.width * scale), defCssH = Math.round(baseVp.height * scale);

    if (doubleBuffer && this.pages.length === numPages && numPages > 0) {
      const { keepSet } = this.getWindowPageOrder(1);
      for (const meta of this.pages) {
        meta.stale = true;
        meta.geometryVerified = false;
        const linkLayer = meta.wrap.querySelector<HTMLElement>('.pdf-link-layer');
        if (keepSet.has(meta.pageNum)) {
          // Retain old bitmap on visible pages for flicker-free swap, but disable stale links immediately
          if (linkLayer) linkLayer.style.pointerEvents = 'none';
        } else {
          if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
          meta.wrap.querySelector('.pdf-text-layer')?.remove();
          linkLayer?.remove();
          meta.canvas.width = 0; meta.canvas.height = 0;
          meta.hydrated = false;
        }
      }
      await this.ensureVisibleWindowHydrated(token);
      if (this.pendingOpticalToken === token) this.pendingOpticalToken = -1;
      if (token === this.renderToken && !this.destroyed) {
        this.alignHorizontalForFitContent();
        if (preserveScroll) this.setScrollTop(prevTop); else this.reportCurrentPage();
      }
      return;
    }

    this.cancelAllTextLayers();
    const frag = document.createDocumentFragment(), nextPages: PageMeta[] = [];
    for (let p = 1; p <= numPages; p++) {
      const meta = this.createPageNode(p, defCssW, defCssH, scale, baseVp.width, baseVp.height);
      frag.appendChild(meta.wrap); nextPages.push(meta);
    }
    if (token !== this.renderToken || this.destroyed) return;
    const stage = document.createElement('div');
    stage.className = 'pdf-zoom-stage';
    stage.appendChild(frag);
    this.scrollEl.innerHTML = ''; this.scrollEl.appendChild(stage); this.zoomStageEl = stage; this.pages = nextPages;
    this.callbacks.onPagesRebuilt?.();
    if (preserveScroll) this.scrollEl.scrollTop = Math.max(0, Math.min(Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight), prevTop));
    this.alignHorizontalForFitContent();
    this.reportCurrentPage();
    if (token !== this.renderToken || this.destroyed) return;
    await this.ensureVisibleWindowHydrated(token);
    if (this.pendingOpticalToken === token) this.pendingOpticalToken = -1;
  }

  private syncBox?: HTMLElement;
  private removeSyncBeam?: () => void;
  private syncTimer = 0;
  private syncJump = 0;
  private aiReticleNodes: HTMLElement[] = [];
  private aiReticlePage = 0;
  private aiReticleTimer = 0;
  private removeAiReticleBeam?: () => void;

  clearAiInspectionReticle(): void {
    if (this.aiReticleTimer) {
      window.clearTimeout(this.aiReticleTimer);
      this.aiReticleTimer = 0;
    }
    this.removeAiReticleBeam?.();
    this.removeAiReticleBeam = undefined;
    this.aiReticlePage = 0;
    if (this.aiReticleNodes?.length) {
      for (const node of this.aiReticleNodes) node.remove();
      this.aiReticleNodes = [];
    }
  }

  private resolvePageViewport(meta: PageMeta): pdfjsLib.PageViewport | null {
    if (meta.viewport && Math.abs(meta.viewport.scale - meta.scale) < 1e-4) {
      return meta.viewport;
    }
    const cached = this.pageCache?.get(meta.pageNum);
    if (cached && typeof cached.getViewport === 'function') {
      const vp = cached.getViewport({ scale: meta.scale });
      meta.viewport = vp;
      return vp;
    }
    if (meta.viewport && typeof meta.viewport.clone === 'function') {
      const vp = meta.viewport.clone({ scale: meta.scale });
      meta.viewport = vp;
      return vp;
    }
    return null;
  }

  private synctexPointToViewport(
    vp: pdfjsLib.PageViewport | null,
    meta: PageMeta,
    xPt: number,
    yPt: number,
  ): [number, number] {
    if (vp && typeof vp.convertToViewportPoint === 'function' && Array.isArray(vp.viewBox) && vp.viewBox.length >= 4) {
      const vx0 = vp.viewBox[0];
      const vy1 = vp.viewBox[3];
      const pt = vp.convertToViewportPoint(vx0 + xPt, vy1 - yPt);
      if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        return [pt[0], pt[1]];
      }
    }
    return [xPt * meta.scale, yPt * meta.scale];
  }

  showAiInspectionReticle(spec: AiInspectionReticleSpec): boolean {
    if (!spec || spec.action === 'clear') {
      this.clearAiInspectionReticle();
      return true;
    }
    this.clearAiInspectionReticle();
    if (this.destroyed || !this.doc) return false;
    if (this.scrollEl.closest('.shell.focus-mode, .pdf-shell.sync-hidden')) return false;

    const pageNum = Number.isFinite(spec.page) ? Math.trunc(spec.page) : 0;
    if (pageNum < 1) return false;
    const meta = this.pages.find((p) => p.pageNum === pageNum);
    if (!meta || !meta.wrap.isConnected || !meta.geometryVerified || !meta.hydrated || meta.stale) {
      if (meta && meta.wrap.isConnected && spec.scroll === true) {
        this.goToPage(pageNum, this.isReduceMotion());
      }
      return false;
    }

    const vp = this.resolvePageViewport(meta);
    const pageW = Math.max(1, meta.wrap.clientWidth || Math.round(vp ? vp.width : meta.widthPt * meta.scale));
    const pageH = Math.max(1, meta.wrap.clientHeight || Math.round(vp ? vp.height : meta.heightPt * meta.scale));
    const margin = 4;

    let rectLeft: number;
    let rectTop: number;
    let rectW: number;
    let rectH: number;
    let baselineY: number;

    const hasSynctexCoords = typeof spec.x === 'number' && Number.isFinite(spec.x)
      && typeof spec.y === 'number' && Number.isFinite(spec.y);

    if (hasSynctexCoords) {
      const sx = spec.x!;
      const sy = spec.y!;
      const sh = typeof spec.h === 'number' && Number.isFinite(spec.h) && spec.h > 0 ? spec.h : 16;
      const sw = typeof spec.w === 'number' && Number.isFinite(spec.w) && spec.w > 0
        ? spec.w
        : Math.max(64, meta.widthPt * 0.34);

      const [x1, y1] = this.synctexPointToViewport(vp, meta, sx, sy - sh);
      const [x2, y2] = this.synctexPointToViewport(vp, meta, sx + sw, sy);
      const [x3, y3] = this.synctexPointToViewport(vp, meta, sx + sw, sy - sh);
      const [x4, y4] = this.synctexPointToViewport(vp, meta, sx, sy);

      const rawLeft = Math.min(x1, x2, x3, x4);
      const rawRight = Math.max(x1, x2, x3, x4);
      const rawTop = Math.min(y1, y2, y3, y4);
      const rawBottom = Math.max(y1, y2, y3, y4);

      const padLeft = 10;
      const padRight = 14;
      const padY = 8;
      const minW = Math.min(pageW - margin * 2, Math.max(96, Math.round(pageW * 0.28)));
      const clampedLeft = Math.max(margin, Math.min(pageW - margin - 24, Math.round(rawLeft - padLeft)));
      const clampedTop = Math.max(margin, Math.min(pageH - margin - 24, Math.round(rawTop - padY)));
      const desiredRight = Math.min(pageW - margin, Math.max(clampedLeft + minW, Math.round(rawRight + padRight)));
      const desiredBottom = Math.min(pageH - margin, Math.max(clampedTop + 26, Math.round(rawBottom + padY)));

      rectLeft = clampedLeft;
      rectTop = clampedTop;
      rectW = Math.max(24, desiredRight - clampedLeft);
      rectH = Math.max(24, desiredBottom - clampedTop);
      baselineY = Math.max(rectTop, Math.min(rectTop + rectH - 2, Math.round(y4)));
    } else if (typeof spec.cropYFrac === 'number' && Number.isFinite(spec.cropYFrac)) {
      const cTop = Math.max(0, Math.min(0.95, spec.cropYFrac));
      const cH = typeof spec.cropHFrac === 'number' && Number.isFinite(spec.cropHFrac) && spec.cropHFrac > 0
        ? Math.min(1 - cTop, Math.max(0.04, spec.cropHFrac))
        : Math.min(1 - cTop, 0.22);
      rectLeft = Math.max(margin, Math.round(pageW * 0.08));
      rectW = Math.max(24, Math.min(pageW - rectLeft - margin, Math.round(pageW * 0.84)));
      rectTop = Math.max(margin, Math.min(pageH - margin - 24, Math.round(pageH * cTop)));
      rectH = Math.max(24, Math.min(pageH - rectTop - margin, Math.round(pageH * cH)));
      baselineY = Math.round(rectTop + rectH * 0.5);
    } else {
      rectLeft = Math.max(margin, Math.round(pageW * 0.07));
      rectTop = Math.max(margin, Math.round(pageH * 0.07));
      rectW = Math.max(24, pageW - rectLeft * 2);
      rectH = Math.max(24, pageH - rectTop * 2);
      baselineY = Math.round(rectTop + rectH * 0.5);
    }

    if (spec.scroll === true) {
      const targetTop = Math.max(0, this.getPageOffsetTop(meta.wrap) + rectTop - this.scrollEl.clientHeight * 0.35);
      this.scrollEl.scrollTo({ top: targetTop, behavior: this.scrollBehavior() });
    }

    const reducedMotion = this.isReduceMotion();
    const nodes: HTMLElement[] = [];
    const reticle = document.createElement('div');
    reticle.className = 'pdf-ai-reticle';
    reticle.dataset.aiAction = spec.action;
    reticle.setAttribute('aria-hidden', 'true');
    reticle.style.left = `${rectLeft}px`;
    reticle.style.top = `${rectTop}px`;
    reticle.style.width = `${rectW}px`;
    reticle.style.height = `${rectH}px`;

    const relBaselineY = Math.max(0, Math.min(rectH - 2, Math.round(baselineY - rectTop)));
    reticle.style.setProperty?.('--ai-baseline-y', `${relBaselineY}px`);

    const filament = document.createElement('span');
    filament.className = 'pdf-ai-reticle-filament';
    reticle.appendChild(filament);

    if (!reducedMotion) {
      const sweep = document.createElement('span');
      sweep.className = 'pdf-ai-reticle-sweep';
      sweep.style.top = `${relBaselineY}px`;
      reticle.appendChild(sweep);
    }

    meta.wrap.appendChild(reticle);
    nodes.push(reticle);

    if (spec.action === 'capture' && !reducedMotion) {
      const slit = document.createElement('span');
      slit.className = 'pdf-ai-capture-slit';
      slit.setAttribute('aria-hidden', 'true');
      const hasCrop = typeof spec.cropYFrac === 'number' && Number.isFinite(spec.cropYFrac);
      const slitTop = hasCrop
        ? Math.max(0, Math.min(pageH - 2, Math.round(Math.max(0, Math.min(0.99, spec.cropYFrac!)) * pageH)))
        : rectTop;
      const slitH = hasCrop && typeof spec.cropHFrac === 'number' && Number.isFinite(spec.cropHFrac) && spec.cropHFrac > 0
        ? Math.max(12, Math.min(pageH - slitTop, Math.round(Math.min(1, spec.cropHFrac) * pageH)))
        : rectH;
      slit.style.top = `${slitTop}px`;
      slit.style.height = `${slitH}px`;
      meta.wrap.appendChild(slit);
      nodes.push(slit);
    }

    this.aiReticleNodes = nodes;
    this.aiReticlePage = pageNum;

    if (spec.action === 'answer' && !reducedMotion) {
      this.removeAiReticleBeam = this.callbacks.onSyncBeam?.(this.scrollEl, filament, rectW, 'inverse', 6);
    }

    const ttlMs = spec.action === 'capture' ? 1600 : spec.action === 'answer' ? 1400 : 4500;
    this.aiReticleTimer = window.setTimeout(() => this.clearAiInspectionReticle(), ttlMs);
    return true;
  }

  clearSyncBox(): void {
    ++this.syncJump;
    if (this.syncTimer) window.clearTimeout(this.syncTimer);
    this.syncTimer = 0;
    this.removeSyncBeam?.();
    this.removeSyncBeam = undefined;
    if (this.syncBox) {
      this.syncBox.remove();
      this.syncBox = undefined;
      this.callbacks.onSyncCancel?.();
    }
  }

  beginInverseSync(): () => boolean {
    this.clearSyncBox();
    const jump = this.syncJump;
    return () => jump === this.syncJump && !this.destroyed;
  }

  async highlightSyncBox(pageNum: number, xPt: number, yPt: number, wPt: number, hPt: number,
    scroll = true, dir: 'forward' | 'inverse' = 'forward'): Promise<boolean> {
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    const jump = this.syncJump;
    const doc = this.doc;
    const meta = this.pages.find((p) => p.pageNum === pageNum);
    if (!doc || !meta || !Number.isFinite(xPt) || !Number.isFinite(yPt)) return false;
    this.cancelPendingZoomGesture(true, true);
    const token = this.renderToken;
    const stale = () => jump !== this.syncJump || token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected;
    if (!meta.geometryVerified) await this.ensurePageGeometry(doc, meta, token);
    if (stale() || !meta.geometryVerified) return false;
    if (scroll) {
      this.pushHistory();
      // Lock the viewport before measuring the cross-pane path, including on long jumps.
      const top = (yPt - hPt) * meta.scale;
      this.scrollEl.scrollTo({ top: Math.max(0, this.getPageOffsetTop(meta.wrap) + top - this.scrollEl.clientHeight * 0.35), behavior: 'instant' });
    }
    if (!meta.hydrated || meta.stale) await this.hydratePage(doc, meta, token);
    if (stale()) return false;
    // Win32 supplies SyncTeX v (box bottom, falling back to y). Only scrolling subtracts hPt.
    if (this.scrollEl.closest('.shell.focus-mode, .pdf-shell.sync-hidden')) return true;
    const s = meta.scale, pageWidth = Math.round(meta.widthPt * s);
    const left = Math.min(pageWidth - 12, Math.max(0, Math.round(xPt * s)));
    const right = Math.max(16, left - 6);
    const width = Math.min(pageWidth - left, Math.max(12, Number.isFinite(wPt) ? Math.round(wPt * s) : 0));
    const box = this.syncBox = document.createElement('div');
    box.className = 'pdf-synctex-highlight';
    box.dataset.syncDir = dir;
    box.style.right = `calc(100% - ${right}px)`;
    box.style.top = `${Math.max(0, Math.round(yPt * s) - 2)}px`;
    meta.wrap.appendChild(box);
    this.removeSyncBeam = this.callbacks.onSyncBeam?.(this.scrollEl, box, width, dir, left - right);
    this.syncTimer = window.setTimeout(() => this.clearSyncBox(), dir === 'forward' ? 1200 : 680);
    return true;
  }

  private reportCurrentPage(): void {
    const shownScale = this.zoomGesture ? this.zoomGesture.targetScale : this.activeScale;
    this.callbacks.onStatusChange(this.pages.length ? this.getCurrentPageNumber() : 0, this.pages.length, Math.round(shownScale * 100));
  }
}
