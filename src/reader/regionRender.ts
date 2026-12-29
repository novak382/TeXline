import { AnnotationMode, PermissionFlag, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import type { PdfViewerController } from '../pdf/pdfViewer';
import { printPages, regionRaster, type RegionBox } from './regionGeometry';

const cancelled = () => new DOMException('Cancelled', 'AbortError');
const failure = () => Error('readerRegion.failed');

function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(failure()), 'image/png'));
}

async function raster(page: PDFPageProxy, degrees: number, box: RegionBox, dpi: number,
    signal: AbortSignal, preview?: HTMLCanvasElement, intent: 'display'|'print' = 'print') {
  const rotation = ((page.rotate + degrees) % 360 + 360) % 360;
  const base = page.getViewport({scale:1, rotation});
  const plan = regionRaster(base.width,base.height,box,dpi);
  // Both crop and print use the original PDF vector display list, never a screenshot
  // of the zoomed viewer. PDF.js accounts for /UserUnit and nonzero crop origins.
  const canvas = document.createElement('canvas');
  canvas.width = plan.width;
  canvas.height = plan.height;
  try {
    const ctx = canvas.getContext('2d', {alpha:false});
    if (!ctx) throw failure();
    signal.throwIfAborted();
    const task = page.render({
      canvasContext:ctx,
      viewport:page.getViewport({scale:plan.scale,rotation}),
      transform:[1,0,0,1,-plan.left,-plan.top],
      intent,
      annotationMode:AnnotationMode.ENABLE_STORAGE,
      background:'#fff',
    });
    const stop = () => task.cancel();
    signal.addEventListener('abort',stop,{once:true});
    try { await task.promise; }
    catch (error) { signal.throwIfAborted(); throw error; }
    finally { signal.removeEventListener('abort',stop); }
    signal.throwIfAborted();
    if (preview) {
      const ratio = Math.min(1,640/canvas.width,192/canvas.height);
      preview.width = Math.max(1,Math.round(canvas.width*ratio));
      preview.height = Math.max(1,Math.round(canvas.height*ratio));
      const thumbnail = preview.getContext('2d',{alpha:false});
      if (!thumbnail) throw failure();
      thumbnail.imageSmoothingQuality = 'high';
      thumbnail.drawImage(canvas,0,0,preview.width,preview.height);
    }
    const blob = await png(canvas);
    signal.throwIfAborted();
    return { blob, width:plan.width, height:plan.height, widthPt:base.width, heightPt:base.height };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function capturePage(doc: PDFDocumentProxy, number: number, degrees: number, box: RegionBox,
    signal: AbortSignal, preview?: HTMLCanvasElement) {
  signal.throwIfAborted();
  const permissions = await doc.getPermissions();
  if (permissions && !permissions.includes(PermissionFlag.COPY)) throw Error('readerRegion.denied');
  signal.throwIfAborted();
  return raster(await doc.getPage(number),degrees,box,360,signal,preview,'display');
}

function loadImage(img: HTMLImageElement, src: string, signal: AbortSignal) {
  return new Promise<void>((resolve,reject) => {
    const done = (err?:Error) => {
      signal.removeEventListener('abort',stop);
      img.onload = img.onerror = null;
      if (err) reject(err);
      else resolve();
    };
    const stop = () => done(cancelled());
    signal.addEventListener('abort',stop,{once:true});
    img.onload = () => done();
    img.onerror = () => done(failure());
    img.src = src;
  });
}

function printDialog(win: Window, signal: AbortSignal) {
  return new Promise<void>((resolve,reject) => {
    let done = false, timer = 0, opened = false;
    const finish = (err?:Error) => {
      done = true;
      window.clearTimeout(timer);
      win.removeEventListener('afterprint',after);
      win.removeEventListener('beforeprint',before);
      signal.removeEventListener('abort',stop);
      if (err) reject(err);
      else resolve();
    };
    const before = () => {
      opened = true;
      // A host can return while the user is still in the print dialog.
      // Leave the page sources alive until afterprint or explicit cancellation.
      window.clearTimeout(timer);
    };
    const after = () => finish();
    const stop = () => finish(cancelled());
    signal.addEventListener('abort',stop,{once:true});
    win.addEventListener('beforeprint',before);
    win.addEventListener('afterprint',after);
    try {
      win.print();
      // Some hosts return without dispatching print events when printing is disabled.
      if (!done && !opened) timer = window.setTimeout(() => finish(Error('readerRegion.printFailed')),3000);
    } catch { finish(Error('readerRegion.printFailed')); }
  });
}

const MAX_PRINT_BYTES = 128 * 1024 * 1024;

/** Isolate print media from the virtualized screen DOM. Retain only compressed
 * PNGs between pages and release the frame and every URL on all exit paths. */
export async function printReader(viewer: PdfViewerController, signal: AbortSignal,
    progress: (p:number,n:number)=>void, override?: PDFDocumentProxy, range = ''): Promise<void> {
  const source = viewer.getReaderDocument();
  const doc = override ?? source;
  if (!source || !doc || source.numPages !== doc.numPages) throw failure();
  const pages = printPages(range, doc.numPages);
  const degrees = viewer.getReaderRotation();
  const check = () => {
    signal.throwIfAborted();
    if (viewer.getReaderDocument() !== source || viewer.getReaderRotation() !== degrees) throw cancelled();
  };
  check();
  const permissions = await source.getPermissions();
  if (permissions && !permissions.includes(PermissionFlag.PRINT)) throw Error('readerRegion.denied');
  const dpi = permissions && !permissions.includes(PermissionFlag.PRINT_HIGH_QUALITY) ? 144 : 200;
  check();
  const frame = document.createElement('iframe');
  frame.tabIndex = -1;
  frame.className = 'reader-print-frame';
  frame.setAttribute('aria-hidden','true');
  frame.style.cssText = 'position:fixed;inset:0;width:1px;height:1px;opacity:0;pointer-events:none;border:none';
  const urls:string[] = [];
  document.body.append(frame);
  try {
    const win = frame.contentWindow, sheet = frame.contentDocument;
    if (!win || !sheet?.body) throw Error('readerRegion.printFailed');
    sheet.title = document.title;
    const css = sheet.createElement('style');
    css.textContent = '@page{margin:0}html,body{padding:0;margin:0}body{display:none}' +
      '@media print{body{display:block}img{display:block;object-fit:contain;width:100%;height:auto;break-inside:avoid}' +
      'img+img{break-before:page}}';
    sheet.head.append(css);
    const sizes = new Map<string,string>();
    let bytes = 0;
    for (const pageNumber of pages) {
      check();
      const page = await doc.getPage(pageNumber);
      check();
      const {blob,widthPt,heightPt} = await raster(page,degrees,[0,0,1,1],dpi,signal);
      check();
      bytes += blob.size;
      if (bytes > MAX_PRINT_BYTES) throw Error('readerRegion.printLimit');
      const key = widthPt.toFixed(3)+'pt '+heightPt.toFixed(3)+'pt';
      let name = sizes.get(key);
      if (!name) {
        name = 'paper' + sizes.size;
        sizes.set(key,name);
        css.sheet!.insertRule(`@page ${name}{size:${key};margin:0}`,css.sheet!.cssRules.length);
      }
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = sheet.createElement('img');
      img.style.page = name;
      // The print viewport can inherit the first sheet's orientation. Size each
      // image from its own crop box, independent of the rounded pixel counts.
      img.style.aspectRatio = widthPt+' / '+heightPt;
      sheet.body.append(img);
      await loadImage(img,url,signal);
      progress(urls.length,pages.length);
    }
    check();
    await printDialog(win,signal);
  } finally {
    frame.remove();
    for (const url of urls) URL.revokeObjectURL(url);
  }
}
