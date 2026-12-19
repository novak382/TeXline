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
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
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
  private readonly slip = document.createElement('aside');
  private readonly title = document.createElement('span');
  private readonly close = document.createElement('button');
  private readonly canvas = document.createElement('canvas');
  private loading?: PDFDocumentLoadingTask;
  private render?: RenderTask;
  private version = 0;

  constructor(private readonly dismiss: () => void) {
    this.slip.className = 'tex-preview-lens';
    this.slip.hidden = true;
    this.close.type = 'button';
    this.close.textContent = '×';
    this.close.addEventListener('click', dismiss);
    const header = document.createElement('header');
    header.append(this.title, this.close);
    this.slip.append(header, this.canvas);
    document.body.append(this.slip);
  }

  hide(): void {
    ++this.version;
    this.render?.cancel();
    this.render = undefined;
    void this.loading?.destroy().catch(() => {});
    this.loading = undefined;
    this.slip.hidden = true;
    this.canvas.width = this.canvas.height = 0;
  }

  async show(path: string, beamer: boolean, lang: 'zh' | 'en', paper: PdfPaperColor): Promise<boolean> {
    this.hide();
    const version = this.version;
    try {
      const { openAuthenticPdfTask, computeCappedRenderDpr } = await import('./pdfViewer');
      if (version !== this.version) return false;
      const task = this.loading = openAuthenticPdfTask(path, true);
      const pdf = await task.promise;
      if (version !== this.version || pdf.numPages < 2) return false;
      const page = await pdf.getPage(2);
      if (version !== this.version) return false;
      const scale = 1.5;
      const css = page.getViewport({ scale });
      const dpr = computeCappedRenderDpr(css.width, css.height, Math.max(2, window.devicePixelRatio));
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
      this.canvas.width = box.width;
      this.canvas.height = box.height;
      this.canvas.style.width = `${box.width / dpr}px`;
      this.canvas.getContext('2d')!.drawImage(off, -box.x, -box.y);
      this.canvas.dataset.page = '2';
      this.canvas.dataset.fullHeight = String(off.height);
      off.width = off.height = 0;
      this.slip.dataset.paper = paper;
      this.title.textContent = tr(lang, 'previewLens');
      this.close.setAttribute('aria-label', lang === 'zh' ? '关闭' : 'Close');
      this.slip.hidden = false;
      return true;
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
    this.hide();
    this.close.removeEventListener('click', this.dismiss);
    this.slip.remove();
  }
}
