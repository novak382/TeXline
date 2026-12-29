import type * as Pdf from 'pdfjs-dist';
import { bridge } from '../bridge/nativeBridge';
import { buildPdfResourceUrl } from '../bridge/platform';

type Run = [string,number,number,number,number];
type Geometry = {width:number;height:number};
type Render = {viewport:Pdf.PageViewport;canvasContext:CanvasRenderingContext2D;transform?:number[]};
type Wire = {hash:string;token:string};
const token = () => crypto.randomUUID();
const cancelled = () => new DOMException('Cancelled','AbortError');
function resource(id:string) {
  if(!/^[a-f0-9]{64}$/.test(id))throw Error('Invalid PDF resource');
  return 'https://texline.pdf/native/'+id;
}
function viewport({width:w,height:h}:Geometry,scale:number):Pdf.PageViewport {
  return {
    width:w*scale,height:h*scale,scale,rotation:0,offsetX:0,offsetY:0,userUnit:1,
    viewBox:[0,0,w,h],transform:[scale,0,0,-scale,0,h*scale],
    convertToViewportPoint:(x:number,y:number)=>[x*scale,(h-y)*scale],
    convertToPdfPoint:(x:number,y:number)=>[x/scale,h-y/scale],
    convertToViewportRectangle:([x,y,u,v]:number[])=>[x*scale,(h-y)*scale,u*scale,(h-v)*scale],
    clone:(opts?:{scale?:number})=>viewport({width:w,height:h},opts?.scale??scale),
  } as unknown as Pdf.PageViewport;
}

class Session {
  readonly session=token();
  closed=false;
  private compatibility?:Pdf.PDFDocumentLoadingTask;
  private fallback?:Promise<Pdf.PDFDocumentProxy>;
  private remote=false;
  call<T>(action:string,fields:Record<string,unknown>={},ticket:string=token()) {
    return bridge.invoke<T>('pdf.native',{session:this.session,action,ticket,...fields});
  }
  async legacy(path:string) {
    if(this.closed)throw cancelled();
    return this.fallback??=(async()=>{
      const url=path;
      const lib=await import('./pdfCompatibility');
      if(this.closed)throw cancelled();
      this.compatibility=lib.open(url);
      return this.compatibility.promise;
    })().catch(err=>{
      void this.compatibility?.destroy().catch(()=>{});
      this.compatibility=undefined;this.fallback=undefined;
      throw err;
    });
  }
  async destroy() {
    if(this.closed)return;
    this.closed=true;
    if(this.remote)void this.call('close').catch(()=>{});
    await this.compatibility?.destroy();
  }
  async open(path:string,preview:boolean) {
    const url=buildPdfResourceUrl(path,preview);
    if(!bridge.nativePreview)return this.legacy(url);
    const info=await this.call<{pages:number}>('open',{path,preview}).catch(()=>null);
    if(!info?.pages)throw Error('PDFium open');
    this.remote=true;
    if(this.closed){void this.call('close').catch(()=>{});throw cancelled();}
    const getPage=async(page:number)=>{
      if(this.closed)throw cancelled();
      const size=await this.call<Geometry>('geometry',{page});
      if(this.closed)throw cancelled();
      if(!size)throw Error('PDFium geometry');
      return new NativePage(this,page,size) as unknown as Pdf.PDFPageProxy;
    };
    return {native:true,numPages:info.pages,getPage,destroy:()=>this.destroy(),
      getDestination:(name:string)=>this.call<unknown[]|null>('destination',{name}),
      getPageIndex:async()=>{throw Error('PDFium uses numeric page indices');},
    } as unknown as Pdf.PDFDocumentProxy;
  }
}

export function openTask(path:string,preview=false) {
  const session=new Session();
  return {promise:session.open(path,preview),destroy:()=>session.destroy()} as Pdf.PDFDocumentLoadingTask;
}

class NativePage {
  constructor(private session:Session,readonly pageNumber:number,private size:Geometry){}
  getViewport({scale}:{scale:number}){return viewport(this.size,scale);}
  cleanup(){return true;}
  async getTextContent(){
    const rows=await this.session.call<Run[]>('text',{page:this.pageNumber});
    if(!rows)throw Error('PDFium text');
    return {items:rows.map(([str])=>({str}))};
  }
  async getAnnotations(){
    const data=await this.session.call<unknown[]>('links',{page:this.pageNumber});
    if(!data)throw Error('PDFium annotations');
    for(const a of data as {dest?:unknown[];label?:string}[]){
      if(a.dest&&a.label)Object.assign(a.dest,{nativeDestName:a.label});
    }
    return data;
  }
  layer(container:HTMLDivElement,vp:Pdf.PageViewport){
    let stopped=false;
    const spans:HTMLElement[]=[],items:string[]=[];
    return {
      cancel(){stopped=true;},
      get textDivs(){return spans;},
      get textContentItemsStr(){return items;},
      render:async()=>{
        const rows=await this.session.call<Run[]>('runs',{page:this.pageNumber});
        if(stopped||!container.isConnected)return;
        if(!rows)throw Error('PDFium text layer');
        const fragment=document.createDocumentFragment();
        for(const [str,left,bottom,right,top] of rows){
          const span=document.createElement('span');
          span.textContent=str;span.dir='auto';
          const height=Math.max(1,(top-bottom)*vp.scale);
          Object.assign(span.style,{left:left*vp.scale+'px',top:(this.size.height-top)*vp.scale+'px',
            fontSize:height+'px',fontFamily:'serif'});
          fragment.append(span);spans.push(span);items.push(str);
        }
        container.append(fragment);
        const widths=spans.map(s=>s.getBoundingClientRect().width);
        const zoom=container.getBoundingClientRect().width/vp.width||1;
        spans.forEach((s,i)=>{
          const [,left,,right]=rows[i];
          if(widths[i]>0&&right>left)s.style.transform='scaleX('+((right-left)*vp.scale*zoom/widths[i])+')';
        });
      }
    } as unknown as Pdf.TextLayer;
  }
  // MCP consumes PNG bytes. Render the exact clipped rectangle on PDFium's
  // integer page grid and never decode it into an editor or GPU surface.
  async png(w:number,h:number,fw:number,fh:number,top:number,signal:AbortSignal) {
    const ticket=token();
    signal.throwIfAborted();
    const stop=()=>void this.session.call('cancel',{},ticket).catch(()=>{});
    signal.addEventListener('abort',stop,{once:true});
    let packet:Wire|undefined;
    try{
      packet=await this.session.call<Wire>('render',{page:this.pageNumber,w,h,fw,fh,x:0,y:-top},ticket);
      if(!packet?.token)throw Error('PDFium capture');
      signal.throwIfAborted();
      const response=await fetch(resource(packet.token),{signal,cache:'no-store'});
      if(!response.ok)throw Error('PDFium response');
      const blob=await response.blob();
      signal.throwIfAborted();
      return await new Promise<string>((resolve,reject)=>{
        const r=new FileReader();
        const cancel=()=>r.abort();
        signal.addEventListener('abort',cancel,{once:true});
        r.onloadend=()=>{
          signal.removeEventListener('abort',cancel);
          if(typeof r.result==='string'&&!signal.aborted)resolve(r.result.slice(r.result.indexOf(',')+1));
          else reject(r.error??cancelled());
        };
        r.readAsDataURL(blob);
      });
    }catch(error){
      if(packet?.token)void this.session.call('discard',{token:packet.token}).catch(()=>{});
      throw error;
    }finally{signal.removeEventListener('abort',stop);}
  }
  render(opts:Render){
    const c=opts.canvasContext.canvas;
    return this.raster(c.width,c.height,opts.viewport,opts);
  }
  raster(w:number,h:number,vp:Pdf.PageViewport,opts?:Render){
    const ticket=token(),stop=new AbortController();
    const check=()=>{if(stop.signal.aborted||this.session.closed)throw cancelled();};
    const promise=(async()=>{
      const t=opts?.transform??[1,0,0,1,0,0];
      try{
        if(t[0]!==1||t[1]||t[2]||t[3]!==1)throw Error('transform');
        const r=await this.session.call<Wire>('render',{page:this.pageNumber,w,h,fw:Math.round(vp.width),fh:Math.round(vp.height),
          x:Math.round(t[4]),y:Math.round(t[5])},ticket);
        if(!r?.token)throw Error('raster');
        const img=new Image();img.draggable=false;img.alt='';
        const abort=()=>{
          releaseRaster(img);
          void this.session.call('discard',{token:r.token}).catch(()=>{});
        };
        if(stop.signal.aborted||this.session.closed){abort();throw cancelled();}
        stop.signal.addEventListener('abort',abort,{once:true});
        img.dataset.pdfium=r.hash;
        let watchdog=0;
        try{
          // Network delivery is single-use. Keep a local URL until eviction so
          // a discarded decoder can re-read the page without a second request.
          const response=await fetch(resource(r.token),{signal:stop.signal,cache:'no-store'});
          if(!response.ok)throw Error('Page not available');
          const blob=await response.blob();check();
          img.src=URL.createObjectURL(blob);
          await Promise.race([img.decode(),new Promise<never>((_,reject)=>{
            watchdog=window.setTimeout(()=>reject(Error('Image decode timeout')),3000);
          })]);
          check();
          if(img.naturalWidth!==w||img.naturalHeight!==h)throw Error('size');
          if(opts){opts.canvasContext.drawImage(img,0,0);releaseRaster(img);}
        }catch(e){abort();throw e;}finally{
          clearTimeout(watchdog);
          stop.signal.removeEventListener('abort',abort);
        }
        return img;
      }catch(error){check();throw error;}
    })();
    return {promise,cancel:()=>{
      stop.abort();
      void this.session.call('cancel',{},ticket).catch(()=>{});
    }};
  }
}

export const isNative=(page:Pdf.PDFPageProxy):page is Pdf.PDFPageProxy&NativePage=>page instanceof NativePage;
export type Surface=HTMLImageElement|HTMLCanvasElement;
export function releaseRaster(s:Surface){
  if(s instanceof HTMLImageElement){
    if(s.src.startsWith('blob:'))URL.revokeObjectURL(s.src);
    s.removeAttribute('src');delete s.dataset.pdfium;
  }
  s.width=s.height=0;
}
export function pixels(s:Surface){
  return s instanceof HTMLImageElement?s.naturalWidth*s.naturalHeight:s.width*s.height;
}
