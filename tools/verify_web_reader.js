// Inserted into the test copy only. No clipboard mutation, network calls, or editor commands.
const bridge = chrome.webview, post = cmd => bridge.postMessage(cmd);
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const $ = id => document.getElementById(id);
const assert = (ok, text) => { if (!ok) throw Error(text); };
const until = async (test, name) => {
  for (let i=0; i<120; i++) { if(test())return; await wait(55); }
  throw Error(name);
};
async function snap(name,ms=220) {
  await wait(ms);
  await new Promise((resolve,reject)=>{
    const cb = e => {
      if (!['capture-error','captured'].includes(e.data.reader)) return;
      bridge.removeEventListener('message',cb);
      e.data.reader === 'captured' ? resolve() : reject(Error('capture'));
    };
    bridge.addEventListener('message',cb); post('snap:'+name);
  });
}
const click = id => $(id).click();
const visible = id => $(id).classList.contains('visible');
const press = (el, key, opts={}) => el.dispatchEvent(new KeyboardEvent('keydown',
  {key,bubbles:true,cancelable:true,...opts}));
async function controls() {
  const field = $('emb-page-input'), errors = [];
  const check = (name,ok) => { if (!ok) errors.push(name); };
  const goto = value => {
    press($('scroll'),'g',{ctrlKey:true});
    field.value=value;
    field.dispatchEvent(new Event('input',{bubbles:true}));
  };
  goto('1e0');
  press(field,'Enter');
  check('invalid page',document.activeElement===field && field.getAttribute('aria-invalid')==='true');
  goto('999999');
  press(field,'Enter');
  check('overflow',document.activeElement===field && field.getAttribute('aria-invalid')==='true');
  press(field,'Escape');
  check('cancel('+field.value+')',field.value==='1' && !field.hasAttribute('aria-invalid'));
  goto('１');
  press(field,'Enter',{isComposing:true});
  check('IME',document.activeElement===field);
  press(field,'Enter');
  check('fullwidth('+field.value+')',document.activeElement!==field && field.value==='1');
  click('more');
  const items = $('menu').querySelectorAll('button'), y = $('scroll').scrollTop;
  press(document.activeElement,'ArrowDown');
  check('next menu item',document.activeElement===items[1] && $('scroll').scrollTop===y);
  press(document.activeElement,'End');
  check('last menu item',document.activeElement===items[items.length-1] && $('scroll').scrollTop===y);
  press(document.activeElement,'Escape');
  check('restore focus',document.activeElement===$('more') && !visible('menu'));
  $('scroll').scrollTop=y;
  click('more'); click('more');
  check('toggle',!visible('menu'));
  click('search'); click('contents');
  check('no overlap',visible('drawer') && !visible('find'));
  $('outline').focus(); press($('outline'),'ArrowRight');
  check('tabs',document.activeElement===$('pins') && $('pins').getAttribute('aria-selected')==='true');
  click('hideDrawer');
  click('search'); $('query').value='absent-query';
  $('query').dispatchEvent(new Event('input'));
  click('hideFind');
  await wait(245);
  check('cancel search',!visible('find') && !$('hits').textContent);
  $('query').value='';
  assert(!errors.length,errors.join(', '));
}
async function verify() {
  await until(()=> $('reader')?.dataset.ready && document.querySelector('.pdf-text-layer span'),'open');
  assert(!performance.getEntriesByType('resource').some(e=>/\/(codemirror|katex|index|main)-/i.test(e.name)), 'editor loaded');
  assert(!document.querySelector('.cm-editor'),'editor mounted');
  await snap('00');
  if (reopen) {
    assert($('bookmark').getAttribute('aria-pressed') === 'true','restore bookmark');
    assert(document.querySelector('.r-marks i'),'restore highlight');
    click('contents'); click('clips'); await snap('01');
    assert($('items').querySelector('div'), 'excerpt list');
    $('items').querySelector('div button:last-child').click();
    assert(!document.querySelector('.r-marks i'),'remove highlight');
    click('hideDrawer'); click('bookmark');
    click('more'); $('menu').children[6].click();
    await snap('08'); return;
  }
  const layer = document.querySelector('.pdf-text-layer');
  const walker = document.createTreeWalker(layer,NodeFilter.SHOW_TEXT);
  let n,txt='',nodes=[];
  while(n=walker.nextNode()){nodes.push([n,txt.length]);txt+=n.textContent;}
  const index = txt.toLowerCase().indexOf(term.toLowerCase());
  assert(index >= 0,'term '+txt.slice(0,750));
  const range = document.createRange();
  const start = nodes.filter(x=>x[1]<=index).pop(), end=nodes.filter(x=>x[1]<index+term.length).pop();
  range.setStart(start[0],index-start[1]); range.setEnd(end[0],index+term.length-end[1]);
  const box = range.getBoundingClientRect();
  $('scroll').scrollTop += box.top-innerHeight*.56;
  await wait(280);
  const select = async () => {
    const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    layer.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,button:0}));
    await until(()=>visible('quote'),'quote');
  };
  if (globalThis.recordReader) {
    await snap('20',0);
    await wait(520);
    await select();
    for (let f=21;f<31;f++) await snap(String(f),0);
    await wait(500);
  } else await select();
  await snap('01');
  assert($('excerpt').textContent.toLowerCase().includes(term.toLowerCase()),'quote content');
  const b=$('quote').getBoundingClientRect();
  assert(b.top>=0 && b.bottom<=innerHeight && b.left>=0 && b.right<=innerWidth,'quote bounds');
  assert(getComputedStyle($('quote')).getPropertyValue('--lg-lens-url'),'glass');
  assert(!$('quote').querySelector('footer').matches(':empty'),'toolbar');
  assert($('ai').textContent && $('copy').textContent,'copy actions visible');
  click('mark');
  if (globalThis.recordReader) {
    for (let f=31;f<38;f++) await snap(String(f),0);
    await wait(500);
    click('contents'); click('clips');
    for (let f=38;f<46;f++) await snap(String(f),0);
    await snap('46',950);
    click('hideDrawer'); await snap('47',350);
  }
  click('bookmark'); await snap('02');
  assert(document.querySelector('.r-marks i'),'highlight');
  click('contents'); click('clips'); await snap('03'); click('hideDrawer');
  if (Number($('emb-page-total').textContent.slice(2))>=200) {
    // Exercise a cold scan before the regular query primes the text cache.
    click('search');
    const q = $('query');
    q.value='Page'; q.dispatchEvent(new Event('input'));
    for (let i=0;i<3;i++) press(q,'Enter');
    await until(()=>$('hits').textContent.includes('/'),'first scan');
    await snap('12');
    assert(/^3\s*\//.test($('hits').textContent),'cold scan lost repeated Enter: '+$('hits').textContent);
    click('hideFind');
    const first=$('emb-page-input');
    first.focus(); first.value='1'; press(first,'Enter');
    await until(()=>first.value==='1','start of document');
  }
  click('search'); $('query').value=term;
  $('query').dispatchEvent(new Event('input'));
  await until(()=>$('hits').textContent.includes('/'),'find '+$('hits').textContent);
  await snap('04'); click('hideFind');
  $('emb-page-input').focus(); await snap('05');
  const initial = $('emb-zoom-label').textContent;
  click('emb-zoom-in'); await until(()=>$('emb-zoom-label').textContent!==initial,'zoom');
  await snap('06',450);
  await controls();
  if (Number($('emb-page-total').textContent.slice(2))>1) {
    click('emb-btn-next'); $('emb-page-input').blur();
    await until(()=>$('emb-page-input').value==='2','next');
    click('emb-btn-back');
    await until(()=>$('emb-page-input').value==='1','return');
  }
  if (Number($('emb-page-total').textContent.slice(2))>=200) {
    click('search');
    const query=$('query');
    query.value='Page';
    query.dispatchEvent(new Event('input'));
    for (let i=0;i<3;i++) press(query,'Enter');
    await until(()=>$('hits').textContent.includes('/'),'rapid find');
    await snap('11');
    assert(/^3\s*\//.test($('hits').textContent),'slow scan lost repeated Enter: '+$('hits').textContent);
    click('hideFind');
    const start=$('emb-page-input');
    start.focus(); start.value='1'; press(start,'Enter');
    await until(()=>start.value==='1','return to start');
    const field=$('emb-page-input');field.focus();field.value='１５６';
    field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    await until(()=>document.querySelector('[data-page="156"] .pdf-text-layer')?.textContent.includes('156'),'page 156');
    await snap('10');
    assert(document.querySelectorAll('.pdf-page-wrap canvas:not([width="0"])').length<20,'unbounded page raster');
    click('emb-btn-back');
    await until(()=>$('emb-page-input').value==='1','return from 156');
  }
  click('contents'); click('outline'); await snap('07'); click('hideDrawer');
  assert(document.querySelector('.r-marks i'),'highlight after scale');
  await snap('08');
}
verify().catch(async err=>{
  const el=document.createElement('pre');el.style.cssText='position:fixed;z-index:9999;top:0;left:0;color:red;background:white;white-space:pre-wrap;max-width:100vw';
  el.textContent=err.stack;document.body.append(el);await snap('99');
}).finally(()=>post('close'));
