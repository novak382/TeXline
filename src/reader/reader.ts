import '../styles/theme.css';
import './reader.css';
import './professional.css';
import { glyph } from './glyphs';
import { originalClip, turnBox } from './clippings';
import type { PagePlan } from './readerTypes';
import { filename, saveOutput, editPdf } from './outputs';
import { PdfViewerController } from '../pdf/pdfViewer';
import { setCurrentLang, tr, type MessageKey } from '../ui/i18n';
import { monoIcon, renderMonoSvg } from '../ui/icons';
import { initLiquidGlassMotion, destroyLiquidGlassRuntime } from '../ui/liquidGlass';
import { embeddedDockMarkup, readingDock } from '../ui/pdfReadingDock';
import { Notebook, selectionClip, paintNotes, pageLabel, type Entry } from './clippings';

type State = { max: boolean; full: boolean };
type Start = State & { en: boolean; id: string; name: string; size:number; legacyTop?: number; legacyScale?: number };
const host = window.chrome!.webview!;
const post = (verb: string) => host.postMessage(verb);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string, icon: string) => `<button id="${id}" type="button">${icon}</button>`;
let started = false, shutdown = () => {}, state = (_s: State) => {};
host.addEventListener('message', e => {
  const msg = e.data as Start & { reader: string };
  if (msg.reader === 'start' && !started) { started = true; void start(msg); }
  if (msg.reader === 'state') state(msg);
  if (msg.reader === 'closing') { try { shutdown(); } finally { post('closed'); } }
});
post('ready');

async function start(doc: Start) {
  const lang = doc.en ? 'en' : 'zh';
  setCurrentLang(lang);
  const t = (key:string) => tr(lang, key as MessageKey);
  document.documentElement.lang = doc.en ? 'en' : 'zh-CN';
  document.documentElement.classList.add('platform-windows');
  document.title = doc.name + ' · ' + t('readerWeb.readerTitle');
  const close = monoIcon('close'), more = monoIcon('more'), search = monoIcon('search');
  $('app').innerHTML = `<div id="reader" class="shell pdf-shell">
    <header id="r-head">
      ${button('contents', renderMonoSvg('<path d="M2 3.5h12M2 8h12M2 12.5h12"/>'))}
      <i></i>${button('file',monoIcon('doc') + '<span id="filename"></span>' + monoIcon('chevron'))}
      ${button('bookmark',renderMonoSvg('<path d="M3.4 14V3Q3.4 1.6 4.8 1.6H11.2Q12.6 1.6 12.6 3V14L8 10.9Z"/>'))}
      <div id="drag"></div>
      ${button('annotate',glyph.annotate)}${button('region',glyph.region)}
      ${button('search',search)}
      ${button('more',more)}<i></i>
      ${button('min',renderMonoSvg('<path d="M3 8h10"/>'))}
      ${button('max',renderMonoSvg('<rect x="3" y="3" width="10" height="10" rx="1.6"/>'))}
      ${button('close',close)}
    </header>
    <main class="pdf-window-body tint-white" id="desk">
      <div class="pdf-pane-primary"><div class="pdf-scroll" id="scroll" tabindex="-1"></div>
        ${embeddedDockMarkup()}
      </div>
      <div id="loupe" class="pdf-loupe"><canvas class="pdf-loupe-canvas" id="magnified"></canvas><i class="pdf-loupe-crosshair"></i></div>
      <div class="pdf-find-bar" id="find">
        <input type="text" id="query" class="pdf-find-input" spellcheck="false" autocomplete="off" aria-label="${t('reader.find')}" placeholder="${t('reader.find')}">
        <span id="hits" aria-live="polite"></span>
        ${button('results',glyph.results)}${button('up',monoIcon('arrowUp'))}${button('down',monoIcon('arrowDown'))}${button('hideFind',close)}
      </div>
      <div id="match-list" class="pdf-sel-pill"></div>
      <aside id="drawer" class="pdf-sel-pill">
        <nav><div role="tablist" aria-label="${t('reader.outline')}">${button('thumbs',glyph.thumbs)}${button('outline',glyph.results)}${button('pins',renderMonoSvg('<path d="M3.4 14V2H12.6V14L8 10.9Z"/>'))}${button('clips',glyph.annotate)}${button('comments',glyph.comment)}</div>${button('hideDrawer',close)}</nav>
        <div id="items" role="tabpanel"></div>
      </aside>
      <div id="menu" class="pdf-sel-pill" role="menu"></div>
      <svg id="strand" aria-hidden="true"><path pathLength="1"/></svg>
      <aside id="quote" class="pdf-sel-pill">
        <div><strong id="folio"></strong>${button('dismiss',close)}</div>
        <p id="excerpt" dir="auto"></p>
        <footer>${button('copy',t('readerWeb.copy'))}${button('mark',t('readerWeb.mark'))}${button('quickInk',glyph.annotate)}${button('ask',glyph.comment)}${button('clipMore',more)}</footer>
        <section id="clip-actions" hidden>${button('ai',t('readerWeb.copyAI'))}</section>
      </aside>
      <div id="notice" role="status"></div>
    </main>
    ${['w','e','n','nw','ne','s','sw','se'].map((d,i)=>`<i class="grip ${d}" data-edge="${i}"></i>`).join('')}
  </div>`;
  $('filename').textContent = doc.name;
  const root = $('reader'), desk = $('desk'), scroll = $('scroll'), dock = $('emb-pdf-dock');
  const menu = $('menu'), drawer = $('drawer'), find = $('find'), card = $('quote');
  const query = $<HTMLInputElement>('query'), page = $<HTMLInputElement>('emb-page-input');
  for(const id of ['layout','rotate'] as const) {
    const b = document.createElement('button');
    b.id=id; b.className='pdf-dock-btn'; b.innerHTML=glyph[id];
    $('emb-btn-more').before(b);
  }
  const updateDock = readingDock(dock, n => go(n), scroll);
  const shown = (el: HTMLElement) => el.classList.contains('visible');
  const show = (el: HTMLElement, on: boolean) => {
    el.inert = !on;
    el.classList.toggle('visible', on);
  };
  const bind = (id: string, key: MessageKey, action?: () => void) => {
    const b = $(id);
    b.title = t(key);
    b.setAttribute('aria-label', b.title);
    if (action) b.onclick = action;
  };
  let fullscreen = false, night = false, loaded = false, current = 0, count = 0;
  let tipTimer = 0, saveTimer = 0, findTimer = 0, loupe = false, glassFrame = 0;
  let selected: ReturnType<typeof selectionClip>, notes: Entry[] = [];
  const book = new Notebook(doc.id, () => count);
  const position = book.position();
  let narrow = position.narrow;
  let copyAll: AbortController | undefined, pendingJump = false;
  const clearAll = () => {
    copyAll?.abort(); copyAll = undefined;
    root.classList.remove('select-all');
  };
  function copyDocument() {
    if (copyAll) return;
    const task = copyAll = new AbortController();
    const text = viewer.selectedDocumentText(task.signal);
    void navigator.clipboard.write([new ClipboardItem({'text/plain':text})]).then(
      () => tip('readerWeb.copied'),
      () => { if (!task.signal.aborted) tip('readerWeb.clipboardFailed'); },
    ).finally(() => { if (copyAll === task) clearAll(); });
  }
  function tip(key:string) {
    $('notice').dataset.key = key;
    $('notice').textContent = t(key);
    show($('notice'), true);
    clearTimeout(tipTimer);
    tipTimer = window.setTimeout(() => show($('notice'), false), 1450);
  }
  function refreshBookmark() {
    $('bookmark').setAttribute('aria-pressed', String(notes.some(c => c.page === current && !c.text)));
  }
  function remember() {
    if (loaded) book.remember(viewer.getReadingCenter(), narrow);
  }
  const viewer = new PdfViewerController(desk, scroll, {
    onInverseSync() {}, getLang: () => lang,
    onReadingJump(){viewer.pushHistory();},
    readingWidth: () => narrow ? Math.max(728, Math.min(1024, innerWidth * .59)) : Infinity,
    onHistoryChange(can) {
      for (const id of ['emb-btn-back','emb-back-sep']) $(id).classList.toggle('emb-auto-hide', !can);
      $<HTMLButtonElement>('emb-btn-back').disabled = !can;
    },
    onStatusChange(p, n, zoom) {
      current = p; count = n;
      updateDock(p, n, zoom);
      $('emb-page-total').textContent = '/ ' + n;
      $('emb-zoom-label').textContent = zoom + '%';
      $<HTMLButtonElement>('emb-btn-prev').disabled = p <= 1;
      $<HTMLButtonElement>('emb-btn-next').disabled = p >= n;
      refreshBookmark();
    },
    onPagesRebuilt() { if (loaded) refreshOverlays(); },
    onOpenExternalUrl(url) {
      if (!/^https?:\/\//i.test(url)) return;
      popup($('more'), [['readerWeb.openLink', () => post('link:' + url)]], url);
    },
  });
  shutdown = () => {
    remember(); loaded = false; clearAll();
    disposed=true; job?.abort(); modal?.(); releaseThumbs?.(); releaseResults?.();
    secondary?.destroy(); ink?.destroy();
    clearTimeout(saveTimer); clearTimeout(findTimer); clearTimeout(tipTimer);
    clearTimeout(releaseDrawer); clearTimeout(releaseMenu);
    cancelAnimationFrame(glassFrame); viewer.destroy(); destroyLiquidGlassRuntime();
  };
  const go = (n: number) => {
    if (!Number.isInteger(n) || n < 1 || n > count) return;
    if (current !== n) viewer.pushHistory();
    viewer.goToPage(n, true);
  };
  const jump = () => {
    closeMenu(); closePanel(); hideCard();
    page.focus({ preventScroll:true }); page.select();
  };
  const fit = (reading: boolean) => { narrow = reading; void viewer.setFitMode('fitWidth'); };
  const width = () => viewer.getFitMode() === 'fitWidth' && !narrow ? viewer.setFitMode('actual') : fit(false);
  function hideCard(clear = false) {
    selected = undefined;
    card.classList.remove('expanded');
    $('clip-actions').hidden=true;
    $('clipMore').setAttribute('aria-expanded','false');
    show(card, false); show($('strand'), false);
    $('excerpt').textContent = '';
    if (clear) getSelection()?.removeAllRanges();
  }
  function positionCard() {
    if (!selected) return;
    const { clip, last } = selected;
    const pageBox = viewer.getPageMeta(clip.end)?.wrap.getBoundingClientRect();
    if (!pageBox) return;
    const edge = Math.min(last.right, innerWidth - 10), baseline = last.bottom;
    const margin = pageBox.right + 14;
    const top = fullscreen ? 8 : 51;
    const wide = !secondary && innerWidth - margin >= (doc.en ? 244 : 216);
    card.classList.toggle('compact', !wide || clip.text.length<=48);
    card.style.width = (wide ? Math.min(260, innerWidth - margin - 12) : Math.min(innerWidth - 20, doc.en?288:264)) + 'px';
    const w = card.offsetWidth, h = card.offsetHeight;
    const left = wide ? margin : Math.max(10, Math.min(edge - w * .65, innerWidth - w - 10));
    const below = baseline + 24 + h < innerHeight - 50;
    const y = wide ? baseline - h * .47 : below ? baseline + 22 : last.top - h - 22;
    const targetY = Math.max(top, Math.min(innerHeight - h - 8, y));
    card.style.left = left + 'px'; card.style.top = targetY + 'px';
    const d = wide ? `M${edge-3} ${baseline} C${edge+14} ${baseline+18},${margin-56} ${targetY+h*.47},${margin+1} ${targetY+h*.47}` :
      `M${edge-3} ${below ? baseline : last.top} Q${edge} ${below ? baseline+12 : last.top-12},${left+w*.63} ${targetY+(below?1:h-1)}`;
    $('strand').querySelector('path')!.setAttribute('d', d);
    show($('strand'), true);
  }
  function capture() {
    hideCard();
    if (disposed || loupe || fullscreen || ink?.active() || modal) return;
    selected = selectionClip(scroll);
    if (!selected) return;
    const c = selected.clip;
    closeMenu(); closePanel(); if(shown(find))closeFind();
    $('folio').textContent = pageLabel(c) + '_';
    $('excerpt').textContent = c.text.slice(0, 280);
    show(card, true); positionCard();
  }
  scroll.addEventListener('pointerup', e => { if (e.button === 0) requestAnimationFrame(capture); });
  document.addEventListener('selectionchange', () => {
    if (selected && !getSelection()?.toString()) hideCard();
  });
  card.onpointerdown = e => e.preventDefault();
  bind('clipMore','reader.more',()=>{
    if(!selected)return;
    const open=card.classList.toggle('expanded');
    $('clip-actions').hidden=!open;
    $('clipMore').setAttribute('aria-expanded',String(open));
    positionCard();
    if(card.contains(document.activeElement))$(open?'ai':'clipMore').focus({preventScroll:true});
  });
  $('clipMore').setAttribute('aria-controls','clip-actions');
  bind('dismiss','reader.close',() => hideCard(true));
  function refreshNotes() {
    notes = book.list();
    refreshBookmark();
    refreshOverlays();
    if (shown(drawer) && (tab === 'clips'||tab === 'pins')) void panel(tab, true);
  }
  window.addEventListener('storage', e => {
    if (loaded && (!e.key || e.key.startsWith(book.prefix))) refreshNotes();
  });
  function toggleBookmark() {
    if (!loaded || current < 1) return;
    const pin = notes.find(c => !c.text && c.page === current);
    const ok = pin ? book.remove(pin) : book.add({text:'',page:current,end:current,boxes:[]});
    if (ok) refreshNotes();
    tip(ok ? pin ? 'readerWeb.unpin' : 'readerWeb.pin' : 'readerWeb.limit');
  }
  $('mark').onclick = () => {
    if (!selected) return;
    if (!selected.complete) return tip('readerWeb.tooLong');
    if (!book.add(originalClip(selected.clip,viewer.getReaderRotation()))) return tip('readerWeb.limit');
    hideCard(true); refreshNotes(); tip('readerWeb.saved');
  };
  async function copy(cite: boolean) {
    const c = selected?.clip;
    if (!c) return;
    if (!selected?.complete) return tip('readerWeb.tooLong');
    const source = tr(lang,'readerWeb.reference',{ name:doc.name, pages:pageLabel(c) });
    try {
      await navigator.clipboard.writeText(cite ? c.text + '\n\n' + source : c.text);
      if (selected?.clip === c) hideCard();
      tip('readerWeb.copied');
    } catch { tip('readerWeb.clipboardFailed'); }
  }
  $('copy').onclick = () => void copy(false);
  $('ai').onclick = () => void copy(true);
  const tabs = ['thumbs','outline','pins','clips','comments'] as const;
  type Tab = typeof tabs[number];
  let tab: Tab = 'outline', panelId = 0, releaseDrawer = 0, releaseMenu = 0;
  let menuAnchor: HTMLElement | undefined;
  const focus = (el: HTMLElement) => el.focus({preventScroll:true});
  function closePanel(restore = false) {
    if (!shown(drawer)) return;
    ++panelId;
    releaseThumbs?.();releaseThumbs=undefined;
    show(drawer,false);
    $('contents').setAttribute('aria-expanded','false');
    releaseDrawer = window.setTimeout(() => $('items').replaceChildren(), 140);
    if (restore) focus(fullscreen ? scroll : $('contents'));
  }
  function closeMenu(restore = false) {
    if (!shown(menu)) return;
    show(menu,false);
    menuAnchor?.setAttribute('aria-expanded','false');
    if (restore) focus(!fullscreen && menuAnchor ? menuAnchor : scroll);
    menuAnchor = undefined;
    releaseMenu = window.setTimeout(() => menu.replaceChildren(), 140);
  }
  async function panel(next: Tab, refresh = false) {
    tab = next;
    const seq = ++panelId, list = $('items');
    const top = list.scrollTop;
    const index = Array.from(list.querySelectorAll('button')).indexOf(document.activeElement as HTMLButtonElement);
    clearTimeout(releaseDrawer);
    hideCard(); closeMenu(); if (shown(find)) closeFind();
    show(drawer, true);
    $('contents').setAttribute('aria-expanded','true');
    for (const id of tabs) {
      $(id).classList.toggle('active', id === tab);
      $(id).setAttribute('aria-selected',String(id === tab));
      $(id).tabIndex = id === tab ? 0 : -1;
    }
    list.setAttribute('aria-labelledby',tab);
    if (!refresh) focus($(tab));
    list.replaceChildren(); list.scrollTop = 0;
    const row = (label: string, click: () => void, depth = 0) => {
      const item = document.createElement('div'), b = document.createElement('button');
      b.textContent = label; b.title = label;
      b.style.paddingLeft = (10 + Math.min(depth, 6) * 10) + 'px';
      b.onclick = () => { closePanel(); focus(scroll); click(); };
      item.append(b); list.append(item);
      return item;
    };
    releaseThumbs?.();releaseThumbs=undefined;
    drawer.classList.toggle('has-thumbs',next==='thumbs');
    if(next==='thumbs'){
      const {thumbnails}=await import('./navigation');
      if(seq!==panelId || !shown(drawer))return;
      releaseThumbs=thumbnails(list,viewer,current,t,n=>{closePanel();go(n);},organize);
    }else if(next==='comments'){
      await showComments(seq,list,row);
    }else if (next === 'outline') {
      try {
        const items = await viewer.readOutline();
        if (seq !== panelId || !shown(drawer)) return;
        const stack = items.map(item => ({item,depth:0})).reverse();
        const batch = () => {
          let remaining = 100;
          while (stack.length && remaining--) {
            const {item,depth} = stack.pop()!;
            const dest = item.dest;
            const r = row(item.title, () => { if (dest) void viewer.followOutline(dest).catch(()=>tip('readerWeb.outlineFailed')); },depth);
            if (!dest) r.querySelector('button')!.disabled = true;
            for (let i=item.items.length-1;i>=0;i--) stack.push({item:item.items[i],depth:depth+1});
          }
          if (stack.length) {
            const more = row(t('reader.more'), () => {});
            more.querySelector('button')!.onclick = () => { more.remove(); batch(); };
          }
        };
        batch();
        if (!items.length) list.textContent = t('reader.noOutline');
      } catch { if (seq === panelId && shown(drawer)) list.textContent = t('readerWeb.outlineFailed'); }
    } else {
      for (const c of notes.filter(c => !!c.text === (next === 'clips'))) {
        const r = row(pageLabel(c) + '_  ' + c.text, () => {
          go(c.page);
          const wrap = viewer.getPageMeta(c.page)?.wrap;
          if (wrap && c.boxes.length) {
            const b = wrap.getBoundingClientRect();
            viewer.setScrollTop(scroll.scrollTop + b.top + b.height * turnBox(c.boxes[0],viewer.getReaderRotation())[2] - innerHeight * .4);
          }
        });
        const main = r.querySelector('button')!;
        const folio = document.createElement('span');
        folio.className = 'item-folio';
        folio.textContent = pageLabel(c) + '_';
        main.replaceChildren(folio);
        if (c.text) {
          const excerpt = document.createElement('span');
          excerpt.className = 'item-excerpt';
          excerpt.textContent = c.text.slice(0, 280);
          main.appendChild(excerpt);
        }
        if (current >= c.page && current <= c.end) main.setAttribute('aria-current','page');
        const del = document.createElement('button');
        del.innerHTML = close; del.title = t('readerWeb.remove'); del.setAttribute('aria-label',del.title);
        del.onclick = () => book.remove(c) ? refreshNotes() : tip('readerWeb.limit');
        r.append(del);
      }
      if (!list.children.length) list.textContent = t(next === 'pins' ? 'readerWeb.noBookmarks' : 'readerWeb.none');
      if (refresh) {
        list.scrollTop = top;
        if (index >= 0) {
          const buttons = list.querySelectorAll('button');
          focus(buttons[Math.min(index, buttons.length-1)] ?? $(tab));
        }
      }
    }
  }
  const menuKeys: Partial<Record<MessageKey,string>> = {
    'readerPro.split':'Control+\\','readerPro.save':'Control+S','readerPro.print':'Control+P',
    'readerWeb.toggleBookmark':'Control+Shift+B','reader.page':'Control+G',
  };
  function popup(anchor: HTMLElement, actions: [MessageKey,()=>void][], detail = '', point?: MouseEvent) {
    if (!point && !detail && shown(menu) && menuAnchor === anchor) return closeMenu(true);
    closePanel(); closeMenu(); hideCard(); if (shown(find)) closeFind();
    clearTimeout(releaseMenu);
    menuAnchor = anchor;
    anchor.setAttribute('aria-expanded','true');
    menu.setAttribute('aria-labelledby',anchor.id);
    show(menu,true);
    menu.replaceChildren();
    if (detail) {
      const url = document.createElement('p');
      url.textContent = detail; url.dir = 'ltr'; menu.append(url);
    }
    for (const [k,fn] of actions) {
      const option = document.createElement('button');
      option.setAttribute('role','menuitem');
      option.dataset.cmd=k;
      if (k === 'readerPro.split') option.setAttribute('aria-current',String(!!secondary));
      if (k === 'readerWeb.toggleBookmark') option.setAttribute('aria-current',$('bookmark').getAttribute('aria-pressed') ?? 'false');
      const shortcut = menuKeys[k];
      if (shortcut) option.setAttribute('aria-keyshortcuts',shortcut);
      option.textContent = t(k); option.onclick = () => { closeMenu(true); fn(); };
      menu.append(option);
    }
    const box = point ? {top:point.clientY,bottom:point.clientY,left:point.clientX} : anchor.getBoundingClientRect();
    menu.style.left = Math.max(10, Math.min(box.left,innerWidth-menu.offsetWidth-12))+'px';
    menu.style.top = Math.max(8, Math.min(innerHeight-menu.offsetHeight-8,box.top > innerHeight/2 ? box.top-menu.offsetHeight-8 : box.bottom+6))+'px';
    menu.querySelector('button')?.focus({preventScroll:true});
  }
  function options(id: string) {
    const view: [MessageKey,()=>void][] = [
      ['reader.page',jump],['readerWeb.readingWidth',()=>fit(true)],['reader.width',width],
      ['reader.whole',()=>void viewer.fitReaderPage()],['reader.loupe',toggleLoupe],
      ['readerPro.layout',()=>layout($(id))],['readerPro.rotate',()=>rotate()],
    ];
    const actions: [MessageKey,()=>void][] = [
      ['readerPro.split',split],['readerWeb.toggleBookmark',toggleBookmark],
      [night?'readerWeb.light':'readerWeb.night',()=>{
        night = !night; secondary?.viewer.setPaperColor(night?'night':'white'); viewer.setPaperColor(night?'night':'white');
        root.classList.toggle('night',night); root.classList.toggle('pdf-night-mode',night);
      }], ['reader.focus',()=>post('full')],
    ];
    if (!$('region').getClientRects().length) actions.unshift(['readerPro.region',region]);
    if (id === 'emb-btn-more') return popup($(id),[...view,...actions]);
    if (!$('layout').getClientRects().length) actions.push(['readerPro.layout',()=>layout($(id))],['readerPro.rotate',()=>rotate()]);
    popup($(id),[...actions,['readerPro.organize',()=>organize()],['readerPro.save',saveCopy],
      ['readerPro.print',printDoc],['readerPro.export',exportNotes]]);

  }
  let searchId = 0, resultId=0, activeHit=-1, resultsOpen=false;
  function clearList(){
    ++resultId;releaseResults?.();releaseResults=undefined;
    show($('match-list'),false);$('match-list').replaceChildren();
  }
  async function results(){
    if(resultsOpen && activeHit>=0 && shown(find) && releaseResults?.select){
      releaseResults.select(activeHit);
      return;
    }
    clearList();
    $('results').setAttribute('aria-pressed',String(resultsOpen));
    if(!resultsOpen || activeHit<0 || !shown(find))return;
    const seq=resultId;
    const {resultRows}=await import('./navigation');
    if(disposed||seq!==resultId)return;
    const list=$('match-list');
    show(list,true);
    releaseResults=resultRows(list,viewer,query.value,activeHit,i=>{
      activeHit=i;viewer.goToReaderHit(i);
      const last=viewer.readerMatches().at(-1);
      if(last)$('hits').textContent=(i+1)+' / '+(last.before+last.count);
    });
  }
  bind('results','readerPro.results',()=>{resultsOpen=!resultsOpen;void results();});
  function closeFind() {
    ++searchId;activeHit=-1;clearList();
    clearTimeout(findTimer); viewer.clearFindHighlights(); show(find,false);
    $('hits').textContent = ''; scroll.focus({ preventScroll:true });
  }
  function openFind() {
    hideCard(); closeMenu(); closePanel(); show(find,true);
    query.focus(); query.select();
    if (query.value.trim() && !$('hits').textContent) void searchFor(1);
  }
  async function searchFor(direction: 1|-1) {
    clearTimeout(findTimer);
    const id = ++searchId;
    if (!query.value.trim()) { viewer.clearFindHighlights(); $('hits').textContent = ''; return; }
    const currentSearch = () => !disposed && id === searchId && shown(find);
    const start = performance.now();
    try {
      const r = await viewer.findText(query.value,direction,() => {
        if (currentSearch() && !$('hits').textContent && performance.now()-start >= 140) $('hits').textContent = '…';
      });
      if (!r.cancelled && currentSearch()) {
        $('hits').textContent = r.matches ? r.currentIdx + ' / ' + r.matches : t('reader.missing');
        activeHit=r.matches?r.currentIdx-1:-1;
        void results();
      }
    } catch { if (currentSearch()) $('hits').textContent = t('reader.failure'); }
  }
  query.oninput = e => {
    ++searchId;activeHit=-1;clearList();
    viewer.clearFindHighlights(); $('hits').textContent = ''; clearTimeout(findTimer);
    if ((e as InputEvent).isComposing || !shown(find) || !query.value.trim()) return;
    findTimer = window.setTimeout(()=>void searchFor(1),190);
  };
  query.addEventListener('compositionend', () => {
    clearTimeout(findTimer);
    if (shown(find) && query.value.trim()) findTimer = window.setTimeout(()=>void searchFor(1),190);
  });
  query.onkeydown = e => { if (!e.isComposing && e.keyCode !== 229 && e.key === 'Enter') { e.preventDefault(); void searchFor(e.shiftKey?-1:1); } };
  bind('search','reader.find', openFind);
  bind('up','reader.previousHit',()=>void searchFor(-1));
  bind('down','reader.nextHit',()=>void searchFor(1));
  bind('hideFind','reader.close',closeFind);
  bind('contents','reader.outline',()=>shown(drawer)?closePanel(true):void panel(tab));
  bind('hideDrawer','reader.close',()=>closePanel(true));
  $('contents').setAttribute('aria-controls','drawer');
  $('contents').setAttribute('aria-expanded','false');
  for (const id of ['more','file','emb-btn-more']) {
    $(id).setAttribute('aria-haspopup','menu');
    $(id).setAttribute('aria-expanded','false');
    $(id).setAttribute('aria-controls','menu');
  }
  for (const id of tabs) {
    $(id).setAttribute('role','tab');
    $(id).setAttribute('aria-controls','items');
    $(id).onclick = () => void panel(id);
  }
  bind('bookmark','readerWeb.toggleBookmark',toggleBookmark);
  bind('file','reader.choose',()=>popup($('file'),[
    ['reader.choose',()=>post('open')], ['readerPro.duplicate',()=>post('duplicate')],
    ['reader.outline',()=>void panel('outline')],['readerWeb.notes',()=>void panel('clips')],
    ['readerPro.save',saveCopy], ['readerPro.print',printDoc],
  ]));
  bind('more','reader.more',()=>options('more'));
  bind('min','readerWeb.minimize',()=>post('min'));
  bind('max','readerWeb.maximize',()=>post('max'));
  bind('close','reader.close',()=>post('close'));
  $('drag').onmousedown = e => { if (!e.button) post('drag'); };
  $('drag').ondblclick = () => post('max');
  for (const grip of root.querySelectorAll<HTMLElement>('.grip')) grip.onmousedown = e => { if (!e.button) post('edge'+grip.dataset.edge); };
  state = s => {
    fullscreen = s.full; root.classList.toggle('full',fullscreen); root.classList.toggle('max',s.max);
    if (fullscreen) { conceal(); ink?.close(); }
    else if (pendingJump) { pendingJump = false; jump(); }
  };
  type Ink=ReturnType<typeof import('./annotationTools').createAnnotationTools>;
  let secondary:ReturnType<typeof import('./second').secondPane>|undefined;
  let ink:Ink|undefined, disposed=false, detached=false, splitting=false;
  let modal:(()=>void)|undefined, job:AbortController|undefined;
  let releaseThumbs:(()=>void)|undefined,releaseResults:import('./navigation').ResultRows|undefined;
  function conceal(){
    closeMenu();closePanel();hideCard();
    if(shown(find))closeFind();
    if(loupe)toggleLoupe();
  }
  function refreshOverlays(){
    paintNotes(viewer,scroll,notes);
    if(secondary)paintNotes(secondary.viewer,secondary.scroll,notes);
    ink?.repaint();
  }
  function report(e:unknown) {
    if(disposed || (e instanceof DOMException && e.name==='AbortError'))return;
    const msg=e instanceof Error ? e.message:'';
    tip(/^reader(?:Pro|Write|Ink|Region)\.\w+$/.test(msg)?msg:'readerPro.failed');
  }
  async function run(fn:(signal:AbortSignal)=>Promise<void>){
    if(!loaded || job)return tip('readerPro.busy');
    const task=job=new AbortController();
    const delay=setTimeout(()=>{if(job===task)tip('readerPro.busy');},600);
    try{await fn(task.signal);}
    catch(e){report(e);}
    finally{clearTimeout(delay);if(job===task)job=undefined;}
  }
  function promptUser(title:string,action:string,signal:AbortSignal,range=false){
    return new Promise<string|undefined>(resolve=>{
      signal.throwIfAborted();
      const d=document.createElement('dialog');
      d.id='r-prompt';
      d.innerHTML=`<form method="dialog"><label></label>${range?'<input autocomplete="off" maxlength="4096">':''}
        <footer><button value="cancel" type="button">${t('readerInk.cancel')}</button>
        <button value="ok" id="r-confirm">${t(action)}</button></footer></form>`;
      d.setAttribute('aria-label',t(title));
      d.querySelector('label')!.textContent=t(title);
      const input=d.querySelector('input');
      if(input){input.placeholder='1–'+count;input.setAttribute('aria-label',t(title));}
      d.querySelector('button')!.onclick=()=>d.close('cancel');
      const abort=()=>d.close('cancel');
      d.onclose=()=>{
        signal.removeEventListener('abort',abort); d.remove();
        resolve(d.returnValue==='ok'?(input?.value.trim()??''):undefined);
      };
      signal.addEventListener('abort',abort,{once:true});
      root.append(d);d.showModal();
    });
  }
  async function source(){
    if(!detached) {
      const pdf=viewer.getReaderDocument();
      if(!pdf)throw Error('reader.failure');
      return pdf.getData();
    }
    const r=await fetch('https://texline.pdf/file?path=current&t='+Date.now(),{cache:'no-store'});
    if(!r.ok)throw Error('readerPro.failed');
    const a=new Uint8Array(await r.arrayBuffer());
    if(doc.size && doc.size!==a.length)throw Error('readerPro.changed');
    if(await digest(a)!==ink?.fingerprint())throw Error('readerPro.changed');
    return a;
  }
  async function digest(bytes:Uint8Array){
    const result=await crypto.subtle.digest('SHA-256',bytes as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(result),n=>n.toString(16).padStart(2,'0')).join('');
  }
  async function build(signal:AbortSignal,plans?:PagePlan[],others?:File[],split=false){
    const args={plans,others,split,marks:ink?.marks()??[],replace:ink?.hasImported()};
    if(args.replace&&!detached)throw Error('readerWrite.conflict');
    try{return (await editPdf(source,doc.size,signal,args)).bytes;}
    catch(e){
      if(!(e instanceof Error) || e.message!=='readerWrite.target')throw e;
      if(await promptUser('readerPro.prune','readerPro.continue',signal)===undefined)throw new DOMException('','AbortError');
      return (await editPdf(source,doc.size,signal,{...args,prune:true})).bytes;
    }
  }
  const hasChanges=()=>!!(ink?.marks().length||ink?.hasImported());
  function saveCopy(){
    void run(async signal=>{
      const bytes=hasChanges()?await build(signal):null;
      await saveOutput(filename(doc.name,bytes?'annotated':'copy','pdf'),'pdf',bytes,signal);
      tip('readerPro.saved');
    });
  }
  function exportNotes(){
    void run(async signal=>{
      const text=JSON.stringify({name:doc.name,clips:notes.map(({key,...c})=>c),marks:ink?.marks()??[]},null,2);
      await saveOutput(filename(doc.name,'notes','json'),'json',new TextEncoder().encode(text),signal);
      tip('readerPro.saved');
    });
  }
  function printDoc(){
    conceal();
    void run(async signal=>{
      const range=await promptUser('readerPro.range','readerPro.print',signal,true);
      if(range===undefined)return;
      const {printReader}=await import('./region');
      const temp=hasChanges()?(await import('../pdf/pdfCompatibility')).open(await build(signal)):undefined;
      const progress=(n:number,total:number)=>{
        tip('readerPro.printing');
        $('notice').textContent+='  '+n+' / '+total;
      };
      try{await printReader(viewer,signal,progress,await temp?.promise,range);}
      finally{await temp?.destroy();}
    });
  }
  function finishModal(){
    if($('notice').dataset.key==='readerRegion.draw'){clearTimeout(tipTimer);show($('notice'),false);}
    modal=undefined;
    if(!disposed)focus(scroll);
  }
  async function launch(factory:()=>Promise<()=>()=>void>){
    if(!loaded || modal || job || disposed)return;
    conceal();ink?.close();
    const pending=()=>{modal=undefined;};
    modal=pending;
    try{
      const create=await factory();
      if(disposed||modal!==pending)return;
      const close=create();
      if(modal===pending)modal=close;
    }catch(e){finishModal();report(e);}
  }
  function organize(pages?:number[]){
    void launch(async()=>{
      const {openOrganizer}=await import('./organize');
      return ()=>openOrganizer({desk,viewer,name:doc.name,pages,t,tip,sourceBytes:doc.size,closed:finishModal,
        save:async(plan,others,signal,split)=>{
          try{
            const bytes=await build(signal,split?plan as PagePlan[]:[plan as PagePlan],others,split);
            const type=split?'zip':'pdf';
            await saveOutput(filename(doc.name,'pages',type),type,bytes,signal);
            tip('readerPro.saved');return true;
          }catch(e){report(e);return false;}
        }});
    });
  }
  function ask(page:number,text?:string,png?:Blob){
    void launch(async()=>{
      const {openCodex}=await import('./askCodex');
      return ()=>openCodex({page,text,png,name:doc.name,t,closed:finishModal});
    });
  }
  function region(){
    void launch(async()=>{
      const {startRegion}=await import('./region');
      return ()=>startRegion({desk,scroll,viewer,name:doc.name,t,tip,closed:finishModal,
        async save(png,page){
          await run(async signal=>{
            await saveOutput(filename(doc.name,'p'+page,'png'),'png',png,signal);
            tip('readerPro.saved');
          });
        },
        ask(png,p){modal?.();ask(p,undefined,png);},
        excerpt(c){
          if(!book.add(originalClip(c,viewer.getReaderRotation())))return tip('readerWeb.limit');
          refreshNotes();tip('readerWeb.saved');
        }});
    });
  }
  function closeSplit(){
    ink?.showIn();secondary?.destroy();secondary=undefined;
    focus(scroll);
  }
  async function split(){
    if(secondary)return closeSplit();
    if(splitting||!loaded||job||modal)return;
    splitting=true;conceal();ink?.close();
    try{
      const {secondPane}=await import('./second');
      if(disposed||job||modal)return;
      const other=secondary=secondPane(viewer,desk,lang,t,closeSplit,url=>{
        if(/^https?:\/\//i.test(url))popup($('more'),[['readerWeb.openLink',()=>post('link:'+url)]],url);
      },refreshOverlays);
      other.viewer.setPaperColor(night?'night':'white');
      if(!await other.ready && secondary===other){closeSplit();tip('reader.failure');}
      if(secondary===other)ink?.showIn(other.viewer,other.scroll);
    }catch(e){closeSplit();report(e);}
    finally{splitting=false;}
  }
  function rotate(angle=90){
    if(!loaded||modal||job)return;
    conceal();void viewer.rotateReader(angle).then(refreshOverlays).catch(report);
  }
  function layout(anchor=$('layout')){
    popup(anchor,(['single','facing','continuous'] as const).map(mode=>[
      ('readerPro.'+mode) as MessageKey,()=>void viewer.setReaderLayout(mode).then(refreshOverlays).catch(report)
    ]));
    menu.querySelector('[data-cmd="readerPro.'+viewer.getReaderLayout()+'"]')?.setAttribute('aria-current','true');
  }
  const sheetKey='reader.ink.v1.'+doc.id;
  async function tools(){
    if(!loaded || !doc.id)throw Error('readerInk.storage');
    const {createAnnotationTools}=await import('./annotationTools');
    if(disposed)throw new DOMException('','AbortError');
    if(ink)return ink;
    ink=createAnnotationTools({desk,scroll,viewer,id:doc.id,t,tip,
      closeOthers:conceal,save:saveCopy,changed(){
        if(shown(drawer)&&tab==='comments')void panel('comments',true);
        if(ink?.hasImported()&&!detached&&!job)void restoreInk();
      }});
    if(secondary)ink.showIn(secondary.viewer,secondary.scroll);
    return ink;
  }
  function annotate(){
    if(fullscreen||modal||job)return;
    void tools().then(v=>{if(!fullscreen&&!modal&&!job)v.toggle();}).catch(report);
  }
  async function reedit(){
    await run(async signal=>{
      const layer=await tools();
      const center=viewer.getReadingCenter();
      let fingerprint='';
      const result=await editPdf(async()=>{
        const bytes=await source();
        fingerprint=await digest(bytes);
        if(layer.hasImported()&&layer.fingerprint()!==fingerprint)throw Error('readerPro.changed');
        return bytes;
      },doc.size,signal,{detach:true});
      if(!result.marks?.length)return tip('readerPro.noOwned');
      signal.throwIfAborted();
      if(layer.hasImported() && layer.fingerprint()!==fingerprint)throw Error('readerPro.changed');
      if(!layer.hasImported()&&!layer.importMarks(result.marks,fingerprint))return;
      if(secondary)closeSplit();
      conceal();layer.close();
      if(!await viewer.loadReaderBytes(result.bytes))throw Error('readerWrite.conflict');
      detached=true;
      if(center)await viewer.restoreReadingCenter(center);
      refreshOverlays();
    });
  }
  async function restoreInk(){
    try{
      if(!doc.id||!localStorage.getItem(sheetKey))return;
      const layer=await tools();
      if(layer.hasImported()&&!detached)await reedit();
    }catch(e){report(e);}
  }
  window.addEventListener('storage',e=>{
    if(loaded&&!ink&&e.key===sheetKey)void restoreInk();
  });
  function reveal(page:number,x:number,y:number){
    if(!viewer.getPageMeta(page))return;
    viewer.pushHistory();
    const center=viewer.getReadingCenter();
    if(center)void viewer.restoreReadingCenter({...center,page,x,y});
    else go(page);
  }
  async function showComments(seq:number,list:HTMLElement,row:(label:string,click:()=>void)=>HTMLElement){
    const docRef=viewer.getReaderDocument();
    if(!docRef)return;
    if(!ink?.hasImported())row(t('readerPro.reedit'),()=>void reedit()).classList.add('r-action');
    for(const m of ink?.marks()??[]){
      const box=m.boxes[0];
      const entry=row(m.page+'_  '+(m.text||t('readerInk.'+m.kind)),()=>{
        reveal(m.page,box?.[0]??m.points?.[0]?.[0]??.5,box?.[1]??m.points?.[0]?.[1]??.5);
        ink?.edit(m.id);
      });
      entry.style.borderLeft='2px solid '+m.color;
      const del=document.createElement('button');
      del.innerHTML=close;del.title=t('readerWeb.remove');del.setAttribute('aria-label',del.title);
      del.onclick=()=>ink?.remove(m.id);entry.append(del);
    }
    let nextPage=1;
    async function batch(){
      if(!docRef)return;
      const end=Math.min(count,nextPage+31);
      while(nextPage<=end && seq===panelId){
        const n=nextPage++;
        const p=await docRef.getPage(n);
        const items=await p.getAnnotations({intent:'display'});
        if(seq!==panelId)return;
        const view=p.getViewport({scale:1});
        for(const item of items){
          if(!item.rect || ['Link','Widget','Popup'].includes(item.subtype))continue;
          const [x,y]=view.convertToViewportPoint(item.rect[0],item.rect[3]);
          row(n+'_  '+(item.contentsObj?.str || t('readerPro.comments')).slice(0,240),()=>reveal(n,x/view.width,y/view.height));
        }
      }
      if(seq!==panelId)return;
      if(nextPage<=count){
        const more=row(t('reader.more'),()=>{});
        more.querySelector('button')!.onclick=()=>{more.remove();void batch().catch(report);};
      }else if(!list.querySelector('div:not(.r-action)'))list.append(t('readerPro.none'));
    }
    await batch().catch(report);
  }
  bind('thumbs','readerPro.thumbs');
  bind('outline','reader.outline');
  bind('pins','readerWeb.bookmark');
  bind('clips','readerWeb.notes');
  bind('comments','readerPro.comments');
  bind('layout','readerPro.layout',()=>layout());
  bind('rotate','readerPro.rotate',()=>rotate());
  bind('region','readerPro.region',region);
  bind('annotate','readerInk.bar',annotate);
  bind('ask','readerAsk.title',()=>{
    if(!selected?.complete)return tip('readerWeb.tooLong');
    ask(selected.clip.page,selected.clip.text);
  });
  bind('quickInk','readerInk.highlight',()=>{
    if(!selected?.complete)return tip('readerWeb.tooLong');
    const c=selected.clip;
    hideCard(true);
    void tools().then(v=>v.applyClip(c,'highlight')).catch(report);
  });
  scroll.oncontextmenu=e=>{
    if(modal||ink?.active())return;
    e.preventDefault();
    const c=selectionClip(scroll);
    const options:[MessageKey,()=>void][]=[];
    if(c){
      options.push(['readerWeb.copy',()=>{selected=c;void copy(false);}],
        ['readerWeb.copyAI',()=>{selected=c;void copy(true);}],
        ['readerInk.highlight',()=>{selected=c;$('quickInk').click();}],
        ['readerAsk.title',()=>{selected=c;$('ask').click();}]);
    }
    options.push(['readerPro.region',region],['readerInk.bar',annotate],
      ['readerPro.comments',()=>void panel('comments')],['readerPro.split',split],
      ['readerPro.rotate',()=>rotate()],['readerPro.organize',()=>organize([current])],
      ['readerPro.print',printDoc],['readerPro.save',saveCopy]);
    popup(scroll,options,'',e);
  };
  window.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();});
  window.addEventListener('drop',e=>{
    if(!e.dataTransfer?.files.length)return;
    e.preventDefault();
    if(modal)return;
    const files=Array.from(e.dataTransfer.files).filter(f=>/\.pdf$/i.test(f.name)).slice(0,12);
    if(!files.length)return;
    try{(host as any).postMessageWithAdditionalObjects('drop',files);}
    catch{post('open');}
  });
  state(doc);
  bind('emb-btn-back','reader.back',()=>viewer.goBack());
  bind('emb-btn-prev','reader.previous',()=>go(current-1));
  bind('emb-btn-next','reader.next',()=>go(current+1));
  bind('emb-page-input','reader.page',jump);
  bind('emb-zoom-in','reader.larger',()=>viewer.zoomIn());
  bind('emb-zoom-out','reader.smaller',()=>viewer.zoomOut());
  bind('emb-zoom-label','reader.width',width);
  bind('emb-btn-find','reader.find',openFind);
  bind('emb-btn-view','reader.whole',()=>void viewer.fitReaderPage());
  bind('emb-btn-more','reader.more',()=>options('emb-btn-more'));
  function hideLoupe() {
    cancelAnimationFrame(glassFrame); glassFrame = 0;
    viewer.cancelLoupe(); show($('loupe'),false);
  }
  function toggleLoupe() {
    loupe = !loupe; hideLoupe(); hideCard();
    desk.classList.toggle('loupe-cursor',loupe);
    $('emb-btn-loupe').setAttribute('aria-pressed', String(loupe));
    if (!loupe) $<HTMLCanvasElement>('magnified').width = 0;
  }
  bind('emb-btn-loupe','reader.loupe',toggleLoupe);
  scroll.addEventListener('pointermove',e => {
    if (!loupe) return;
    cancelAnimationFrame(glassFrame);
    glassFrame = requestAnimationFrame(async()=>{
      glassFrame = 0;
      const x=e.clientX, y=e.clientY, lens=$('loupe');
      lens.style.left = x-lens.offsetWidth/2+'px'; lens.style.top = y-lens.offsetHeight/2+'px';
      const result = await viewer.renderVectorLoupe(x,y,$<HTMLCanvasElement>('magnified'));
      if (loupe && result.ok) show(lens,true);
      else if (!viewer.getPageMetaAtPoint(x,y)) show(lens,false);
    });
  });
  scroll.onpointerleave = hideLoupe;
  let pan: [number, number, number, number] | null = null;
  scroll.onpointerdown = e => {
    if (e.button !== 1) return;
    e.preventDefault(); scroll.setPointerCapture(e.pointerId);
    pan = [e.clientX,e.clientY,scroll.scrollLeft,scroll.scrollTop];
  };
  scroll.onpointermove = e => {
    if (pan) scroll.scrollTo(pan[2]+pan[0]-e.clientX,pan[3]+pan[1]-e.clientY);
  };
  scroll.onlostpointercapture = () => { pan = null; };
  scroll.addEventListener('scroll',()=>{
    if (selected) hideCard();
    if (loupe) hideLoupe();
    clearTimeout(saveTimer); saveTimer = window.setTimeout(remember,650);
  },{passive:true});
  window.addEventListener('resize',()=>{ hideCard(); closeMenu(); hideLoupe(); });
  document.addEventListener('pointerdown', e => {
    clearAll();
    const node = e.target as Element;
    if (!menu.contains(node) && !menuAnchor?.contains(node)) closeMenu();
    if (!drawer.contains(node) && !node.closest('#contents')) closePanel();
    if (!card.contains(node) && selected) hideCard();
  },true);
  for(const [id,key] of Object.entries({
    contents:'Control+B',bookmark:'Control+Shift+B',search:'Control+F',
    rotate:'Control+]', 'emb-btn-back':'Alt+ArrowLeft'
  })) $(id).setAttribute('aria-keyshortcuts',key);
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || modal ||
      (e.target as Element)?.closest?.('#ink-editor,textarea,[contenteditable],dialog')) return;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && k === 'a' && loaded && !(e.target instanceof HTMLInputElement)) {
      hideCard(true);root.classList.add('select-all');
    } else if (ctrl && (k === 'c' || k === 'insert') && root.classList.contains('select-all')) copyDocument();
    else if (k === 'escape') {
      clearAll();
      if (shown(menu)) closeMenu(true);
      else if (shown(drawer)) closePanel(true);
      else if (shown(card)&&card.classList.contains('expanded')) $('clipMore').click();
      else if (shown(card)) hideCard(true);
      else if (shown(find)) closeFind();
      else if (loupe) toggleLoupe();
      else if (ink?.active()) ink.close();
      else if (job) job.abort();
      else if (fullscreen) post('full');
      else { getSelection()?.removeAllRanges(); scroll.focus({preventScroll:true}); }
    } else if (ctrl && k === 'o') post('open');
    else if(ctrl && k==='s') saveCopy();
    else if(ctrl && k==='p') printDoc();
    else if(ctrl && k==='\\') split();
    else if(ctrl && k===']') rotate();
    else if(ctrl && k==='[') rotate(-90);
    else if(ctrl && ink && !(e.target instanceof HTMLInputElement) && (k==='z'||k==='y')) (k==='y'||e.shiftKey)?ink.redo():ink.undo();
    else if (ctrl && k === 'w') post('close');
    else if (ctrl && k === 'f') openFind();
    else if (ctrl && k === 'b') e.shiftKey ? toggleBookmark() : $('contents').click();
    else if (ctrl && k === 'g') { if (fullscreen) { pendingJump = true; post('full'); } else jump(); }
    else if (ctrl && (k === '+' || k === '=')) viewer.zoomIn();
    else if (ctrl && k === '-') viewer.zoomOut();
    else if (ctrl && k === '0') fit(true);
    else if (k === 'f11') post('full');
    else if (k === 'f3') { if (!shown(find)) openFind(); else void searchFor(e.shiftKey?-1:1); }
    else if (e.target instanceof HTMLInputElement || ctrl || e.shiftKey) return;
    else if (shown(menu) || shown(drawer)) {
      if (e.altKey) return;
      const focused = document.activeElement;
      if (shown(drawer) && focused?.getAttribute('role') === 'tab' &&
          ['arrowleft','arrowright','home','end'].includes(k)) {
        const i = tabs.indexOf(focused.id as Tab);
        void panel(tabs[k === 'home' ? 0 : k === 'end' ? tabs.length-1 :
          (i + tabs.length + (k === 'arrowleft' ? -1 : 1)) % tabs.length]);
      } else if (['arrowdown','arrowup','home','end'].includes(k)) {
        const rows = Array.from((shown(menu) ? menu : $('items')).querySelectorAll<HTMLButtonElement>('button:first-child:not(:disabled), [role=menuitem]'));
        if (!rows.length) return;
        const i = rows.indexOf(focused as HTMLButtonElement);
        const next = k === 'home' ? 0 : k === 'end' ? rows.length-1 : k === 'arrowup' ?
          (i <= 0 ? rows.length-1 : i-1) : (i+1) % rows.length;
        focus(rows[next]);
        rows[next].scrollIntoView({block:'nearest'});
      } else return;
    }
    else if (e.altKey && k === 'arrowleft') viewer.goBack();
    else if (e.altKey && k === 'arrowright') viewer.goForward();
    else if (k === 'arrowleft') go(current-1);
    else if (k === 'arrowright') go(current+1);
    else if (k === 'home') go(1);
    else if (k === 'end') go(count);
    else if (k === 'pagedown' || k === 'pageup') viewer.readerPageStep(k==='pagedown'?1:-1);
    else if (k === 'arrowup' || k === 'arrowdown') scroll.scrollBy(0,k==='arrowup'?-48:48);
    else return;
    e.preventDefault();
  });
  document.addEventListener('focusin', e => { if (e.target instanceof HTMLInputElement) clearAll(); });
  document.addEventListener('keyup', e => { if (e.code === 'Space') viewer.setMouseTool('select'); });
  document.addEventListener('keydown', e => {
    if (e.code === 'Space' && !e.repeat && !e.isComposing && !e.ctrlKey && e.target === scroll) {
      e.preventDefault(); viewer.setMouseTool('grab');
    }
  });
  window.addEventListener('blur', () => { viewer.setMouseTool('select'); clearAll(); });
  initLiquidGlassMotion();
  if (!await viewer.load('current')) {
    scroll.textContent = t('reader.failure');
    return;
  }
  if (position.center && position.center.page <= viewer.getNumPages()) await viewer.restoreReadingCenter(position.center);
  else if (doc.legacyTop !== undefined && doc.legacyScale && doc.legacyTop < viewer.getNumPages()) {
    const n = Math.floor(doc.legacyTop) + 1;
    if (doc.legacyScale !== 1) {
      const width = viewer.getPageMeta(1)?.wrap.getBoundingClientRect().width;
      if (width) await viewer.setZoom((scroll.clientWidth-40) * doc.legacyScale * viewer.getActiveScale()/width);
    }
    const box = viewer.getPageMeta(n)?.wrap.getBoundingClientRect();
    if (box) viewer.setScrollTop(scroll.scrollTop + box.top - scroll.getBoundingClientRect().top - 10 + (doc.legacyTop % 1) * (box.height + 16));
  }
  loaded = true;
  await restoreInk();
  refreshNotes();
  scroll.focus({ preventScroll:true });
  root.dataset.ready = 'true';
}
