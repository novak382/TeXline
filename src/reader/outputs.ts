import type { PagePlan, ReaderMark } from './readerTypes';

const host = window.chrome!.webview! as unknown as {
  postMessage(message:string):void;
  addEventListener(type:'message',f:(e:MessageEvent)=>void):void;
  removeEventListener(type:'message',f:(e:MessageEvent)=>void):void;
};
type Kind = 'pdf'|'png'|'zip'|'json';
export const byteBudget = 128 * 1024 * 1024;
export function filename(name: string, suffix: string, type:Kind) {
  return (name.replace(/\.pdf$/i,'').replace(/[^\p{L}\p{N} ._()\-]/gu,'_').slice(0,88).trim() || 'Paper')+'-'+suffix+'.'+type;
}

function command(id:string, payload:Record<string,unknown>) {
  return new Promise<void>((resolve,reject)=>{
    const reply = (e:MessageEvent) => {
      const m=e.data;
      if (!m || m.reader!=='output' || m.id!==id) return;
      host.removeEventListener('message',reply);
      if (m.ok) resolve();
      else if (m.cancelled) reject(new DOMException('','AbortError'));
      else reject(Error(m.code==='exists'?'readerPro.exists':m.code==='changed'?'readerPro.changed':'readerPro.failed'));
    };
    host.addEventListener('message',reply);
    try { host.postMessage('out:'+JSON.stringify({...payload,id})); }
    catch(e){host.removeEventListener('message',reply); reject(e);}
  });
}

let writing=false;
export async function saveOutput(name:string,type:Kind,data:Uint8Array|Blob|null,signal?:AbortSignal) {
  if (writing) throw Error('readerPro.busy');
  const id=crypto.randomUUID();
  const step=(op:string,fields={})=>command(id,{op,...fields});
  let opened=false;
  try {
    signal?.throwIfAborted();
    writing=true;
    if (!data) return await step('copy',{name,type});
    const bytes=data instanceof Blob?data.size:data.length;
    await step('begin',{name,type,bytes});
    opened=true;
    for(let start=0;start<bytes;start+=262144) {
      signal?.throwIfAborted();
      const packet=data instanceof Blob?new Uint8Array(await data.slice(start,start+262144).arrayBuffer()):data.subarray(start,start+262144);
      let binary='';
      for(let i=0;i<packet.length;i+=16384) binary+=String.fromCharCode(...packet.subarray(i,i+16384));
      await step('data',{data:btoa(binary)});
    }
    signal?.throwIfAborted();
    await step('finish');opened=false;
  } finally {
    if(opened) host.postMessage('out:'+JSON.stringify({id,op:'abort'}));
    writing=false;
  }
}

export async function editPdf(
  source:()=>Promise<Uint8Array>, size:number, signal:AbortSignal,
  options:{ detach?:boolean; plans?:PagePlan[]; split?:boolean; others?:File[];
    marks?:ReaderMark[];replace?:boolean;prune?:boolean }
):Promise<{bytes:Uint8Array;marks?:ReaderMark[]}> {
  const files=options.others ?? [];
  if (files.length>31 || size + files.reduce((sum,f)=>sum+f.size,0)>byteBudget) throw Error('readerPro.tooLarge');
  signal.throwIfAborted();
  const sources=[await source()];
  let bytes=sources[0].byteLength;
  if (!bytes || bytes>byteBudget) throw Error('readerPro.tooLarge');
  for (const f of files) {
    signal.throwIfAborted();
    if ((bytes+=f.size)>byteBudget) throw Error('readerPro.tooLarge');
    sources.push(new Uint8Array(await f.arrayBuffer()));
  }
  signal.throwIfAborted();
  const w=new Worker(new URL('./outputWorker.ts',import.meta.url),{type:'module'});
  try {
    return await new Promise((resolve,reject)=>{
      signal.onabort=()=>reject(new DOMException('','AbortError'));
      w.onerror=()=>reject(Error('readerPro.failed'));
      w.onmessageerror=()=>reject(Error('readerPro.failed'));
      w.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
      w.postMessage({action:options.detach?'detach':'write',sources,plans:options.plans??[],split:!!options.split,
        marks:options.marks??[],replace:!!options.replace,prune:!!options.prune},sources.map(s=>s.buffer));
    });
  } finally { signal.onabort=null; w.terminate(); }
}
