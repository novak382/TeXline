// The desktop renderer uses M x y h13 followed by one to three absolute
// cubics for every primary wire.
// All coordinates here are relative to the stage, including in split view.
export function pose(host:HTMLElement,outgoing=false) {
  const layer=host.querySelector<HTMLElement>('.pm-scene')!;
  const card=layer.querySelector<HTMLElement>('.pm-focus')!;
  const path=layer.querySelector<SVGPathElement>('[data-pm-link]')!;
  const box=host.parentElement!.getBoundingClientRect();
  const rect=(el:Element)=>{
    const r=el.getBoundingClientRect();
    return {x:r.x-box.x,y:r.y-box.y,w:r.width,h:r.height};
  };
  const offset=rect(layer);
  const wire=path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
  wire.splice(2,1);
  for(let i=0;i<wire.length;i+=2){
    wire[i]+=offset.x;
    wire[i+1]+=offset.y;
  }
  const x=wire[wire.length-2]+(wire.length===2?13:0), y=wire[wire.length-1];
  // Split into six equivalent cubics (1, 2 and 3 all divide 6).
  // Padding at the tip instead would fold the returning arc into a cusp.
  const pieces=wire.splice(2);
  let from=[wire[0]+13,wire[1]];
  if(!pieces.length)pieces.push(...from,...from,...from);
  const count=36/pieces.length;
  for(let i=0;i<pieces.length;i+=6){
    let c=pieces.slice(i,i+6);
    for(let n=count;n>1;n--){
      const mix=(u:number[],v:number[])=>[0,1].map(k=>u[k]+(v[k]-u[k])/n);
      const p=mix(from,c),q=mix(c,c.slice(2)),r=mix(c.slice(2),c.slice(4));
      const l=mix(p,q),right=mix(q,r);
      from=mix(l,right);
      wire.push(...p,...l,...from);
      c=[...right,...r,...c.slice(4)];
    }
    wire.push(...c);
    from=c.slice(4);
  }
  if(outgoing) for(const img of layer.querySelectorAll('img')) {
    if(img.complete && img.naturalWidth) img.replaceWith(img.cloneNode());
  }
  const dots=Array.from(layer.querySelectorAll('circle'));
  const tip=dots.find(el=>Math.hypot(el.cx.baseVal.value+offset.x-x,el.cy.baseVal.value+offset.y-y)<1);
  const nodes=Array.from(layer.querySelectorAll<HTMLElement>('.pm-node:not(.pm-focus)'),el=>{
    const r=rect(el);
    const gap=Math.hypot(Math.max(r.x-x,0,x-r.x-r.w),Math.max(r.y-y,0,y-r.y-r.h));
    return {el,x:r.x+r.w/2,y:r.y+r.h/2,gap};
  });
  return {layer,card,path,wire,tip,offset,nodes,...rect(card)};
}

type Pose=ReturnType<typeof pose>;
const move=(x:number,y:number)=>'translate('+x+'px,'+y+'px)';

export function flow(a:Pose,b:Pose,source:HTMLElement,onEnd:()=>void) {
  const host=b.layer.parentElement!;
  const stage=host.parentElement!;
  let flight=0;
  const animations:Animation[]=[];
  const duration=465;
  const run=(el:Element,keys:Keyframe[],ms=duration,delay=0)=>
    animations.push(el.animate(keys,{duration:ms,delay,fill:'backwards',easing:'cubic-bezier(.36,0,.16,1)'}));
  const fade=[{opacity:0},{opacity:1}];
  const {card,wire,layer,offset}=b;
  const number=card.querySelector<HTMLElement>('.pm-number')!;
  const lens=layer.querySelector<HTMLElement>('.pm-lens');
  const line=a.path;
  const original=b.path.getAttribute('d')!;
  // Keep a single live stroke, even during a mid-flight reversal.
  for(const name of line.getAttributeNames())line.removeAttribute(name);
  for(const name of b.path.getAttributeNames())line.setAttribute(name,b.path.getAttribute(name)!);
  b.path.replaceWith(line);
  a.card.querySelectorAll('.pm-number,.pm-surface,.pm-port').forEach(el=>el.remove());
  a.tip?.remove();
  a.layer.inert=true;
  a.layer.setAttribute('aria-hidden','true');
  a.layer.classList.add('map-trail');
  Object.assign(a.layer.style,{left:a.offset.x+'px',top:a.offset.y+'px',width:a.offset.w+'px',height:a.offset.h+'px'});
  stage.insertBefore(a.layer,host);
  a.layer.style.opacity='0';
  run(a.layer,[{opacity:1},{opacity:0}],206);
  // The nearest free position supplies motion only. Never reuse node ids
  // between papers, or turn a visual match into a semantic relation.
  const pool=a.nodes.slice();
  const attached=b.tip && !layer.querySelector('[data-pm-spine]')
    ? b.nodes.find(n=>n.gap<=14)?.el : undefined;
  for(const node of b.nodes){
    const dist=(p:typeof node)=>Math.hypot(node.x-p.x,node.y-p.y);
    const old=pool.sort((p,q)=>dist(p)-dist(q)).shift();
    const x=old ? old.x-node.x : (b.wire[0]-node.x)*.16;
    const y=old ? old.y-node.y : (b.wire[1]-node.y)*.16;
    if(old)run(old.el,[{transform:'none'},{transform:move(-x,-y)}]);
    if(node.el!==attached)run(node.el,[{transform:move(x,y)},{transform:'none'}]);
    run(node.el,fade,210,old ? 78 : 121);
  }
  for(const el of layer.querySelectorAll('.pm-connections path,circle')){
    if(el!==line&&el!==b.tip)run(el,fade,220,163);
  }
  for(const el of card.querySelectorAll('.pm-caption,.pm-media,.pm-port'))run(el,fade,198,70);
  if(stage.dataset.level==='source') {
    run(source,fade,215,145);
    run(stage.querySelector('.map-route')!,fade,165,270);
  }
  const started=performance.now();
  const width=stage.clientWidth;
  const height=stage.clientHeight;
  const tmp=wire.slice();
  function tick(now:number) {
    const t=Math.min(1,Math.max(0,(now-started)/duration));
    if(t===1) {
      line.setAttribute('d',original);
      for(const el of [number,card,lens,b.tip,attached])if(el)el.style.transform='';
      a.layer.remove();
      onEnd();
      return;
    }
    const q=(1-t)**3*(1+3*t);
    const dx=(a.x-b.x)*q,dy=(a.y-b.y)*q;
    const sx=1+(a.w/b.w-1)*q,sy=1+(a.h/b.h-1)*q;
    if(t<.55) a.card.style.transform=move(dx-a.x+b.x,dy-a.y+b.y)+' scale('+sx*b.w/a.w+','+sy*b.h/a.h+')';
    card.style.transform=move(dx,dy)+' scale('+sx+','+sy+')';
    if(lens)lens.style.transform=move(dx+16*(1-sx),dy+16*(1-sy))+' scale('+sx+','+sy+')';
    for(let i=0;i<wire.length;i++)
      tmp[i]=Math.round((wire[i]+(a.wire[i]-wire[i])*q-(i%2?offset.y:offset.x))*1000)/1000;
    // A right-hand connection becoming a lower branch must round the
    // outer corner of the bubble instead of taking a shortcut through it.
    const right=b.x+dx+sx*b.w-offset.x+9;
    const bottom=b.y+dy+sy*b.h-offset.y+9;
    const push=Math.max(0,Math.min(right-tmp[36],bottom-tmp[37],
      width-offset.x-tmp[36]-6,height-offset.y-tmp[37]-8,320*q*(1-q)));
    for(let i=8;i<=36;i+=2){
      const amount=push*((i-8)/28)**2;
      tmp[i]+=amount;
      tmp[i+1]+=amount;
    }
    const nx=(tmp[0]+offset.x-b.x-dx)/sx-(wire[0]-b.x);
    const ny=(tmp[1]+offset.y-b.y-dy)/sy-(wire[1]-b.y);
    number.style.transform=move(nx,ny)+' scale('+1/sx+','+1/sy+')';
    line.setAttribute('d','M'+tmp[0]+' '+tmp[1]+' h13 C'+tmp.slice(2).join(' '));
    const follow=move(tmp[36]+offset.x-wire[36],tmp[37]+offset.y-wire[37]);
    if(b.tip)b.tip.style.transform=follow;
    if(attached)attached.style.transform=follow;
    flight=requestAnimationFrame(tick);
  }
  tick(started);
  return ()=>{
    cancelAnimationFrame(flight);
    animations.forEach(a=>a.cancel());
    a.layer.remove();
  };
}
