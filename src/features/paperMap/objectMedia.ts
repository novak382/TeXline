import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath, IS_MACOS, normalizePathForCompare as key } from '../../bridge/platform';
import { tr } from '../../ui/i18n';
import type { ContentOptions, PaperNode } from './types';
import { bitmapInfo, imageChoices } from './objectImages';

type Box = { width: number; height: number };
const MAX_FILE = 8 * 1024 * 1024;

function decode(base64: string): Uint8Array<ArrayBuffer> {
  const native = Uint8Array as typeof Uint8Array & { fromBase64?(s: string): Uint8Array<ArrayBuffer> };
  if (native.fromBase64) return native.fromBase64(base64);
  const text = atob(base64);
  const data = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
  return data;
}

function fit(w: number, h: number, target: Box): Box {
  const scale = Math.min(target.width / w, target.height / h);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Keep cancellation cheap when the user scrubs through several nearby figures.
const queue = new Set<() => void>();
let running = 0;
export function enqueue(signal: AbortSignal, run: () => Promise<void>): boolean {
  if (signal.aborted || queue.size >= 48) return false;
  const cancel = () => queue.delete(start);
  const start = () => {
    cancel();
    signal.removeEventListener('abort', cancel);
    running++;
    void run().catch(() => {}).finally(() => {
      running--;
      queue.values().next().value?.();
    });
  };
  if (running < 2) start();
  else {
    queue.add(start);
    signal.addEventListener('abort', cancel, { once: true });
  }
  return true;
}

async function readAsset(node: PaperNode, opts: ContentOptions, name: string, signal: AbortSignal) {
  const mac = IS_MACOS && bridge.transport === 'webkit';
  if (!mac && bridge.transport !== 'webview2') return;
  const root = dirnamePath(opts.rootPath || node.filePath).replace(/\\/g, '/');
  if (!(mac ? /^\/[^/]/.test(root) : /^[a-z]:\//i.test(root)) || root.split('/').includes('..')) return;
  const base = root.endsWith('/') ? root : root + '/';
  const dir = dirnamePath(node.filePath).replace(/\\/g, '/');
  const rel = key(dir).startsWith(key(base)) ? dir.slice(base.length) : '';
  let choices = imageChoices(name, opts.graphicsPaths || [], rel);
  if (choices.length > 1 && (!/\.[^./]+$/.test(name) || opts.graphicsPaths?.length)) {
    signal.throwIfAborted();
    const stats = await bridge.invoke('file.statMany', { paths: choices.map(path => base + path) });
    signal.throwIfAborted();
    if (stats.length !== choices.length) return;
    choices = choices.filter((_, i) => stats[i]?.exists);
    if (choices.length !== 1) return;
  }
  for (const relPath of choices) {
    signal.throwIfAborted();
    const file = await bridge.invoke('collab.readFileBase64', { docDir: root, relPath });
    signal.throwIfAborted();
    if (!file?.ok || !file.bytesBase64) continue;
    if (!file.size || file.size > MAX_FILE || file.bytesBase64.length > Math.ceil(MAX_FILE / 3) * 4) return;
    const data = decode(file.bytesBase64);
    if (file.size !== data.length) return;
    return { data, relPath, path:root+'/'+relPath };
  }
}

async function pdfThumbnail(data: Uint8Array<ArrayBuffer>, target: Box, signal: AbortSignal, pageNumber: number, path:string) {
  if (String.fromCharCode(...data.subarray(0, 5)) !== '%PDF-') return;
  const { renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
  const backend=bridge.nativePreview?await import('../../pdf/nativePreview'):await import('../../pdf/pdfCompatibility');
  signal.throwIfAborted();
  const task = 'openTask' in backend?backend.openTask(path):backend.getDocument({
    data, cMapUrl: new URL('/pdfjs/cmaps/', location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href,
    useSystemFonts: false, disableFontFace: false, isEvalSupported: false, useWorkerFetch: false,
    maxImageSize: 16 * 1024 * 1024, canvasMaxAreaInBytes: 8 * 1024 * 1024,
  });
  let disposed = false;
  const close = () => {
    if (disposed) return;
    disposed = true;
    void task.destroy().catch(() => {});
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    const doc = await task.promise;
    signal.throwIfAborted();
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) return;
    const page = await doc.getPage(pageNumber);
    signal.throwIfAborted();
    const { width, height } = page.getViewport({ scale: 1 });
    const scale = Math.min(target.width / width, target.height / height) / Math.max(1, window.devicePixelRatio);
    if (!Number.isFinite(scale) || scale <= 0) return;
    return await renderPdfPageToCanvas(page, scale, signal, true);
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

function draw(source: CanvasImageSource, size: Box) {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) { canvas.width = canvas.height = 0; return; }
  try {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, size.width, size.height);
    return canvas;
  } catch { canvas.width = canvas.height = 0; }
}

async function svgThumbnail(data: Uint8Array<ArrayBuffer>, target: Box, signal: AbortSignal) {
  if (data.length > 1024 * 1024) return;
  const xml = new TextDecoder().decode(data);
  if (!/<svg\b/i.test(xml) || /<!ENTITY|<(?:script|foreignObject|animate\w*|set|image)\b|@import|(?:href\s*=\s*['"]|url\s*\(\s*['"]?)(?!#)/i.test(xml)) return;
  // Load exclusively as an image, never mount the supplied XML as DOM.
  const url = URL.createObjectURL(new Blob([data], { type: 'image/svg+xml' }));
  const img = new Image();
  const stop = () => img.removeAttribute('src');
  signal.addEventListener('abort', stop, { once: true });
  try {
    img.src = url;
    await img.decode();
    signal.throwIfAborted();
    if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 16 * 1024 * 1024) return;
    return draw(img, fit(img.naturalWidth, img.naturalHeight, target));
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    URL.revokeObjectURL(url);
  }
}

async function rasterThumbnail(data: Uint8Array<ArrayBuffer>, target: Box, signal: AbortSignal) {
  const info = bitmapInfo(data);
  if (!info) return;
  const size = fit(info.width, info.height, target);
  const bitmap = await createImageBitmap(new Blob([data], { type: info.mime }), {
    resizeWidth: Math.min(info.width, size.width), resizeHeight: Math.min(info.height, size.height),
    resizeQuality: 'high',
  });
  try {
    signal.throwIfAborted();
    return draw(bitmap, fit(bitmap.width, bitmap.height, target));
  } finally { bitmap.close(); }
}

export function fillFigure(frame: HTMLElement, name: string, node: PaperNode, opts: ContentOptions,
                           signal: AbortSignal, box: Box, page = 1) {
  const file = name.split(/[\\/]/).pop() || name;
  frame.textContent = file;
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio));
  const target = { width: box.width * dpr, height: box.height * dpr };
  enqueue(signal, async () => {
    const asset = await readAsset(node, opts, name, signal);
    if (!asset || signal.aborted) return;
    const type = /\.pdf$/i.test(asset.relPath) ? pdfThumbnail : /\.svg$/i.test(asset.relPath) ? svgThumbnail : rasterThumbnail;
    const canvas = await type(asset.data, target, signal, page, asset.path);
    if (!canvas) return;
    if (signal.aborted) { canvas.width = canvas.height = 0; return; }
    canvas.setAttribute('role', 'img');
    if (type === pdfThumbnail) canvas.dataset.page = String(page);
    canvas.setAttribute('aria-label', tr(opts.lang, 'map.preview.image', { name: file }));
    frame.replaceChildren(canvas);
  });
}
