import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber,
  PDFObjectCopier, PDFPageLeaf, PDFRef, PDFString, type PDFObject,
} from 'pdf-lib';
import type { PagePlan } from './readerTypes';
import { name, numberValue, stop, value } from './pdfWriteCore';

type CopyObject = <T extends PDFObject>(object: T) => T;
type Pair = [PDFObject, PDFObject];
function tree(root: PDFObject | undefined, key: 'Names'|'Nums'): Pair[] {
  if (!root) return [];
  const pairs: Pair[] = [], queue = [root], seen = new Set<PDFObject>();
  while (queue.length) {
    const dict = queue.pop()!;
    if (!(dict instanceof PDFDict) || seen.has(dict)) stop('structure');
    seen.add(dict);
    const kids = value(dict,'Kids'), entries = value(dict,key);
    if (kids instanceof PDFArray && !entries) {
      for (let i=kids.size()-1; i>=0; i--) queue.push(kids.lookup(i)??stop('structure'));
    } else if (entries instanceof PDFArray && !kids && !(entries.size()%2)) {
      for (let i=0;i<entries.size();i+=2) pairs.push([entries.lookup(i)??stop('structure'),entries.get(i+1)]);
    } else stop('structure');
    if (pairs.length>100_000 || queue.length>50_000) stop('size');
  }
  return pairs;
}

function bytesOf(obj: PDFObject) {
  if (!(obj instanceof PDFName || obj instanceof PDFString || obj instanceof PDFHexString)) stop('structure');
  const bytes = obj.asBytes();
  if (bytes.length>4096) stop('size');
  return String.fromCharCode(...bytes);
}

interface Label { at:number; value:PDFDict }
function labels(doc: PDFDocument) {
  const segments: Label[]=[];
  for (const [k,v] of tree(value(doc.catalog,'PageLabels'),'Nums')) {
    const d=doc.context.lookup(v);
    if (!(k instanceof PDFNumber && d instanceof PDFDict)) stop('structure');
    const index=k.asNumber(), start=numberValue(d,'St',1);
    if (!Number.isInteger(index) || index<0 || index>=doc.getPageCount() ||
        !Number.isInteger(start) || start<=0 || (segments.length ? index<=segments[segments.length-1].at : index!==0)) stop('structure');
    segments.push({at:index,value:d});
  }
  const out: Label[]=[];
  for (let i=0,j=0;i<doc.getPageCount() && segments.length;i++) {
    if (segments[j+1]?.at===i) j++;
    out.push(segments[j]);
  }
  return out;
}

// Resolve local destinations against each input's own page identities. This is
// essential when merging two TeX documents with colliding names such as page.1.
function prepare(doc: PDFDocument, kept: Set<PDFRef>, donor: boolean, allowPrune: boolean) {
  const {catalog, context:ctx} = doc;
  for (const key of ['StructTreeRoot','Threads','Collection','DPartRoot','Requirements'])
    if (catalog.has(name(key))) stop('structure');
  if (donor && ['OCProperties','OutputIntents','AF','AA','PieceInfo','AcroForm','Extensions','Legal']
      .some(key=>catalog.has(name(key)))) stop('structure');
  const names = value(catalog,'Names');
  if (names && !(names instanceof PDFDict)) stop('structure');
  if (names && (names.has(name('JavaScript')) || (donor && names.keys().some(k=>k!==name('Dests'))))) stop('structure');
  const legacy = value(catalog,'Dests');
  if (legacy && !(legacy instanceof PDFDict)) stop('structure');
  const named = new Map<string,PDFArray>();
  const valid = new Map<string,Pair>();
  const known = new Set(doc.getPages().map(p=>p.ref));
  const inspect = (v:PDFObject) => {
    const obj = ctx.lookup(v);
    const arr = obj instanceof PDFDict ? value(obj,'D') : obj;
    if (!(arr instanceof PDFArray) || arr.size()<2 || !(arr.lookup(1) instanceof PDFName)) stop('structure');
    let target=arr.get(0);
    if (target instanceof PDFNumber) {
      const n=target.asNumber();
      if (!Number.isInteger(n) || !doc.getPages()[n]) stop('structure');
      target=doc.getPages()[n].ref;
      arr.set(0,target);
    }
    if (!(target instanceof PDFRef) || !known.has(target)) stop('structure');
    return {arr, good:kept.has(target)};
  };
  for (const [k,v] of names ? tree(value(names,'Dests'),'Names') : []) {
    const id=bytesOf(k), {arr,good}=inspect(v);
    if (named.has(id)) stop('structure');
    named.set(id,arr);
    if (good) valid.set(id,[k,v]);
  }
  if (legacy) for (const [k,v] of legacy.entries()) {
    const id=bytesOf(k), {arr,good}=inspect(v);
    if (named.has(id)) stop('structure');
    named.set(id,arr);
    if (good && donor) valid.set(id,[PDFHexString.of(Array.from(k.asBytes(), x=>x.toString(16).padStart(2,'0')).join('')),v]);
    if (!good) legacy.delete(k);
  }
  const destination = (parent:PDFDict,key:string) => {
    const dest=value(parent,key);
    if (!dest) stop('structure');
    const direct=dest instanceof PDFArray ? dest : named.get(bytesOf(dest));
    if (!direct) stop('structure');
    const {arr,good}=inspect(direct);
    if (good && donor && direct!==dest) parent.set(name(key),arr);
    if (!good) {
      if (!allowPrune) stop('target');
      parent.delete(name(key));
    }
    return good;
  };
  const action = (parent:PDFDict,key:string) => {
    const item=value(parent,key);
    if (!item) return;
    if (!(item instanceof PDFDict) || item.has(name('Next'))) stop('structure');
    const kind=value(item,'S');
    if (kind===name('GoTo')) {
      // Shared action dictionaries must not be mutated in place.
      const local=item.clone();
      if (!destination(local,'D')) parent.delete(name(key));
      else parent.set(name(key),local);
    } else if (kind!==name('URI') && kind!==name('GoToR') && kind!==name('Named')) stop('structure');
  };
  const check = (d:PDFDict) => {
    if (d.has(name('AA'))) stop('structure');
    if (d.has(name('Dest'))) destination(d,'Dest');
    action(d,'A');
  };
  const open=value(catalog,'OpenAction');
  if (!donor && open) {
    if (open instanceof PDFDict) action(catalog,'OpenAction');
    else destination(catalog,'OpenAction');
  }
  if (catalog.has(name('AA'))) stop('structure');
  for (const page of doc.getPages()) if (kept.has(page.ref)) {
    const node=page.node;
    if (node.has(name('AA')) || node.has(name('B')) || node.has(name('StructParents'))) stop('structure');
    const annots=value(node,'Annots');
    if (annots && !(annots instanceof PDFArray)) stop('structure');
    for (let i=0;annots && i<annots.size();i++) {
      const d=annots.lookup(i);
      if (!(d instanceof PDFDict)) stop('structure');
      check(d);
    }
  }
  const outline=value(catalog,'Outlines');
  const roots: PDFRef[]=[];
  if (outline) {
    if (!(outline instanceof PDFDict)) stop('structure');
    const visited = new Set<PDFObject>();
    const queue:[PDFDict,number][]=[[outline,0]];
    while(queue.length) {
      const [parent,level]=queue.pop()!;
      if (level>128 || visited.size>20_000) stop('size');
      let ref=parent.get(name('First')), last:PDFRef|undefined;
      while(ref) {
        if (!(ref instanceof PDFRef) || visited.has(ref)) stop('structure');
        visited.add(ref);
        if (!level) roots.push(ref);
        const d=ctx.lookup(ref,PDFDict);
        check(d);
        if (d.has(name('First'))) queue.push([d,level+1]);
        last=ref;
        ref=d.get(name('Next'));
      }
      if (last!==parent.get(name('Last'))) stop('structure');
    }
    // Prevent the copied parent from dragging a second outline tree along.
    if (donor) for(const ref of roots) ctx.lookup(ref,PDFDict).delete(name('Parent'));
  }
  return {labels:labels(doc),valid,roots};
}

function mergeDestinations(doc:PDFDocument,entries:Map<string,Pair>) {
  const ctx=doc.context;
  let names=value(doc.catalog,'Names') as PDFDict|undefined;
  if (!entries.size) {
    names?.delete(name('Dests'));
    return;
  }
  if (!names) {
    names=ctx.obj({});
    doc.catalog.set(name('Names'),names);
  }
  const pairs = PDFArray.withContext(ctx);
  for (const id of [...entries.keys()].sort()) {
    const [key,val]=entries.get(id)!;
    pairs.push(key);
    pairs.push(val);
  }
  names.set(name('Dests'),ctx.obj({Names:pairs}));
}

function attachOutlines(doc:PDFDocument, roots:PDFRef[]) {
  if (!roots.length) return;
  const ctx=doc.context;
  let ref=doc.catalog.get(name('Outlines'));
  if (!ref) {
    ref=ctx.register(ctx.obj({Type:'Outlines'}));
    doc.catalog.set(name('Outlines'),ref);
  }
  if (!(ref instanceof PDFRef)) stop('structure');
  const root = ctx.lookup(ref,PDFDict);
  root.set(name('First'),roots[0]);
  root.set(name('Last'),roots[roots.length-1]);
  let count=0;
  roots.forEach((r,i)=>{
    const d=ctx.lookup(r,PDFDict);
    d.set(name('Parent'),ref!);
    if (i) d.set(name('Prev'),roots[i-1]); else d.delete(name('Prev'));
    if (i+1<roots.length) d.set(name('Next'),roots[i+1]);else d.delete(name('Next'));
    count+=1+Math.max(0,numberValue(d,'Count',0));
  });
  root.set(name('Count'),PDFNumber.of(count));
}

export function arrange(docs:Map<number,PDFDocument>, plan:PagePlan, allowPrune:boolean) {
  const used=new Map<number,Set<PDFRef>>();
  const base=docs.has(0) ? 0 : plan[0].source;
  const dest = docs.get(base)!;
  for (const item of plan) {
    const page=docs.get(item.source)?.getPages()[item.page-1];
    if (!page || !Number.isInteger(item.page) || !Number.isSafeInteger(item.rotation) || item.rotation%90) stop('plan');
    if (!used.has(item.source)) used.set(item.source,new Set());
    const refs=used.get(item.source)!;
    if (refs.has(page.ref)) stop('plan');
    refs.add(page.ref);
  }
  const rotate = (page: PDFPageLeaf, extra:number) => {
    if (!extra) return;
    const angle = dest.context.lookup(page.getInheritableAttribute(name('Rotate')));
    if (angle && !(angle instanceof PDFNumber)) stop('invalid');
    const sum=(angle?.asNumber()??0)+extra;
    if (!Number.isSafeInteger(sum) || sum%90) stop('invalid');
    page.set(name('Rotate'),PDFNumber.of((sum%360+360)%360));
  };
  if (used.size===1 && plan.length===dest.getPageCount() && plan.every((p,i)=>p.page===i+1)) {
    plan.forEach((p,i)=>rotate(dest.getPages()[i].node,p.rotation));
    return used.get(base)!;
  }

  const ctx=dest.context;
  const root=dest.catalog.get(name('Pages'));
  if (!(root instanceof PDFRef)) stop('structure');
  const mergedNames=new Map<string,Pair>();
  const outlines:PDFRef[]=[];
  const imports=new Map<number,{copy:CopyObject; labels:Label[]}>();
  let hasLabels = false;
  for (const index of [base,...[...used.keys()].filter(i=>i!==base)]) {
    const doc=docs.get(index)!;
    const data=prepare(doc,used.get(index)!,index!==base,allowPrune);
    const copy:CopyObject = index===base ? obj=>obj : PDFObjectCopier.for(doc.context,ctx).copy;
    imports.set(index,{copy,labels:data.labels});
    hasLabels ||= data.labels.length>0;
    for(const [id,[key,v]] of data.valid) {
      let out=id, outKey=key;
      if (mergedNames.has(id)) {
        let i=1;
        do {out=`TeXline.${index}.${i++}.`+id;}while(mergedNames.has(out));
        outKey=PDFHexString.of(Array.from(out,c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join(''));
      }
      mergedNames.set(out,[copy(outKey),copy(v)]);
    }
    for (const ref of data.roots) outlines.push(copy(ref));
  }
  mergeDestinations(dest,mergedNames);
  if (used.size>1) attachOutlines(dest,outlines);

  const kids = PDFArray.withContext(ctx), numberTree=PDFArray.withContext(ctx);
  const refs = new Set<PDFRef>();
  let last:Label|undefined;
  plan.forEach((item,i)=>{
    const {copy,labels}=imports.get(item.source)!;
    // Copy the *indirect reference* with a single copier per donor. Registering
    // cloned page nodes again would break links between donor pages.
    const ref=copy(docs.get(item.source)!.getPages()[item.page-1].ref);
    const page = ctx.lookup(ref);
    if (!(page instanceof PDFPageLeaf)) stop('structure');
    for(const attr of PDFPageLeaf.InheritableEntries) {
      const k=name(attr), inherited=page.getInheritableAttribute(k);
      if (inherited && !page.has(k)) page.set(k,inherited);
    }
    rotate(page,item.rotation);
    page.setParent(root);
    kids.push(ref);
    refs.add(ref);
    const segment=labels[item.page-1];
    if (hasLabels && (!i || last!==segment || item.source!==plan[i-1].source || item.page!==plan[i-1].page+1)) {
      const label=segment ? copy(segment.value).clone() : ctx.obj({S:'D'});
      if (label.has(name('S'))) label.set(name('St'),PDFNumber.of(
        segment ? numberValue(segment.value,'St',1)+item.page-1-segment.at : i+1));
      numberTree.push(PDFNumber.of(i));
      numberTree.push(label);
    }
    last=segment;
  });
  if (hasLabels) dest.catalog.set(name('PageLabels'),ctx.obj({Nums:numberTree}));
  const top=dest.catalog.Pages();
  top.set(name('Kids'),kids);
  top.set(name('Count'),PDFNumber.of(kids.size()));
  return refs;
}
