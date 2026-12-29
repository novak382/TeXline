import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, type PDFObject } from 'pdf-lib';

export const name = PDFName.of;
export const limit = 128 * 1024 * 1024;
export function stop(key: string): never { throw new Error('readerWrite.' + key); }
export function value(dict: PDFDict, key: string) { return dict.context.lookup(dict.get(name(key))); }
export function numberValue(dict: PDFDict, key: string, fallback: number) {
  const n = value(dict, key);
  if (!n) return fallback;
  if (!(n instanceof PDFNumber) || !Number.isFinite(n.asNumber())) stop('invalid');
  return n.asNumber();
}

export async function openDocument(bytes: Uint8Array, readOnly = false) {
  if (!bytes.length || bytes.length > limit) stop('size');
  const doc = await PDFDocument.load(bytes, {
    updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: true, parseSpeed: Infinity,
  });
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt || (!readOnly && doc.catalog.has(name('Perms')))) stop('locked');
  if (!readOnly) {
    // The pdf-lib writer emits a 1.7 file. Do not silently downgrade v2
    // features (a catalog version can also override the original header).
    const version=value(doc.catalog,'Version');
    if (!/^%PDF-1\.[0-7]\s/.test(doc.context.header.toString()) ||
        (version && !/^\/1\.[0-7]$/.test(version.toString()))) stop('structure');
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict)) continue;
      if (obj.has(name('ByteRange')) || value(obj, 'Type') === name('Sig') || value(obj, 'FT') === name('Sig')) stop('locked');
      if (value(obj, 'Subtype') === name('Widget')) stop('form');
    }
    if (doc.catalog.has(name('AcroForm'))) stop('form');
  }
  const pages = doc.getPages();
  if (pages.length > 5000) stop('size');
  if (!pages.length || pages.length !== doc.catalog.Pages().Count().asNumber() ||
    new Set(pages.map(p => p.ref)).size !== pages.length) stop('invalid');
  return doc;
}

// Removing a page-tree entry alone leaves discarded streams in the PDF.
// Traverse the *surviving* graph and reject dangling local references before
// discarding any orphaned data. Do not guess how unknown extensions work.
export function sweep(doc: PDFDocument, pages: Set<PDFRef>) {
  const ctx = doc.context, t = ctx.trailerInfo;
  const stack = [t.Root, t.Info, t.ID].filter(Boolean) as PDFObject[];
  const seen = new Set<PDFObject>();
  let visits = 0;
  while (stack.length) {
    const obj = stack.pop()!;
    if (++visits > 3_000_000) stop('size');
    if (seen.has(obj)) continue;
    seen.add(obj);
    if (obj instanceof PDFRef) {
      const target = ctx.lookup(obj);
      if (!target) stop('invalid');
      if (target instanceof PDFDict && value(target, 'Type') === name('Page') && !pages.has(obj)) stop('structure');
      stack.push(target);
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) stack.push(obj.get(i));
    } else if (obj instanceof PDFDict) {
      for (const [, entry] of obj.entries()) stack.push(entry);
    } else if (obj instanceof PDFStream) stack.push(obj.dict);
  }
  if ([...pages].some(ref => !seen.has(ref))) stop('invalid');
  // Count the uncompressed object table before the writer allocates its
  // contiguous output buffer. Input size alone doesn't bound object streams.
  let bytes=0;
  for (const [ref,obj] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref)) ctx.delete(ref);
    else if ((bytes+=ref.sizeInBytes()+obj.sizeInBytes()+32)>limit) stop('size');
  }
}
