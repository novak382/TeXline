import type * as pdfjsLib from 'pdfjs-dist';
import { afterSurfaceExit } from '../ui/dom';
import { type Lang, type MessageKey, tr } from '../ui/i18n';

export type PdfLinkKind = 'equation' | 'theorem' | 'cite' | 'figure' | 'section' | 'link';

export interface PdfResolvedDest {
  pageNum: number;
  xPt: number | null;
  yPt: number | null;
  destName: string;
  kind: PdfLinkKind;
}

export interface CroppedDestPreview {
  canvas: HTMLCanvasElement;
  cssWidth: number;
  cssHeight: number;
}

function classifyDestKind(destName: string): PdfLinkKind {
  const s = (destName || '').toLowerCase();
  if (/^(equation|ams|align|gather|multline|subequation|flalign|eqnarray)\b/.test(s) || s.includes('.equation.')) return 'equation';
  if (/^(cite|bibitem|bib)\b/.test(s)) return 'cite';
  if (/^(theorem|lemma|proposition|corollary|definition|remark|proof|example|assumption|conjecture|claim|thm|lem|prop|cor|def)\b/.test(s)) return 'theorem';
  if (/^(figure|table|subfigure|subtable|fig|tab)\b/.test(s)) return 'figure';
  if (/^(section|subsection|subsubsection|chapter|part|appendix|paragraph|sec)\b/.test(s)) return 'section';
  return 'link';
}

export async function resolvePdfDestination(
  doc: pdfjsLib.PDFDocumentProxy,
  rawDest: string | unknown[] | null | undefined,
): Promise<PdfResolvedDest | null> {
  if (!rawDest) return null;
  let destName = '';
  let arr: unknown[] | null = null;
  if (typeof rawDest === 'string') {
    destName = rawDest;
    try { arr = (await doc.getDestination(rawDest)) as unknown[] | null; } catch { return null; }
  } else if (Array.isArray(rawDest)) {
    arr = rawDest;
    destName = (rawDest as {nativeDestName?:string}).nativeDestName || '';
  }
  if (!arr || arr.length === 0) return null;

  let pageNum = 0;
  const pageRef = arr[0];
  if (typeof pageRef === 'number') {
    pageNum = pageRef + 1;
  } else if (pageRef && typeof pageRef === 'object') {
    try { pageNum = (await doc.getPageIndex(pageRef as any)) + 1; } catch { return null; }
  }
  if (pageNum < 1 || pageNum > doc.numPages) return null;

  const fitObj = arr[1] as { name?: string } | null;
  const fitName = fitObj?.name || '';
  let xPt: number | null = null;
  let yPt: number | null = null;
  if (fitName === 'XYZ') {
    if (typeof arr[2] === 'number' && Number.isFinite(arr[2])) xPt = arr[2];
    if (typeof arr[3] === 'number' && Number.isFinite(arr[3])) yPt = arr[3];
  } else if (fitName === 'FitH' || fitName === 'FitBH') {
    if (typeof arr[2] === 'number' && Number.isFinite(arr[2])) yPt = arr[2];
  } else if (fitName === 'FitR') {
    if (typeof arr[2] === 'number' && Number.isFinite(arr[2])) xPt = arr[2];
    if (typeof arr[5] === 'number' && Number.isFinite(arr[5])) yPt = arr[5];
  }

  return { pageNum, xPt, yPt, destName, kind: classifyDestKind(destName) };
}

export async function renderCroppedDestPreview(
  doc: pdfjsLib.PDFDocumentProxy,
  getPage: (p: number) => Promise<pdfjsLib.PDFPageProxy>,
  dest: PdfResolvedDest,
  baseScale: number,
  onTask?: (task: pdfjsLib.RenderTask | null) => void,
  cancelled?: () => boolean | undefined,
): Promise<CroppedDestPreview | null> {
  if ((doc as any).destroyed) return null;
  let page: pdfjsLib.PDFPageProxy;
  try { page = await getPage(dest.pageNum); } catch { return null; }
  if (cancelled?.()) return null;
  const off = document.createElement('canvas');
  try {
    return await paintBand(off, page, dest, baseScale, onTask, cancelled);
  } finally { off.width = off.height = 0; }
}

async function paintBand(
  off: HTMLCanvasElement,
  page: pdfjsLib.PDFPageProxy,
  dest: PdfResolvedDest,
  baseScale: number,
  onTask?: (task: pdfjsLib.RenderTask | null) => void,
  cancelled?: () => boolean | undefined,
): Promise<CroppedDestPreview | null> {
  const vp1 = page.getViewport({ scale: 1.0 });
  const dpr = Math.max(1, Math.min(2.5, window.devicePixelRatio || 1));
  const cssScale = Math.min(1.65, Math.max(1.22, baseScale * 1.06));
  const renderScale = cssScale * dpr;

  const pageCssW = vp1.width * cssScale;
  const pageCssH = vp1.height * cssScale;
  const anchor = (dest.xPt !== null || dest.yPt !== null)
    ? vp1.convertToViewportPoint?.(dest.xPt ?? vp1.viewBox[0], dest.yPt ?? vp1.viewBox[3]) : undefined;
  const anchorCssY = dest.yPt !== null
    ? Math.max(0, Math.min(pageCssH - 20, (anchor?.[1] ?? vp1.height - dest.yPt) * cssScale))
    : Math.min(pageCssH * 0.12, 56 * cssScale);

  const winAbove = dest.kind === 'equation' ? 24 : 16;
  const winBelow = dest.kind === 'equation' ? 195
    : dest.kind === 'cite' ? 148
    : dest.kind === 'figure' ? 275
    : 225;

  const sliceTopCss = Math.max(0, Math.floor(anchorCssY - winAbove));
  const sliceBotCss = Math.min(Math.ceil(pageCssH), Math.ceil(anchorCssY + winBelow));
  const pagePixels = Math.round(pageCssW * dpr);
  const sliceH = Math.max(1, Math.round((sliceBotCss - sliceTopCss) * dpr));
  // Oversize posters and scans can be hundreds of thousands of pixels wide.
  // Crop around the link target at the same resolution as a normal preview.
  const sliceW = Math.min(pagePixels, 8192, Math.floor(3_000_000 / sliceH));
  if (!Number.isFinite(sliceW + sliceH)) return null;
  if (sliceW < 8 || sliceH < 8) return null;
  const anchorX = anchor && dest.xPt !== null ? anchor[0] * renderScale : pagePixels / 2;
  const left = Math.max(0, Math.min(pagePixels - sliceW, Math.round(anchorX - sliceW / 2)));

  off.width = sliceW;
  off.height = sliceH;
  const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sliceW, sliceH);

  const vpRender = page.getViewport({ scale: renderScale });
  const renderTask = page.render({
    canvasContext: ctx,
    viewport: vpRender,
    transform: [1, 0, 0, 1, -left, -sliceTopCss * dpr],
    canvas: off,
  } as any);
  onTask?.(renderTask);
  try { await renderTask.promise; } catch { return null; } finally { onTask?.(null); }
  if (cancelled?.()) return null;

  // Content-aware pixel ink scan to frame equations / theorems / citations tightly
  const data = ctx.getImageData(0, 0, sliceW, sliceH).data;
  const rowHasInk = new Uint8Array(sliceH);
  const rowMinX = new Int32Array(sliceH).fill(sliceW);
  const rowMaxX = new Int32Array(sliceH).fill(-1);
  const marginX = Math.min(sliceW >> 3, Math.round(4 * dpr));

  for (let y = 0; y < sliceH; y++) {
    const rowOff = y * sliceW * 4;
    let mn = sliceW, mx = -1;
    for (let x = marginX; x < sliceW - marginX; x++) {
      const i = rowOff + x * 4;
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
        if (x < mn) mn = x;
        if (x > mx) mx = x;
      }
    }
    if (mx >= mn) {
      rowHasInk[y] = 1;
      rowMinX[y] = mn;
      rowMaxX[y] = mx;
    }
  }

  const anchorRelY = Math.max(0, Math.min(sliceH - 1, Math.round((anchorCssY - sliceTopCss) * dpr)));
  let firstInk = -1;
  const downStart = dest.kind === 'equation' ? anchorRelY : Math.max(0, anchorRelY - Math.round(3 * dpr));
  const downLimit = Math.min(sliceH - 1, anchorRelY + Math.round(58 * dpr));
  for (let y = downStart; y <= downLimit; y++) {
    if (rowHasInk[y]) { firstInk = y; break; }
  }
  if (firstInk < 0) {
    const upLimit = Math.max(0, anchorRelY - Math.round(24 * dpr));
    for (let y = anchorRelY; y >= upLimit; y--) {
      if (rowHasInk[y]) { firstInk = y; break; }
    }
  }
  if (firstInk < 0) return null;

  // Expand slightly upward for tall numerators / integrals / ascenders
  const ptPx = cssScale * dpr;
  let bandTop = firstInk;
  const maxUpGap = Math.round(6 * ptPx);
  const minAllowedTop = Math.max(0, anchorRelY - Math.round(20 * ptPx));
  let upGap = 0;
  for (let y = firstInk - 1; y >= minAllowedTop; y--) {
    if (rowHasInk[y]) { bandTop = y; upGap = 0; }
    else if (++upGap > maxUpGap) break;
  }

  // Expand downward across contiguous content block
  let bandBot = firstInk;
  const maxInternalGap = dest.kind === 'equation' ? Math.round(8.5 * ptPx)
    : dest.kind === 'cite' ? Math.round(9.5 * ptPx)
    : Math.round(18 * ptPx);
  const minContentBeforeStop = dest.kind === 'equation' || dest.kind === 'cite'
    ? Math.round(10 * ptPx) : Math.round(36 * ptPx);
  const maxBandH = dest.kind === 'equation' ? Math.round(150 * ptPx)
    : dest.kind === 'cite' ? Math.round(112 * ptPx)
    : dest.kind === 'figure' ? Math.round(220 * ptPx)
    : Math.round(180 * ptPx);

  // Track initial equation left indent so flush-left prose/theorems below an equation stop immediately
  let eqInitMinX = sliceW;
  const eqProbeEnd = Math.min(sliceH - 1, firstInk + Math.round(26 * ptPx));
  for (let y = bandTop; y <= eqProbeEnd; y++) {
    if (rowHasInk[y] && rowMinX[y] < eqInitMinX) eqInitMinX = rowMinX[y];
  }
  const proseJumpGap = Math.round(5 * ptPx);
  const proseIndentShift = Math.round(32 * ptPx);

  // Some producers place XYZ on a short left-aligned heading. Allow a
  // single additional block below that heading, without loosening the
  // normal stop rule for centered equations or dense bibliography lines.
  let firstRight = 0;
  for (let y=bandTop;y<=eqProbeEnd;y++) firstRight=Math.max(firstRight,rowMaxX[y]);
  const shortHeading = eqInitMinX < sliceW * .26 && firstRight - eqInitMinX < sliceW * .34;
  const minContext = dest.kind === 'figure' ? 88 :
    shortHeading && (dest.kind === 'equation' || dest.kind === 'cite') ? 28 : 0;
  const contextBottom = bandTop + Math.round(minContext * ptPx);
  const contextGap = Math.round((dest.kind === 'figure' ? 48 : 30) * ptPx);
  let downGap = 0;
  const scanEnd = Math.min(sliceH - 1, bandTop + maxBandH);
  for (let y = firstInk + 1; y <= scanEnd; y++) {
    if (rowHasInk[y]) {
      if (dest.kind === 'equation' && downGap >= proseJumpGap && (bandBot - bandTop) >= minContentBeforeStop) {
        // Peek next few ink rows to see if a flush-left prose/theorem paragraph just began
        let nextMinX = rowMinX[y], nextMaxX = rowMaxX[y];
        for (let k = y + 1; k <= Math.min(scanEnd, y + Math.round(12 * ptPx)); k++) {
          if (rowHasInk[k]) {
            if (rowMinX[k] < nextMinX) nextMinX = rowMinX[k];
            if (rowMaxX[k] > nextMaxX) nextMaxX = rowMaxX[k];
          }
        }
        const shiftedLeft = eqInitMinX - nextMinX >= proseIndentShift;
        const wideProseLine = (nextMaxX - nextMinX) >= sliceW * 0.56;
        if (shiftedLeft && wideProseLine) break;
      }
      bandBot = y;
      downGap = 0;
    } else if (++downGap > maxInternalGap && (bandBot - bandTop) >= minContentBeforeStop) {
      if (bandBot < contextBottom && downGap <= contextGap) continue;
      break;
    }
  }

  let minX = sliceW, maxX = -1;
  for (let y = bandTop; y <= bandBot; y++) {
    if (rowHasInk[y]) {
      if (rowMinX[y] < minX) minX = rowMinX[y];
      if (rowMaxX[y] > maxX) maxX = rowMaxX[y];
    }
  }
  if (maxX <= minX) return null;

  const padX = Math.round(16 * dpr);
  const padY = Math.round(11 * dpr);
  const cropX = Math.max(0, minX - padX);
  const cropY = Math.max(0, bandTop - padY);
  const cropR = Math.min(sliceW, maxX + padX);
  const cropB = Math.min(sliceH, bandBot + padY);
  const cropW = Math.max(1, cropR - cropX);
  const cropH = Math.max(1, cropB - cropY);

  const out = document.createElement('canvas');
  out.width = cropW;
  out.height = cropH;
  const octx = out.getContext('2d', { alpha: false });
  if (!octx) { out.width = out.height = 0; return null; }
  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, cropW, cropH);
  octx.drawImage(off, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

  let cssW = cropW / dpr;
  let cssH = cropH / dpr;
  const maxDispW = Math.min(540, Math.max(260, window.innerWidth - 44));
  const maxDispH = Math.min(265, Math.max(140, window.innerHeight - 130));
  const fitRatio = Math.min(1, maxDispW / cssW, maxDispH / cssH);
  cssW = Math.round(cssW * fitRatio);
  cssH = Math.round(cssH * fitRatio);
  out.style.width = `${cssW}px`;
  out.style.height = `${cssH}px`;
  return { canvas: out, cssWidth: cssW, cssHeight: cssH };
}

function formatDestLabel(dest: PdfResolvedDest, lang: Lang): string {
  const kindKeys: Record<PdfLinkKind, MessageKey> = {
    equation: 'pdfLink.kindEquation',
    theorem: 'pdfLink.kindTheorem',
    cite: 'pdfLink.kindCite',
    figure: 'pdfLink.kindFigure',
    section: 'pdfLink.kindSection',
    link: 'pdfLink.kindLink',
  };
  const label = tr(lang, kindKeys[dest.kind]);
  return tr(lang, 'pdfLink.p', { label, pageNum: dest.pageNum });
}

export const PDF_LINK_HOVER_INTENT_MS = 140;

export interface PdfLinkPinRequest {
  dest: PdfResolvedDest;
  labelText: string;
  previewWidth: number;
  previewHeight: number;
}

export interface PdfLinkPopoverHooks {
  getLang: () => Lang;
  getDoc: () => pdfjsLib.PDFDocumentProxy | null;
  getPage: (p: number) => Promise<pdfjsLib.PDFPageProxy>;
  getScale: () => number;
  isSuppressed?: () => boolean;
  onJumpDest: (dest: PdfResolvedDest) => void;
  onPinDest?: (req: PdfLinkPinRequest) => void;
}

export class PdfLinkHoverPopover {
  private el: HTMLDivElement;
  private titleEl: HTMLSpanElement;
  private pinBtn: HTMLButtonElement;
  private jumpBtn: HTMLButtonElement;
  private bodyEl: HTMLDivElement;
  private hoverTimer: number | null = null;
  private hideTimer: number | null = null;
  private reqToken = 0;
  private loading = false;
  private activeRenderTask: pdfjsLib.RenderTask | null = null;
  private activeDest: PdfResolvedDest | null = null;
  private activePreviewSize: { width: number; height: number } = { width: 0, height: 0 };
  private activeAnchor: HTMLElement | null = null;
  private pointerOnCard = false;

  private readonly onWinKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || ev.isComposing || ev.keyCode === 229) return;
    const wasVisible = this.isVisible();
    if (!wasVisible && this.hoverTimer === null && !this.loading) return;
    this.hideNow();
    if (wasVisible) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  constructor(private host: HTMLElement, private hooks: PdfLinkPopoverHooks) {
    this.el = document.createElement('div');
    this.el.className = 'pdf-link-preview';
    this.el.setAttribute('role', 'tooltip');
    this.el.innerHTML = `<div class="pdf-lp-head"><span class="pdf-lp-title"></span><div class="pdf-lp-actions"><button type="button" class="pdf-lp-pin" hidden></button><button type="button" class="pdf-lp-jump"></button></div></div><div class="pdf-lp-body"></div>`;
    this.titleEl = this.el.querySelector('.pdf-lp-title')!;
    this.pinBtn = this.el.querySelector('.pdf-lp-pin')!;
    this.jumpBtn = this.el.querySelector('.pdf-lp-jump')!;
    this.bodyEl = this.el.querySelector('.pdf-lp-body')!;
    this.pinBtn.onclick = () => {
      const d = this.activeDest;
      const labelText = this.titleEl.textContent || '';
      const { width: previewWidth, height: previewHeight } = this.activePreviewSize;
      this.hideNow();
      if (d) this.hooks.onPinDest?.({ dest: d, labelText, previewWidth, previewHeight });
    };
    this.jumpBtn.onclick = () => {
      const d = this.activeDest;
      this.hideNow();
      if (d) this.hooks.onJumpDest(d);
    };
    this.el.addEventListener('mouseenter', () => { this.pointerOnCard = true; this.clearHideTimer(); });
    this.el.addEventListener('mouseleave', () => { this.pointerOnCard = false; this.scheduleHide(); });
    window.addEventListener('keydown', this.onWinKeyDown, true);
    host.appendChild(this.el);
  }

  public destroy(): void {
    this.hideNow();
    this.releasePreview();
    window.removeEventListener('keydown', this.onWinKeyDown, true);
    this.el.remove();
  }

  public isVisible(): boolean { return this.el.classList.contains('visible'); }

  public clearTimers(): void {
    if (this.hoverTimer) { window.clearTimeout(this.hoverTimer); this.hoverTimer = null; }
    this.clearHideTimer();
  }

  private clearHideTimer(): void {
    if (this.hideTimer) { window.clearTimeout(this.hideTimer); this.hideTimer = null; }
  }

  private cancelRequest(): void {
    this.loading = false;
    this.reqToken++;
    if (this.activeRenderTask) { try { this.activeRenderTask.cancel(); } catch { /* ignore */ } this.activeRenderTask = null; }
  }

  private releasePreview(): void {
    const canvas = this.bodyEl.querySelector('canvas');
    if (canvas) canvas.width = canvas.height = 0;
    this.bodyEl.innerHTML = '';
  }

  public hideNow(): void {
    this.clearTimers();
    this.cancelRequest();
    this.activeDest = null;
    this.activePreviewSize = { width: 0, height: 0 };
    if (this.activeAnchor) { this.activeAnchor.classList.remove('is-previewing'); this.activeAnchor = null; }
    this.pointerOnCard = false;
    if (!this.isVisible()) return;
    this.el.classList.remove('visible');
    afterSurfaceExit(this.el, () => {
      if (this.isVisible()) return;
      this.releasePreview();
      this.bodyEl.style.width = '';
      this.bodyEl.style.height = '';
    });
  }

  public scheduleHide(delayMs = 150): void {
    this.clearTimers();
    this.cancelRequest();
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.pointerOnCard) this.hideNow();
    }, delayMs);
  }

  public scheduleShow(anchor: HTMLElement, rawDest: string | unknown[], delayMs = PDF_LINK_HOVER_INTENT_MS): void {
    if (this.hooks.isSuppressed?.()) return;
    this.clearTimers();
    this.cancelRequest();
    if (this.activeAnchor === anchor && this.isVisible()) return;
    if (this.isVisible()) this.hideNow();
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = null;
      void this.showForDest(anchor, rawDest);
    }, delayMs);
  }

  public async showForDest(anchor: HTMLElement, rawDest: string | unknown[]): Promise<boolean> {
    this.clearTimers();
    this.cancelRequest();
    const doc = this.hooks.getDoc();
    if (!doc || (doc as any).destroyed || !anchor.isConnected || this.hooks.isSuppressed?.()) return false;
    const token = this.reqToken;
    const stale = () => token !== this.reqToken || doc !== this.hooks.getDoc()
      || !anchor.isConnected || this.hooks.isSuppressed?.();
    let dest: PdfResolvedDest | null, preview: CroppedDestPreview | null;
    this.loading = true;
    try {
      dest = await resolvePdfDestination(doc, rawDest);
      if (!dest || stale()) return false;
      preview = await renderCroppedDestPreview(doc, this.hooks.getPage, dest, this.hooks.getScale(), (t) => {
        if (token === this.reqToken) this.activeRenderTask = t;
        else if (t) { try { t.cancel(); } catch { /* ignore */ } }
      }, stale);
      if (!preview) return false;
      if (stale()) { preview.canvas.width = preview.canvas.height = 0; return false; }
    } catch {
      return false; // PDF.js may dispose a page while a replacement PDF loads.
    } finally {
      if (token === this.reqToken) this.loading = false;
    }

    const lang = this.hooks.getLang();
    if (this.activeAnchor && this.activeAnchor !== anchor) this.activeAnchor.classList.remove('is-previewing');
    this.activeDest = dest;
    this.activePreviewSize = { width: preview.cssWidth, height: preview.cssHeight };
    this.activeAnchor = anchor;
    anchor.classList.add('is-previewing');
    this.titleEl.textContent = formatDestLabel(dest, lang);
    const canPin = typeof this.hooks.onPinDest === 'function';
    this.pinBtn.hidden = !canPin;
    if (canPin) {
      this.pinBtn.textContent = tr(lang, 'pdfLink.pin');
      this.pinBtn.title = tr(lang, 'pdfLink.pinToSidebar');
      this.pinBtn.setAttribute('aria-label', this.pinBtn.title);
    }
    this.jumpBtn.textContent = tr(lang, 'pdfLink.jump');
    this.releasePreview();
    this.bodyEl.style.width = `${preview.cssWidth}px`;
    this.bodyEl.style.height = `${preview.cssHeight}px`;
    preview.canvas.className = 'pdf-lp-canvas';
    this.bodyEl.appendChild(preview.canvas);

    // Pre-position before revealing so the popover lands at its final coordinates with zero layout shift
    this.placeNearAnchor(anchor, preview.cssWidth + 16, preview.cssHeight + 42);
    this.el.classList.add('visible');
    this.placeNearAnchor(anchor, preview.cssWidth + 16, preview.cssHeight + 42);
    return true;
  }

  private placeNearAnchor(anchor: HTMLElement, estW: number, estH: number): void {
    const r = anchor.getBoundingClientRect();
    const pad = 12;
    if (this.host.classList.contains('emb-pdf-stage')) {
      const hr = this.host.getBoundingClientRect();
      const sx = hr.width > 0 ? this.host.clientWidth / hr.width : 1;
      const sy = hr.height > 0 ? this.host.clientHeight / hr.height : 1;
      this.el.style.position = 'absolute';
      this.el.style.maxWidth = `${Math.max(180, this.host.clientWidth - pad * 2)}px`;
      const w = Math.min(this.host.clientWidth - pad * 2, Math.max(estW, this.el.offsetWidth || estW));
      const h = Math.max(estH, this.el.offsetHeight || estH);
      const aLeft = (r.left - hr.left) * sx, aW = r.width * sx;
      const aTop = (r.top - hr.top) * sy, aBot = (r.bottom - hr.top) * sy;
      let left = aLeft + aW / 2 - w / 2;
      left = Math.max(pad, Math.min(this.host.clientWidth - w - pad, left));
      const spaceAbove = aTop - pad;
      const spaceBelow = this.host.clientHeight - aBot - 58;
      const top = (spaceAbove >= h + 8 || spaceAbove >= spaceBelow)
        ? Math.max(pad, aTop - h - 10)
        : Math.min(this.host.clientHeight - h - pad, aBot + 10);
      this.el.style.left = `${Math.round(left)}px`;
      this.el.style.top = `${Math.round(top)}px`;
      return;
    }
    const w = Math.max(estW, this.el.offsetWidth || estW);
    const h = Math.max(estH, this.el.offsetHeight || estH);
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(pad, Math.min(window.innerWidth - w - pad, left));
    const spaceAbove = r.top - 52;
    const spaceBelow = window.innerHeight - r.bottom - 58;
    let top = (spaceAbove >= h + 8 || spaceAbove >= spaceBelow)
      ? Math.max(50, r.top - h - 10)
      : Math.min(window.innerHeight - h - pad, r.bottom + 10);
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }
}

export interface MountLinkLayerOptions {
  doc: pdfjsLib.PDFDocumentProxy;
  page: pdfjsLib.PDFPageProxy;
  viewport?: pdfjsLib.PageViewport;
  wrap: HTMLElement;
  scale: number;
  popover: PdfLinkHoverPopover;
  isCurrent?: () => boolean;
  onJumpDest: (dest: PdfResolvedDest) => void;
  onOpenExternal?: (url: string) => void;
  onPointToCiteLink?: (destName: string, ev: MouseEvent) => void;
  isPointToCiteArmed?: () => boolean;
  isSuppressed?: () => boolean;
}

export async function mountPdfLinkLayer(opts: MountLinkLayerOptions): Promise<HTMLElement | null> {
  const { doc, page, wrap, scale, popover, onJumpDest, onOpenExternal, onPointToCiteLink, isPointToCiteArmed, isSuppressed } = opts;
  let annots: any[] = [];
  try { annots = await page.getAnnotations({ intent: 'display' }); } catch { return null; }
  if (opts.isCurrent && !opts.isCurrent()) return null;
  const links = annots.filter((a) => a && a.subtype === 'Link' && Array.isArray(a.rect) && a.rect.length === 4 && (a.dest || a.url));
  wrap.querySelector('.pdf-link-layer')?.remove();
  if (!links.length) return null;

  const vp = opts.viewport ?? page.getViewport({ scale });
  const layer = document.createElement('div');
  layer.className = 'pdf-link-layer';

  for (const a of links) {
    const rect = vp.convertToViewportRectangle(a.rect);
    const left = Math.min(rect[0], rect[2]);
    const top = Math.min(rect[1], rect[3]);
    const width = Math.max(6, Math.abs(rect[2] - rect[0]));
    const height = Math.max(6, Math.abs(rect[3] - rect[1]));

    const el = document.createElement('a');
    el.className = 'pdf-link-hot';
    el.href = '#';
    Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });

    if (a.dest) {
      el.dataset.hasDest = '1';
      if (typeof a.dest === 'string' || a.label) el.dataset.destName = a.label || a.dest;
      (el as any).__texlineDest = a.dest;
      el.addEventListener('mouseenter', (ev) => { if (ev.buttons === 0) popover.scheduleShow(el, a.dest); });
      el.addEventListener('mouseleave', () => popover.scheduleHide());
      el.addEventListener('click', async (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey) {
          ev.preventDefault();
          ev.stopPropagation();
          popover.hideNow();
          onPointToCiteLink?.(typeof a.dest === 'string' ? a.dest : a.label || '', ev);
          return;
        }
        if (isPointToCiteArmed?.()) {
          ev.preventDefault();
          ev.stopPropagation();
          popover.hideNow();
          onPointToCiteLink?.(typeof a.dest === 'string' ? a.dest : a.label || '', ev);
          return;
        }
        ev.preventDefault();
        if (ev.ctrlKey || ev.metaKey || isSuppressed?.()) return;
        ev.stopPropagation();
        popover.hideNow();
        const resolved = await resolvePdfDestination(doc, a.dest);
        if (resolved && el.isConnected && (!opts.isCurrent || opts.isCurrent())) onJumpDest(resolved);
      });
      el.addEventListener('dblclick', (ev) => { if (!ev.ctrlKey && !ev.metaKey) ev.stopPropagation(); });
    } else if (typeof a.url === 'string' && /^(https?:\/\/|mailto:)/i.test(a.url)) {
      el.dataset.externalUrl = a.url;
      el.rel = 'noopener noreferrer';
      el.title = a.url;
      el.addEventListener('click', (ev) => {
        ev.preventDefault();
        if (ev.ctrlKey || ev.metaKey || isSuppressed?.()) return;
        ev.stopPropagation();
        onOpenExternal?.(a.url);
      });
    } else {
      continue;
    }
    layer.appendChild(el);
  }

  if (!layer.childElementCount) return null;
  wrap.appendChild(layer);
  return layer;
}
