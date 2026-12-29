import * as pdfjs from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = worker;

export const TextLayer = pdfjs.TextLayer;
export function open(source: string | Uint8Array) {
  return pdfjs.getDocument({
    // PDF.js transfers ownership to the worker. Keep caller-owned original
    // bytes available for save-as and for checking the document identity.
    ...(typeof source === 'string' ? { url: source } : { data: new Uint8Array(source) }),
    cMapUrl: new URL('/pdfjs/cmaps/', location.href).href, cMapPacked: true,
    standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href,
    useSystemFonts: false, disableFontFace: false, useWorkerFetch: false, isEvalSupported: false,
  });
}
export const getDocument = pdfjs.getDocument;
