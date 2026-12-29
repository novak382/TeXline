import { PdfViewerController } from '../pdf/pdfViewer';
import { parsePageNumber } from '../ui/pdfReadingDock';
import { monoIcon } from '../ui/icons';
import type { Lang } from '../ui/i18n';

export function secondPane(primary:PdfViewerController, desk:HTMLElement,lang:Lang,
    t:(key:string)=>string,close:()=>void,openUrl:(url:string)=>void,paint:()=>void) {
  const host=document.createElement('section');
  host.id='r-secondary';host.className='pdf-pane-primary';
  host.innerHTML=`<div class="pdf-scroll" tabindex="-1"></div>
    <div class="r-split-page pdf-sel-pill visible">
      <button data-do="back">${monoIcon('arrowLeft')}</button>
      <button data-do="prev">${monoIcon('back')}</button>
      <input inputmode="numeric" autocomplete="off" class="pdf-page-input" /><span></span>
      <button data-do="next">${monoIcon('chevronRight')}</button>
      <button data-do="minus">−</button><button data-do="plus">+</button>
      <button data-do="close">${monoIcon('close')}</button>
    </div>`;
  const scroll=host.querySelector<HTMLElement>('.pdf-scroll')!;
  const input=host.querySelector('input')!;
  const label=host.querySelector('span')!;
  const tool=(key:string)=>host.querySelector<HTMLButtonElement>('[data-do='+key+']')!;
  let current=1,total=0,closed=false,frame=0;
  const divider=document.createElement('div');
  divider.className='r-divider';divider.tabIndex=0;divider.setAttribute('role','separator');
  divider.setAttribute('aria-label',t('readerPro.split'));
  let ratio=50;
  const adjust=(n:number)=>{
    ratio=Math.max(30,Math.min(70,n));
    desk.style.setProperty('--ratio',ratio+'%');
    divider.setAttribute('aria-valuenow',Math.round(ratio).toString());
  };
  adjust(ratio);
  desk.append(divider,host);desk.classList.add('two-views');
  divider.onpointerdown=e=>{divider.setPointerCapture(e.pointerId);e.preventDefault();};
  divider.onpointermove=e=>{
    if(!divider.hasPointerCapture(e.pointerId))return;
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>{
      const r=desk.getBoundingClientRect();
      adjust(100*(desk.clientWidth<790?(e.clientY-r.top)/r.height:(e.clientX-r.left)/r.width));
    });
  };
  divider.ondblclick=()=>adjust(50);
  divider.onkeydown=e=>{
    if(!['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(e.key))return;
    e.stopPropagation();e.preventDefault();adjust(ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-5:5));
  };
  const viewer=new PdfViewerController(host,scroll,{
    onInverseSync(){},getLang:()=>lang,onOpenExternalUrl:openUrl,
    onHistoryChange(can){tool('back').hidden=!can;},
    onStatusChange(p,n){
      current=p;total=n;
      if(input!==document.activeElement)input.value=String(p);
      input.style.width=(Math.max(2,String(n).length)+1)+'ch';
      label.textContent='/ '+n;tool('prev').disabled=p<=1;tool('next').disabled=p>=n;
    },
    onPagesRebuilt:paint,
  });
  function go(p:number){
    if(p<1||p>total||!Number.isInteger(p))return;
    if(current!==p)viewer.pushHistory();
    viewer.goToPage(p,true);
  }
  function bind(key:string,title:string,fn:()=>void) {
    const b=tool(key);b.title=t(title);b.setAttribute('aria-label',b.title);
    b.onclick=()=>{fn();scroll.focus({preventScroll:true});};
  }
  bind('prev','reader.previous',()=>go(current-1));
  bind('next','reader.next',()=>go(current+1));
  bind('back','reader.back',()=>viewer.goBack());
  bind('plus','reader.larger',()=>viewer.zoomIn());
  bind('minus','reader.smaller',()=>viewer.zoomOut());
  bind('close','reader.close',close);
  tool('back').hidden=true;
  input.setAttribute('aria-label',t('reader.page'));
  input.onfocus=()=>input.select();
  input.oninput=()=>input.removeAttribute('aria-invalid');
  input.onblur=()=>{input.value=String(current);input.removeAttribute('aria-invalid');};
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'||e.key==='Enter'){
      e.preventDefault();e.stopPropagation();
      if(e.key==='Enter'){
        const p=parsePageNumber(input.value,total);
        if(!p){input.setAttribute('aria-invalid','true');input.select();return;}
        go(p);
      }
      input.value=String(current);input.blur();scroll.focus({preventScroll:true});
    }
  };
  host.onkeydown=e=>{
    if(e.defaultPrevented||e.isComposing||e.target===input)return;
    if(e.ctrlKey||e.metaKey){
      if(e.key==='g')input.focus();
      else if(e.key==='='||e.key==='+')viewer.zoomIn();
      else if(e.key==='-')viewer.zoomOut();
      else if(e.key==='0')void viewer.setFitMode('fitWidth');
      else if(e.key==='a'){e.stopPropagation();return;}
      else return;
    }else if(e.key==='ArrowLeft') e.altKey?viewer.goBack():go(current-1);
    else if(e.key==='ArrowRight')e.altKey?viewer.goForward():go(current+1);
    else if(['ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key)){
      e.stopPropagation();return;
    }else return;
    e.preventDefault();e.stopPropagation();
  };

  const center=primary.getReadingCenter();
  const ready=viewer.loadSharedFrom(primary).then(async ok=>{
    if(!ok||closed)return false;
    if(center)await viewer.restoreReadingCenter(center);
    if(!closed)paint();
    return !closed;
  });
  return {viewer,scroll,ready,go,destroy(){
    if(closed)return;
    closed=true;cancelAnimationFrame(frame);viewer.destroy();host.remove();divider.remove();
    desk.classList.remove('two-views');desk.style.removeProperty('--ratio');
  }};
}
