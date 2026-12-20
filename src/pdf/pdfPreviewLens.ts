import type { PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import type { PdfPaperColor } from '../bridge/nativeBridge';
import { tr } from '../ui/i18n';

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

export class PdfPreviewLens {
  private readonly content = document.createElement('div');
  private readonly lines = document.createElement('span');
  private readonly typeset = document.createElement('button');
  private first = 0;
  private last = 0;
  private anchor?: () => { top: number; bottom: number; left: number; right: number } | null;
  private dragged = false;

  context(first: number, last: number, anchor: NonNullable<PdfPreviewLens['anchor']>): void {
    this.first = first;
    this.last = last;
    this.anchor = anchor;
  }

  private lang: 'zh' | 'en' = 'zh';
  private readonly mark = document.createElement('span');
  private motion?: Animation;
  private previousX?: number;
  private phaseTimer?: number;
  private placementFrame = 0;
  private lastFormula?: string;

  private get motionAllowed(): boolean {
    return !document.documentElement.classList.contains('reduce-motion') &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private present(node: HTMLElement, lang: 'zh' | 'en', paper: PdfPaperColor, draft: boolean): void {
    const { slip, content } = this;
    const entering = slip.hidden || slip.dataset.closing === 'true';
    const previous = entering ? null : slip.getBoundingClientRect();
    const changed = !entering && this.hasDraft !== draft;
    this.motion?.cancel();
    this.motion = undefined;
    delete slip.dataset.closing;
    slip.inert = false;
    if (draft && this.canvas.width * this.canvas.height > 500_000) this.canvas.width = this.canvas.height = 0;
    this.lang = lang;
    slip.dataset.paper = paper;
    slip.dataset.mode = draft ? 'draft' : 'tex';
    this.title.textContent = tr(lang, draft ? 'previewDraft' : 'previewLens');
    this.typeset.hidden = !draft;
    this.typeset.textContent = tr(lang, 'previewTypeset');
    this.typeset.title = tr(lang, 'previewTypeset') + ' · Alt+P';
    this.busy(false);
    const range = this.first === this.last ? String(this.first) : this.first + '–' + this.last;
    this.lines.textContent = this.first ? (lang === 'zh' ? '第 ' + range + ' 行' : 'L' + range) : '';
    this.close.setAttribute('aria-label', tr(lang, 'diagClose'));
    this.close.title = tr(lang, 'diagClose') + ' · Esc';
    content.replaceChildren(node);
    content.scrollTop = content.scrollLeft = 0;
    slip.hidden = false;
    if (entering) this.previousX = undefined;
    this.avoidCaret();
    if (!this.motionAllowed) return;
    const easing = 'cubic-bezier(.18,.82,.24,1)';
    if (!previous) {
      const dy = slip.dataset.side === 'above' ? 7 : -7;
      this.motion = slip.animate([{opacity: 0, transform: 'translateY(' + dy + 'px) scale(.975)'},
        {opacity: 1, transform: 'none'}], {duration: 165, easing});
    } else {
      const next = slip.getBoundingClientRect();
      // Resize only the isolated floating panel. Never stretch a TeX glyph.
      const dx = previous.left - next.left, dy = previous.top - next.top;
      if (Math.abs(dx) + Math.abs(dy) < 160 &&
          Math.abs(previous.width - next.width) + Math.abs(previous.height - next.height) > 2) {
        this.motion = slip.animate([
          {width: previous.width + 'px', height: previous.height + 'px', transform: 'translate(' + dx + 'px,' + dy + 'px)'},
          {width: next.width + 'px', height: next.height + 'px', transform: 'none'},
        ], {duration: changed ? 190 : 130, easing});
      }
      if (changed) node.animate([{opacity: .35, transform: 'translateY(3px)'}, {opacity: 1, transform: 'none'}],
        {duration: 155, easing});
    }
  }

  private readonly reposition = () => this.followCaret();

  followCaret(): void {
    if (!this.visible || this.placementFrame) return;
    this.placementFrame = requestAnimationFrame(() => {
      this.placementFrame = 0;
      if (!this.visible) return;
      const pos = this.anchor?.();
      if (!this.dragged && (!pos || pos.bottom < 0 || pos.top > innerHeight)) this.dismiss();
      else this.avoidCaret();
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
    const above = cursor.bottom + height + 50 > window.innerHeight && cursor.top > window.innerHeight - cursor.bottom;
    const x = this.previousX ?? (cursor.left - Math.min(width * .32, 130));
    const y = above ? cursor.top - height - 14 : cursor.bottom + 14;
    this.place(x, y);
    this.previousX = slip.offsetLeft;
    slip.dataset.side = above ? 'above' : 'below';
    slip.style.transformOrigin = Math.max(8, Math.min(width - 8, cursor.left - slip.offsetLeft)) + 'px ' + (above ? 'bottom' : 'top');
  }

  private place(x: number, y: number): void {
    this.slip.style.left = Math.round(Math.max(10, Math.min(x, window.innerWidth - this.slip.offsetWidth - 10))) + 'px';
    this.slip.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - this.slip.offsetHeight - 34))) + 'px';
    this.slip.style.right = this.slip.style.bottom = 'auto';
  }

  async draft(formula: string, display: boolean, lang: 'zh' | 'en', paper: PdfPaperColor, manual = false): Promise<boolean> {
    this.invalidate();
    if (manual && this.hasDraft && formula === this.lastFormula && this.lang === lang &&
        this.slip.dataset.paper === paper && !this.typeset.disabled &&
        this.title.textContent === tr(lang, 'previewDraft')) {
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
      k.render(formula, body, { displayMode: display, throwOnError: true, trust: false,
        strict: false, maxExpand: 500, maxSize: 16, macros: getMergedKatexMacros() });
      this.lastFormula = formula;
      this.present(body, lang, paper, true);
      return true;
    } catch { return false; }
  }
  private readonly slip = document.createElement('aside');
  private readonly title = document.createElement('span');
  private readonly close = document.createElement('button');
  private canvas = document.createElement('canvas');
  // Only cropped results, bounded by both count and pixels. Preview paths
  // are unique per worker and can only be reached through the fragment LRU.
  private readonly painted = new Map<string, HTMLCanvasElement>();
  private pixels = 0;

  clear(): void {
    this.lastFormula = undefined;
    this.painted.clear();
    this.pixels = 0;
    this.anchor = undefined;
    this.dragged = false;
    this.slip.removeAttribute('style');
    this.slip.classList.remove('above');
    this.motion?.cancel();
    this.slip.hidden = true;
    this.content.replaceChildren();
    this.canvas.width = this.canvas.height = 0;
  }

  private reveal(canvas: HTMLCanvasElement, lang: 'zh' | 'en', paper: PdfPaperColor): boolean {

    this.canvas = canvas;
    this.present(canvas, lang, paper, false);
    return true;
  }
  private loading?: PDFDocumentLoadingTask;
  private render?: RenderTask;
  private version = 0;

  constructor(private readonly dismiss: () => void, typeset: () => void) {
    this.slip.className = 'tex-preview-lens';
    this.mark.className = 'preview-mark';
    this.mark.setAttribute('aria-hidden', 'true');
    this.mark.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"><path d="M2 15C7 15 7 5 12 5s5 10 10 10"/><path d="M2 10c5 0 5 9 10 9s5-9 10-9"/><path d="M2 13c5 0 6-4 10-4s5 4 10 4"/></svg>';
    this.title.className = 'preview-title';
    this.title.setAttribute('role', 'status');
    window.addEventListener('resize', this.reposition);
    this.slip.hidden = true;
    this.close.type = 'button';
    this.close.textContent = '×';
    this.close.addEventListener('click', dismiss);
    const header = document.createElement('header');
    this.lines.className = 'preview-lines';
    this.content.className = 'preview-content';
    this.typeset.type = 'button';
    this.typeset.className = 'preview-typeset';
    this.typeset.addEventListener('click', typeset);
    header.addEventListener('mousedown', e => { if (e.button === 0) e.preventDefault(); });
    header.append(this.mark, this.title, this.lines, this.typeset, this.close);
    header.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.target === this.close || e.target === this.typeset) return;
      e.preventDefault();
      this.motion?.cancel();
      const dx = e.clientX - this.slip.offsetLeft, dy = e.clientY - this.slip.offsetTop;
      header.setPointerCapture(e.pointerId);
      header.onpointermove = event => {
        this.dragged = true;
        this.place(event.clientX - dx, event.clientY - dy);
      };
      header.onlostpointercapture = () => { header.onpointermove = null; };
    });
    this.slip.append(header, this.content);
    document.body.append(this.slip);
  }

  waitForTex(lang: 'zh' | 'en', paper: PdfPaperColor): void {
    if (!this.hasDraft) {
      const placeholder = document.createElement('div');
      placeholder.className = 'preview-placeholder';
      this.present(placeholder, lang, paper, false);
      this.slip.dataset.mode = 'waiting';
      this.title.textContent = tr(lang, 'previewPreparing');
    }
  }

  phase(key: 'previewPreparing' | 'previewWaiting' | 'previewDrawing'): void {
    if (this.slip.hidden || this.slip.inert || !this.typeset.disabled) return;
    window.clearTimeout(this.phaseTimer);
    this.title.textContent = tr(this.lang, key);
  }

  busy(waiting: boolean): void {
    window.clearTimeout(this.phaseTimer);
    this.typeset.disabled = waiting;
    this.slip.setAttribute('aria-busy', String(waiting));
    if (waiting) {
      // Do not flash a loader for a painted cache hit.
      this.phaseTimer = window.setTimeout(() => this.phase('previewPreparing'), 110);
    } else if (this.slip.dataset.mode === 'waiting') this.hide();
  }

  failed(): void {
    if (this.slip.hidden || this.slip.inert) return;
    this.slip.dataset.mode = this.hasDraft ? 'draft' : 'error';
    this.busy(false);
    this.title.textContent = tr(this.lang, 'previewFailed');
    this.typeset.hidden = false;
    this.typeset.textContent = tr(this.lang, 'previewRetry');
    this.content.querySelector('.preview-placeholder')?.remove();
    this.avoidCaret();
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
    this.invalidate();
    this.lastFormula = undefined;
    if (this.placementFrame) cancelAnimationFrame(this.placementFrame);
    this.placementFrame = 0;
    const { slip } = this;
    if (slip.hidden || slip.inert) return;
    this.motion?.cancel();
    slip.inert = true;
    slip.dataset.closing = 'true';
    slip.setAttribute('aria-busy', 'false');
    const finish = () => {
      slip.hidden = true;
      this.content.replaceChildren();
      if (this.canvas.width * this.canvas.height > 500_000) this.canvas.width = this.canvas.height = 0;
    };
    if (!this.motionAllowed || !slip.isConnected) { finish(); return; }
    const exit = this.motion = slip.animate([{opacity: 1}, {opacity: 0, transform: 'scale(.985)'}],
      {duration: 105, easing: 'ease-in'});
    exit.onfinish = () => { if (exit === this.motion && slip.inert) finish(); };
  }

  async show(path: string, beamer: boolean, lang: 'zh' | 'en', paper: PdfPaperColor): Promise<boolean> {
    this.invalidate();
    const version = this.version;
    const key = JSON.stringify([path, beamer, window.devicePixelRatio]);
    const hit = this.painted.get(key);
    if (hit) {
      this.painted.delete(key);
      this.painted.set(key, hit);
      return this.reveal(hit, lang, paper);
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
      const box = computeInkedCropBounds(ctx.getImageData(0, 0, off.width, off.height).data, off.width, off.height,
        { beamer, padding: 18 * dpr });
      if (!box) return false;
      const cropped = document.createElement('canvas');
      cropped.width = box.width;
      cropped.height = box.height;
      cropped.style.width = `${box.width / dpr}px`;
      cropped.getContext('2d')!.drawImage(off, -box.x, -box.y);
      cropped.dataset.page = '2';
      cropped.dataset.fullHeight = String(off.height);
      off.width = off.height = 0;
      const size = box.width * box.height;
      if (size <= 500_000) {
        while (this.painted.size >= 3 || this.pixels + size > 500_000) {
          const [oldest, old] = this.painted.entries().next().value!;
          this.painted.delete(oldest);
          this.pixels -= old.width * old.height;
        }
        this.painted.set(key, cropped);
        this.pixels += size;
      }
      return this.reveal(cropped, lang, paper);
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
    this.motion?.cancel();
    this.clear();
    this.close.removeEventListener('click', this.dismiss);
  }
}
