async function runExtra(){
  if(config.test==='links'){
    const anchors = await until(()=>all('#scroll .pdf-link-hot[data-has-dest="1"]').length>=4 && all('#scroll .pdf-link-hot[data-has-dest="1"]'),'links');
    for(let i=0;i<4;i++){
      const a=anchors[i];
      a.dispatchEvent(new MouseEvent('mouseenter',{buttons:0}));
      await until(()=>q('.pdf-link-preview.visible canvas')?.width>2 && a.classList.contains('is-previewing'),'popover '+i);
      bounds('.pdf-link-preview.visible');
      // A label alone is not a usable preview. This fixture includes a
      // title and a separate line of content. The figure has blue nodes.
      const preview=q('.pdf-link-preview.visible canvas');
      const {width,height}=preview;
      const data=preview.getContext('2d').getImageData(0,0,width,height).data;
      let bands=0,last=-100,blue=0;
      for(let y=0;y<height;y++){
        let ink=false;
        for(let x=0;x<width;x++){
          const k=(y*width+x)*4;
          if(data[k+3]>100 && data[k]<170)ink=true;
          if(data[k+3]>240 && data[k+2]>215 && data[k]<55 && data[k+1]>=64 && data[k+1]<96)blue++;
        }
        if(ink){if(y-last>8)bands++;last=y;}
      }
      (report.previewBands??=[]).push({bands,blue,width,height});
      check(bands>=2&&(i!==2||blue>40),'label without content '+i+' '+bands+' '+blue);
      await snap(1+i);
      a.dispatchEvent(new MouseEvent('mouseleave'));
      await until(()=>!q('.pdf-link-preview.visible'),'dismiss');
    }
    anchors[1].click();
    const number=()=>q('#emb-page-input').value;
    await until(()=>number()==='3','target');
    await snap(5);
    const key=key=>q('#scroll').dispatchEvent(new KeyboardEvent('keydown',{key,altKey:true,bubbles:true,cancelable:true}));
    key('ArrowLeft');await until(()=>number()==='1','back');
    await snap(6);
    key('ArrowRight');await until(()=>number()==='3','forward');
    await snap(7);
    click('#split');
    await until(()=>q('#r-secondary canvas')?.width>5,'share');
    click('#split');
    return;
  }
  if(config.test==='edit'){
    click('#contents');
    await until(()=>visible('#drawer'),'drawer');
    click('#comments');
    await until(()=>q('#items .r-action button'),'reedit action');
    await snap(1);
    click('#items .r-action button');
    const mark=k=>q(page1+' [data-ink-kind="'+k+'"]');
    await until(()=>all(page1+' [data-ink-id]').length===6,'restore six');
    await snap(2);
    click('#split');
    await until(()=>all('#r-secondary [data-ink-id]').length===6,'mirror split annotations');
    click('#split');
    await wait(450);
    const open=async k=>{
      if(!visible('#ink-bar')){
        click('#annotate');
        await until(()=>visible('#ink-bar'),'open ink');
      }
      click('#ink-bar [data-ink-tool=select]');
      pointer(mark(k),'down',point(.5,.5));
      await until(()=>q('#ink-editor textarea'),'edit '+k);
    };
    await open('note');
    check(q('#ink-editor textarea').value==='Rechecked · 已核对','restored note');
    input('#ink-editor textarea','Edited · 已复核');
    await snap(3);
    click('#ink-editor [data-ink-tool=apply]');
    await until(()=>!q('#ink-editor'),'saved note');
    await open('text');
    check(q('#ink-editor textarea').value==='公式 · Fig. 2','restored free text');
    click('#ink-editor [data-ink-tool=remove]');
    await until(()=>!mark('text') && all(page1+' [data-ink-id]').length===5,'delete');
    await snap(4);
    click('#ink-bar [data-ink-tool=save]');
    await saved();
    return;
  }
  if(config.test==='ask'){
    const ask='#reader-ask';
    const prompt=async (image)=>{
      await until(()=>q(ask+'[open]'),'open ask');
      if(image)await until(()=>q(ask+' section img')?.naturalWidth>30,'region preview');
      else check(q(ask+' section p')?.textContent.toLowerCase().includes(config.term),'preview excerpt');
      const question=ask+' textarea', send=ask+' [data-ask=send]';
      check(q(question).value.trim()&&!q(send).disabled,'question and enabled send');
      input(question,'');
      check(q(send).disabled,'empty prompt blocked');
      input(question,'Explain the notation');
      check(!q(send).disabled,'valid prompt');
      await snap(image?4:2);
      bounds(ask);
      click(ask+' [data-ask=close]');
      await until(()=>!q(ask),'ask close');
    };
    const layer=await until(()=>q(page1+' .pdf-text-layer span')?.closest('.pdf-text-layer'),'layer');
    selectTerm(layer,config.term);
    pointer(layer,'up',point(.4,.45));
    await until(()=>visible('#quote'),'quote');
    await snap(1);
    const painted=id=>q(id).getClientRects().length>0;
    check(!painted('#excerpt')&&painted('#copy')&&painted('#quickInk')&&painted('#ask'),'compact selection');
    check(q('#quote').getBoundingClientRect().height<52,'compact height');
    click('#clipMore');
    check(painted('#excerpt')&&painted('#ai'),'source copy and excerpt');
    bounds('#quote');
    click('#clipMore');
    check(!painted('#ai')&&painted('#ask'),'back to single row');
    click('#ask');
    await prompt(false);
    click('#region');
    const plane=await until(()=>q('.reader-region-plane'),'plane');
    pointer(plane,'down',point(.2,.25));
    pointer(plane,'move',point(.8,.56));
    pointer(plane,'up',point(.8,.56));
    const button='.reader-region-tools [data-action=ask]';
    await until(()=>q(button),'region');
    await snap(3);
    click(button);
    await prompt(true);
    return;
  }
  click('#split');
  const second='#r-secondary .pdf-scroll';
  const inputSel='.r-split-page input';
  await until(()=>q(second+' canvas')?.width>5 && q(inputSel)?.value,'second view');
  await snap(1,500);
  bounds('.r-split-page');
  const width=()=>q(page1).getBoundingClientRect().width;
  const width2=()=>q(second+' .pdf-page-wrap').getBoundingClientRect().width;
  const a=width(), b=width2();
  click('.r-split-page [data-do=plus]');
  await until(()=>width2()>b+1,'zoom in secondary');
  await snap(2,420);
  check(Math.abs(width()-a)<2,'primary zoom changed');
  const left=q('#scroll').scrollTop;
  input(inputSel,'２');press(inputSel,'Enter');
  await until(()=>q(inputSel)?.value==='2','page in secondary');
  await snap(3,420);
  check(Math.abs(q('#scroll').scrollTop-left)<2,'changed primary scroll');
  press('.r-divider','ArrowDown');
  await until(()=>q('.r-divider').getAttribute('aria-valuenow')==='55','resize');
  await snap(4,420);
  click('.r-split-page [data-do=close]');
  await until(()=>!q(second)&&!q('.r-divider'),'close');
}
