// Mounted only by verify_editor_reader.py in the copied application.
const q=s=>document.querySelector(s), wait=ms=>new Promise(r=>setTimeout(r,ms));
const assert=(ok,msg)=>{if(!ok)throw Error(msg)};
const channel=new BroadcastChannel('texline.preview-check');
async function until(fn,msg,ms=9000){
  const end=performance.now()+ms;
  while(!fn()){if(performance.now()>end)throw Error(msg);await wait(40)}
}
async function exercise(emb,shot,recompile){
  const prefix=emb?'#emb-pdf-':'#pdf-', page=emb?'#emb-page-':'#pdf-page-';
  const scroll=q(prefix+'scroll'), current=()=>Number(q(page+'input').value);
  const key=(el,k)=>el.dispatchEvent(new KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true}));
  await until(()=>scroll?.querySelector('.pdf-page-wrap canvas')?.width>10,'no visible page',18000);
  await wait(500);
  const click=sel=>{assert(q(sel),'missing '+sel);q(sel).click()};
  const inside=sel=>{
    const a=q(sel).getBoundingClientRect(),b=scroll.getBoundingClientRect();
    assert(a.left>=b.left-1&&a.right<=b.right+1&&a.top>=b.top-1&&a.bottom<=b.bottom+1,
      'outside pane '+sel+' '+JSON.stringify({a,b}));
  };
  assert(!q('.editor-pdf-nav,.editor-pdf-clip'),'overlay mounted on boot');
  await shot('idle');
  click(page+'total');
  await until(()=>q('.r-thumb canvas')?.width>1,'no thumbs');
  await wait(260);inside('.editor-pdf-nav');await shot('thumbs');
  const thumbs=document.querySelectorAll('.r-thumb canvas');
  assert(thumbs.length>0&&thumbs.length<=7&&!q('.r-pick'),'thumbnail budget / inappropriate tools');
  assert(q('.r-thumb[data-page="2"]').getBoundingClientRect().left>q('.r-thumb[data-page="1"]').getBoundingClientRect().left,'horizontal navigation');
  key(q('.r-thumb[data-page="1"]'),'End');
  await until(()=>q('.r-thumb[data-page="9"] canvas'),'filmstrip to end');
  key(document.activeElement,'Home');
  await until(()=>q('.r-thumb[data-page="2"] canvas'),'filmstrip home');
  click('.r-thumb[data-page="2"]');
  await until(()=>current()===2,'jump to page 2');
  assert(!q('.editor-pdf-nav')&&[...thumbs].every(c=>!c.width&&!c.height),'retained thumbnails');
  click(emb?'#emb-btn-find':'#btn-pdf-find');
  const field=q(prefix+'find-input');
  field.value='spectral gap';field.dispatchEvent(new Event('input',{bubbles:true}));key(field,'Enter');
  const hit=prefix+'find-status';
  await until(()=>q(hit).getAttribute('role')==='button'&&q(hit).textContent.includes('/ 9'),'find result count '+q(hit).textContent);
  click(hit);
  await until(()=>q('.r-result mark'),'no excerpts');
  await wait(270);inside('.editor-pdf-nav');await shot('matches');
  const picked=q('.r-result[data-page="4"]');
  if(!picked){key(document.activeElement,'Home');await wait(120)}
  click('.r-result[data-page="4"]');
  await until(()=>current()===4&&q(hit).textContent.includes('4 / 9'),'hit navigation');
  key(field,'Enter');
  await until(()=>current()===5&&q(hit).textContent.includes('5 / 9'),'next hit after navigation');
  click(hit);await until(()=>q('.r-result'),'list reopen');
  key(document.activeElement,'Escape');
  assert(!q('.editor-pdf-nav')&&q(prefix+'find-bar.visible'),'escape must dismiss only list');
  click(prefix+'find-close');assert(!q(hit).hasAttribute('role'),'stale hit button');
  q(page+'input').value='1';key(q(page+'input'),'Enter');
  await until(()=>current()===1 && scroll.querySelector('[data-page="1"] canvas')?.width>0,'return to first');
  // The page counter changes as soon as the first sheet enters view.
  // The browser may still be scrolling across several thousand CSS pixels.
  // Sample the real viewport on both builds, without changing scroll behavior.
  await wait(480);
  const firstPage=scroll.querySelector('.pdf-page-wrap[data-page="1"]');
  const top=()=>firstPage.getBoundingClientRect().top;
  const topAtCounterWait=top();
  let stableTop=topAtCounterWait,steady=0;
  await until(()=>{
    const y=top();
    if(Math.abs(y-stableTop)>.05){stableTop=y;steady=0;return false}
    return ++steady>=6;
  },'first page did not settle before capture',4000);
  assert(current()===1,'jump left the requested page');
  const menu=emb?'#emb-popover-more':'#popover-more';
  click(emb?'#emb-btn-more':'#btn-more-menu');
  const entry=[...q(menu).querySelectorAll('button')].find(b=>/框选截图|capture region/i.test(b.textContent));
  assert(entry,'no region menu');
  const events=[];
  const trace=new AbortController();
  for(const type of ['blur','focusin','scroll','resize','error','unhandledrejection'])
    window.addEventListener(type,ev=>events.push([type,ev.target?.className||ev.target?.id||'-',ev.message||ev.reason?.message]),{signal:trace.signal,capture:true});
  const changes=new MutationObserver(()=>{const state=[!!q('.editor-pdf-clip'),!!q('.reader-region-plane'),q('.editor-pdf-tip')?.textContent].join();
    if(events.at(-1)!==state)events.push(state);});
  changes.observe(document.body,{childList:true,subtree:true});
  try{
    entry.click();
    await until(()=>q('.reader-region-plane'),'region load',4000);
  }catch(err){throw Error(err.message+JSON.stringify(events.slice(-18)));}
  finally{trace.abort();changes.disconnect();}
  const plane=q('.reader-region-plane'),r=scroll.querySelector('.pdf-page-wrap[data-page="1"]').getBoundingClientRect();
  const pointer=(type,x,y)=>plane.dispatchEvent(new PointerEvent('pointer'+type,{pointerId:4,isPrimary:true,
    bubbles:true,button:0,buttons:type==='up'?0:1,clientX:r.left+r.width*x,clientY:r.top+r.height*y}));
  pointer('down',.27,.224);pointer('move',.83,.314);pointer('up',.83,.314);
  await until(()=>q('.reader-region-tools button[data-action=copy]'),'region rendering');
  await wait(300);
  const copy=q('.reader-region-tools button[data-action=copy]'),sizes=copy.title.split(' · ').at(-1);
  inside('.reader-region-tools');
  assert(parseInt(sizes)>850&&!q('.reader-region-tools [data-action="save"]'),'resolution or extra controls');
  assert(!q('.reader-region-preview'),'compact mode retained a duplicate canvas');
  assert(Math.abs(top()-stableTop)<=.05,'page moved during region selection');
  await shot('region');
  if(recompile)await recompile();
  else {
    // Intercept the write in the private test process. No system clipboard access.
    let payload;
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{payload=items[0]}}});
    copy.click();
    await until(()=>payload,'clipboard data');
    const source=await (await payload.getType('text/plain')).text();
    assert(source.includes('reading-fixture.pdf')&&source.includes('1'),'wrong provenance '+source);
    const png=await payload.getType('image/png');
    const bitmap=await createImageBitmap(png);
    assert(bitmap.width===parseInt(sizes)&&bitmap.width>850,'wrong resolution');
    const canvas=new OffscreenCanvas(200,80),ctx=canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0,200,80);
    const pixels=ctx.getImageData(0,0,200,80).data;
    assert(pixels.some((v,i)=>i%4===0&&v<190),'blank crop');
    bitmap.close();
    delete navigator.clipboard;
  }
  await until(()=>!q('.editor-pdf-clip'),'stale preview retained');
  return {pages:9,thumbs:thumbs.length,hits:9,sizes,topAtCounterWait,stableTop,oldCanvasesReleased:true};
}
channel.onmessage=async ({data})=>{
  if(data!=='dual'||!q('#pdf-scroll'))return;
  try {
    channel.postMessage({dual:await exercise(false,async name=>{channel.postMessage({shot:name});await wait(440)})});
  }catch(e){channel.postMessage({error:e.stack||String(e)})}
};
export async function verifyReadingHistory(app,dir){
  const folder=dir.replace(/[\\/]+$/,'')+'\\', result={};
  const shot=(name,target='editor')=>bridge.invoke('debug.capturePng',{target,path:folder+target+'-'+name+'.png'});
  try{
    const original=app.editor.getText();
    assert(original.startsWith('% reading-history-fixture'),'fixture needed');
    app.settings.autoCompileMode='manual';
    await bridge.invoke('window.setBounds',{target:'editor',x:50,y:50,width,height:980,maximized:false,animate:false});
    await app.setWindowLayoutMode('single',false);
    const compile=async()=>{const res=await app.compileCurrentFile(false,'pdflatex');assert(res?.ok,'compile')};
    await compile();
    await until(()=>app.embeddedPdf?.getReadingCenter(app.currentPdfPath),'missing editor PDF',20000);
    result.embedded=await exercise(true,shot,async()=>{
      // A publish of a new PDF must invalidate any capture of the preceding build.
      const pos=app.editor.getText().indexOf('transition operator');
      assert(pos>0,'missing text');
      app.editor.replaceRangeAtomic(pos,pos+10,'stochastic',0);
      await compile();
    });
    app.editor.undo();
    assert(app.editor.getText()===original,'source undo failed');
    await compile();
    channel.onmessage=({data})=>{
      if(data.shot)void shot(data.shot,'pdf');
      else if(data.error)result.error=data.error;
      else if(data.dual)result.dual=data.dual;
    };
    await app.setWindowLayoutMode('dual',false);
    await app.openSeparatePdfWindow(false);
    await until(()=>!!app.readingPdf?.center,'dual not ready',19000);
    await bridge.invoke('window.setBounds',{target:'pdf',x:20,y:30,width:960,height:920,maximized:false,animate:false});
    await wait(450);
    channel.postMessage('dual');
    await until(()=>result.dual||result.error,'dual timeout',28000);
    assert(!result.error,result.error);
    assert(app.editor.getText()===original,'source changed');
  }catch(e){
    result.error=e.stack||String(e);await shot('failed').catch(()=>{});
    await shot('failed','pdf').catch(()=>{});
  }finally{
    channel.close();
    await bridge.invoke('debug.writeText',{path:folder+'preview.json',text:JSON.stringify(result,null,2)});
    await bridge.invoke('window.close');
  }
}
