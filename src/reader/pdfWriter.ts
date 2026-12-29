import type { PDFDocument, PDFRef } from 'pdf-lib';
import type { PagePlan, ReaderMark } from './readerTypes';
import { editMarks } from './pdfWriteAnnotations';
import { limit, openDocument, stop, sweep } from './pdfWriteCore';
import { arrange } from './pdfWritePages';

async function protect<T>(job:()=>Promise<T>) {
  try {return await job();}
  catch (e) {
    if (e instanceof Error && /^readerWrite\.[a-z]+$/.test(e.message)) throw e;
    // Never surface PDF strings, paths or parser internals as UI messages.
    return stop('invalid');
  }
}

async function serialize(doc:PDFDocument, expected:Set<PDFRef>) {
  sweep(doc,expected);
  const bytes=await doc.save({useObjectStreams:false,addDefaultPage:false,updateFieldAppearances:false,objectsPerTick:Infinity});
  if (bytes.length>limit) stop('size');
  // Re-open the new byte stream, not the mutated in-memory page cache.
  const copy=await openDocument(bytes,true);
  const refs=[...expected];
  if (copy.getPageCount()!==refs.length || !copy.getPages().every((p,i)=>p.ref===refs[i])) stop('invalid');
  return bytes;
}

/** Inputs are transferable byte arrays in a disposable worker. Never writes the source file. */
export function writeReaderPdf(sources:Uint8Array[], plan:PagePlan|undefined, marks:ReaderMark[], replaceOwned=false, allowPrune=false) {
  return protect(async()=>{
    if (!sources.length || sources.length>32 || sources.reduce((n,b)=>n+b.length,0)>limit ||
      (plan && plan.length>5000)) stop('size');
    if (plan && !plan.length) stop('plan');
    if (!plan && sources.length!==1) stop('plan');
    if (!plan && !marks.length && !replaceOwned) return sources[0];
    const used=new Set(plan ? plan.map(item=>item.source) : [0]);
    const docs=new Map<number,PDFDocument>();
    let pages=0;
    for (const source of used) {
      if (!Number.isInteger(source) || source<0 || source>=sources.length) stop('plan');
      const doc=await openDocument(sources[source]);
      pages+=doc.getPageCount();
      if (pages>5000) stop('size');
      docs.set(source,doc);
    }
    const doc=docs.get(0)??docs.get(plan![0].source)!;
    if (plan && !marks.length && !replaceOwned && plan.length===doc.getPageCount() &&
        plan.every((item,i)=>item.source===0 && item.page===i+1 && item.rotation===0)) return sources[0];
    if (docs.has(0) && (marks.length || replaceOwned)) editMarks(doc,marks,replaceOwned);
    const refs=plan ? arrange(docs,plan,allowPrune) : new Set(doc.getPages().map(p=>p.ref));
    return serialize(doc,refs);
  });
}

export function readReaderMarks(bytes:Uint8Array):Promise<ReaderMark[]> {
  return protect(async()=>editMarks(await openDocument(bytes,true),[],false));
}

/** Only for displaying editable overlays. Keep the original bytes for subsequent writes. */
export function detachReaderMarks(bytes:Uint8Array) {
  return protect(async()=>{
    const doc=await openDocument(bytes);
    const marks=editMarks(doc,[],true);
    if (!marks.length) return {bytes,marks};
    return {bytes:await serialize(doc,new Set(doc.getPages().map(p=>p.ref))),marks};
  });
}
