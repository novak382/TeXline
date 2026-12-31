import type * as pdfjsLib from 'pdfjs-dist';
import { isNative, openTask, releaseRaster, pixels as rasterPixels, type Surface } from './nativePreview';
import type { PdfPaperColor, PdfFitMode } from '../bridge/nativeBridge';
import { getMaxHydratedPdfPages, IS_WINDOWS } from '../bridge/platform';
import type { Lang } from '../ui/i18n';
import { PdfLinkHoverPopover, PdfLinkPinRequest, PdfResolvedDest, mountPdfLinkLayer, resolvePdfDestination } from './pdfLinkPreview';
export type { PdfLinkPinRequest, PdfResolvedDest };
import { PdfOpticalStage, type OpticalBuildDelta, type OpticalImpactSummary } from './pdfOpticalStage';
export type { OpticalImpactSummary };
import type { CiteClickRequest } from './pointToCiteUi';



export const PDF_MIN_ZOOM_SCALE = 0.4;
export const PDF_MAX_ZOOM_SCALE = 3.5;
export const PDF_ZOOM_COMMIT_IDLE_MS = 140;
export const PDF_ZOOM_HUD_FADE_MS = 480;
export const MAX_PAGE_CANVAS_PIXELS = 6_500_000;
const REDIRECTED = Symbol('reader-page-redirected');

export type ScrollDirection = 1 | -1;
export type ReaderLayout = 'single' | 'continuous' | 'facing';

/** Fractional coordinates are relative to the page as published, including
 * its own /Rotate. Reader rotation is independent for each visible pane. */
export function rotateReaderPoint(x: number, y: number, degrees: number): [number, number] {
  switch ((degrees % 360 + 360) % 360) {
    case 90: return [1 - y, x];
    case 180: return [1 - x, 1 - y];
    case 270: return [y, 1 - x];
    default: return [x, y];
  }
}

function viewOf(page: pdfjsLib.PDFPageProxy, scale: number, delta = 0): pdfjsLib.PageViewport {
  return delta ? page.getViewport({ scale, rotation: ((page.rotate || 0) + delta) % 360 })
               : page.getViewport({ scale });
}

/** Fit the spread, including unequal sides. Reserve a symmetric space on
 * the last odd page so it does not double in size when reaching the end. */
export function readerFitScale(width: number, height: number, w: number, h: number,
    partner?: {widthPt: number; heightPt: number}): number {
  const span = partner ? w + partner.widthPt : w;
  const tallest = partner ? Math.max(h, partner.heightPt) : h;
  return Math.min(2.8, Math.max(1, width - (partner ? 13 : 0)) / Math.max(1, span),
    Math.max(1, height) / Math.max(1, tallest));
}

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
  // A quarter-scale floor defeats the pixel budget for oversized scans and
  // posters. Also cap each bitmap side below the browser's texture limits.
  return Math.min(safeDpr, budgetDpr, 16384 / Math.max(safeW, safeH));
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
  return openTask(filePath, preview);

}

export function captureGeometry(page: pdfjsLib.PDFPageProxy, scale: number, rotation = 0) {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const cssVp = viewOf(page, scale, rotation);
  const renderDpr = computeCappedRenderDpr(cssVp.width, cssVp.height, dpr);
  const vp = viewOf(page, scale * renderDpr, rotation);
  const width = renderDpr < dpr ? Math.max(1, Math.floor(vp.width)) : Math.max(1, Math.round(vp.width));
  const height = renderDpr < dpr ? Math.max(1, Math.floor(vp.height)) : Math.max(1, Math.round(vp.height));
  return { cssVp, vp, width, height };
}
export { isNative };

export async function renderPdfPageToCanvas(page: pdfjsLib.PDFPageProxy, scale: number, signal?: AbortSignal, thumbnail = false, rotation = 0): Promise<HTMLCanvasElement> {
  signal?.throwIfAborted();
  const { cssVp, vp, width, height } = captureGeometry(page, scale, rotation);
  const cv = document.createElement('canvas');
  cv.width = width;
  cv.height = height;
  cv.style.width = `${Math.round(cssVp.width)}px`; cv.style.height = `${Math.round(cssVp.height)}px`;
  // Short-lived thumbnails should not allocate a GPU surface per page.
  let task: pdfjsLib.RenderTask | undefined;
  const stop = () => task?.cancel();
  try {
    const ctx = cv.getContext('2d', thumbnail ? { alpha: false, willReadFrequently: true } : { alpha: false });
    if (!ctx) throw new Error('PDF canvas unavailable');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
    task = page.render({ canvasContext: ctx, viewport: vp, canvas: cv } as any);
    signal?.addEventListener('abort', stop, { once: true });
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
  readingWidth?: () => number;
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
  pageNum: number; wrap: HTMLDivElement; canvas: Surface;
  widthPt: number; heightPt: number; scale: number;
  viewport?: pdfjsLib.PageViewport;
  textLayer?: pdfjsLib.TextLayer | null;
  hydrated?: boolean;
  stale?: boolean;
  geometryVerified?: boolean;
  lastUsedSeq?: number;
  rasterRotation?: number;
}

interface PdfFindPage { page: number; count: number; before: number }
type FindResponse = { matches: number; currentIdx: number; currentPage: number; firstPage: number; cancelled: boolean };
interface FindScan {
  needle: string;
  moves: number;
  progress?: (hits: number) => void;
  result: Promise<FindResponse>;
}

type TextRun = { str: string; hasEOL?: boolean } | { type: string };
export function joinPdfText(items: readonly TextRun[]): string {
  return items.map(run => 'str' in run ? run.str + (run.hasEOL ? '\n' : '') : '').join('');
}

// TextLayer stores the strings and emits <br>, but an empty EOL run has
// no attached text span. Retain only the break indices, not the full stream.
const textBreaks = new WeakMap<object, number[]>();
function recordBreaks(page: pdfjsLib.PDFPageProxy, breaks: number[]): ReadableStream {
  let index = 0;
  return page.streamTextContent().pipeThrough(new TransformStream({
    transform(chunk, out) {
      for (const item of chunk.items) {
        if (!('str' in item)) continue;
        if (item.hasEOL) breaks.push(index);
        index++;
      }
      out.enqueue(chunk);
    },
  }));
}

// PDF extraction often splits a Chinese word into different text runs and
// inserts spacing between ideographs. Keep real Latin word boundaries.
export function foldPdfText(raw: string, positions?: number[]): string {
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
  private borrowed = false;
  private readerLayout: ReaderLayout = 'continuous';
  private readerRotation = 0;
  private readerFocus = 1;
  private readerJump = 0;
  private enterAtBottom = 0;
  private readerViewport = '';
  private readerInsets?: {x: number; y: number; top: number};
  private painting?: { page: number; task: pdfjsLib.RenderTask; redirected: boolean };
  private readonly pinnedText = new Set<PageMeta>();
  private readonly releaseSelectedText = () => {
    const selection = window.getSelection();
    for (const p of this.pinnedText) {
      const host = p.wrap.querySelector('.pdf-text-layer');
      if (!p.hydrated && host && selection && !selection.isCollapsed && selection.containsNode(host, true)) continue;
      if (!p.hydrated) {
        p.textLayer?.cancel();
        p.textLayer = null;
        host?.remove();
      }
      this.pinnedText.delete(p);
    }
    if (!this.pinnedText.size) document.removeEventListener('selectionchange', this.releaseSelectedText);
  };
  private wheelUntil = 0;
  private wheelDelta = 0;
  private lastEdge = 0;
  private readerTrail: import('./readingCenter').PdfReadingCenter[] = [];
  private readerForward: import('./readingCenter').PdfReadingCenter[] = [];
  private get reader(): boolean { return this.currentPath === 'current' || this.borrowed || !!this.callbacks?.readingWidth; }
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
  // A replacement may be rendering while the current PDF is still interactive.
  private readonly rasters = new Map<{cancel():void}, boolean>();
  private readonly inFlight = new WeakMap<PageMeta, { token: number; work: Promise<void> }>();
  private trimTimer?: number;

  private cancelRasters(candidate: boolean): void {
    for (const [task, staged] of this.rasters) {
      if (candidate === staged) task.cancel();
    }
  }

  private nextRender(): number {
    this.instantLandingTop = null;
    const token = ++this.renderToken;
    this.cancelRasters(false);
    window.clearTimeout(this.trimTimer);
    this.trimTimer = undefined;
    return token;
  }

  private async paint(page: pdfjsLib.PDFPageProxy, ctx: CanvasRenderingContext2D, scale: number, candidate: boolean) {
    const task = page.render({ canvasContext: ctx, viewport: viewOf(page, scale, this.readerRotation), canvas: ctx.canvas } as any);
    this.rasters.set(task, candidate);
    const job = this.reader && !candidate ? {page: page.pageNumber, task, redirected: false} : undefined;
    if (job) this.painting = job;
    try { await task.promise; }
    catch (error) { throw job?.redirected ? REDIRECTED : error; }
    finally {
      if (this.painting === job) this.painting = undefined;
      this.rasters.delete(task);
    }
  }

  // Only the unpublished candidate belongs to this slot. The visible PDF
  // remains usable while a replacement reads its first page.
  private cancelCandidate(): void {
    this.cancelRasters(true);
    const task = this.pendingLoad;
    this.pendingLoad = undefined;
    if (this.contentBoundsDoc !== this.doc) {
      this.contentBoundsDoc = null;
      this.contentBounds = null;
    }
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
  private prefetchUntil = 0;
  private instantLandingTop: number | null = null;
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
  private findScan?: FindScan;
  private findTextCache = new Map<number, string>();
  private findChars = 0;
  private findExpiry = 0;
  // Adjacent pages share a worker. Limit BOTH speculative and foreground
  // reads across keystrokes and deduplicate requests for the same PDF page.
  private findReads?: Map<number,Promise<string>>;

  private readFindPage(doc:pdfjsLib.PDFDocumentProxy, p:number):Promise<string>|undefined {
    const reads=this.findReads ??= new Map<number,Promise<string>>();
    const queued=reads.get(p);
    if(queued)return queued;
    if(reads.size>=2)return;
    const task=this.getCachedPage(doc,p).then(async page=>{
      if(this.doc!==doc||this.destroyed||this.findReads!==reads)return '';
      return foldPdfText(joinPdfText((await page.getTextContent()).items));
    });
    reads.set(p,task);
    // A prefetched rejection must be handled even if its reader was cancelled.
    const release=()=>{reads.delete(p);};
    task.then(release,release);
    return task;
  }

  private dropPageText(): void {
    window.clearTimeout(this.findExpiry);
    this.findReads=undefined;
    this.findTextCache.clear();
    this.findChars = 0;
  }
  private rememberPageText(page: number, text: string): void {
    // Limit both retained UTF-16 payload and per-entry overhead.
    if (text.length > 131072) return;
    const old=this.findTextCache.get(page);
    if(old!==undefined){
      this.findChars-=old.length;
      this.findTextCache.delete(page);
    }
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
          this.instantLandingTop = null;
          // Extra lookahead is useful while scrolling, not on a distant SyncTeX jump.
          this.prefetchUntil = Math.abs(dy) < this.scrollEl.clientHeight ? performance.now() + 200 : 0;
          this.scrollDir = dy > 0 ? 1 : -1;
          this.lastScrollTop = top;
        }
        this.reportCurrentPage();
        this.scheduleHydrateWindow();
        this.opticalStage.syncActiveOverlays(this.pages);
      });
    };
    this.onWheel = (ev: WheelEvent) => {
      if (this.reader) ++this.readerJump;
      if (!ev.ctrlKey) {
        if (this.zoomGesture) this.commitZoomGestureNow();
        if (this.readerLayout === 'single') this.singlePageWheel(ev);
        return;
      }
      ev.preventDefault();
      this.linkPopover.hideNow();
      window.clearTimeout(this.trimTimer);
      this.handleCtrlWheelZoom(ev);
    };
    this.scrollEl.addEventListener('scroll', this.onScroll, { passive: true });
    this.scrollEl.addEventListener('wheel', this.onWheel, { passive: false });

    let dragging = false, sx = 0, sy = 0, ol = 0, ot = 0;
    this.onScrollMouseDown = (ev: MouseEvent) => {
      this.linkPopover.hideNow();
      if (this.readerLayout === 'facing') {
        const page = Number((ev.target as Element)?.closest?.<HTMLElement>('.pdf-page-wrap')?.dataset.page);
        if (page && this.pages[page - 1]) { this.readerFocus = page; this.reportCurrentPage(); }
      }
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
      if (this.reader && this.readerViewport === this.viewportStamp()) return;
      window.clearTimeout(this.trimTimer);
      if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        this.resizeTimer = null;
        if (!this.destroyed && this.fitMode !== 'actual' && !this.zoomGesture && this.scrollEl.clientWidth >= 120 &&
            (!this.reader || this.readerViewport !== this.viewportStamp())) {
          void this.renderAllPages(true);
        }
      }, 130);
    });
    this.ro.observe(this.scrollEl);
  }

  private viewportStamp(): string {
    return [this.scrollEl.clientWidth, this.scrollEl.clientHeight, window.devicePixelRatio,
      this.callbacks.readingWidth?.()].join(',');
  }

  private readReaderViewport(): void {
    this.readerViewport = this.viewportStamp();
    if (typeof window.getComputedStyle !== 'function') return;
    const s = window.getComputedStyle(this.scrollEl);
    const top = parseFloat(s.paddingTop) || 0;
    this.readerInsets = {x: (parseFloat(s.paddingLeft) || 0) + (parseFloat(s.paddingRight) || 0),
      y: top + (parseFloat(s.paddingBottom) || 0), top};
  }

  destroy(): void {
    this.cancelCandidate();
    this.dropPageText();
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    this.destroyed = true; this.nextRender(); this.loadToken++; this.cancelLoupe();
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
    this.contentBoundsDoc = null;
    this.contentBounds = null;
    this.pageCache.clear();
    if (!this.borrowed) void this.doc?.destroy().catch(() => {});
    this.doc = null; this.borrowed = false; this.readerTrail = []; this.readerForward = [];
    for (const p of this.pages) releaseRaster(p.canvas);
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
      if (this.reader) this.scheduleIdleTrim();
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
      const initialNext = this.clampZoom(this.activeScale * factor);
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

    const nextTarget = this.clampZoom(g.targetScale * factor);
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
    if (this.pinnedText?.size) {
      this.pinnedText.clear();
      document.removeEventListener('selectionchange', this.releaseSelectedText);
    }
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
    this.activateReader(meta.pageNum);
    const jump = ++this.readerJump;
    void (async () => {
      if (!meta.geometryVerified || this.readerLayout === 'facing') await this.ensurePageGeometry(doc, meta, token);
      if (jump !== this.readerJump || token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
      const viewport = this.reader && this.resolvePageViewport(meta);
      const xy = viewport && viewport.convertToViewportPoint(dest.xPt ?? viewport.viewBox[0], dest.yPt ?? viewport.viewBox[3]);
      const yCss = dest.yPt !== null || (xy && viewport && viewport.rotation % 180 && dest.xPt !== null)
        ? Math.max(0, Math.min(meta.wrap.clientHeight - 24, xy ? xy[1] : (meta.heightPt - (dest.yPt ?? 0)) * meta.scale))
        : 16;
      const targetTop = Math.max(0, this.getPageOffsetTop(meta.wrap) + yCss - Math.min(140, this.scrollEl.clientHeight * 0.24));
      const left = xy ? this.scrollEl.scrollLeft + meta.wrap.getBoundingClientRect().left -
        this.scrollEl.getBoundingClientRect().left + xy[0] - this.scrollEl.clientWidth * .25 : undefined;
      this.scrollEl.scrollTo({ top: targetTop, left, behavior: this.scrollBehavior() });
      if (this.reader) this.reportCurrentPage();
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
    })().catch(() => { /* Destination retired during navigation. */ });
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
  getReaderDocument(): pdfjsLib.PDFDocumentProxy | undefined { return this.doc ?? undefined; }
  getReaderRotation(): number { return this.readerRotation; }
  getReaderLayout(): ReaderLayout { return this.readerLayout; }
  readerMatches(): readonly PdfFindPage[] { return this.findCache.pages; }
  goToReaderHit(index: number): void {
    const cache = this.findCache;
    if (!cache.query || !Number.isInteger(index) || index < 0 || index >= cache.total) return;
    cache.idx = cache.pages.findIndex(p => index < p.before + p.count);
    const hit = cache.pages[cache.idx];
    this.revealFindHit(cache.query, hit.page, index - hit.before);
  }

  /** The owner keeps the sole worker. The borrowing pane owns its renders,
   * selection, search, scroll and zoom, and is closed before owner replacement. */
  async loadSharedFrom(source: PdfViewerController): Promise<boolean> {
    const doc = source.doc;
    if (source === this || this.destroyed || source.destroyed || !doc || source.borrowed) return false;
    if (this.doc || this.pendingLoad) this.clear();
    const token = ++this.loadToken;
    this.borrowed = true;
    this.doc = doc;
    this.currentPath = source.currentPath;
    this.logicalDocId = source.logicalDocId;
    this.readerRotation = source.readerRotation;
    this.readerFocus = source.getCurrentPageNumber() || 1;
    this.fitMode = source.fitMode;
    this.manualScale = source.manualScale;
    this.contentBounds = source.contentBounds;
    this.contentBoundsDoc = source.contentBoundsDoc;
    try {
      await this.renderAllPages(false);
      if (!this.destroyed && token === this.loadToken && doc === source.doc) return true;
    } catch { /* owner closed or render failed */ }
    if (!this.destroyed && token === this.loadToken) this.clear();
    return false;
  }
  loadReaderBytes(bytes: Uint8Array): Promise<boolean> {
    if (this.borrowed || !bytes.byteLength) return Promise.resolve(false);
    return this.loadPdf('current', { opticalReveal: false }, bytes);
  }

  private arrangeReader(): void {
    const stage = this.zoomStageEl;
    if (!stage) return;
    const single = this.readerLayout === 'single';
    this.scrollEl.style.paddingBottom = single ? '10px' : '';
    stage.style.minHeight = single ? '100%' : '';
    stage.style.justifyContent = single ? 'center' : '';
    const fragment = document.createDocumentFragment();
    let pair: HTMLElement | undefined;
    for (const p of this.pages) {
      p.wrap.style.display = single && this.readerFocus !== p.pageNum ? 'none' : '';
      if (this.readerLayout === 'facing' && p.pageNum % 2) {
        pair = document.createElement('div');
        pair.style.cssText = 'display:flex;gap:12px;align-items:flex-start;flex-shrink:0';
        fragment.appendChild(pair);
      }
      (pair ?? fragment).appendChild(p.wrap);
    }
    stage.replaceChildren(fragment);
  }
  private activateReader(page: number): void {
    if (!this.reader || this.readerFocus === page || !this.pages[page - 1]) return;
    if (this.readerLayout === 'single') {
      const old = this.pages[this.readerFocus - 1];
      if (old) old.wrap.style.display = 'none';
      this.pages[page - 1].wrap.style.display = '';
    }
    this.enterAtBottom = 0;
    this.readerFocus = page;
  }
  private readerAnchor(center = this.getReadingCenter()): ZoomAnchorPoint | undefined {
    if (!center) return;
    const [fracX, fracY] = rotateReaderPoint(center.x, center.y, this.readerRotation);
    return { pageNum: center.page, fracX, fracY, vpX: this.scrollEl.clientWidth / 2,
      vpY: this.scrollEl.clientHeight / 2, hasVisualRect: true, fallbackScrollTopRatio: 0 };
  }
  async setReaderLayout(mode: ReaderLayout): Promise<void> {
    if (this.readerLayout === mode || this.destroyed) return;
    ++this.readerJump;
    this.cancelPendingZoomGesture(true, true);
    const center = this.getReadingCenter();
    this.readerFocus = center?.page || this.getCurrentPageNumber() || 1;
    this.readerLayout = mode;
    this.arrangeReader();
    if (this.doc) await this.renderAllPages(true, this.readerAnchor(center));
  }
  async rotateReader(deltaDegrees: number): Promise<void> {
    if (!Number.isSafeInteger(deltaDegrees) || deltaDegrees % 90 || !(deltaDegrees % 360) || this.destroyed) return;
    ++this.readerJump;
    this.cancelPendingZoomGesture(true, true);
    const center = this.getReadingCenter();
    this.readerRotation = (this.readerRotation + deltaDegrees % 360 + 360) % 360;
    this.contentBounds = this.contentBoundsDoc = null;
    for (const p of this.pages) {
      p.viewport = undefined;
      if (deltaDegrees % 180) [p.widthPt, p.heightPt] = [p.heightPt, p.widthPt];
    }
    if (this.doc) await this.renderAllPages(true, this.readerAnchor(center));
  }
  async fitReaderPage(): Promise<void> {
    const page = this.getCurrentPageNumber();
    const jump = ++this.readerJump;
    await this.setFitMode('fitPage');
    if (jump !== this.readerJump || this.fitMode !== 'fitPage' || !page || this.destroyed) return;
    const meta = this.pages[page - 1];
    if (!meta) return;
    this.activateReader(page);
    this.scrollEl.scrollTop = Math.max(0, this.getPageOffsetTop(meta.wrap) - (this.readerInsets?.top ?? 10));
    this.reportCurrentPage();
    this.scheduleHydrateWindow();
  }
  private atReaderEdge(direction: number): boolean {
    const el = this.scrollEl;
    return direction < 0 ? el.scrollTop <= 1 : el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
  }
  readerPageStep(direction: -1 | 1): void {
    if (this.readerLayout !== 'single' || !this.atReaderEdge(direction)) {
      this.scrollEl.scrollBy({ top: direction * this.scrollEl.clientHeight * .88, behavior: this.scrollBehavior() });
      return;
    }
    const target = this.readerFocus + direction;
    if (!this.pages[target - 1]) return;
    this.goToPage(target, true);
    if (direction < 0) {
      if (!this.pages[target - 1].geometryVerified) this.enterAtBottom = target;
      this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
    }
  }
  private singlePageWheel(event: WheelEvent): void {
    const dy = event.deltaY;
    if (!dy || event.shiftKey || Math.abs(event.deltaX) > Math.abs(dy) || !this.atReaderEdge(dy)) return;
    event.preventDefault();
    const now = performance.now();
    if (now < this.wheelUntil) return;
    if (now - this.lastEdge > 120 || dy * this.wheelDelta < 0) this.wheelDelta = 0;
    this.lastEdge = now;
    this.wheelDelta += dy * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.scrollEl.clientHeight : 1);
    if (Math.abs(this.wheelDelta) < 30) return;
    this.wheelDelta = 0;
    this.wheelUntil = now + 180;
    this.readerPageStep(dy < 0 ? -1 : 1);
  }
  // The standalone reader uses the same PDF.js session as the visible pages.
  async readOutline() {
    const doc = this.doc;
    if (!doc?.getOutline) return [];
    const entries = await doc.getOutline();
    return this.doc === doc ? entries ?? [] : [];
  }
  async followOutline(dest: string | unknown[]) {
    const doc = this.doc;
    if (!doc) return;
    const target = await resolvePdfDestination(doc, dest);
    if (this.doc === doc && target) this.goToDest(target);
  }
  // Select-all must include pages outside the virtualized DOM. Only extract
  // on an explicit copy, and never silently put a partial document on the clipboard.
  async selectedDocumentText(signal: AbortSignal): Promise<Blob> {
    const doc = this.doc;
    if (!doc) throw new Error('No document');
    const chunks: string[] = [];
    let units = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      signal.throwIfAborted();
      if (doc !== this.doc || this.destroyed) throw new DOMException('Closed','AbortError');
      const page = await this.getCachedPage(doc, i);
      const content = await page.getTextContent();
      const text = joinPdfText(content.items);
      if ((units += text.length) > 8 * 1024 * 1024) throw new RangeError('Copy limit');
      chunks.push(text, i === doc.numPages ? '' : '\n');
    }
    signal.throwIfAborted();
    if (doc !== this.doc || this.destroyed || !units) throw new Error('No text');
    return new Blob(chunks,{type:'text/plain'});
  }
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
  getPerfStats() {
    let hydratedPages = 0, activeCanvases = 0, activeImages = 0, activeRasterPixels = 0;
    for (const p of this.pages) {
      if (p.hydrated) hydratedPages++;
      const pixels = rasterPixels(p.canvas);
      if (pixels) {
        activeRasterPixels += pixels;
        if (p.canvas instanceof HTMLImageElement) activeImages++;
        else activeCanvases++;
      }
    }
    return { totalPages: this.pages.length, hydratedPages, maxHydratedCap: PdfViewerController.MAX_HYDRATED_PAGES,
      activeCanvases, activeImages, activeRasterPixels };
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
      await this.renderAllPages(true);
    }
  }
  private clampZoom(scale: number): number {
    // A narrow split spread may fit below the editor's 40% lower bound.
    // The first zoom-out must never zoom in.
    if (this.reader && Number.isFinite(scale) && scale < PDF_MIN_ZOOM_SCALE)
      return Math.max(Math.min(.08, this.activeScale), scale);
    return clampPdfZoomScale(scale);
  }
  async setZoom(scale: number, anchor?: ZoomAnchorPoint): Promise<void> {
    this.clearAiInspectionReticle();
    if (this.zoomGesture) this.cancelPendingZoomGesture(true, true);
    if (this.resizeTimer !== null) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; }
    this.fitMode = 'actual';
    this.manualScale = this.clampZoom(scale);
    if (this.doc) await this.renderAllPages(true, anchor);
  }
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
    while (box && box.bottom < y && page < this.pages.length &&
        (!this.reader || this.readerLayout === 'continuous' && box.top < viewport.top))
      box = this.pages[page++]?.wrap.getBoundingClientRect();
    if (!box?.width || !box.height) return;
    const fx = (x - box.left) / box.width, fy = (y - box.top) / box.height;
    const [cx, cy] = rotateReaderPoint(this.reader && (fx < 0 || fx > 1) ? .5 : fx,
      this.reader && (fy < 0 || fy > 1) ? .5 : fy, -this.readerRotation);
    return { page, x: cx, y: cy, fit: this.fitMode, scale: this.activeScale };
  }

  async restoreReadingCenter(center: import('./readingCenter').PdfReadingCenter): Promise<void> {
    const doc = this.doc;
    if (!doc || !this.pages.length) return;
    const jump = ++this.readerJump;
    this.cancelPendingZoomGesture(true, true);
    if (center.fit === 'actual' && (this.fitMode !== 'actual' || Math.abs(center.scale - this.activeScale) > .0001))
      await this.setZoom(center.scale);
    else if (this.fitMode !== center.fit) await this.setFitMode(center.fit);
    if (jump !== this.readerJump || this.doc !== doc || this.destroyed) return;
    const page = this.pages[Math.min(this.pages.length, center.page) - 1], token = this.renderToken;
    if (!page) return;
    this.activateReader(page.pageNum);
    if (!page.geometryVerified || this.readerLayout === 'facing') await this.ensurePageGeometry(doc, page, token);
    if (jump !== this.readerJump || this.doc !== doc || this.destroyed || token !== this.renderToken || !page.wrap.isConnected) return;
    const box = page.wrap.getBoundingClientRect(), viewport = this.scrollEl.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const [x, y] = rotateReaderPoint(center.x, center.y, this.readerRotation);
    this.scrollEl.scrollTo({
      left: this.scrollEl.scrollLeft + box.left - viewport.left + x * box.width - this.scrollEl.clientWidth / 2,
      top: this.scrollEl.scrollTop + box.top - viewport.top + y * box.height - this.scrollEl.clientHeight / 2,
      behavior: 'instant',
    });
    this.reportCurrentPage();
    this.scheduleHydrateWindow();
  }

  goForward(): boolean {
    if (!this.reader) return false;
    const next = this.readerForward.pop();
    if (!next) return false;
    const center = this.getReadingCenter();
    if (center) {
      this.readerTrail.push(center);
      if (this.readerTrail.length > 30) this.readerTrail.shift();
    }
    void this.restoreReadingCenter(next).catch(() => {});
    this.callbacks.onHistoryChange?.(this.canGoBack());
    return true;
  }
  canGoBack(): boolean { return this.reader ? this.readerTrail.length > 0 : this.historyStack.length > 0; }
  pushHistory(): void {
    if (this.reader) {
      this.readerForward.length = 0;
      const c = this.getReadingCenter(), prev = this.readerTrail.at(-1);
      if (c && (!prev || prev.page !== c.page || prev.fit !== c.fit || prev.scale !== c.scale ||
          Math.abs(prev.y - c.y) + Math.abs(prev.x - c.x) > .015)) {
        this.readerTrail.push(c);
        if (this.readerTrail.length > 30) this.readerTrail.shift();
        this.callbacks.onHistoryChange?.(true);
      }
      return;
    }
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
    if (this.reader) {
      const prior = this.readerTrail.pop();
      if (!prior) return false;
      const center = this.getReadingCenter();
      if (center) {
        this.readerForward.push(center);
        if (this.readerForward.length > 30) this.readerForward.shift();
      }
      void this.restoreReadingCenter(prior).catch(() => {});
      this.callbacks.onHistoryChange?.(this.canGoBack());
      return true;
    }
    if (!this.historyStack.length) return false;
    this.cancelPendingZoomGesture(true, true);
    this.scrollEl.scrollTo({ top: this.historyStack.pop()!, behavior: this.scrollBehavior() });
    this.callbacks.onHistoryChange?.(this.historyStack.length > 0);
    return true;
  }
  goToPage(pageNum: number, instant = false): void {
    if (!this.pages.length) return;
    ++this.readerJump;
    this.cancelPendingZoomGesture(true, true);
    if (!instant && pageNum !== this.getCurrentPageNumber()) this.callbacks.onReadingJump?.();
    this.pushHistory();
    const meta = this.pages[Math.max(1, Math.min(pageNum, this.pages.length)) - 1];
    if (meta) {
      this.activateReader(meta.pageNum);
      if (this.readerLayout === 'facing' && this.scrollEl.scrollWidth > this.scrollEl.clientWidth) {
        const rect = meta.wrap.getBoundingClientRect();
        this.scrollEl.scrollLeft += rect.left - this.scrollEl.getBoundingClientRect().left - Math.max(12, (this.scrollEl.clientWidth - rect.width) / 2);
      }
      const targetTop = Math.max(0, this.getPageOffsetTop(meta.wrap) - 16);
      this.instantLandingTop = null;
      if (instant || this.readerLayout === 'single') {
        const dy = targetTop - this.lastScrollTop;
        if (Math.abs(dy) >= 2) this.scrollDir = dy > 0 ? 1 : -1;
        this.lastScrollTop = targetTop;
        this.scrollEl.scrollTop = targetTop;
        // An explicit distant jump is not a fling. Store the actual clamped
        // position so the ensuing scroll event cannot start a second prefetch.
        if (instant && IS_WINDOWS && !this.reader && Math.abs(dy) > this.scrollEl.clientHeight) {
          this.instantLandingTop = this.lastScrollTop = this.scrollEl.scrollTop;
          this.prefetchUntil = 0;
        }
        this.reportCurrentPage();
      } else {
        this.scrollEl.scrollTo({ top: targetTop, behavior: this.scrollBehavior() });
        if (this.readerLayout === 'facing') this.reportCurrentPage();
      }
      this.scheduleHydrateWindow();
    }
  }
  getCurrentPageNumber(): number {
    const n = this.pages.length;
    if (!n) return 0;
    if (this.readerLayout === 'single') return Math.min(this.readerFocus, n);
    // In a narrow split view several spreads can fit at once. Keep a fully
    // visible selected sheet current, even when scrolling clamps at the end.
    const focus = this.reader && this.pages[this.readerFocus - 1];
    if (focus) {
      const y = this.getPageOffsetTop(focus.wrap) - this.scrollEl.scrollTop;
      if (y >= -1 && y + focus.wrap.offsetHeight <= this.scrollEl.clientHeight + 1) return focus.pageNum;
    }
    const mid = this.scrollEl.scrollTop + this.scrollEl.clientHeight * 0.35;
    let lo = 0, hi = n - 1, ans = 0;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (this.getPageOffsetTop(this.pages[m].wrap) <= mid) { ans = m; lo = m + 1; } else hi = m - 1;
    }
    if (this.readerLayout === 'facing') {
      const left = ans - ans % 2 + 1;
      return this.readerFocus === left + 1 && left < n ? this.readerFocus : left;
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
      const zs = effScale * mag * dpr;
      const vp = this.readerRotation ? viewOf(page, zs, this.readerRotation) : page.getViewport({ scale: zs });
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
    this.findScan = undefined;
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
    const ends = textBreaks.get(layer);
    const items = ends?.length ? layer.textContentItemsStr.slice() : layer.textContentItemsStr, spans = layer.textDivs;
    if (ends) for (const i of ends) if (i < items.length) items[i] += '\n';
    const positions: number[] = [];
    const text = foldPdfText(items.join(''), positions);
    const parent = host.getBoundingClientRect();
    if (!parent.width || !parent.height) return;
    const w = host.offsetWidth, h = host.offsetHeight, rotation = meta.viewport?.rotation || 0;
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
        const [x1, y1] = rotateReaderPoint((box.left - parent.left) / parent.width, (box.top - parent.top) / parent.height, -rotation);
        const [x2, y2] = rotateReaderPoint((box.right - parent.left) / parent.width, (box.bottom - parent.top) / parent.height, -rotation);
        mark.style.cssText = `left:${Math.min(x1, x2) * w}px;top:${Math.min(y1, y2) * h}px;width:${Math.abs(x2 - x1) * w}px;height:${Math.abs(y2 - y1) * h}px`;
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

  async findText(query: string, direction: 1 | -1 = 1, progress?: (hits: number) => void): Promise<FindResponse> {
    const needle = foldPdfText(query.trim());
    // One traversal per active query. Repeated Next/Previous presses move a
    // cursor, without restarting extraction or building a queue of page tasks.
    if (this.findScan?.needle === needle) {
      this.findScan.moves += direction;
      if (progress) this.findScan.progress = progress;
      return this.findScan.result;
    }
    this.findScan = undefined;
    const gen = ++this.findGen;
    if (!this.doc || !needle || this.findCache.query === needle)
      return this.runFind(needle, direction, gen);
    const scan: FindScan = {
      needle, moves:0, progress,
      result:Promise.resolve().then(() => this.runFind(needle, direction, gen, scan)),
    };
    this.findScan = scan;
    try { return await scan.result; }
    finally { if (this.findScan === scan) this.findScan = undefined; }
  }

  private revealFindHit(needle: string, page: number, rank: number): void {
    this.callbacks?.onReadingJump?.();
    this.activeFindQuery = needle;
    this.activeFindPage = this.pendingFindReveal = page;
    this.activeFindRank = rank;
    const target = this.pages?.[page - 1];
    if (!target?.hydrated || !target.textLayer || this.readerLayout === 'single' && this.readerFocus !== page) this.goToPage(page, true);
    else if (this.readerLayout === 'facing') { this.activateReader(page); this.reportCurrentPage(); }
    this.applyFindSpanHighlights(needle, page);
  }
  private async runFind(needle: string, direction: 1 | -1, gen: number, scan?: FindScan): Promise<FindResponse> {
    const doc = this.doc;
    const empty = { matches: 0, currentIdx: 0, currentPage: 0, firstPage: 0, cancelled: false };
    const stale = () => gen !== this.findGen || doc !== this.doc || this.destroyed;
    const cancelled = { ...empty, cancelled: true };
    if (stale()) return cancelled;
    if (!doc || !needle) { this.clearFindHighlights(); return empty; }
    const reveal = (page: number, rank: number) => this.revealFindHit(needle, page, rank);
    window.clearTimeout(this.findExpiry);
    try {
      if (this.findCache.query !== needle) {
        const pages: PdfFindPage[] = [];
        this.findCache = { query: '', pages: [], idx: -1, total: 0 };
        this.activeFindQuery = ''; this.activeFindPage = this.pendingFindReveal = 0;
        this.applyFindSpanHighlights('', 0);
        const start = this.getCurrentPageNumber() || 1;
        let slice = performance.now(), total = 0;
        let ahead:Promise<string>|undefined;
        for (let i = 0; i < doc.numPages; ++i) {
          const p = (start - 1 + direction * i + doc.numPages) % doc.numPages + 1;
          if (stale()) return cancelled;
          let text = this.findTextCache.get(p);
          if (text === undefined) {
            let task = ahead ?? this.readFindPage(doc,p);
            ahead = undefined;
            while(!task) {
              // At most two previous reads can be draining on a direction change.
              await Promise.race(this.findReads!.values()).catch(()=>{});
              if(stale())return cancelled;
              task=this.readFindPage(doc,p);
            }
            if(i+1<doc.numPages){
              const next=(p-1+direction+doc.numPages)%doc.numPages+1;
              if(!this.findTextCache.has(next))ahead=this.readFindPage(doc,next);
            }
            text=await task;
            if (stale()) return cancelled;
            this.rememberPageText(p, text);
          }
          let count = 0;
          for (let j = text.indexOf(needle); j !== -1; j = text.indexOf(needle, j + needle.length)) ++count;
          if (count) {
            pages.push({ page: p, count, before: 0 });
            total += count;
            if (pages.length === 1) { reveal(p, direction > 0 ? 0 : count - 1); scan?.progress?.(count); }
          }
          if (performance.now() - slice >= 12) {
            if (stale()) return cancelled;
            scan?.progress?.(total);
            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
            slice = performance.now();
          }
        }
        if (stale()) return cancelled;
        pages.sort((a,b) => a.page - b.page);
        let before = 0;
        for (const page of pages) { page.before = before; before += page.count; }
        const idx = pages.findIndex(p => p.page === this.activeFindPage);
        this.findCache = { query: needle, pages, idx, total };
        if (idx >= 0 && scan?.moves && scan.moves % total) {
          const origin = pages[idx].before + this.activeFindRank;
          const cursor = ((origin + scan.moves) % total + total) % total;
          const next = pages.findIndex(p => p.before + p.count > cursor);
          this.findCache.idx = next;
          reveal(pages[next].page, cursor - pages[next].before);
        }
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
      if (this.findScan === scan) this.findScan = undefined;
      if (gen === this.findGen || !this.findScan) {
        if(scan && !this.destroyed && doc===this.doc && this.pages?.length)this.scheduleIdleTrim();
        window.clearTimeout(this.findExpiry);
        if (!this.destroyed && this.findTextCache.size) this.findExpiry = window.setTimeout(() => this.dropPageText(), 45000);
      }
    }
  }

  clear(emptyMessage = ''): void {
    this.cancelCandidate();
    if (this.resizeTimer !== null) { window.clearTimeout(this.resizeTimer); this.resizeTimer = null; }
    this.dropPageText();
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    this.nextRender(); this.loadToken++; this.clearFindHighlights(); this.hydrateDirty = false; this.cancelLoupe(); this.cancelAllTextLayers(); this.linkPopover.hideNow();
    this.cancelPendingZoomGesture(true, true);
    this.hideZoomHudNow(false);
    this.scrollDir = 1; this.lastScrollTop = 0; this.prefetchUntil = 0;
    if (this.scrollRaf !== null) { window.cancelAnimationFrame(this.scrollRaf); this.scrollRaf = null; }
    this.opticalStage.clear();
    this.blinkActive = false; this.onionDiffActive = false; this.splitCompareActive = false;
    this.callbacks.onOpticalDeltaChange?.(this.opticalStage.getBuildDelta(), false);
    if (this.hydrateRaf !== null) { window.cancelAnimationFrame(this.hydrateRaf); this.hydrateRaf = null; }
    this.historyStack = []; this.readerTrail = []; this.readerForward = []; this.readerFocus = 1; this.callbacks.onHistoryChange?.(false);
    this.currentPath = ''; this.logicalDocId = ''; this.pageCache.clear();
    this.contentBounds = null; this.contentBoundsDoc = null;
    if (!this.borrowed) void this.doc?.destroy().catch(() => {});
    this.doc = null; this.borrowed = false;
    for (const p of this.pages) releaseRaster(p.canvas);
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

  async loadPdf(filePath: string, opts?: { opticalReveal?: boolean; logicalDocId?: string }, bytes?: Uint8Array): Promise<boolean> {
    this.clearSyncBox();
    this.clearAiInspectionReticle();
    if (this.destroyed) return false;
    if (!filePath) { this.clear(); return false; }
    window.clearTimeout(this.trimTimer);
    this.cancelCandidate();
    this.cancelPendingZoomGesture(true, true);
    const loadId = ++this.loadToken;
    const isReload = !bytes && this.isSameDocument(filePath, opts?.logicalDocId);
    const logicalDocId = opts?.logicalDocId || (isReload ? this.logicalDocId : '');
    const prevPagesCount = this.pages.length;
    // Search stays usable on the visible document until a replacement is committed.
    try {
      const compatibility = bytes ? await import('./pdfCompatibility') : undefined;
      if (loadId !== this.loadToken || this.destroyed) return false;
      const loadingTask = this.pendingLoad = bytes && compatibility ? compatibility.open(bytes) : openAuthenticPdfTask(filePath);
      const nextDoc = await loadingTask.promise;
      if (loadId !== this.loadToken || this.destroyed) return false;
      this.cancelPendingZoomGesture(true, true);
      if (this.fitMode === 'fitContent') {
        await this.ensureContentBoundsMeasured(nextDoc, loadId);
        if (loadId !== this.loadToken || this.destroyed) return false;
      }
      // Keep the live document (including links and scroll) intact until staging succeeds.
      const staged = prevPagesCount ? await this.stageReflow(nextDoc, loadId, isReload) : null;
      if (loadId !== this.loadToken || this.destroyed) return false;
      if (!isReload) { this.scrollDir = 1; this.lastScrollTop = 0; this.historyStack = []; this.readerTrail = []; this.readerForward = []; this.readerFocus = 1; this.callbacks.onHistoryChange?.(false); }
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
      const prevDoc = this.borrowed ? null : this.doc;
      this.borrowed = false;
      this.cancelLoupe(); this.linkPopover.hideNow(); this.pageCache.clear();
      if (this.contentBoundsDoc !== nextDoc) {
        this.contentBounds = null;
        this.contentBoundsDoc = null;
      }
      this.pendingLoad = undefined;
      this.doc = nextDoc;
      try {
        if (staged) {
          staged(wantOptical);
          if (this.reader && (this.readerLayout !== 'continuous' ||
              this.pages.some(m => m.hydrated && this.scaleFor(m) !== m.scale))) {
            this.arrangeReader();
            await this.renderAllPages(true);
          }
        }
        else await this.renderAllPages(false);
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

  private async stageReflow(doc: pdfjsLib.PDFDocumentProxy, id: number, reload: boolean): Promise<((optical: boolean) => void) | null> {
    const first = await doc.getPage(1);
    const base = viewOf(first, 1, this.readerRotation);
    while (!this.destroyed && id === this.loadToken) {
      const scale = this.computeScale(base.width, base.height);
      const prev = reload ? this.getCurrentPageNumber() || 1 : 1;
      const anchor = Math.min(prev, doc.numPages);
      const old = this.pages[prev - 1];
      const viewport = this.scrollEl.clientHeight || 720;
      const offset = reload ? this.scrollEl.scrollTop - this.getPageOffsetTop(old.wrap) : 0;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      // Only reuse DOM shells. Even equal-size pages need new content, links and text.
      const reuseShells = reload && doc.numPages === this.pages.length && this.activeScale === scale &&
        this.pages[0].widthPt === base.width && this.pages[0].heightPt === base.height;
      const prepared = new Map<number, { page: pdfjsLib.PDFPageProxy; canvas: Surface }>();
      const prepare = async (n: number) => {
        const page = n === 1 ? first : await doc.getPage(n);
        if (this.destroyed || id !== this.loadToken) return 0;
        const vp = viewOf(page, scale, this.readerRotation);
        const canvas = await this.renderPageToOffscreen(page, Math.round(vp.width), Math.round(vp.height), scale, dpr, true);
        if (this.destroyed || id !== this.loadToken) { releaseRaster(canvas); return 0; }
        prepared.set(n, { page, canvas });
        return Math.max(1, Math.round(vp.height));
      };
      const discard = () => {
        for (const { canvas } of prepared.values()) releaseRaster(canvas);
        prepared.clear();
      };
      try {
        const height = await prepare(anchor);
        for (const dir of [-1, 1]) {
          // Include one viewport each way after repagination for bottom clamping.
          // Otherwise defer pages outside the viewport to normal hydration.
          let remaining = reload && (!reuseShells || height !== Math.round(old.heightPt * scale))
            ? viewport : dir < 0 ? -offset : viewport + offset - height;
          for (let n = anchor + dir; remaining > 0 && n >= 1 && n <= doc.numPages; n += dir) {
            if (this.destroyed || id !== this.loadToken) { discard(); return null; }
            remaining -= await prepare(n);
          }
        }
      } catch (error) { discard(); throw error; }
      if (this.destroyed || id !== this.loadToken) { discard(); return null; }
      if ((reload && prev !== this.getCurrentPageNumber()) || scale !== this.computeScale(base.width, base.height) ||
          viewport !== (this.scrollEl.clientHeight || 720) || dpr !== Math.max(1, window.devicePixelRatio || 1) ||
          (reuseShells && offset !== this.scrollEl.scrollTop - this.getPageOffsetTop(old.wrap))) { discard(); continue; }
      const delta = reload ? (this.scrollEl.scrollTop - this.getPageOffsetTop(old.wrap)) / old.scale : 0;
      if (reuseShells) {
        return optical => {
          const token = this.nextRender();
          this.pendingOpticalToken = optical ? token : -1;
          this.cancelAllTextLayers();
          for (const meta of this.pages) {
            meta.wrap.querySelector('.pdf-text-layer')?.remove();
            meta.wrap.querySelector('.pdf-link-layer')?.remove();
            meta.viewport = undefined;
            meta.hydrated = false;
            meta.stale = true;
            meta.geometryVerified = meta.pageNum === 1;
            if (!prepared.has(meta.pageNum) && meta.canvas.width) releaseRaster(meta.canvas);
          }
          for (const [n, { page, canvas }] of prepared) {
            const meta = this.pages[n - 1];
            this.adoptPage(meta, page, canvas, scale, optical);
            void this.attachInteractiveLayers(doc, page, meta, token).catch(() => {});
          }
          this.alignHorizontalForFitContent();
          this.scheduleHydrateWindow();
        };
      }
      const stage = document.createElement('div');
      stage.className = 'pdf-zoom-stage';
      const pages: PageMeta[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const item = prepared.get(n);
        const vp = item ? viewOf(item.page, 1, this.readerRotation) : base;
        const meta = this.createPageNode(n, Math.round(vp.width * scale), Math.round(vp.height * scale), scale, vp.width, vp.height);
        if (item) {
          item.canvas.style.cssText = meta.canvas.style.cssText;
          meta.wrap.replaceChild(item.canvas, meta.canvas);
          meta.canvas = item.canvas;
          meta.viewport = viewOf(item.page, scale, this.readerRotation);
          meta.rasterRotation = this.readerRotation;
          meta.geometryVerified = meta.hydrated = true;
          meta.stale = false;
        }
        pages.push(meta);
        stage.appendChild(meta.wrap);
      }
      return optical => {
        const token = this.nextRender();
        // Move an unchanged bitmap only during commit. Never mutate the live tree during staging.
        if (reload) for (const [n, item] of prepared) {
          const prior = this.pages[n - 1], next = pages[n - 1];
          if (!prior || !next || !(prior.canvas instanceof HTMLImageElement) ||
              !prior.canvas.dataset.pdfium || prior.canvas.dataset.pdfium !== item.canvas.dataset.pdfium) continue;
          const kept = prior.canvas;
          kept.style.cssText = next.canvas.style.cssText;
          next.wrap.replaceChild(kept, next.canvas);
          prior.canvas = next.canvas;
          item.canvas = next.canvas = kept;
        }
        this.clearAiInspectionReticle();
        this.cancelAllTextLayers();
        this.activeScale = scale;
        const retired = this.pages;
        this.pages = pages;
        this.zoomStageEl = stage;
        this.scrollEl.replaceChildren(stage);
        for (const p of retired) releaseRaster(p.canvas);
        this.scrollEl.scrollTop = reload ? this.getPageOffsetTop(pages[anchor - 1].wrap) + delta * scale : 0;
        if (!reload) this.scrollEl.scrollLeft = 0;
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
      let off: HTMLCanvasElement | undefined;
      try {
        const page = await this.getCachedPage(doc, pNum);
        if (this.destroyed || expectedLoadToken !== this.loadToken) return;
        const vp1 = viewOf(page, 1, this.readerRotation);
        if (!baseWidthPt) baseWidthPt = vp1.width;
        if (vp1.width > maxPageWidthPt) maxPageWidthPt = vp1.width;
        const s = sampleW / Math.max(1, vp1.width);
        const w = Math.max(16, Math.round(vp1.width * s));
        const h = Math.max(16, Math.round(vp1.height * s));
        off = document.createElement('canvas');
        off.width = w; off.height = h;
        const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!ctx) continue;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        await page.render({ canvasContext: ctx, viewport: viewOf(page, s, this.readerRotation), canvas: off } as any).promise;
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
      finally { if (off) off.width = off.height = 0; }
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

  private partnerOf(meta: PageMeta): PageMeta | undefined {
    if (this.readerLayout === 'facing') return this.pages[(meta.pageNum - 1) ^ 1];
    return undefined;
  }
  private scaleFor(meta: Pick<PageMeta, 'widthPt' | 'heightPt'>, peer?: Pick<PageMeta, 'widthPt' | 'heightPt'>): number {
    if (!this.reader || this.fitMode === 'actual' || this.fitMode === 'fitContent') return this.activeScale;
    const width = this.scrollEl.clientWidth - (this.readerInsets?.x ?? 48);
    const single = this.readerLayout === 'single', whole = this.fitMode === 'fitPage';
    const fitWidth = whole ? width : Math.min(width, this.callbacks.readingWidth?.() ?? width);
    const fitHeight = whole ? this.scrollEl.clientHeight - (this.readerInsets?.y ?? (single ? 20 : 78)) : Infinity;
    return readerFitScale(fitWidth, fitHeight, meta.widthPt, meta.heightPt,
      this.readerLayout === 'facing' ? peer ?? meta : undefined);
  }
  private computeScale(baseW: number, baseH: number): number {
    const isEmb = this.scrollEl.classList.contains('emb-pdf-scroll');
    const padX = isEmb ? 12 : 48;
    const minFit = this.callbacks.readingWidth ? Math.min(.45, Math.max(120, this.scrollEl.clientWidth - padX) / baseW) : isEmb ? 0.25 : 0.45;
    const availW = Math.max(120, this.scrollEl.clientWidth - padX), availH = Math.max(120, this.scrollEl.clientHeight - (isEmb ? 4 : 40));
    let nextScale: number;
    if (this.fitMode === 'fitWidth') {
      const width = Math.min(availW, this.callbacks.readingWidth?.() ?? availW);
      nextScale = Math.max(minFit, Math.min(2.8, width / baseW));
    }
    else if (this.fitMode === 'fitContent') {
      const contentAvailW = Math.max(120, this.scrollEl.clientWidth - (isEmb ? 8 : 32));
      nextScale = computeFitContentLayout(contentAvailW, baseW, minFit, 2.8, this.contentBounds).scale;
    }
    else if (this.fitMode === 'fitPage') nextScale = Math.max(minFit, Math.min(2.8, Math.min(availW / baseW, availH / baseH)));
    else nextScale = this.manualScale;
    this.scrollEl.classList.toggle('pdf-fit-content', this.fitMode === 'fitContent');
    this.scrollEl.classList.toggle('pdf-fit-width', this.fitMode === 'fitWidth' || this.fitMode === 'fitPage' || (!this.reader && baseW * nextScale <= this.scrollEl.clientWidth - 4));
    if (this.reader && (this.fitMode === 'fitPage' || this.fitMode === 'fitWidth'))
      nextScale = this.scaleFor({widthPt: baseW, heightPt: baseH});
    return nextScale;
  }

  private createPageNode(pageNum: number, cssW: number, cssH: number, scale: number, widthPt: number, heightPt: number): PageMeta {
    const wrap = document.createElement('div'); wrap.className = 'pdf-page-wrap';
    wrap.style.width = `${cssW}px`; wrap.style.height = `${cssH}px`; wrap.dataset.page = String(pageNum);
    const canvas = (this.doc as any)?.native ? new Image() : document.createElement('canvas');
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

  private async renderPageToOffscreen(page: pdfjsLib.PDFPageProxy, cssW: number, cssH: number, scale: number, dpr: number, candidate = false): Promise<Surface> {
    const renderDpr = computeCappedRenderDpr(cssW, cssH, dpr);
    if (isNative(page)) {
      const dim = (d:number) => Math.max(1,(renderDpr < dpr ? Math.floor : Math.round)(d * renderDpr));
      const request = page.raster(dim(cssW),dim(cssH),page.getViewport({scale:scale*renderDpr}));
      this.rasters.set(request, candidate);
      try { return await request.promise; }
      finally { this.rasters.delete(request); }
    }
    const off = document.createElement('canvas');
    off.width = renderDpr < dpr ? Math.max(1, Math.floor(cssW * renderDpr)) : Math.max(1, Math.round(cssW * renderDpr));
    off.height = renderDpr < dpr ? Math.max(1, Math.floor(cssH * renderDpr)) : Math.max(1, Math.round(cssH * renderDpr));
    const ctx = off.getContext('2d', { alpha: false });
    if (!ctx) { off.width = off.height = 0; throw new Error('PDF canvas unavailable'); }
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, off.width, off.height);
    try { await this.paint(page, ctx, scale * renderDpr, candidate); }
    catch (err) { off.width = off.height = 0; throw err; }
    return off;
  }

  private needsInteraction(meta: PageMeta): boolean {
    const top=this.getPageOffsetTop(meta.wrap)-this.scrollEl.scrollTop;
    // Raster prefetch runs farther ahead than the DOM. Let the text and
    // links attach just before the paper enters the viewport. When dragging
    // across pages or revealing a match, don't defer the interaction layer.
    if (meta.pageNum === this.pendingFindReveal || window.getSelection()?.isCollapsed === false) return true;
    const height = this.scrollEl.clientHeight;
    if (!height) return true;
    const lead = this.reader ? height * .2 : 0;
    return top < height + lead && top + meta.wrap.offsetHeight > -lead;
  }

  private async attachInteractiveLayers(doc: pdfjsLib.PDFDocumentProxy, page: pdfjsLib.PDFPageProxy, meta: PageMeta, token: number): Promise<void> {
    if (token !== this.renderToken || this.destroyed || !meta.wrap.isConnected) return;
    // Keep prefetch raster-only. An offscreen text run may require a compatibility document.
    if ((isNative(page) || this.reader) && !this.needsInteraction(meta)) return;
    const pinned = this.pinnedText?.delete(meta) && meta.textLayer && meta.wrap.querySelector<HTMLElement>('.pdf-text-layer');
    if (pinned && !this.pinnedText.size) document.removeEventListener('selectionchange', this.releaseSelectedText);
    const tlHost = pinned || await this.mountTextLayer(page, meta, token);
    if (token !== this.renderToken || this.destroyed || !tlHost?.isConnected || !meta.wrap.isConnected) return;
    if (this.activeFindQuery) {
      this.drawnFind?.delete(tlHost);
      this.applyFindSpanHighlightsForPage(meta, this.activeFindQuery, this.activeFindPage);
    }
    await this.mountLinks(doc, page, meta, token);
  }

  private async mountTextLayer(page: pdfjsLib.PDFPageProxy, meta: PageMeta, token: number) {
    if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
    meta.wrap.querySelector('.pdf-text-layer')?.remove();
    const tlHost = document.createElement('div');
    tlHost.className = 'pdf-text-layer textLayer';
    tlHost.style.setProperty('--scale-factor', String(meta.scale));
    meta.wrap.appendChild(tlHost);
    try {
      const vpCss = viewOf(page, meta.scale, this.readerRotation);
      if (!isNative(page)) {
        // PageViewport dimensions include /UserUnit, but .scale and rawDims
        // do not. TextLayer computes CSS coordinates from rawDims.
        tlHost.style.setProperty('--scale-factor', String(vpCss.scale * (vpCss.userUnit || 1)));
        if (vpCss.rotation === 90) tlHost.style.transform = 'rotate(90deg) translateY(-100%)';
        else if (vpCss.rotation === 180) tlHost.style.transform = 'rotate(180deg) translate(-100%,-100%)';
        else if (vpCss.rotation === 270) tlHost.style.transform = 'rotate(270deg) translateX(-100%)';
      }
      const ends: number[] = [];
      let tl: pdfjsLib.TextLayer;
      if (isNative(page)) tl = page.layer(tlHost, vpCss);
      else {
        const { TextLayer } = await import('./pdfCompatibility');
        if (token !== this.renderToken || this.destroyed || !tlHost.isConnected) return;
        tl = new TextLayer({textContentSource: recordBreaks(page, ends), container: tlHost, viewport: vpCss});
      }
      meta.textLayer = tl;
      textBreaks.set(tl, ends);
      await tl.render();
    } catch { /* ignore cancelled text layer */ }
    return tlHost;
  }

  private async mountLinks(doc: pdfjsLib.PDFDocumentProxy, page: pdfjsLib.PDFPageProxy, meta: PageMeta, token: number) {
    await mountPdfLinkLayer({
      doc, page, wrap: meta.wrap, scale: meta.scale, viewport: meta.viewport,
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
      isSuppressed: () => this.grabMode || this.pointToCiteArmed || Boolean(this.callbacks.isOverlaySuppressed?.()),
    });
  }

  private getWindowPageOrder(bufferPages = 2, idle = false): { order: number[]; keepSet: Set<number> } {
    const n = this.pages.length;
    if (!n) return { order: [], keepSet: new Set() };
    const viewTop = this.scrollEl.scrollTop, viewH = this.scrollEl.clientHeight || 720;
    // For the Reader, preload by screen distance rather than by page count.
    // One neighbour may be a 25 MiB scan or an entire spread. A long jump
    // should not rasterize both neighbours before the user sees the result.
    const moving = this.reader && performance.now() < this.prefetchUntil && !idle;
    const before = idle ? 0 : moving && this.scrollDir < 0 ? .9 : .25;
    const after = idle ? 0 : moving && this.scrollDir > 0 ? .9 : .25;
    const loY = viewTop - viewH * before, hiY = viewTop + viewH * (1 + after);
    if (this.reader) bufferPages = 0;
    const cur = this.getCurrentPageNumber() || 1;
    if (this.readerLayout === 'single') return { order: [cur], keepSet: new Set([cur]) };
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
    if (this.readerLayout === 'facing') {
      firstVis -= (firstVis - 1) % 2;
      lastVis = Math.min(n, lastVis + lastVis % 2);
    }
    const minP = Math.max(1, firstVis - bufferPages), maxP = Math.min(n, lastVis + bufferPages);
    const keepSet = new Set<number>();
    for (let p = minP; p <= maxP; p++) keepSet.add(p);
    const order = buildPredictivePageOrder(minP, maxP, cur, this.scrollDir);
    const partner = this.partnerOf(this.pages[cur - 1]);
    if (partner && keepSet.has(partner.pageNum)) {
      order.splice(order.indexOf(partner.pageNum), 1);
      order.splice(1, 0, partner.pageNum);
    }
    return { order, keepSet };
  }

  private scheduleIdleTrim(): void {
    window.clearTimeout(this.trimTimer);
    if (!IS_WINDOWS || this.pages.length <= 1 || this.resizeTimer !== null ||
        this.zoomGesture || this.zoomHudTimer !== null) return;
    this.trimTimer = window.setTimeout(() => {
      this.trimTimer = undefined;
      if (this.destroyed || !this.doc || this.pendingLoad || this.hydrateDirty || this.hydrateRaf !== null ||
          this.rasters.size || this.zoomGesture || this.loupeTask || this.blinkActive || this.onionDiffActive ||
          this.splitCompareActive || !this.scrollEl.clientHeight || !this.scrollEl.clientWidth) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(this.scrollEl, true)) return;
      // Retain a quarter-screen of lead in edit mode. Reader panes keep the visible spread.
      const { keepSet } = this.getWindowPageOrder(0, this.reader);
      this.evictFarPages(keepSet, true);
      for (const [n, page] of this.pageCache) {
        if (!keepSet.has(n) && page.cleanup()) this.pageCache.delete(n);
      }
    }, 1600);
  }

  private evictFarPages(keepSet: Set<number>, idle = false): void {
    const hydrated = this.pages.filter((p) => p.hydrated);
    // A 350% HiDPI page alone can occupy 25 MiB. Limit distant bitmaps
    // by pixel cost as well as page count. Never evict the visible window.
    const maxPixels = (this.reader ? 8 : 16) * 1024 * 1024;
    const softPages = IS_WINDOWS ? Math.min(PdfViewerController.MAX_HYDRATED_PAGES,6)
      : PdfViewerController.MAX_HYDRATED_PAGES;
    let pixels = hydrated.reduce((sum, p) => sum + rasterPixels(p.canvas), 0);
    if (!idle && hydrated.length <= softPages && pixels <= maxPixels) return;
    const evictable = hydrated.filter((p) => !keepSet.has(p.pageNum))
      .sort((a, b) => (a.lastUsedSeq || 0) - (b.lastUsedSeq || 0));
    const sel = window.getSelection();
    const hasSel = Boolean(sel && !sel.isCollapsed);
    let excess = hydrated.length - softPages;
    for (const meta of evictable) {
      if (!idle && excess <= 0 && pixels <= maxPixels) break;
      pixels -= rasterPixels(meta.canvas);
      const textEl = meta.wrap.querySelector('.pdf-text-layer');
      const pinTextForSelection = Boolean(hasSel && textEl && sel!.containsNode(textEl, true));
      if (pinTextForSelection && (IS_WINDOWS || this.reader)) {
        if (!this.pinnedText.size) document.addEventListener('selectionchange', this.releaseSelectedText);
        this.pinnedText.add(meta);
      }
      if (!pinTextForSelection) {
        if (meta.textLayer) { try { meta.textLayer.cancel(); } catch { /* ignore */ } meta.textLayer = null; }
        textEl?.remove();
      }
      meta.wrap.querySelector('.pdf-link-layer')?.remove();
      releaseRaster(meta.canvas);
      // PDF.js caches decoded images and the operator list separately from
      // our canvas. cleanup() defers disposal while any pane is rendering.
      if (this.doc && (this.reader || IS_WINDOWS) && !pinTextForSelection && this.pageCache.get(meta.pageNum)?.cleanup()) this.pageCache.delete(meta.pageNum);
      meta.viewport = undefined;
      meta.hydrated = false; meta.stale = true;
      if (meta.pageNum === this.aiReticlePage) this.clearAiInspectionReticle();
      excess--;
    }
  }

  private async ensurePageGeometry(doc: pdfjsLib.PDFDocumentProxy, meta: PageMeta, token: number): Promise<void> {
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const peer = this.partnerOf(meta);
    if (meta.geometryVerified && (!peer || peer.geometryVerified)) return;
    const page = await this.getCachedPage(doc, meta.pageNum);
    const other = peer ? await this.getCachedPage(doc, peer.pageNum) : undefined;
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const vp1 = viewOf(page, 1, this.readerRotation);
    const vp2 = other && viewOf(other, 1, this.readerRotation);
    const scale = this.scaleFor({widthPt: vp1.width, heightPt: vp1.height},
      vp2 && {widthPt: vp2.width, heightPt: vp2.height});
    this.applyGeometry(meta, page, vp1, scale);
    if (peer && other && vp2) this.applyGeometry(peer, other, vp2, scale);
  }
  private applyGeometry(meta: PageMeta, page: pdfjsLib.PDFPageProxy, vp1: pdfjsLib.PageViewport, scale: number): void {
    const cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
    const geomChanged = Math.abs(meta.widthPt - vp1.width) > 0.5 || Math.abs(meta.heightPt - vp1.height) > 0.5 || Math.abs(meta.scale - scale) > 0.001;
    meta.widthPt = vp1.width; meta.heightPt = vp1.height; meta.scale = scale; meta.viewport = viewOf(page, scale, this.readerRotation); meta.geometryVerified = true;
    if (geomChanged) {
      meta.wrap.style.width = `${cssW}px`; meta.wrap.style.height = `${cssH}px`;
      meta.canvas.style.width = `${cssW}px`; meta.canvas.style.height = `${cssH}px`;
      this.callbacks.onPageGeometryChange?.(meta.pageNum, meta);
      // A short landscape page can expose another unmeasured sheet in the
      // same window. Re-evaluate the visible range without waiting for input.
      if (this.reader && this.hydratePromise) this.hydrateDirty = true;
    }
    if (this.enterAtBottom === meta.pageNum && this.readerLayout === 'single') {
      this.enterAtBottom = 0;
      this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
    }
  }

  private hydratePage(doc: pdfjsLib.PDFDocumentProxy, meta: PageMeta, token: number): Promise<void> {
    const pending = this.inFlight.get(meta);
    if (pending?.token === token) return pending.work;
    const work = this.paintPage(doc, meta, token).catch(error => {
      if (error === REDIRECTED) return;
      if (!this.destroyed && token === this.renderToken && doc === this.doc) throw error;
    }).finally(() => {
      if (this.inFlight.get(meta)?.work === work) this.inFlight.delete(meta);
    });
    this.inFlight.set(meta, { token, work });
    return work;
  }

  private async paintPage(doc: pdfjsLib.PDFDocumentProxy, meta: PageMeta, token: number): Promise<void> {
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    if (this.reader) await this.ensurePageGeometry(doc, meta, token);
    if (token !== this.renderToken || this.destroyed || doc !== this.doc) return;
    const scale = this.scaleFor(meta, this.partnerOf(meta));
    const page = await this.getCachedPage(doc, meta.pageNum);
    if (token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected) return;
    const vp1 = viewOf(page, 1, this.readerRotation), cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
    const obsolete = () => token !== this.renderToken || this.destroyed || doc !== this.doc || !meta.wrap.isConnected ||
      (this.hydrateDirty && Math.abs(this.getCurrentPageNumber() - meta.pageNum) > 3);
    if (obsolete()) return;
    const off = await this.renderPageToOffscreen(page, cssW, cssH, scale, dpr);
    if (obsolete()) { releaseRaster(off); return; }
    this.adoptPage(meta, page, off, scale, token === this.pendingOpticalToken);
    await this.attachInteractiveLayers(doc, page, meta, token);
  }

  private adoptPage(meta: PageMeta, page: pdfjsLib.PDFPageProxy, off: Surface, scale: number, optical: boolean): void {
    const vp1 = viewOf(page, 1, this.readerRotation), cssW = Math.round(vp1.width * scale), cssH = Math.round(vp1.height * scale);
    const geomChanged = Math.abs(meta.widthPt - vp1.width) > 0.5 || Math.abs(meta.heightPt - vp1.height) > 0.5 || Math.abs(meta.scale - scale) > 0.001;
    meta.wrap.style.width = `${cssW}px`; meta.wrap.style.height = `${cssH}px`;
    // Keep the old bitmap visible until rendering succeeds, then adopt the
    // finished backing store directly. Interaction listeners live on wrap.
    const retired = meta.canvas;
    off.style.width = cssW + 'px'; off.style.height = cssH + 'px';
    if (retired instanceof HTMLImageElement && retired.dataset.pdfium && retired.dataset.pdfium === off.dataset.pdfium) {
      retired.style.cssText = off.style.cssText;
      releaseRaster(off);
    } else {
      meta.wrap.replaceChild(off, retired);
      meta.canvas = off;
      releaseRaster(retired);
    }
    meta.widthPt = vp1.width; meta.heightPt = vp1.height; meta.scale = scale; meta.viewport = viewOf(page, scale, this.readerRotation);
    meta.rasterRotation = this.readerRotation;
    if (this.reader && this.getCurrentPageNumber() === meta.pageNum && scale !== this.activeScale) this.reportCurrentPage();
    meta.hydrated = true; meta.stale = false; meta.geometryVerified = true; meta.lastUsedSeq = ++this.pageUseSeq;
    this.opticalStage.onPageReloaded(meta, meta.canvas, optical);
    if (geomChanged) this.callbacks.onPageGeometryChange?.(meta.pageNum, meta);
  }

  private scheduleHydrateWindow(): void {
    if (!this.doc || !this.pages.length || this.destroyed) return;
    if (this.hydrateRaf !== null) return;
    this.hydrateRaf = window.requestAnimationFrame(() => {
      this.hydrateRaf = null;
      const token = this.renderToken;
      const job = this.painting;
      if (job && !job.redirected && !this.getWindowPageOrder(0).keepSet.has(job.page)) {
        job.redirected = true;
        job.task.cancel();
      }
      void this.ensureVisibleWindowHydrated(token).catch(error => {
        if (token === this.renderToken && !this.destroyed) console.error('PDF render failed:', error);
      });
    });
  }

  // On an instant jump PDF.js otherwise waits for a separate display frame
  // for each sheet. Only overlap the existing visible batch when its actual
  // viewport sizes fit one small allocation budget, regardless of zoom/DPI.
  private async hydrateLanding(doc: pdfjsLib.PDFDocumentProxy, token: number, order: readonly number[]): Promise<void> {
    const batch = order.slice(0, 3).map(p => this.pages[p - 1]).filter(meta => meta && !meta.hydrated);
    if (batch.length < 2 || this.rasters.size || batch.some(meta => this.inFlight.has(meta))) return;
    const valid = () => token === this.renderToken && !this.destroyed && this.doc === doc && !this.hydrateDirty;
    const sources = await Promise.all(batch.map(meta => this.getCachedPage(doc, meta.pageNum)));
    if (!valid() || batch.some(meta => meta.hydrated || this.pages[meta.pageNum - 1] !== meta)) return;
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    let pixels = 0;
    for (const page of sources) {
      const vp = viewOf(page, 1, this.readerRotation);
      pixels += Math.ceil(Math.round(vp.width * this.activeScale) * dpr) *
                Math.ceil(Math.round(vp.height * this.activeScale) * dpr);
    }
    if (!(pixels > 0 && pixels <= 2 * 1024 * 1024)) return;
    // Keep one owner per page. A failed or superseded render must finish
    // draining before a new viewport pass can use its surfaces.
    const results = await Promise.allSettled(batch.map(meta => this.hydratePage(doc, meta, token)));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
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
        const native = (doc as any).native === true;
        // Buffer zero still covers the entire viewport and both quarter-screen
        // margins. Resume predictive hydration on the very first real scroll.
        const landed = this.instantLandingTop != null && Math.abs(this.scrollEl.scrollTop - this.instantLandingTop) < 2;
        const buffer = native ? 1 : landed ? 0 : (!IS_WINDOWS || performance.now() < this.prefetchUntil ? 2 : 1);
        const { order, keepSet } = this.getWindowPageOrder(buffer);
        if (native) this.evictFarPages(keepSet,true);
        else if (this.reader || IS_WINDOWS) this.evictFarPages(keepSet);
        if (IS_WINDOWS && landed && !native && !this.reader && !this.zoomGesture &&
            !this.pendingFindReveal && order.length > 1 && window.getSelection()?.isCollapsed !== false) {
          try {
            await this.hydrateLanding(doc, token, order);
          } catch (error) {
            if (token === this.renderToken && !this.destroyed && doc === this.doc) throw error;
          }
        }
        let interrupted = false;
        for (const p of order) {
          if (token !== this.renderToken || this.destroyed || doc !== this.doc || this.hydrateDirty) {
            interrupted = true;
            break;
          }
          const meta = this.pages[p - 1];
          if (!meta) continue;
          try {
            if (meta.hydrated && !meta.stale) {
              meta.lastUsedSeq = ++this.pageUseSeq;
              if ((native || this.reader) && !meta.textLayer && this.needsInteraction(meta)) {
                const page=await this.getCachedPage(doc,p);
                if (!meta.textLayer) await this.attachInteractiveLayers(doc,page,meta,token);
              }
              continue;
            }
            await this.hydratePage(doc, meta, token);
          } catch (error) {
            // Destroying a retired PDF can reject its pending render or text
            // requests. Newer generations may already be awaiting this loop.
            if (token === this.renderToken && !this.destroyed && doc === this.doc) throw error;
          }
          if (token !== this.renderToken || this.destroyed || doc !== this.doc) {
            interrupted = true;
            break;
          }
          this.evictFarPages(keepSet);
          if (this.hydrateDirty) { interrupted = true; break; }
        }
        if (!interrupted && token === this.renderToken && !this.destroyed && doc === this.doc) {
          this.evictFarPages(keepSet);
          this.scheduleIdleTrim();
          if (this.pendingOpticalToken === token) this.pendingOpticalToken = -1;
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
    zoomAnchor?: ZoomAnchorPoint
  ): Promise<void> {
    const doc = this.doc; if (!doc || this.destroyed) return;
    if (this.reader) this.readReaderViewport();
    this.clearAiInspectionReticle();
    if (this.zoomGesture) this.cancelPendingZoomGesture(true, true);
    const token = this.nextRender(), prevTop = this.scrollEl.scrollTop, numPages = doc.numPages;
    this.opticalStage.cancelTransientAnimations();
    if (this.hydrateRaf !== null) { window.cancelAnimationFrame(this.hydrateRaf); this.hydrateRaf = null; }
    this.linkPopover.hideNow();

    const canResizeInPlace =
      preserveScroll &&
      this.pages.length === numPages &&
      numPages > 0 &&
      this.zoomStageEl !== null &&
      this.zoomStageEl.isConnected &&
      this.pages[0].geometryVerified;

    if (canResizeInPlace) {
      if (this.reader && !zoomAnchor && this.fitMode !== 'fitContent') zoomAnchor = this.readerAnchor();
      const scale = this.computeScale(this.pages[0].widthPt, this.pages[0].heightPt);
      this.activeScale = scale;
      // Read viewport sizes before touching styles. Large documents must not
      // alternate forced layout reads and writes for each page.
      const fitted = this.reader && (this.fitMode === 'fitWidth' || this.fitMode === 'fitPage')
        ? this.pages.map(p => this.scaleFor(p, this.partnerOf(p))) : undefined;
      for (const meta of this.pages) {
        const scale = fitted?.[meta.pageNum - 1] ?? this.activeScale;
        const cssW = Math.round(meta.widthPt * scale);
        const cssH = Math.round(meta.heightPt * scale);
        meta.wrap.style.width = `${cssW}px`;
        meta.wrap.style.height = `${cssH}px`;
        meta.canvas.style.width = `${cssW}px`;
        meta.canvas.style.height = `${cssH}px`;
        if (this.reader && meta.hydrated) {
          const turn = (this.readerRotation - (meta.rasterRotation ?? 0) + 360) % 360;
          const swap = turn % 180 !== 0;
          if (swap) {
            meta.canvas.style.width = `${cssH}px`;
            meta.canvas.style.height = `${cssW}px`;
          }
          const shift = (cssW - cssH) / 2;
          meta.canvas.style.transform = turn ? (swap ? `translate(${shift}px, ${ -shift }px) ` : '') + `rotate(${turn}deg)` : '';
        }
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
            newPageWidth: newRect.width || Math.round(anchorMeta.widthPt * anchorMeta.scale),
            newPageHeight: newRect.height || Math.round(anchorMeta.heightPt * anchorMeta.scale),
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
          releaseRaster(meta.canvas);
          meta.hydrated = false;
        }
      }
      this.callbacks.onPagesRebuilt?.();
      this.reportCurrentPage();
      await this.ensureVisibleWindowHydrated(token);
      return;
    }

    const firstPage = await this.getCachedPage(doc, 1);
    if (token !== this.renderToken || this.destroyed) return;
    const baseVp = viewOf(firstPage, 1, this.readerRotation), scale = this.computeScale(baseVp.width, baseVp.height);
    this.activeScale = scale;
    const defCssW = Math.round(baseVp.width * scale), defCssH = Math.round(baseVp.height * scale);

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
    const retired = this.pages;
    this.scrollEl.replaceChildren(stage); this.zoomStageEl = stage; this.pages = nextPages;
    if (this.reader && this.readerLayout !== 'continuous') this.arrangeReader();
    for (const p of retired) releaseRaster(p.canvas);
    // A secondary view starts near the primary reading position. Avoid
    // decoding an unrelated first-page cover and throwing it away.
    if (!preserveScroll && this.borrowed && this.readerFocus > 1 && this.pages[this.readerFocus - 1])
      this.scrollEl.scrollTop = Math.max(0, this.getPageOffsetTop(this.pages[this.readerFocus - 1].wrap) - 10);
    this.callbacks.onPagesRebuilt?.();
    if (preserveScroll) this.scrollEl.scrollTop = Math.max(0, Math.min(Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight), prevTop));
    this.alignHorizontalForFitContent();
    this.reportCurrentPage();
    if (token !== this.renderToken || this.destroyed) return;
    await this.ensureVisibleWindowHydrated(token);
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
      const vp = viewOf(cached, meta.scale, this.readerRotation);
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
    const page = this.pages.length ? this.getCurrentPageNumber() : 0;
    if (this.reader && page && !this.zoomGesture) this.activeScale = this.pages[page - 1].scale;
    const shownScale = this.zoomGesture ? this.zoomGesture.targetScale : this.activeScale;
    this.callbacks.onStatusChange(page, this.pages.length, Math.round(shownScale * 100));
  }
}
