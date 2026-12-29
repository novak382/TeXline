// Isolated, synthetic PDFs only. Pass a fresh output directory for Poppler QA.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join,resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { PDFDocument, PDFArray, PDFDict, PDFHexString, PDFName, PDFString, PDFRef, degrees, StandardFonts } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';

const require=createRequire(import.meta.url), modules={};
function load(id) {
  if (id==='pdf-lib') return require(id);
  if (!/^\.\/pdfWrite\w+$/.test(id)) throw Error(id);
  if(modules[id]) return modules[id];
  const code=fs.readFileSync('src/reader/'+id+'.ts','utf8');
  const js=ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const exports=modules[id]={};
  Function('exports','require',js)(exports,load);
  return exports;
}
globalThis.OffscreenCanvas=class { constructor(w,h){return createCanvas(w,h);} };
const {writeReaderPdf:write,readReaderMarks:read,detachReaderMarks:detach}=load('./pdfWriter');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const name=PDFName.of, get=(dict,key)=>dict.lookup(name(key));
const out=process.argv[2] && resolve(process.argv[2]);
if(out) fs.mkdirSync(out);
const pdf=bytes=>PDFDocument.load(bytes,{updateMetadata:false});
async function fixture(title) {
  const doc=await PDFDocument.create({updateMetadata:false}), ctx=doc.context;
  doc.setTitle(title);
  const font=await doc.embedFont(StandardFonts.Helvetica);
  const pages=[0,90,180,270].map((angle,i)=>{
    const p=doc.addPage([400,600]);
    p.setCropBox(20,10,360,560);
    p.setRotation(degrees(angle));
    p.drawText(title+'-page-'+(i+1),{font,size:16,x:50,y:500});
    p.drawLine({start:{x:20,y:100},end:{x:300,y:350},thickness:2});
    return p;
  });
  const key=PDFString.of('chapter.1');
  const target=ctx.obj([pages[2].ref,'XYZ',24,330,null]);
  const self=ctx.obj([pages[0].ref,'Fit']);
  doc.catalog.set(name('Names'),ctx.obj({Dests:{Kids:[ctx.register(ctx.obj({Names:[key,{D:target}]}))]}}));
  doc.catalog.set(name('PageLabels'),ctx.obj({Nums:[0,{S:'D',P:PDFString.of(title+'-'),St:5},2,{S:'r'}]}));
  doc.catalog.set(name('OpenAction'),self);
  const root=ctx.obj({Type:'Outlines',Count:2}), rootRef=ctx.register(root);
  const first=ctx.obj({Title:PDFHexString.fromText(title+' intro'),Parent:rootRef,Dest:key}), fref=ctx.register(first);
  const last=ctx.obj({Title:PDFHexString.fromText(title+' summary'),Parent:rootRef,Prev:fref,A:{S:'GoTo',D:self}}), lref=ctx.register(last);
  first.set(name('Next'),lref);
  root.set(name('First'),fref);
  root.set(name('Last'),lref);
  doc.catalog.set(name('Outlines'),rootRef);
  const ink=ctx.obj({Type:'Annot',Subtype:'Text',Rect:[65,115,100,150],T:PDFString.of('External'),Contents:PDFHexString.fromText('外部批注')});
  const link=ctx.obj({Type:'Annot',Subtype:'Link',P:pages[0].ref,Rect:[100,155,140,174],A:{S:'GoTo',D:key}});
  const back=ctx.obj({Type:'Annot',Subtype:'Link',P:pages[2].ref,Rect:[120,250,140,290],Dest:self});
  const uri=ctx.obj({Type:'Annot',Subtype:'Link',P:pages[0].ref,Rect:[50,50,140,80],A:{S:'URI',URI:PDFString.of('https://example.org')}});
  pages[0].node.set(name('Annots'),ctx.obj([ctx.register(ink),ctx.register(link),ctx.register(uri)]));
  pages[2].node.set(name('Annots'),ctx.obj([ctx.register(back)]));
  // Retain a page with inherited size and resources, not only flat page trees.
  doc.catalog.Pages().set(name('MediaBox'),ctx.obj([0,0,400,600]));
  pages[1].node.delete(name('MediaBox'));
  return doc.save({useObjectStreams:title==='A'});
}
const a=await fixture('A'), b=await fixture('B'), hashes=[sha(a),sha(b)];
const kinds=['highlight','underline','strike','note','text','ink'];
const marks=[1,2,3,4].flatMap(page=>kinds.map((kind,i)=>({
  id:'id-'+page+'-'+kind,kind,page,color:'#fe3633',text:'谱与随机游走 A '+page,
  boxes:[[.15,.12+i*.12,i===3?.045:.52,i===3?.04:.055]],
  ...(kind==='ink'?{width:1.6,points:[[.15,.72],[.45,.80],[.65,.7]]}:{}),
})));
assert.deepEqual(await write([a],undefined,[]),a);
const annotated=await write([a],undefined,marks);
assert.deepEqual(await read(annotated),marks);
const detached=await detach(annotated);
assert.deepEqual(detached.marks,marks);
assert.deepEqual(await read(detached.bytes),[]);
const retained=await pdf(detached.bytes);
assert.equal(retained.getPageCount(),4);
assert.equal(get(retained.getPage(0).node,'Annots').size(),3);
assert.equal(get(get(retained.getPage(0).node,'Annots').lookup(0),'Contents').decodeText(),'外部批注');
const changed=marks.slice(0,1).map(m=>({...m,color:'#2266cc',text:'Keep this text'}));
assert.deepEqual(await read(await write([annotated],undefined,changed,true)),changed);
await assert.rejects(write([annotated],undefined,marks),/readerWrite.conflict/);
const vendor=await pdf(annotated);
get(vendor.getPage(0).node,'Annots').lookup(3).set(name('Contents'),PDFHexString.fromText('Vendor changed'));
const vendorBytes=await vendor.save();
const safe=await detach(vendorBytes);
assert.equal(safe.marks.length,23);
assert.equal(get(get((await pdf(safe.bytes)).getPage(0).node,'Annots').lookup(3),'Contents').decodeText(),'Vendor changed');
await assert.rejects(write([vendorBytes],undefined,marks,true),/readerWrite.conflict/);
const mutated=await pdf(annotated);
const free=get(mutated.getPage(0).node,'Annots').lookup(7);
const appearance=get(get(free,'AP'),'N').dict;
const words=get(get(get(appearance,'Resources'),'XObject'),'Words');
const mask=get(words.dict,'SMask');
// The annotation's dictionary and /Contents remain verbatim. A change to a
// transitive resource alone must keep this annotation out of the overlay.
mask.dict.set(name('Interpolate'),mutated.context.obj(true));
const changedImage=await detach(await mutated.save());
assert.equal(changedImage.marks.length,23);
assert.equal(get(get((await pdf(changedImage.bytes)).getPage(0).node,'Annots').lookup(3),'Subtype'),name('FreeText'));
const cropped=await pdf(annotated);
cropped.getPage(0).setCropBox(60,20,200,200);
assert.equal((await read(await cropped.save())).length,18);
function pages(sequence,source=0,rotation=0){return sequence.map(page=>({source,page,rotation}));}
assert.deepEqual((await write([a],pages([1,2,3,4]),[])),a);
const newer=Uint8Array.from(a);
newer.set(new TextEncoder().encode('%PDF-2.0'));
await assert.rejects(write([newer],undefined,marks),/readerWrite.structure/);
const future=await pdf(a);
future.catalog.set(name('Version'),name('2.0'));
await assert.rejects(write([await future.save()],undefined,marks),/readerWrite.structure/);
const signature=await pdf(a);
signature.context.register(signature.context.obj({Type:'Sig',ByteRange:[0,128,256,1024]}));
await assert.rejects(write([await signature.save()],undefined,marks),/readerWrite.locked/);
const encrypted=await pdf(a);
encrypted.context.trailerInfo.Encrypt=encrypted.context.register(encrypted.context.obj({Filter:'Standard'}));
await assert.rejects(write([await encrypted.save()],undefined,marks),/readerWrite.locked/);
await assert.rejects(write([a],pages([1]),[]),/readerWrite.target/);
const removed=await write([a],pages([1]),[],false,true);
const one=await pdf(removed);
assert.equal(one.getPageCount(),1);
assert.equal(get(get(one.getPage(0).node,'Annots').lookup(1),'A'),undefined);
assert.equal(1,one.context.enumerateIndirectObjects().filter(([,o])=>o instanceof PDFDict && get(o,'Type')===name('Page')).length);
const rotated=await write([annotated],pages([3,4,2,1],0,90),[]);
const rotationDoc=await pdf(rotated),first=(await read(rotated))[0];
const turned=await detach(rotated);
assert.equal(turned.marks.length,8);
assert.deepEqual(turned.marks.filter(m=>m.page===1).map(m=>m.kind),['highlight','ink']);
assert.equal(get((await pdf(turned.bytes)).getPage(0).node,'Annots').size(),5);
assert.equal(first.page,1);
assert.equal(first.id,'id-3-highlight');
assert.deepEqual(rotationDoc.getPages().map(p=>p.getRotation().angle),[270,0,180,90]);
const rotations=await write([rotated],pages([4,3,1,2],0,270),[]);
assert.deepEqual(await read(rotations),marks);
const order=[...pages([2,1,4,3]),...pages([4,3,2,1],1)];
const merged=await write([a,b],order,marks);
const result=await pdf(merged);
assert.equal(result.getPageCount(),8);
const destRoot=get(get(result.catalog,'Names'),'Dests'),pairs=get(destRoot,'Names');
assert.equal(pairs.size(),4);
assert.equal(get(pairs.lookup(1),'D').get(0),result.getPage(5).ref);
assert.equal(get(pairs.lookup(3),'D').get(0),result.getPage(3).ref);
const roots=get(result.catalog,'Outlines');
let link=get(roots,'First');
const titles=[];
while (link) {
  titles.push(get(link,'Title').decodeText());
  assert.equal(get(link,'Parent'),roots);
  link=get(link,'Next');
}
assert.deepEqual(titles,['A intro','A summary','B intro','B summary']);
const donor=get(result.getPage(7).node,'Annots');
assert.equal(get(donor.lookup(1),'P'),result.getPage(7).node);
assert.equal(get(get(donor.lookup(1),'A'),'D').get(0),result.getPage(5).ref);
assert.equal(get(get(donor.lookup(2),'A'),'URI').decodeText(),'https://example.org');
assert.equal(get(get(result.getPage(5).node,'Annots').lookup(0),'Dest').get(0),result.getPage(7).ref);
assert.equal(await read(merged).then(x=>x.length),24);
assert.equal(get(get(result.catalog,'PageLabels'),'Nums').lookup(1).lookup(name('St')).asNumber(),6);
assert.deepEqual([sha(a),sha(b)],hashes);
for (const plan of [[],pages([2,2]),pages([5]),pages([1],9),pages([1],0,33)]) {
  await assert.rejects(write([a],plan,[]),/readerWrite.plan/);
}
for (const broken of [{color:'red'},{boxes:[[.99,0,.2,1]]},{page:0},{kind:'raw'},{points:[[NaN,0]]}]) {
  await assert.rejects(write([a],undefined,[{...marks[0],...broken}]),/readerWrite.mark/);
}
for (const key of ['AcroForm','Perms','StructTreeRoot']) {
  const guarded=await pdf(a);
  guarded.catalog.set(name(key),guarded.context.obj({}));
  const original=await guarded.save();
  const error={AcroForm:'form',Perms:'locked',StructTreeRoot:'structure'}[key];
  await assert.rejects(write([original],pages([3,1]),[]),new RegExp('readerWrite.'+error));
  assert.deepEqual(await write([original],undefined,[]),original);
}
console.log('PASS 24 annotations across 4 rotations, import/edit/remove, foreign edits, orphan pruning, merge destinations, outline links, page labels, signatures/forms, invalid inputs');
// Use the same independent viewer as the application with no PDF scripts.
const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
const viewer=async bytes=>{
  const task=getDocument({
    data:Uint8Array.from(bytes),isEvalSupported:false,isOffscreenCanvasSupported:false,
    standardFontDataUrl:resolve('node_modules/pdfjs-dist/standard_fonts').replaceAll('\\','/')+'/',
  });
  try {
    const pdf=await task.promise;
    const page=await pdf.getPage(bytes===merged?2:1);
    const annots=(await page.getAnnotations()).slice(-6);
    assert.deepEqual(annots.map(o=>o.subtype),['Highlight','Underline','StrikeOut','Text','FreeText','Ink']);
    assert(annots.every(o=>o.hasAppearance && o.contentsObj.str===marks[0].text));
    if (bytes===merged) {
      const toc=await pdf.getOutline();
      assert.deepEqual(toc.map(n=>n.title),titles);
      const dest=typeof toc[2].dest==='string'?await pdf.getDestination(toc[2].dest):toc[2].dest;
      assert.equal(await pdf.getPageIndex(dest[0]),5);
    }
    const viewport=page.getViewport({scale:1.25});
    const canvas=createCanvas(viewport.width,viewport.height);
    await page.render({viewport,canvasContext:canvas.getContext('2d')}).promise;
    if(out) fs.writeFileSync(join(out,bytes===merged?'merged.png':'annotated.png'),canvas.toBuffer('image/png'));
    return sha(canvas.toBuffer('image/png'));
  } finally { await task.destroy(); }
};
assert.equal(await viewer(annotated),await viewer(merged));
console.log('PASS PDF.js readback of Unicode, standard types, APs, merged outline destinations and matching page pixels');
if(out){
  const files={a,b,annotated,detached:detached.bytes,removed,rotated,merged,rotations};
  for(const [k,v] of Object.entries(files)) {
    const path=join(out,k+'.pdf');
    fs.writeFileSync(path,v);
    const info=execFileSync('pdfinfo',[path],{encoding:'utf8',windowsHide:true});
    assert.equal(Number(info.match(/^Pages:\s+(\d+)/m)[1]),k==='merged'?8:k==='removed'?1:4);
  }
  const image=(key,n,hide=false)=>{
    const args=['-f',String(n),'-l',String(n),'-singlefile','-cropbox','-r','96'];
    if(hide)args.push('-hide-annotations');
    args.push(join(out,key+'.pdf'));
    return execFileSync('pdftoppm',args,{maxBuffer:16_000_000,windowsHide:true});
  };
  for(let n=1;n<=4;n++){
    assert.equal(sha(image('a',n)),sha(image('detached',n)));
    assert.equal(sha(image('a',n,true)),sha(image('annotated',n,true)));
    assert.notEqual(sha(image('a',n)),sha(image('annotated',n)));
    assert.equal(sha(image('rotations',n)),sha(image('annotated',n)));
  }
  for(let i=0;i<order.length;i++){
    const {source,page}=order[i];
    assert.equal(sha(image('merged',i+1)),sha(image(source?'b':'annotated',page)));
  }
  const text=(key,page)=>execFileSync('pdftotext',['-f',String(page),'-l',String(page),'-enc','UTF-8',join(out,key+'.pdf'),'-'],{encoding:'utf8',windowsHide:true}).trim();
  for(let i=0;i<order.length;i++) {
    const {source,page}=order[i];
    assert.equal(text('merged',i+1),text(source?'b':'a',page));
  }
  assert.equal(text('removed',1),text('a',1));
  console.log('PASS independent Poppler text + image QA',out);
}

if (out && process.argv[3]) {
  // Only the six fixtures created by the private QA generator are accepted.
  const fixtures=resolve(process.argv[3]);
  for(const key of ['bilingual','math','index','scan','illustrated','lecture']) {
    const file=join(fixtures,key+'.pdf');
    const original=fs.readFileSync(file), before=sha(original);
    const first=await pdf(original);
    const count=first.getPageCount();
    const mark=marks.slice(0,6);
    const enhanced=await write([original],undefined,mark);
    assert.deepEqual(await read(enhanced),mark);
    const cleaned=await detach(enhanced);
    const reverse=Array.from({length:count},(_,i)=>count-i);
    const moved=await write([original],pages(reverse),[]);
    assert.equal((await pdf(moved)).getPageCount(),count);
    assert.equal(sha(fs.readFileSync(file)),before);
    const img=(path,page)=>execFileSync('pdftoppm',['-singlefile','-cropbox','-f',String(page),'-l',String(page),'-r','72',path],{maxBuffer:64*1024*1024,windowsHide:true});
    const clean=join(out,key+'-clean.pdf'), flip=join(out,key+'-reverse.pdf');
    fs.writeFileSync(clean,cleaned.bytes);
    fs.writeFileSync(flip,moved);
    assert.deepEqual(sha(img(file,1)),sha(img(clean,1)));
    assert.deepEqual(sha(img(file,1)),sha(img(flip,count)));
    console.log('PASS fixture',key,count,'pages, readback, reverse order, cleanup, pixel check');
  }
}
