import type { PaperGraph, PaperNode, ContentOptions } from '../../src/features/paperMap/types';

export type Example = PaperGraph & { lines:string[]; bibliography?:string[] };
type ObjectNode = PaperNode & {cells?:string[][]; steps?:string[]};
declare const EXAMPLES: {ecology:Example;humanities:Example};
declare global {
  interface Window { TeXlinePapers?: typeof EXAMPLES & { media:typeof media; compactTable:typeof compactTable } }
}

function dataTable(host:HTMLElement,rows:string[][],width:number,height:number) {
  const table=document.createElement('table');
  table.style.fontSize=Math.min(width/12.8,height/5.65,20)+'px';
  rows.forEach((cells,i)=>{
    const row=table.insertRow();
    cells.forEach(text=>{
      const el=document.createElement(i?'td':'th');
      el.textContent=text;
      row.append(el);
    });
  });
  host.append(table);
}

function media(host:HTMLElement,node:ObjectNode,{width=200,height=90,signal}:ContentOptions) {
  if(node.images?.length){
    host.classList.add('map-plates');
    for(const file of node.images){
      const img=document.createElement('img');
      img.alt=node.title;
      img.width=900;
      img.height=610;
      img.style.width=Math.min((width-5*(node.images.length-1))/node.images.length,height*900/610)+'px';
      img.decoding='async';
      img.src='assets/map/'+file.replace(/\.png$/,'.webp');
      img.onerror=()=>{if(!signal.aborted)host.textContent=node.title};
      signal.addEventListener('abort',()=>{img.onerror=null;img.removeAttribute('src')},{once:true});
      host.append(img);
    }
  } else if(node.cells){
    dataTable(host,node.cells,width,height);
  } else {
    host.classList.add('map-excerpt');

    if(node.bib) {
      host.classList.add('map-author');
      host.textContent=node.bib.author||'';
    } else if(node.steps){
      const list=document.createElement('ol');
      for(const step of node.steps){
        const item=document.createElement('li');
        item.textContent=step;
        list.append(item);
      }
      if(height>=93) host.append(list);
      else host.textContent=node.title;
    } else host.textContent=node.title;
  }
}
// The desktop portrait layout suppresses thumbnails if the caption and
// image cannot fit together. Put the data beside Methods when there is
// enough blank space to show all four rows without another caption.
function compactTable(scene:HTMLElement,select:(node:PaperNode)=>void){
  const table=EXAMPLES.ecology.nodes.find(n=>n.kind==='table')!;
  const heading=scene.querySelector<HTMLButtonElement>('.pm-heading[data-pm-node="'+table.parentId+'"]');
  if(!heading || scene.querySelector('[data-kind=table]')) return;
  const label=heading.querySelector<HTMLElement>('.pm-name')!;
  const left=(el:Element)=>Math.floor(el.getBoundingClientRect().left-scene.getBoundingClientRect().left);
  const width=Math.min(160,left(label)-30);
  if(width<115)return;
  const height=Math.min(60,Math.floor(width*.45));
  const top=heading.offsetTop+Math.round((heading.offsetHeight-height)/2);
  const overlap=Array.from(scene.querySelectorAll<HTMLElement>('.pm-node')).some(n=>
    n!==heading && left(n.querySelector('.pm-name')??n)<width+16 && n.offsetTop<top+height+3 && n.offsetTop+n.offsetHeight>top-3);
  if(overlap)return;
  const button=document.createElement('button');
  button.className='pm-node map-inline-table';
  button.dataset.pmNode=table.id;
  button.dataset.kind=table.kind;
  button.setAttribute('aria-label',table.title);
  button.style.setProperty('--branch-length',Math.max(0,left(label)-width-21)+'px');
  Object.assign(button.style,{left:'10px',top:top+'px',height:height+'px',width:width+'px'});
  const body=document.createElement('span');
  body.className='pm-media';
  dataTable(body,(table as ObjectNode).cells!,width,height);
  button.append(body);
  button.onclick=()=>select(table);
  scene.append(button);
}
window.TeXlinePapers={...EXAMPLES,media,compactTable};
