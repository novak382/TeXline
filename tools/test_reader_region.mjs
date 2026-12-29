// Independent crop fixture with /CropBox, /UserUnit, intrinsic /Rotate and known flat colors.
// Uses PDF.js + a real CPU canvas for pixels. The test print frame is inert.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { crc32 } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, PDFName, PDFNumber, rgb, degrees } from 'pdf-lib';

const scripts = {};
function load(name) {
  const code = ts.transpileModule(fs.readFileSync('src/reader/'+name+'.ts','utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const out = scripts['./'+name] = {};
  Function('exports','require','document','window',code)(
    out,key=>key==='pdfjs-dist' ? pdfjs : scripts[key],dom,{clearTimeout,setTimeout});
  return out;
}
const frames = [], sheets = [], prints = [];
let cancelInDialog;
const dom = {
  body:{append(frame){frames.push(frame);}},
  createElement(tag) {
    if (tag === 'canvas') return createCanvas(1,1);
    assert.equal(tag,'iframe');
    const win = new EventTarget(), images = [];
    const frame = {
      style:{},setAttribute(){}, remove(){frames.splice(frames.indexOf(frame),1);},
      contentWindow:win,
      contentDocument:{
        head:{append(){}},body:{append(img){images.push(img);}},
        createElement(name){
          if (name==='style') return {sheet:{cssRules:[],insertRule(s){sheets.push(s);}}};
          assert.equal(name,'img');
          return {style:{},set src(url){
            this.url=url;
            fetch(url).then(r=>r.arrayBuffer()).then(bytes=>{
              this.data=Buffer.from(bytes);this.onload?.();
            },()=>this.onerror?.());
          }};
        },
      },
    };
    win.print=()=>{
      assert.ok(images.every(i=>i.url.startsWith('blob:')));
      win.dispatchEvent(new Event('beforeprint'));
      if (cancelInDialog) return queueMicrotask(()=>cancelInDialog.abort());
      prints.push(images);
      win.dispatchEvent(new Event('afterprint'));
    };
    return frame;
  },
};
const { boxForDrag, regionRaster, MAX_REGION_PIXELS, printPages, withSource } = load('regionGeometry');
const { capturePage, printReader } = load('regionRender');

assert.deepEqual(printPages('',3),[1,2,3]);
assert.deepEqual(printPages(' ２－４ 、1, 6 ',6),[2,3,4,1,6]);
for (const r of ['-1','0','4-2','3-','9','1e1','1.2','+1','①','²','1,,2','2,','1\n2','１，']) {
  assert.throws(()=>printPages(r,7),/readerRegion.rangeInvalid/,r);
}
assert.throws(()=>printPages('',1e6),/readerRegion.printLimit/);
const bounds = {left:250,top:-60,width:800,height:600};
assert.deepEqual(boxForDrag(bounds,450,240,230,90),[0,.25,.25,.25]);
assert.equal(boxForDrag(bounds,260,10,260,15),undefined);
assert.equal(boxForDrag(bounds,260,10,NaN,15),undefined);
for (const w of [12,595.28,841.1,9000,150000]) for (const h of [12,870,6000,17000,200000]) {
  const r = regionRaster(w,h,[0,0,1,1],360);
  assert.ok(r.width*r.height<=MAX_REGION_PIXELS && Math.max(r.width,r.height)<=8192);
}

const test = await PDFDocument.create();
const page = test.addPage([180,120]);
page.setCropBox(20,10,120,70);
page.setRotation(degrees(90));
page.node.set(PDFName.of('UserUnit'),PDFNumber.of(2));
const pixels = [[255,0,0],[0,255,0],[0,0,255],[0,0,0]];
pixels.forEach(([r,g,b],i)=>page.drawRectangle({x:20+60*(i%2),y:10+35*(i<2?1:0),
  width:60,height:35,color:rgb(r/255,g/255,b/255)}));
const marked = test.addPage([300,60]);
// Two existing annotations with appearance streams. Only the blue one is
// printable. Blank page areas are a direct independent oracle.
for (const [x,color,flags] of [[10,'0 0 1',4],[170,'1 0 0',0]]) {
  const ctx = test.context;
  const stream = ctx.flateStream(color+' rg 0 0 120 40 re f',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,120,40]});
  marked.node.addAnnot(ctx.register(ctx.obj({
    Type:'Annot',Subtype:'Square',Rect:[x,10,x+120,50],F:flags,AP:{N:ctx.register(stream)},
  })));
}
const task = pdfjs.getDocument({data:await test.save(),useSystemFonts:false,isEvalSupported:false});
const doc = await task.promise;
const signal = new AbortController().signal;
try {
  const preview = createCanvas(1,1);
  // Independently rotate the color grid. All four corners exercise the PDF
  // transform, including the offsets for crops away from the page origin.
  const quadrants = [[0,[2,0,3,1]],[90,[3,2,1,0]],[180,[1,3,0,2]],[270,[0,1,2,3]],[-90,[0,1,2,3]]];
  for (const [degrees,colors] of quadrants) for (const [nBox,index] of colors.entries()) {
    const box = [nBox%2/2,nBox<2?0:.5,.5,.5];
    const {blob,width,height} = await capturePage(doc,1,degrees,box,signal,preview);
    const tagged = withSource(blob,'测试.pdf · 第 1 页');
    const bytes = Buffer.from(await tagged.arrayBuffer());
    const n = bytes.readUInt32BE(33), chunk = bytes.subarray(37,41+n);
    assert.equal(crc32(chunk),bytes.readUInt32BE(41+n));
    assert.equal(chunk.toString(),'iTXtSource\0\0\0\0\0测试.pdf · 第 1 页');
    const image = await loadImage(bytes);
    const expected = degrees%180===0 ? [350,600] : [600,350];
    assert.deepEqual([image.width,image.height],expected);
    assert.deepEqual([width,height],expected);
    const out=createCanvas(width,height).getContext('2d');
    out.drawImage(image,0,0);
    for(const [x,y] of [[3,3],[width-4,3],[width-4,height-4],[3,height-4]]) {
      assert.deepEqual(Array.from(out.getImageData(x,y,1,1).data),[...pixels[index],255]);
    }
  }
  const absent = {numPages:2,getPermissions:async()=>[]};
  await assert.rejects(capturePage(absent,1,0,[0,0,1,1],signal,preview),/readerRegion.denied/);
  await assert.rejects(printReader({getReaderDocument:()=>absent,getReaderRotation:()=>0},signal,()=>{}),/readerRegion.denied/);
  const viewer = {getReaderDocument:()=>doc,getReaderRotation:()=>0};
  const reports=[];
  await printReader(viewer,signal,(n,total)=>reports.push([n,total]),undefined,'２、１');
  assert.deepEqual(reports,[[1,2],[2,2]]);
  assert.deepEqual(sheets,['@page paper0{size:300.000pt 60.000pt;margin:0}','@page paper1{size:140.000pt 240.000pt;margin:0}']);
  assert.equal(prints.length,1);
  assert.deepEqual(prints[0].map(img=>img.style.page),['paper0','paper1']);
  assert.deepEqual(prints[0].map(img=>img.style.aspectRatio),['300 / 60','140 / 240']);
  assert.equal(frames.length,0);
  const output = await loadImage(prints[0][0].data);
  const marks = createCanvas(300,60).getContext('2d');
  marks.drawImage(output,0,0,300,60);
  assert.deepEqual([...marks.getImageData(60,30,1,1).data],[0,0,255,255]);
  assert.deepEqual([...marks.getImageData(225,30,1,1).data],[255,255,255,255]);
  const screen = await capturePage(doc,2,0,[0,0,1,1],signal,preview);
  marks.drawImage(await loadImage(Buffer.from(await screen.blob.arrayBuffer())),0,0,300,60);
  assert.deepEqual([...marks.getImageData(225,30,1,1).data],[255,0,0,255]);
  for(const img of prints[0]) await assert.rejects(fetch(img.url));
  const aborted = new AbortController();
  await assert.rejects(printReader(viewer,aborted.signal,()=>aborted.abort()),{name:'AbortError'});
  let rotation = 0;
  const live = {...viewer,getReaderRotation:()=>rotation};
  await assert.rejects(printReader(live,signal,()=>rotation=90),{name:'AbortError'});
  await assert.rejects(printReader(live,signal,()=>{},{numPages:1},'1'),/readerRegion.failed/);
  cancelInDialog = new AbortController();
  await assert.rejects(printReader(viewer,cancelInDialog.signal,()=>{},undefined,'2'),{name:'AbortError'});
  assert.equal(frames.length,0);
  assert.equal(prints.length,1);
  console.log('PASS region geometry, 20 rotated crops, PNG provenance, print ranges, mixed page sizes, annotation flags, permissions and abort cleanup');
} finally {await task.destroy()}
