import { PDFArray, PDFDict, PDFHexString, PDFNumber, PDFRawStream, PDFRef, PDFString, type PDFDocument, type PDFObject, type PDFPage } from 'pdf-lib';
import type { ReaderMark } from './readerTypes';
import { name, numberValue, stop, value } from './pdfWriteCore';

type Pt = [number, number];
type Box = [number, number, number, number];
const subtype = { highlight: 'Highlight', underline: 'Underline', strike: 'StrikeOut', note: 'Text', text: 'FreeText', ink: 'Ink' };
const prefix = 'TeXline.Reader.1.';
const ownedKey = 'TeXlineReaderV1';

function checkMark(mark: ReaderMark, pages: number) {
  const unit = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
  const width = mark?.width ?? 1.6, font = mark?.fontSize ?? 13;
  if (!mark || typeof mark.kind !== 'string' || !Object.hasOwn(subtype, mark.kind) ||
      typeof mark.id !== 'string' || !/^[a-zA-Z0-9._:-]{1,160}$/.test(mark.id) ||
      !Number.isInteger(mark.page) || mark.page < 1 || mark.page > pages ||
      typeof mark.color !== 'string' || !/^#[\da-f]{6}$/i.test(mark.color) ||
      typeof mark.text !== 'string' || mark.text.length > 16384 ||
      !Array.isArray(mark.boxes) || mark.boxes.length > 4096 ||
      !mark.boxes.every(b => Array.isArray(b) && b.length === 4 && b.every(unit) && b[2] > 0 && b[3] > 0 &&
        b[0]+b[2] <= 1.0001 && b[1]+b[3] <= 1.0001) ||
      (mark.kind !== 'ink' && mark.boxes.length === 0) ||
      ((mark.kind === 'note' || mark.kind === 'text') && mark.boxes.length !== 1) ||
      (mark.points !== undefined && (!Array.isArray(mark.points) || mark.points.length > 32768 ||
        !mark.points.every(p => Array.isArray(p) && p.length === 2 && p.every(unit)))) ||
      (mark.kind === 'ink' && !mark.points?.length) ||
      !Number.isFinite(width) || width < .1 || width > 80 || !Number.isFinite(font) || font < 1 || font > 256) stop('mark');
}

// The reader normalizes against the visible CropBox after the PDF's intrinsic
// rotation. Annotation arrays and their appearance streams use default user space.
function geometry(page: PDFPage) {
  const media = page.getMediaBox(), crop = page.getCropBox();
  const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y);
  const w = Math.min(media.x + media.width, crop.x + crop.width) - left;
  const h = Math.min(media.y + media.height, crop.y + crop.height) - bottom;
  const angle = page.getRotation().angle;
  const unit = numberValue(page.node, 'UserUnit', 1);
  if (![w,h,left,bottom,angle].every(Number.isFinite) || w <= 0 || h <= 0 || unit <= 0 || angle % 90) stop('invalid');
  const rotation = (angle % 360 + 360) % 360;
  function pt(x: number, y: number): Pt {
    switch (rotation) {
      case 90: return [left + w*y, bottom + h*x];
      case 180: return [left + w*(1-x), bottom + h*y];
      case 270: return [left + w*(1-y), bottom + h*(1-x)];
      default: return [left + w*x, bottom + h*(1-y)];
    }
  }
  return {pt, rotation, unit, clip:[left,bottom,w,h,unit].map(n).join(' ')};
}

function rotated(mark: ReaderMark, angle: number): ReaderMark {
  let {boxes, points} = mark;
  const u = (n: number) => Math.max(0, Math.min(1, n));
  for (let i = 0; i < (angle % 360 + 360) % 360; i += 90) {
    boxes = boxes.map(([x,y,w,h]) => [u(1-y-h),x,h,w]);
    points = points?.map(([x,y]) => [u(1-y),x]);
  }
  return points ? {...mark,boxes,points} : {...mark,boxes};
}

const n = (v: number) => PDFNumber.of(v).toString();
const fmt = (arr: number[]) => arr.map(n).join(' ');
const pair = (p: Pt) => fmt(p);
const sub = (a: Pt, b: Pt): Pt => [a[0]-b[0],a[1]-b[1]];
const contents = (obj: PDFObject | undefined) =>
  obj instanceof PDFString || obj instanceof PDFHexString ? obj.decodeText() : undefined;

// Use a portable appearance for arbitrary Unicode. The text remains editable
// UTF-16 /Contents. Only the FreeText appearance is sampled, never the page.
function freeText(doc: PDFDocument, mark: ReaderMark, quad: Pt[], size: number, resources: PDFDict) {
  const [tl,tr,bl] = quad;
  const right = sub(tr,tl), up = sub(tl,bl);
  const w = Math.hypot(...right), h = Math.hypot(...up);
  const ctx = doc.context;
  resources.set(name('Font'),ctx.obj({ Helv: { Type:'Font', Subtype:'Type1', BaseFont:'Helvetica', Encoding:'WinAnsiEncoding' } }));
  if (typeof OffscreenCanvas === 'undefined') stop('appearance');
  const factor = Math.min(4,Math.sqrt(3_000_000/(w*h)),4096/Math.max(w,h));
  if (!Number.isFinite(factor) || factor < 1 || !w || !h) stop('appearance');
  const sw = Math.ceil(w*factor), sh = Math.ceil(h*factor);
  const canvas = new OffscreenCanvas(sw,sh);
  try {
    const c = canvas.getContext('2d',{willReadFrequently:true});
    if (!c) stop('appearance');
    const lines = mark.text.split(/\r\n?|\n/);
    c.scale(sw/w,sh/h);
    // Match the SVG overlay's alphabetic baseline, line spacing and explicit
    // breaks even when the worker resolves a slightly different fallback font.
    const font = Math.min(size,h/(lines.length*16/13));
    if (!Number.isFinite(font) || font < .25) stop('appearance');
    c.font = font+'px "Segoe UI", "Microsoft YaHei", sans-serif';
    c.textBaseline = 'alphabetic';
    lines.forEach((s,i) => c.fillText(s,0,font+i*font*16/13,w));
    const data = c.getImageData(0,0,sw,sh).data;
    const alpha = new Uint8Array(sw*sh);
    for (let i=0;i<alpha.length;i++) alpha[i] = data[4*i+3];
    if (mark.text.trim() && !alpha.some(v=>v>0)) stop('appearance');
    const header = {Type:'XObject',Subtype:'Image',Width:sw,Height:sh};
    const mask = ctx.register(ctx.flateStream(alpha,{...header,ColorSpace:'DeviceGray',BitsPerComponent:8}));
    const image = ctx.register(ctx.flateStream(new Uint8Array(Math.ceil(sw/8)*sh),{
      ...header,ColorSpace:['Indexed','DeviceRGB',0,PDFHexString.of(mark.color.slice(1))],BitsPerComponent:1,SMask:mask,
    }));
    resources.set(name('XObject'),ctx.obj({Words:image}));
    return `q ${pair(right)} ${pair(up)} ${pair(bl)} cm /Words Do Q`;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Fingerprint only our own standard fields and AP bytes. If a later program
// modified them, do not treat that annotation as a removable local overlay.
function edition(d: PDFDict, metadata: string) {
  const ap = value(d,'AP');
  const stream = ap instanceof PDFDict && value(ap,'N');
  if (!(stream instanceof PDFRawStream)) return;
  let crc = 0, size=0;
  const consume = (s:string) => {
    if ((size+=s.length)>16_000_000) stop('size');
    for (let i=0;i<s.length;i++) crc = (Math.imul(crc,31) + s.charCodeAt(i)) >>> 0;
  };
  // Resolve AP resources by value, since merging can renumber references.
  // An external edit to an image mask also invalidates local ownership.
  const visit = (v: PDFObject, depth=0):void => {
    if (depth>16) stop('mark');
    if (v instanceof PDFRef) return visit(d.context.lookup(v)??stop('mark'),depth+1);
    if (v instanceof PDFRawStream) {
      visit(v.dict,depth+1);
      const bytes=v.getContents();
      if ((size+=bytes.length)>16_000_000) stop('size');
      for (const byte of bytes) crc = (Math.imul(crc,31) + byte) >>> 0;
    } else if (v instanceof PDFDict) {
      consume('<<');
      for (const [k,entry] of v.entries().sort(([a],[b])=>a.toString()<b.toString() ? -1 : 1)) {
        if ((!depth && (k===name('P') || k===name(ownedKey))) || k===name('Length')) continue;
        consume(k.toString());
        visit(entry,depth+1);
      }
      consume('>>');
    } else consume(v.toString());
  };
  consume(metadata);
  visit(d);
  return crc;
}

function createMark(doc: PDFDocument, page: PDFPage, mark: ReaderMark) {
  const ctx=doc.context, {pt,rotation,unit,clip} = geometry(page);
  const rgb = [1,3,5].map(i=>parseInt(mark.color.slice(i,i+2),16)/255);
  const quads = mark.boxes.map(([x,y,w,h])=>[pt(x,y),pt(x+w,y),pt(x,y+h),pt(x+w,y+h)]);
  const points = mark.kind==='ink' ? mark.points!.map(([x,y])=>pt(x,y)) : [];
  const width = (mark.width ?? (mark.kind==='ink' ? 1.6 : 1.1))/unit;
  const pad = ['ink','underline','strike'].includes(mark.kind) ? width/2 : 0;
  let l=Infinity,b=Infinity,r=-Infinity,t=-Infinity;
  for (const [x,y] of (points.length ? points : quads.flat())) {
    l=Math.min(l,x-pad); b=Math.min(b,y-pad); r=Math.max(r,x+pad); t=Math.max(t,y+pad);
  }
  if (!(r>l && t>b)) stop('mark');
  const rect = [l,b,r,t], resources = ctx.obj({});
  const annot = ctx.obj({ Type:'Annot', Subtype:subtype[mark.kind], P:page.ref, Rect:rect, F:4, C:rgb,
    Contents:PDFHexString.fromText(mark.text), NM:PDFString.of(prefix+mark.id), T:PDFString.of('TeXline') });
  const ops = [`q ${fmt(rgb)} rg ${fmt(rgb)} RG ${n(width)} w 1 J 1 j`];
  if (mark.kind==='ink') {
    if (points.length===1) points.push(points[0]);
    annot.set(name('InkList'),ctx.obj([points.flat()]));
    annot.set(name('BS'),ctx.obj({W:width,S:'S'}));
    points.forEach((p,i)=>ops.push(pair(p)+(i?' l':' m')));
    ops.push('S');
  } else if (mark.kind==='note') {
    annot.set(name('Name'),name('Note'));
    const [tl,tr,bl]=quads[0];
    resources.set(name('ExtGState'),ctx.obj({Fold:{Type:'ExtGState',ca:.62}}));
    ops.push(`${pair(sub(tr,tl))} ${pair(sub(bl,tl))} ${pair(tl)} cm .0625 0 0 .0625 0 0 cm`,
      '2 0 m 14 0 l 15.33 0 16 .67 16 2 c 16 10 l 10 16 l 2 16 l .67 16 0 15.33 0 14 c 0 2 l 0 .67 .67 0 2 0 c h f',
      '1 g 1 G /Fold gs 10 16 m 10 10 l 16 10 l h f 1.2 w 4 5 m 12 5 l 4 8 m 8 8 l S');
  } else if (mark.kind==='text') {
    const size=(mark.fontSize??13)/unit;
    annot.set(name('DA'),PDFString.of(`/Helv ${n(size)} Tf ${fmt(rgb)} rg`));
    annot.set(name('BS'),ctx.obj({W:0}));
    ops.push(freeText(doc,mark,quads[0],size,resources));
  } else {
    annot.set(name('QuadPoints'),ctx.obj(quads.flat(2)));
    if (mark.kind==='highlight') {
      resources.set(name('ExtGState'),ctx.obj({HL:{Type:'ExtGState',ca:.36,CA:.36,BM:'Multiply'}}));
      ops.push('/HL gs');
      for (const [a,b,c,d] of quads) ops.push(`${pair(a)} m ${pair(b)} l ${pair(d)} l ${pair(c)} l h`);
      ops.push('f');
    } else {
      const offset = mark.kind==='underline' ? .95 : .5;
      for (const [x,y,w,h] of mark.boxes) ops.push(`${pair(pt(x,y+h*offset))} m ${pair(pt(x+w,y+h*offset))} l S`);
    }
  }
  ops.push('Q');
  const stream = ctx.flateStream(ops.join('\n')+'\n',{Type:'XObject',Subtype:'Form',FormType:1,BBox:rect,Resources:resources});
  annot.set(name('AP'),ctx.obj({N:ctx.register(stream)}));
  const data = {mark,rotation,clip};
  annot.set(name(ownedKey),PDFHexString.fromText(JSON.stringify({...data,stamp:edition(annot,JSON.stringify(data))})));
  return ctx.register(annot);
}

export function editMarks(doc: PDFDocument, changes: ReaderMark[], replace: boolean) {
  if (changes.length>4000) stop('size');
  const imported: ReaderMark[] = [];
  const pages = doc.getPages();
  const add = new Map<number,ReaderMark[]>();
  const ids = new Set<string>();
  const oldIds = new Set<string>();
  let cells = 0, sampledPixels=0;
  for (const mark of changes) {
    checkMark(mark,pages.length);
    if (ids.has(mark.id)) stop('conflict');
    ids.add(mark.id);
    cells += mark.boxes.length*4 + (mark.points?.length ?? 0)*2 + mark.text.length;
    if (cells>1_000_000) stop('size');
    if (mark.kind==='text') {
      const {pt}=geometry(pages[mark.page-1]);
      const [,,w,h]=mark.boxes[0];
      const [dx,dy]=sub(pt(w,h),pt(0,0));
      sampledPixels+=Math.min(3_000_000,Math.ceil(4*Math.abs(dx))*Math.ceil(4*Math.abs(dy)));
      if (sampledPixels>96_000_000) stop('size');
    }
    if (!add.has(mark.page)) add.set(mark.page,[]);
    add.get(mark.page)!.push(mark);
  }
  const repliedTo = new Set<PDFObject>();
  for (const [,o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFDict) {
    const irt = o.get(name('IRT'));
    if (irt) repliedTo.add(irt);
  }
  pages.forEach((page,i) => {
    const a = value(page.node,'Annots');
    if (a && !(a instanceof PDFArray)) stop('invalid');
    const next = PDFArray.withContext(doc.context);
    let changed = false;
    for (let j=0; a && j<a.size(); j++) {
      const raw = a.get(j), d=doc.context.lookup(raw);
      if (!(d instanceof PDFDict)) stop('invalid');
      const nm = contents(value(d,'NM'));
      if (!nm?.startsWith(prefix)) {next.push(raw);continue;}
      const id=nm.slice(prefix.length);
      const data = contents(value(d,ownedKey));
      let mark: ReaderMark | undefined;
      if (data && data.length<2_000_000 && raw instanceof PDFRef && !repliedTo.has(raw) &&
          !d.has(name('Popup')) && !d.has(name('IRT')) && !d.has(name('StructParent'))) {
        try {
          const payload=JSON.parse(data);
          const item=payload.mark as ReaderMark;
          checkMark(item,5000);
          const {rotation,clip}=geometry(page);
          const delta=rotation-payload.rotation;
          // A horizontal SVG underline would give a wrong impression on a
          // permanently rotated page. Leave oriented symbols embedded.
          const oriented=item.kind!=='highlight' && item.kind!=='ink';
          if (item.id===id && (!delta || !oriented) && clip===payload.clip &&
              Number.isInteger(payload.rotation) && [0,90,180,270].includes(payload.rotation) &&
              value(d,'Subtype')===name(subtype[item.kind]) && contents(value(d,'Contents'))===item.text &&
              contents(value(d,'T'))==='TeXline' && typeof payload.stamp==='number' &&
              payload.stamp===edition(d,JSON.stringify({mark:item,rotation:payload.rotation,clip}))) {
            mark=rotated({...item,page:i+1},delta);
          }
        } catch { /* A vendor annotation is immutable unless ownership can be established. */ }
      }
      if (!mark || !replace) {
        next.push(raw);
        if (ids.has(id)) stop('conflict');
      } else changed=true;
      if (mark) {
        if (oldIds.has(id)) stop('conflict');
        if (imported.length>=4000) stop('size');
        oldIds.add(id);
        imported.push(mark);
      }
    }
    for (const item of add.get(i+1)??[]) {next.push(createMark(doc,page,item));changed=true;}
    if (changed) {
      if (next.size()) page.node.set(name('Annots'),next);
      else page.node.delete(name('Annots'));
    }
  });
  return imported;
}
