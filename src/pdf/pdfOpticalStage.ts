export interface DiffBand {
  yFrac: number;
  hFrac: number;
  xFrac: number;
  wFrac: number;
}

export interface PageDiffReport {
  hasChanges: boolean;
  changedRatio: number;
  changedBands: DiffBand[];
}

export interface OpticalBuildDelta {
  hasPrevBuild: boolean;
  prevNumPages: number;
  curNumPages: number;
  pageDelta: number;
  changedPages: number[];
}

type Pixels = Uint8ClampedArray;

type DiffOptions = {
  lumaThreshold?: number;
  minChangedPixelsPerRow?: number;
  mergeGapRows?: number;
};

type Box = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

function validPair(a: Pixels, b: Pixels, w: number, h: number): boolean {
  return Number.isSafeInteger(w) && w > 0 &&
    Number.isSafeInteger(h) && h > 0 &&
    a.length === b.length && a.length === w * h * 4;
}

// Integer thousandths preserve the strict luminance threshold.
function luma(p: Pixels, i: number): number {
  return 299 * p[i]! + 587 * p[i + 1]! + 114 * p[i + 2]!;
}

function extend(a: Box, b: Box): void {
  a.left = Math.min(a.left, b.left);
  a.right = Math.max(a.right, b.right);
  a.bottom = b.bottom;
}

export function analyzeRgbaDiff(
  oldData: Uint8ClampedArray,
  newData: Uint8ClampedArray,
  width: number,
  height: number,
  opts: DiffOptions = {}
): PageDiffReport {
  if (!validPair(oldData, newData, width, height)) {
    return {
      hasChanges: true,
      changedRatio: 1,
      changedBands: [{ xFrac: 0, yFrac: 0, wFrac: 1, hFrac: 1 }]
    };
  }

  const cutoff = 1000 * Math.max(0, opts.lumaThreshold ?? 24);
  const min = Math.max(
    1,
    opts.minChangedPixelsPerRow ?? Math.max(3, Math.floor(width * 0.004))
  );
  const gap = Math.max(
    0,
    opts.mergeGapRows ?? Math.max(4, Math.round(height * 0.012))
  );
  const pad = Math.max(1, Math.round(width * 0.006));

  const boxes: Box[] = [];
  let changed = 0;
  let i = 0;

  for (let y = 0; y < height; y++) {
    let left = width;
    let right = 0;
    let hits = 0;

    for (let x = 0; x < width; x++, i += 4) {
      if (Math.abs(luma(oldData, i) - luma(newData, i)) <= cutoff) {
        continue;
      }

      if (hits++ === 0) left = x;
      right = x + 1;
    }

    if (hits < min) continue;

    changed += hits;

    // Coordinates are half-open, including the final changed pixel.
    const row = { left, right, top: y, bottom: y + 1 };
    const last = boxes.at(-1);

    if (last && y - last.bottom <= gap) {
      extend(last, row);
      continue;
    }

    boxes.push(row);

    // Bound working storage as well as the final DOM band count.
    if (boxes.length > 18) {
      let best = 1;
      let distance = Infinity;

      for (let j = 1; j < boxes.length; j++) {
        const d = boxes[j]!.top - boxes[j - 1]!.bottom;
        if (d < distance) {
          distance = d;
          best = j;
        }
      }

      extend(boxes[best - 1]!, boxes[best]!);
      boxes.splice(best, 1);
    }
  }

  const changedBands = boxes.map(b => {
    const x = Math.max(0, b.left - pad);
    const r = Math.min(width, b.right + pad);

    return {
      xFrac: x / width,
      wFrac: (r - x) / width,
      yFrac: b.top / height,
      hFrac: (b.bottom - b.top) / height
    };
  });

  return {
    hasChanges: changed > 0,
    changedRatio: changed / (width * height),
    changedBands
  };
}

type OnionOptions = {
  lumaThreshold?: number;
  nightMode?: boolean;
};

// Pack through byte views so the palette works on either byte order.
// Entries 0..255 are neutral, 256..511 removed, 512..767 added.
function palette(night: boolean): Int32Array {
  const paper = night ? [17, 20, 27] : [255, 255, 255];

  // Recede unchanged prose into serene archival tracing-paper graphite so
  // deleted (rose) and added (sapphire) ink lift cleanly off the page.
  const inks = night
    ? [[126, 126, 126], [248, 113, 113], [96, 165, 250]]
    : [[146, 146, 146], [220, 38, 38], [37, 99, 235]];

  const rgba = new Uint8ClampedArray(3 * 256 * 4);
  let i = 0;

  for (const ink of inks) {
    for (let k = 0; k <= 255; k++) {
      for (let c = 0; c < 3; c++) {
        rgba[i++] = paper[c]! + (ink[c]! - paper[c]!) * k / 255;
      }
      rgba[i++] = 255;
    }
  }

  return new Int32Array(rgba.buffer);
}

const lightPalette = palette(false);
const darkPalette = palette(true);

function words(data: Pixels): Int32Array {
  const bytes = data.byteOffset % 4 ? data.slice() : data;
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

// The canvas path reuses current ImageData. Each pixel is read before
// overwriting it. The exported pure helper always allocates its own output.
function paintOnion(
  a: Pixels,
  b: Pixels,
  out: Pixels,
  opts: OnionOptions
): void {
  const lut = opts.nightMode ? darkPalette : lightPalette;
  const cutoff = 1000 * Math.max(0, opts.lumaThreshold ?? 24);

  const dst = words(out);
  const old = words(a);
  const cur = words(b);
  const white = lut[0]!;

  let lastOld = -1;
  let lastCur = -1;
  let lastTint = white;

  for (let p = 0, count = dst.length; p < count; p++) {
    // Opaque white dominates typical typeset pages.
    while (p < count && (old[p]! & cur[p]!) === -1) {
      dst[p++] = white;
    }

    if (p === count) break;

    // Reuse repeated solid ink pairs without recomputing luminance.
    if (old[p] === lastOld && cur[p] === lastCur) {
      dst[p] = lastTint;
      continue;
    }

    lastOld = old[p]!;
    lastCur = cur[p]!;

    const after = lastCur === -1 ? 255000 : luma(b, 4 * p);
    const delta = after - (lastOld === -1 ? 255000 : luma(a, 4 * p));
    const diff = Math.abs(delta);

    const index = diff <= cutoff
      ? Math.round((255000 - after) / 1000)
      : (delta > 0 ? 256 : 512) + Math.round(diff / 1000);

    dst[p] = lastTint = lut[index]!;
  }
}

export function buildOnionDiffRgba(
  oldData: Uint8ClampedArray,
  newData: Uint8ClampedArray,
  width: number,
  height: number,
  opts: OnionOptions = {}
): Uint8ClampedArray {
  if (!validPair(oldData, newData, width, height)) {
    return new Uint8ClampedArray(0);
  }

  const out = new Uint8ClampedArray(newData.length);
  paintOnion(oldData, newData, out, opts);
  return out;
}

const MAX_SNAPSHOTS = 10;

type Page = {
  pageNum: number;
  canvas: HTMLCanvasElement;
  hydrated?: boolean;
};

type ViewPage = Page & {
  wrap: HTMLElement;
};

type StageOptions = {
  isReduceMotion?: () => boolean;
  isNightMode?: () => boolean;
  maxSnapshots?: number;
};

type CachedOnion = {
  gen: number;
  width: number;
  height: number;
  night: boolean;
  canvas: HTMLCanvasElement;
};

function ready(page: Page): boolean {
  return page.hydrated !== false &&
    page.canvas.width > 0 &&
    page.canvas.height > 0;
}

// Zero denotes intersection with the viewport.
function distance(el: HTMLElement): number {
  const win = el.ownerDocument.defaultView;
  const r = el.getBoundingClientRect();

  if (!win || !r.width || !r.height) return Infinity;

  return Math.max(
    0,
    -r.bottom,
    r.top - win.innerHeight,
    -r.right,
    r.left - win.innerWidth
  );
}

function release(canvas: HTMLCanvasElement): void {
  canvas.remove();
  canvas.width = canvas.height = 0;
}

function mount(node: HTMLElement, wrap: HTMLElement, name: string): void {
  node.className = name;
  node.setAttribute('aria-hidden', 'true');

  Object.assign(node.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none'
  });

  wrap.appendChild(node);
}

function clonePage(src: HTMLCanvasElement): HTMLCanvasElement | null {
  const canvas = src.ownerDocument.createElement('canvas');

  canvas.width = src.width;
  canvas.height = src.height;

  const ctx = canvas.getContext('2d');

  if (!ctx) {
    release(canvas);
    return null;
  }

  ctx.drawImage(src, 0, 0);
  return canvas;
}

// One reusable surface per comparison. Both images are sampled into the
// current page's coordinate system, including across zoom changes.
function samplePair(
  prev: HTMLCanvasElement,
  cur: HTMLCanvasElement,
  limit: number
) {
  const scale = Math.min(1, limit / Math.max(cur.width, cur.height));
  const canvas = cur.ownerDocument.createElement('canvas');

  const w = canvas.width = Math.max(1, Math.round(cur.width * scale));
  const h = canvas.height = Math.max(1, Math.round(cur.height * scale));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  if (!ctx) {
    release(canvas);
    return null;
  }

  const read = (src: HTMLCanvasElement) => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(src, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };

  try {
    return {
      canvas,
      ctx,
      before: read(prev).data,
      after: read(cur)
    };
  } catch {
    // A canvas without readback permission can still be blinked.
    release(canvas);
    return null;
  }
}

export class PdfOpticalStage {
  private readonly limit: number;
  private readonly opts: StageOptions;

  private path: string | null = null;
  private prev = 0;
  private cur = 0;
  private buildGen = 0;

  private blink = false;
  private onion = false;
  private split = false;
  private splitRatio = 0.5;

  private readonly changed = new Set<number>();
  private readonly reflows = new Set<number>();
  private readonly snapshots = new Map<number, HTMLCanvasElement>();
  private readonly onions = new Map<number, CachedOnion>();
  private readonly shown = new Map<number, HTMLCanvasElement>();
  private readonly splitRails = new Map<number, { rail: HTMLDivElement; cleanup: () => void }>();
  private readonly animations = new Map<number, () => void>();

  constructor(opts: StageOptions = {}) {
    this.opts = opts;

    const n = opts.maxSnapshots ?? MAX_SNAPSHOTS;

    this.limit = Number.isFinite(n)
      ? Math.min(MAX_SNAPSHOTS, Math.max(0, Math.floor(n)))
      : MAX_SNAPSHOTS;
  }

  capturePreviousBuild(
    pdfPath: string,
    pages: Page[],
    prevNumPages: number
  ): void {
    this.buildGen++;
    const normPath = pdfPath.toLowerCase();

    // Never associate outgoing document bitmaps with a different PDF.
    if (this.path !== null && this.path !== normPath) {
      this.clear();
      this.path = normPath;
      return;
    }

    // Prefer viewport proximity, then the previous generation's LRU order.
    const rank = new Map<number, number>();

    for (const n of this.snapshots.keys()) {
      rank.set(n, rank.size + 1);
    }

    this.releaseBuild();
    this.path = normPath;
    this.prev = this.cur = Math.max(0, Math.trunc(prevNumPages));

    if (!this.prev) this.blink = this.onion = false;
    if (!this.prev || !this.limit) return;

    // Rank source references before allocating any backing stores.
    const candidates = pages
      .filter(p => ready(p) && p.pageNum >= 1 && p.pageNum <= this.prev)
      .map(p => ({
        p,
        d: distance(p.canvas),
        rank: rank.get(p.pageNum) ?? 0
      }))
      .sort((a, b) => a.d - b.d || b.rank - a.rank);

    // Insert least preferred first. Reads promote entries to the MRU end.
    for (const { p } of candidates.slice(0, this.limit).reverse()) {
      if (this.snapshots.has(p.pageNum)) continue;

      const copy = clonePage(p.canvas);
      if (copy) this.snapshots.set(p.pageNum, copy);
    }
  }

  setCurrentPageCount(numPages: number): void {
    this.cur = Math.max(0, Math.trunc(numPages));

    for (const n of this.changed) {
      if (n > this.cur) this.changed.delete(n);
    }

    for (const n of this.reflows) {
      if (n > this.cur) this.reflows.delete(n);
    }

    for (const n of this.shown.keys()) {
      if (n > this.cur) this.hide(n);
    }

    for (const [n, cancel] of this.animations) {
      if (n > this.cur) cancel();
    }

    for (const n of this.onions.keys()) {
      if (n > this.cur) this.dropOnion(n);
    }
  }

  getBuildDelta(): OpticalBuildDelta {
    return {
      hasPrevBuild: this.prev > 0,
      prevNumPages: this.prev,
      curNumPages: this.cur,
      pageDelta: this.prev > 0 ? this.cur - this.prev : 0,
      changedPages: [...this.changed].sort((a, b) => a - b)
    };
  }

  hasReflow(): boolean {
    return this.reflows.size > 0;
  }

  isPageReflow(pageNum: number): boolean {
    return this.reflows.has(pageNum);
  }

  private static isReflowReport(report: PageDiffReport, pageDelta: number): boolean {
    if (!report.hasChanges) return false;
    let totalH = 0;
    for (const b of report.changedBands) totalH += b.hFrac;
    return totalH > 0.36 || report.changedRatio > 0.35 || (pageDelta !== 0 && totalH > 0.30);
  }

  hasSnapshotForPage(pageNum: number): boolean {
    return this.snapshots.has(pageNum);
  }

  private snapshot(n: number): HTMLCanvasElement | undefined {
    const image = this.snapshots.get(n);

    if (image) {
      this.snapshots.delete(n);
      this.snapshots.set(n, image);
    }

    return image;
  }

  onPageReloaded(
    meta: ViewPage,
    newCanvas: HTMLCanvasElement,
    isCompileReload: boolean
  ): PageDiffReport | null {
    const n = meta.pageNum;

    this.animations.get(n)?.();
    this.hide(n);
    this.dropOnion(n);

    const page = { ...meta, canvas: newCanvas };
    if (!ready(page)) return null;

    const prev = isCompileReload && this.snapshot(n);
    let report: PageDiffReport | null = null;

    if (prev) {
      const pair = samplePair(prev, newCanvas, 480);

      if (pair) {
        const { canvas, before, after } = pair;

        report = analyzeRgbaDiff(
          before,
          after.data,
          canvas.width,
          canvas.height,
          { minChangedPixelsPerRow: 2, lumaThreshold: 22 }
        );

        release(canvas);

        if (report.hasChanges) this.changed.add(n);
        else this.changed.delete(n);

        if (PdfOpticalStage.isReflowReport(report, this.cur - this.prev)) this.reflows.add(n);
        else this.reflows.delete(n);

        if (!this.opts.isReduceMotion?.()) {
          this.reveal(page, prev, report);
        }
      }
    }

    // Restore active comparison mode synchronously, including after a zoom
    // or hydration reload that did not originate from a compilation.
    if (this.blink || this.onion || this.split) this.refresh(page);

    return report;
  }

  private reveal(
    page: ViewPage,
    prev: HTMLCanvasElement,
    report: PageDiffReport
  ): void {
    const { wrap, pageNum } = page;
    const doc = wrap.ownerDocument;
    const win = doc.defaultView;
    const { width: w, height: h } = wrap.getBoundingClientRect();

    if (!win || !w || !h) return;

    const night = this.opts.isNightMode?.() ?? false;
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const layer = doc.createElement('canvas');

    layer.width = Math.max(1, Math.round(w * dpr));
    layer.height = Math.max(1, Math.round(h * dpr));

    const ctx = layer.getContext('2d');

    if (!ctx) {
      release(layer);
      return;
    }

    // Draw immediately to avoid a one-frame flash of the new bitmap.
    ctx.scale(layer.width / w, layer.height / h);
    ctx.drawImage(prev, 0, 0, w, h);

    mount(layer, wrap, 'pdf-optical-reveal-canvas');

    const blooms: HTMLElement[] = [];
    const isReflow = PdfOpticalStage.isReflowReport(report, this.cur - this.prev);

    if (report.hasChanges && !isReflow && report.changedRatio < 0.72) {
      for (const b of report.changedBands) {
        const node = doc.createElement('span');

        mount(node, wrap, 'pdf-diff-bloom');

        Object.assign(node.style, {
          left: b.xFrac * 100 + '%',
          top: b.yFrac * 100 + '%',
          width: b.wFrac * 100 + '%',
          height: b.hFrac * 100 + '%',
          animationDelay: b.yFrac * 340 + 'ms'
        });

        blooms.push(node);
      }
    } else if (report.hasChanges && isReflow) {
      // Large vertical reflow (e.g. inserted figure or page break):
      // suppress noisy full-page blue rectangles and render a single crisp
      // insertion-horizon optical hairline right where reflow begins.
      const originY = report.changedBands[0]?.yFrac ?? 0.16;
      const horizon = doc.createElement('span');
      mount(horizon, wrap, 'pdf-reflow-horizon');
      Object.assign(horizon.style, {
        left: '7%',
        width: '86%',
        height: '2px',
        top: originY * 100 + '%',
        animationDelay: Math.round(originY * 320) + 'ms'
      });
      blooms.push(horizon);
    }

    let raf: number | undefined;
    let timer: number | undefined;

    const cancel = () => {
      if (raf !== undefined) win.cancelAnimationFrame(raf);
      if (timer !== undefined) win.clearTimeout(timer);

      if (layer.width) release(layer);

      for (const b of blooms) b.remove();

      this.animations.delete(pageNum);
    };

    this.animations.set(pageNum, cancel);

    const start = win.performance.now();
    const duration = report.hasChanges ? 440 : 300;
    const wakeH = report.hasChanges ? 36 : 22;

    const frame = (now: number) => {
      const t = Math.max(0, (now - start) / duration);

      if (t >= 1 || !layer.parentNode) {
        raf = undefined;
        release(layer);

        if (!blooms.length) cancel();
        return;
      }

      const f = 1 - (1 - t) ** 3;
      const y = f * h;
      const edgeFade = Math.min(1, t * 7.5) * Math.min(1, (1 - t) * 4.5);

      ctx.clearRect(0, 0, w, h);

      // Only the lower portion contains the previous build. Everything
      // above the optical curtain remains transparent over the live PDF canvas.
      if (f < 1) {
        const sy = f * prev.height;

        ctx.drawImage(
          prev,
          0, sy, prev.width, prev.height - sy,
          0, y, w, h - y
        );
      }

      // Atmospheric optical trailing veil with subtle sapphire-indigo dispersion
      const wake = ctx.createLinearGradient(0, y - wakeH, 0, y);
      const wakePeak = report.hasChanges ? (night ? 0.17 : 0.115) : (night ? 0.09 : 0.065);
      const wakeEdge = report.hasChanges ? (night ? 0.30 : 0.22) : (night ? 0.14 : 0.10);

      wake.addColorStop(0, 'rgba(59,130,246,0)');
      wake.addColorStop(0.58, `rgba(99,102,241,${(wakePeak * 0.55 * edgeFade).toFixed(3)})`);
      wake.addColorStop(0.88, `rgba(59,130,246,${(wakePeak * edgeFade).toFixed(3)})`);
      wake.addColorStop(1, `rgba(147,197,253,${(wakeEdge * edgeFade).toFixed(3)})`);

      ctx.fillStyle = wake;
      ctx.fillRect(0, y - wakeH, w, wakeH);

      // Subtle forward optical glow grazing just ahead of the curtain
      const aheadH = report.hasChanges ? 7 : 4;
      const ahead = ctx.createLinearGradient(0, y, 0, y + aheadH);
      ahead.addColorStop(0, `rgba(59,130,246,${((report.hasChanges ? 0.14 : 0.08) * edgeFade).toFixed(3)})`);
      ahead.addColorStop(1, 'rgba(59,130,246,0)');
      ctx.fillStyle = ahead;
      ctx.fillRect(0, y, w, aheadH);

      // Razor-thin specular aperture filament tapered gracefully to 0 at margins
      const beam = ctx.createLinearGradient(0, y, w, y);
      const aMid = ((report.hasChanges ? 0.72 : 0.42) * edgeFade).toFixed(3);
      const aCore = ((report.hasChanges ? 0.96 : 0.62) * edgeFade).toFixed(3);
      beam.addColorStop(0, 'rgba(59,130,246,0)');
      beam.addColorStop(0.10, `rgba(37,99,235,${aMid})`);
      beam.addColorStop(0.50, `rgba(224,242,254,${aCore})`);
      beam.addColorStop(0.90, `rgba(37,99,235,${aMid})`);
      beam.addColorStop(1, 'rgba(59,130,246,0)');

      ctx.fillStyle = beam;
      ctx.fillRect(0, y - 0.65, w, 1.3);

      raf = win.requestAnimationFrame(frame);
    };

    raf = win.requestAnimationFrame(frame);

    if (blooms.length) {
      timer = win.setTimeout(cancel, 1350);
    }
  }

  private dropOnion(n: number): void {
    const old = this.onions.get(n);
    if (!old) return;

    if (this.shown.get(n) === old.canvas) this.hide(n);

    release(old.canvas);
    this.onions.delete(n);
  }

  private onionFor(
    n: number,
    prev: HTMLCanvasElement,
    cur: HTMLCanvasElement
  ): HTMLCanvasElement | null {
    const { width, height } = cur;
    const night = this.opts.isNightMode?.() ?? false;
    const hit = this.onions.get(n);

    if (
      hit &&
      hit.gen === this.buildGen &&
      hit.width === width &&
      hit.height === height &&
      hit.night === night
    ) {
      return hit.canvas;
    }

    this.dropOnion(n);

    const pair = samplePair(prev, cur, 1200);
    if (!pair) return null;

    const { canvas, ctx, before, after } = pair;

    paintOnion(before, after.data, after.data, { nightMode: night });
    ctx.putImageData(after, 0, 0);

    this.onions.set(n, {
      gen: this.buildGen,
      width,
      height,
      night,
      canvas
    });

    return canvas;
  }

  private hideSplitRail(n: number): void {
    const entry = this.splitRails.get(n);
    if (!entry) return;
    entry.cleanup();
    entry.rail.remove();
    this.splitRails.delete(n);
  }

  private hide(n: number): void {
    const el = this.shown.get(n);
    if (el) {
      el.style.clipPath = '';
      el.remove();
    }
    this.shown.delete(n);
    this.hideSplitRail(n);
  }

  private applySplitClip(canvas: HTMLCanvasElement, rail?: HTMLDivElement): void {
    const pct = this.splitRatio * 100;
    canvas.style.clipPath = `inset(0 ${(100 - pct).toFixed(3)}% 0 0)`;
    if (rail) rail.style.left = `${pct.toFixed(3)}%`;
  }

  private mountSplitRail(n: number, wrap: HTMLElement): HTMLDivElement {
    const existing = this.splitRails.get(n);
    if (existing && existing.rail.parentNode === wrap) {
      existing.rail.style.left = `${(this.splitRatio * 100).toFixed(3)}%`;
      return existing.rail;
    }
    this.hideSplitRail(n);

    const doc = wrap.ownerDocument;
    const win = doc.defaultView;
    const rail = doc.createElement('div');
    rail.className = 'pdf-split-rail';
    rail.style.left = `${(this.splitRatio * 100).toFixed(3)}%`;

    const handle = doc.createElement('button');
    handle.type = 'button';
    handle.className = 'pdf-split-handle';
    handle.setAttribute('aria-label', 'Drag light-table split curtain');
    handle.innerHTML = `<svg viewBox="0 0 18 14" width="15" height="12" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.5L2.7 7l3.5 3.5"/><path d="M11.8 3.5L15.3 7l-3.5 3.5"/></svg>`;
    rail.appendChild(handle);

    let activePointerId: number | null = null;
    const updateFromClientX = (clientX: number) => {
      const r = wrap.getBoundingClientRect();
      if (r.width <= 1) return;
      const next = Math.max(0.04, Math.min(0.96, (clientX - r.left) / r.width));
      this.setSplitRatio(next);
    };

    const onDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      activePointerId = ev.pointerId;
      rail.classList.add('is-dragging');
      try { handle.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      updateFromClientX(ev.clientX);
    };
    const onMove = (ev: PointerEvent) => {
      if (activePointerId !== ev.pointerId) return;
      ev.preventDefault();
      updateFromClientX(ev.clientX);
    };
    const onUp = (ev: PointerEvent) => {
      if (activePointerId !== ev.pointerId) return;
      activePointerId = null;
      rail.classList.remove('is-dragging');
      try { handle.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    };

    handle.addEventListener('pointerdown', onDown);
    rail.addEventListener('pointerdown', onDown);
    if (win) {
      win.addEventListener('pointermove', onMove);
      win.addEventListener('pointerup', onUp);
      win.addEventListener('pointercancel', onUp);
    }

    const cleanup = () => {
      handle.removeEventListener('pointerdown', onDown);
      rail.removeEventListener('pointerdown', onDown);
      if (win) {
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onUp);
        win.removeEventListener('pointercancel', onUp);
      }
    };

    wrap.appendChild(rail);
    this.splitRails.set(n, { rail, cleanup });
    return rail;
  }

  private refresh(page: ViewPage): void {
    const { pageNum: n, wrap, canvas } = page;

    if (
      !ready(page) ||
      !this.snapshots.has(n) ||
      distance(wrap) > 0
    ) {
      this.hide(n);
      return;
    }

    const prev = this.snapshot(n)!;

    // Precedence: Blink (momentary) > Split Curtain > Onion-Skin Diff.
    if (this.blink) {
      if (prev === this.shown.get(n) && prev.parentNode === wrap && prev.className === 'pdf-lighttable-overlay') {
        prev.style.clipPath = '';
        this.hideSplitRail(n);
        return;
      }
      this.hide(n);
      prev.style.clipPath = '';
      mount(prev, wrap, 'pdf-lighttable-overlay');
      this.shown.set(n, prev);
      return;
    }

    if (this.split) {
      const same = prev === this.shown.get(n) && prev.parentNode === wrap && prev.className === 'pdf-split-prev-canvas';
      if (!same) {
        this.hide(n);
        mount(prev, wrap, 'pdf-split-prev-canvas');
        this.shown.set(n, prev);
      }
      const rail = this.mountSplitRail(n, wrap);
      this.applySplitClip(prev, rail);
      return;
    }

    const overlay = this.onionFor(n, prev, canvas);

    if (!overlay) {
      this.hide(n);
      return;
    }

    if (overlay === this.shown.get(n) && overlay.parentNode === wrap && overlay.className === 'pdf-onion-overlay') {
      return;
    }

    this.hide(n);

    mount(overlay, wrap, 'pdf-onion-overlay');

    this.shown.set(n, overlay);
  }

  setBlinkMode(active: boolean, pages: ViewPage[]): boolean {
    this.blink = active && this.prev > 0;

    this.cancelTransientAnimations();
    this.syncActiveOverlays(pages);

    return this.blink;
  }

  setOnionDiffMode(active: boolean, pages: ViewPage[]): boolean {
    this.onion = active && this.prev > 0;
    if (this.onion) this.split = false;

    this.cancelTransientAnimations();
    this.syncActiveOverlays(pages);

    return this.onion;
  }

  setSplitCompareMode(active: boolean, pages: ViewPage[], initialRatio?: number): boolean {
    this.split = active && this.prev > 0;
    if (this.split) {
      this.onion = false;
      if (typeof initialRatio === 'number' && Number.isFinite(initialRatio)) {
        this.splitRatio = Math.max(0.04, Math.min(0.96, initialRatio));
      }
    }

    this.cancelTransientAnimations();
    this.syncActiveOverlays(pages);

    return this.split;
  }

  setSplitRatio(ratio: number): void {
    const next = Math.max(0.04, Math.min(0.96, ratio));
    this.splitRatio = next;
    if (!this.split) return;
    for (const [n, canvas] of this.shown) {
      const rail = this.splitRails.get(n)?.rail;
      this.applySplitClip(canvas, rail);
    }
  }

  getSplitRatio(): number {
    return this.splitRatio;
  }

  syncActiveOverlays(pages: ViewPage[]): void {
    const seen = new Set<number>();

    // Blink takes temporary precedence. Releasing it restores Split or Onion-Skin.
    if (this.blink || this.split || this.onion) {
      for (const page of pages) {
        if (!this.snapshots.has(page.pageNum)) continue;

        seen.add(page.pageNum);
        this.refresh(page);
      }
    }

    for (const n of this.shown.keys()) {
      if (!seen.has(n)) this.hide(n);
    }
  }

  cancelTransientAnimations(): void {
    for (const cancel of this.animations.values()) cancel();
  }

  private releaseBuild(): void {
    this.cancelTransientAnimations();

    for (const n of [...this.shown.keys()]) this.hide(n);
    for (const n of [...this.splitRails.keys()]) this.hideSplitRail(n);
    for (const n of [...this.onions.keys()]) this.dropOnion(n);

    for (const image of this.snapshots.values()) release(image);

    this.snapshots.clear();
    this.changed.clear();
    this.reflows.clear();
  }

  clear(): void {
    this.releaseBuild();

    this.path = null;
    this.prev = this.cur = 0;
    this.blink = this.onion = this.split = false;
  }

  destroy(): void {
    this.clear();
  }
}
