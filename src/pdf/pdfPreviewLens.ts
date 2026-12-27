import { nativePaper, projectFormula } from '../ui/applePaper';
import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import type { PdfPaperColor } from '../bridge/nativeBridge';
import { tr } from '../ui/i18n';
import { attachPreviewGlass } from '../ui/liquidGlass';

export function computeInkedCropBounds(
  rgba: Uint8ClampedArray | Uint8Array, width: number, height: number,
  opts: { padding?: number; threshold?: number; beamer?: boolean } = {}
): { x: number; y: number; width: number; height: number } | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || rgba.length < width * height * 4) return null;
  const threshold = opts.threshold ?? 12;
  let left = width, top = height, right = -1, bottom = -1;
  const words = rgba.byteOffset % 4 ? undefined : new Uint32Array(rgba.buffer, rgba.byteOffset, width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (words && words[i >>> 2] === 0xffffffff) continue;
      const contrast = 255 - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
      if (contrast * rgba[i + 3] <= threshold * 255) continue;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = y;
    }
  }
  if (right < 0) return null;
  if (opts.beamer) return { x: 0, y: 0, width, height };
  const pad = Math.max(0, Math.round(opts.padding ?? 18));
  const x = Math.max(0, left - pad), y = Math.max(0, top - pad);
  return { x, y, width: Math.min(width, right + pad + 1) - x, height: Math.min(height, bottom + pad + 1) - y };
}

// For a single numbered display, trim only a large blank gutter immediately
// before a narrow, detached right tag. Never infer a tag in prose or alignments.
export function equationInk(rgba: Uint8ClampedArray, stride: number,
  box: { x: number; y: number; width: number; height: number }, dpr: number) {
  const cols = new Uint8Array(box.width);
  for (let y = box.y; y < box.y + box.height; y++) {
    for (let x = 0, i = (y * stride + box.x) * 4; x < cols.length; x++, i += 4) {
      if (Math.min(rgba[i], rgba[i+1], rgba[i+2]) < 243 && rgba[i+3]) cols[x] = 1;
    }
  }
  const start = cols.indexOf(1), end = cols.lastIndexOf(1) + 1;
  if (start < 0) return null;
  for (let x = end - 1; x > start && x >= end - 56*dpr; x--) {
    if (!cols[x]) continue;
    const left = cols.lastIndexOf(1, x - 1);
    if (x - left > 34*dpr && end - x >= 6*dpr) {
      return { start, body: left + 1 - start, tag: x, tagWidth: end - x };
    }
  }
  return null;
}

export class PdfPreviewLens {
  private readonly content = document.createElement('div');
  private readonly glass = document.createElement('div');
  private readonly status = document.createElement('span');
  private readonly slip = document.createElement('aside');
  private anchor?: () => { top: number; bottom: number; left: number; right: number } | null;
  private blockBounds?: () => { top: number; bottom: number } | undefined;
  private dragged = false;
  private range = '';
  private firstLine?: number;
  private numbered = false;

  context(first: number, last: number, anchor: NonNullable<PdfPreviewLens['anchor']>, numbered = false,
          blockBounds?: PdfPreviewLens['blockBounds']): void {
    this.blockBounds = blockBounds;
    if (first !== this.firstLine) this.previousX = undefined;
    this.firstLine = first;
    this.range = 'L' + first + (first === last ? '' : '–' + last);
    this.anchor = anchor;
    this.numbered = numbered;
  }

  private lang: 'zh' | 'en' = 'zh';
  private motion?: Animation;
  private revealMotion?: Animation;
  private glassTimer?: number;
  private releaseGlass?: () => void;
  private glassSize = '';
  private previousX?: number;
  private phaseTimer?: number;
  private placementFrame = 0;
  private lastFormula?: string;

  private get motionAllowed(): boolean {
    return !document.documentElement.classList.contains('reduce-motion') &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private stopMotion(): void {
    this.motion?.cancel();
    this.revealMotion?.cancel();
    this.motion = this.revealMotion = undefined;
  }

  private clearGlass(): void {
    window.clearTimeout(this.glassTimer);
    this.releaseGlass?.();
    this.releaseGlass = undefined;
    this.glassSize = '';
  }

  private releasePaper?: () => void;
  private releaseProjection(): void {
    this.releasePaper?.();
    this.releasePaper = undefined;
  }

  private settleGlass(): void {
    if (this.releasePaper) return;
    const dark = this.slip.dataset.paper === 'night';
    const size = [this.slip.offsetWidth, this.slip.offsetHeight, dark, this.motionAllowed].join('/');
    if (size === this.glassSize) return;
    this.clearGlass();
    this.glassSize = size;
    // A CSS backdrop covers the resize. Generate one Snell map after typing stops.
    this.glassTimer = window.setTimeout(() => {
      if (this.visible && this.motionAllowed) this.releaseGlass = attachPreviewGlass(this.glass, dark);
    }, 225);
  }

  private present(node: HTMLElement, lang: 'zh' | 'en', paper: PdfPaperColor, draft: boolean, beamer = false): void {
    this.releaseProjection();
    const { slip, content, glass } = this;
    const entering = !this.visible;
    // Sample the interpolated outline before cancelling, so rapid input can
    // retarget an unfinished expansion without snapping to the previous end.
    const previous = entering ? null : glass.getBoundingClientRect();
    const changed = !entering && this.hasDraft !== draft;
    const oldSide = slip.dataset.side;
    this.stopMotion();
    slip.inert = false;
    if (draft && this.canvas.width * this.canvas.height > 500_000) this.canvas.width = this.canvas.height = 0;
    this.lang = lang;
    slip.dataset.paper = paper;
    slip.dataset.mode = draft ? 'draft' : 'tex';
    delete slip.dataset.failed;
    this.busy(false);
    this.status.textContent = tr(lang, draft ? 'previewDraft' : 'previewLens');
    content.replaceChildren(node);
    content.style.width = node.dataset.draftWidth || '';
    content.style.minHeight = node.dataset.draftHeight || '';
    content.scrollTop = content.scrollLeft = 0;
    slip.hidden = false;
    this.label();
    if (entering) this.previousX = undefined;
    this.avoidCaret();
    if (nativePaper && !beamer && (draft || node === this.canvas)) {
      this.clearGlass();
      this.releasePaper = projectFormula(slip, this.anchor);
      return;
    }
    this.settleGlass();
    if (!this.motionAllowed) return;
    const above = slip.dataset.side === 'above';
    const next = slip.getBoundingClientRect();
    if (!previous || oldSide !== slip.dataset.side ||
        Math.abs(above ? previous.bottom - next.bottom : previous.top - next.top) > 10) {
      this.motion = slip.animate([{opacity: 0, transform: 'translateY(' + (above ? 5 : -5) + 'px)'},
        {opacity: 1, transform: 'none'}], {duration: 145, easing: 'cubic-bezier(.18,.82,.24,1)'});
      return;
    }
    const dw = previous.width - next.width, dh = previous.height - next.height;
    const delta = Math.max(Math.abs(dw), Math.abs(dh));
    if (delta > 1 && next.width && next.height) {
      // Only the glass stretches. The ink is laid out once at final size.
      const dx = previous.left - next.left, dy = previous.top - next.top;
      const duration = Math.min(220, 145 + delta * .45);
      const bounce = Math.min(4, delta * .055) / delta;
      const shape = (t: number) => `translate(${dx*t}px,${dy*t}px) scale(${1 + dw*t/next.width},${1 + dh*t/next.height})`;
      this.motion = glass.animate([
        {transform: shape(1), easing: 'cubic-bezier(.2,.72,.26,1)'},
        {transform: shape(-bounce), offset: .72, easing: 'ease-in-out'},
        {transform: shape(0)},
      ], {duration});
      if (dw < -1 || dh < -1 || Math.abs(dx) > 1) {
        // Follow the leading edge as a wide result slides away from the
        // right window edge. Reveal the new suffix without scaling letters.
        const right = Math.max(0, -dw);
        const bottom = Math.max(0, -dh);
        this.revealMotion = content.animate([
          {transform: `translate(${dx}px,${dy}px)`, clipPath: `inset(0px ${right}px ${bottom}px 0px round 16px)`},
          {transform: 'none', clipPath: 'inset(0px round 16px)'},
        ], {duration: duration * .72, easing: 'cubic-bezier(.2,.72,.26,1)'});
      }
    }
    if (changed) node.animate([{opacity: .65}, {opacity: 1}], {duration: 105, easing: 'ease-out'});
  }

  private readonly reposition = () => this.followCaret();

  followCaret(): void {
    if (!this.visible || this.placementFrame) return;
    this.placementFrame = requestAnimationFrame(() => {
      this.placementFrame = 0;
      if (!this.visible) return;
      const pos = this.anchor?.();
      if (!this.dragged && (!pos || pos.bottom < 0 || pos.top > innerHeight)) this.dismiss();
      else { this.avoidCaret(); this.settleGlass(); }
    });
  }

  avoidCaret(): void {
    const { slip } = this;
    if (slip.hidden || slip.inert) return;
    const cursor = this.anchor?.();
    if (!this.dragged && cursor && (cursor.bottom < 0 || cursor.top > innerHeight)) return;
    const width = slip.offsetWidth, height = slip.offsetHeight;
    if (!cursor || this.dragged) {
      this.place(slip.offsetLeft, slip.offsetTop);
      if (!cursor || cursor.bottom + 10 < slip.offsetTop || cursor.top - 10 > slip.offsetTop + height ||
          cursor.left - 10 > slip.offsetLeft + width || cursor.right + 10 < slip.offsetLeft) return;
      this.dragged = false;
    }
    // Hold the horizontal anchor during typing. Flip vertically before covering the caret.
    const block = nativePaper && !this.dragged ? this.blockBounds?.() : undefined;
    const bounds = block && block.top <= cursor.top && block.bottom >= cursor.bottom &&
      (block.bottom + height + 50 <= innerHeight || block.top > height + 22) ? block : cursor;
    const above = bounds.bottom + height + 50 > window.innerHeight && bounds.top > window.innerHeight - bounds.bottom;
    // Keep the preferred position, not the temporary viewport clamp.
    const x = this.previousX ??= cursor.left - Math.min(width * .32, 130);
    const y = above ? bounds.top - height - 14 : bounds.bottom + 14;
    this.place(x, y);
    slip.dataset.side = above ? 'above' : 'below';
  }

  private place(x: number, y: number): void {
    this.slip.style.left = Math.round(Math.max(10, Math.min(x, window.innerWidth - this.slip.offsetWidth - 10))) + 'px';
    this.slip.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - this.slip.offsetHeight - 34))) + 'px';
    this.slip.style.right = this.slip.style.bottom = 'auto';
  }

  async draft(formula: string, display: boolean, lang: 'zh' | 'en', paper: PdfPaperColor, manual = false): Promise<boolean> {
    this.invalidate();
    if (manual && this.hasDraft && formula === this.lastFormula && this.lang === lang &&
        this.slip.dataset.paper === paper && !this.slip.dataset.failed && this.slip.getAttribute('aria-busy') !== 'true') {
      this.avoidCaret();
      return true;
    }
    const version = this.version;
    try {
      const { loadKatex, getMergedKatexMacros } = await import('../editor/mathPreview');
      const k = await loadKatex();
      if (version !== this.version) return false;
      const body = document.createElement('div');
      body.className = 'preview-draft';
      body.dataset.display = String(display);
      if (this.numbered) body.dataset.numbered = 'true';
      k.render(formula, body, { displayMode: display, throwOnError: true, trust: false,
        strict: false, maxExpand: 500, maxSize: 16, macros: getMergedKatexMacros() });
      this.lastFormula = formula;
      this.present(body, lang, paper, true);
      return true;
    } catch { return false; }
  }
  private canvas = document.createElement('canvas');
  // Only cropped results, bounded by both count and pixels. Preview paths
  // are unique per worker and can only be reached through the fragment LRU.
  private readonly painted = new Map<string, HTMLCanvasElement>();
  private pixels = 0;

  clear(): void {
    this.releaseProjection();
    this.lastFormula = undefined;
    this.painted.clear();
    this.pixels = 0;
    this.anchor = undefined;
    this.blockBounds = undefined;
    this.dragged = false;
    this.slip.removeAttribute('style');
    this.stopMotion();
    this.clearGlass();
    this.slip.hidden = true;
    this.content.replaceChildren();
    this.canvas.width = this.canvas.height = 0;
  }

  private reveal(canvas: HTMLCanvasElement, lang: 'zh' | 'en', paper: PdfPaperColor, beamer: boolean): boolean {

    this.canvas = canvas;
    this.present(canvas, lang, paper, false, beamer);
    return true;
  }
  private loading?: PDFDocumentLoadingTask;
  private render?: RenderTask;
  private version = 0;

  constructor(private readonly dismiss: () => void, typeset: () => void) {
    const { slip, content, glass, status } = this;
    slip.className = 'tex-preview-lens';
    slip.hidden = true;
    slip.tabIndex = 0;
    slip.setAttribute('role', 'button');
    slip.setAttribute('aria-keyshortcuts', 'Alt+P Escape');
    glass.className = 'preview-glass';
    glass.setAttribute('aria-hidden', 'true');
    content.className = 'preview-content';
    status.className = 'preview-status';
    status.setAttribute('role', 'status');
    window.addEventListener('resize', this.reposition);
    const activate = () => {
      if (slip.getAttribute('aria-busy') === 'true') return;
      if (this.hasDraft || slip.dataset.failed) typeset();
      else dismiss();
    };
    slip.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') dismiss();
      else activate();
    });
    let moved = false;
    slip.addEventListener('click', e => { if (!moved || !e.detail) activate(); });
    slip.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary) return;
      moved = false;
      // Leave native scrolling to oversized displays, including their scrollbars.
      if (content.scrollWidth > content.clientWidth || content.scrollHeight > content.clientHeight) return;
      e.preventDefault();
      const x = e.clientX, y = e.clientY, left = slip.offsetLeft, top = slip.offsetTop;
      slip.setPointerCapture(e.pointerId);
      slip.onpointermove = event => {
        const dx = event.clientX - x, dy = event.clientY - y;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        if (!moved) this.stopMotion();
        this.dragged = moved = true;
        this.place(left + dx, top + dy);
      };
      slip.onlostpointercapture = () => { slip.onpointermove = null; };
    });
    slip.append(glass, content, status);
    document.body.append(slip);
  }

  private label(): void {
    const action = this.slip.dataset.failed ? 'previewRetry' : this.hasDraft ? 'previewTypeset' : 'diagClose';
    this.slip.setAttribute('aria-label', [this.range, this.status.textContent, tr(this.lang, action)].join(' '));
  }

  waitForTex(lang: 'zh' | 'en', paper: PdfPaperColor): void {
    if (!this.hasDraft) {
      const placeholder = document.createElement('div');
      placeholder.className = 'preview-placeholder';
      this.present(placeholder, lang, paper, false);
      this.slip.dataset.mode = 'waiting';
      this.status.textContent = tr(lang, 'previewPreparing');
    }
  }

  phase(key: 'previewPreparing' | 'previewWaiting' | 'previewDrawing'): void {
    if (!this.visible || this.slip.getAttribute('aria-busy') !== 'true') return;
    window.clearTimeout(this.phaseTimer);
    this.status.textContent = tr(this.lang, key);
    this.slip.dataset.pending = 'true';
  }

  busy(waiting: boolean): void {
    window.clearTimeout(this.phaseTimer);
    delete this.slip.dataset.pending;
    this.slip.setAttribute('aria-busy', String(waiting));
    if (waiting) {
      this.phaseTimer = window.setTimeout(() => this.phase('previewPreparing'), 110);
    } else if (this.slip.dataset.mode === 'waiting') this.hide();
  }

  failed(): void {
    this.releaseProjection();
    if (!this.visible) return;
    this.slip.dataset.mode = this.hasDraft ? 'draft' : 'error';
    this.slip.dataset.failed = 'true';
    this.busy(false);
    this.status.textContent = tr(this.lang, 'previewFailed') + ' · ' + tr(this.lang, 'previewRetry');
    this.label();
    this.content.querySelector('.preview-placeholder')?.remove();
    this.avoidCaret();
    this.settleGlass();
  }

  get visible(): boolean { return !this.slip.hidden && !this.slip.inert; }
  get hasDraft(): boolean { return this.visible && this.slip.dataset.mode === 'draft'; }

  invalidate(): void {
    window.clearTimeout(this.phaseTimer);
    ++this.version;
    this.render?.cancel();
    this.render = undefined;
    void this.loading?.destroy().catch(() => {});
    this.loading = undefined;
  }

  hide(): void {
    const projected = !!this.releasePaper;
    this.releaseProjection();
    this.invalidate();
    this.lastFormula = undefined;
    if (this.placementFrame) cancelAnimationFrame(this.placementFrame);
    this.placementFrame = 0;
    const { slip } = this;
    if (slip.hidden || slip.inert) return;
    this.stopMotion();
    this.clearGlass();
    this.dragged = false;
    slip.inert = true;
    delete slip.dataset.pending;
    slip.setAttribute('aria-busy', 'false');
    const finish = () => {
      slip.hidden = true;
      this.content.replaceChildren();
      if (this.canvas.width * this.canvas.height > 500_000) this.canvas.width = this.canvas.height = 0;
    };
    if (projected || !this.motionAllowed || !slip.isConnected) { finish(); return; }
    const exit = this.motion = slip.animate([{opacity: 1}, {opacity: 0}],
      {duration: 105, easing: 'ease-in'});
    exit.onfinish = () => { if (exit === this.motion && slip.inert) finish(); };
  }

  async show(path: string, beamer: boolean, lang: 'zh' | 'en', paper: PdfPaperColor): Promise<boolean> {
    this.invalidate();
    const version = this.version;
    const draft = this.hasDraft ? this.content.querySelector<HTMLElement>('.katex-html') : null;
    const draftWidth = draft?.getBoundingClientRect().width ?? 0;
    const draftHeight = draft ? this.content.offsetHeight : 0;
    const numbered = this.numbered && !beamer && draftWidth > 0;
    const key = JSON.stringify([path, beamer, window.devicePixelRatio, numbered, draftWidth, draftHeight]);
    const hit = this.painted.get(key);
    if (hit) {
      this.painted.delete(key);
      this.painted.set(key, hit);
      return this.reveal(hit, lang, paper, beamer);
    }
    try {
      this.phase('previewDrawing');
      const { openAuthenticPdfTask, computeCappedRenderDpr } = await import('./pdfViewer');
      if (version !== this.version) return false;
      const task = this.loading = openAuthenticPdfTask(path, true);
      const pdf = await task.promise;
      if (version !== this.version || pdf.numPages < 2) return false;
      const page = await pdf.getPage(2);
      if (version !== this.version) return false;
      const scale = 1.5;
      const css = page.getViewport({ scale });
      const dpr = computeCappedRenderDpr(css.width, css.height, Math.max(2, window.devicePixelRatio), 2_500_000);
      const viewport = page.getViewport({ scale: scale * dpr });
      const off = document.createElement('canvas');
      off.width = Math.ceil(viewport.width);
      off.height = Math.ceil(viewport.height);
      const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) return false;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, off.width, off.height);
      this.render = page.render({ canvasContext: ctx, viewport });
      await this.render.promise;
      if (version !== this.version) return false;
      const pixels = ctx.getImageData(0, 0, off.width, off.height).data;
      const box = computeInkedCropBounds(pixels, off.width, off.height,
        { beamer, padding: (draft ? 3 : 12) * dpr });
      if (!box) return false;
      const cropped = document.createElement('canvas');
      const ink = numbered ? equationInk(pixels, off.width, box, dpr) : null;
      const bodyWidth = ink?.body ?? box.width - 6*dpr;
      const scaleToDraft = bodyWidth > 0 ? draftWidth * dpr / bodyWidth : 0;
      const match = draft && scaleToDraft > .72 && scaleToDraft < 1.55;
      const ratio = match ? scaleToDraft / dpr : 1 / dpr;
      // Balance the glass around the formula itself. Only whitespace in the
      // transient thumbnail changes; both ink regions are copied at native DPR.
      const gutter = ink ? Math.max(Math.round(58 / ratio), ink.tagWidth + Math.ceil(26 / ratio)) : 0;
      cropped.width = ink ? ink.body + 2*gutter : box.width;
      cropped.height = box.height;
      cropped.style.width = cropped.width * ratio + 'px';
      if (match) {
        cropped.dataset.draftHeight = draftHeight + 'px';
        if (!ink) cropped.dataset.draftWidth = this.content.offsetWidth + 'px';
      }
      const paint = cropped.getContext('2d')!;
      if (ink) {
        cropped.dataset.numbered = 'true';
        const copy = (x: number, w: number, dest: number) =>
          paint.drawImage(off, box.x + x, box.y, w, box.height, dest, 0, w, box.height);
        copy(ink.start, ink.body, gutter);
        copy(ink.tag, ink.tagWidth, cropped.width - ink.tagWidth - Math.round(16 / ratio));
      } else paint.drawImage(off, -box.x, -box.y);
      cropped.dataset.page = '2';
      cropped.dataset.fullHeight = String(off.height);
      off.width = off.height = 0;
      const size = cropped.width * cropped.height;
      if (size <= 500_000) {
        while (this.painted.size >= 3 || this.pixels + size > 500_000) {
          const [oldest, old] = this.painted.entries().next().value!;
          this.painted.delete(oldest);
          this.pixels -= old.width * old.height;
        }
        this.painted.set(key, cropped);
        this.pixels += size;
      }
      return this.reveal(cropped, lang, paper, beamer);
    } catch { return false; }
    finally {
      if (this.version === version) {
        this.render = undefined;
        void this.loading?.destroy().catch(() => {});
        this.loading = undefined;
      }
    }
  }

  destroy(): void {
    window.removeEventListener('resize', this.reposition);
    this.slip.remove();
    this.hide();
    this.clear();
  }
}
