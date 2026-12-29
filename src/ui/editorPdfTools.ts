import type { PdfViewerController } from '../pdf/pdfViewer';
import { type Lang, type MessageKey, tr } from './i18n';
import { detachLiquidGlassElement, syncLiquidGlassElement } from './liquidGlass';
import './editorPdfTools.css';

interface Host {
  viewer: PdfViewerController;
  scroll: HTMLElement;
  total: HTMLElement;
  find: HTMLElement;
  status: HTMLElement;
  lang: () => Lang;
  source: () => string;
  prepare: () => void;
}
type Tool = 'thumbs' | 'results' | 'region';

/** Borrow only the PDF already in this editor pane. A new build invalidates
 * both the page coordinates and the index of any pending search. */
export class EditorPdfTools {
  private lifetime?: AbortController;
  private results: HTMLElement;
  private at = 0;
  private notice?: HTMLElement;
  private timer = 0;
  private get viewer() { return this.host.viewer; }
  private text = (key: string) => tr(this.host.lang(), key as MessageKey);

  constructor(private host: Host) {
    const { total, status } = host;
    total.tabIndex = 0;
    total.setAttribute('role','button');
    total.classList.add('pdf-thumb-toggle');
    total.onclick = () => this.show('thumbs');
    total.onkeydown = ev => {
      if (ev.key === ' ' || ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) total.click();
      }
    };
    this.results = status;
    status.classList.add('pdf-result-toggle');
    status.onclick = () => { if (this.at >= 0) this.show('results'); };
    status.onkeydown = ev => {
      if (ev.key === ' ' || ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) status.click();
      }
    };
    this.found(0);
    this.localize();
  }

  localize() {
    this.close();
    const { total } = this.host;
    total.title = this.text('readerPro.thumbs');
    if (this.at >= 0) this.results.title = this.text('readerPro.results');
  }

  found(oneBased: number) {
    this.close();
    this.at = oneBased - 1;
    if (oneBased > 0) {
      this.results.title = this.text('readerPro.results');
      this.results.setAttribute('role','button');
      this.results.setAttribute('aria-expanded','false');
      this.results.tabIndex = 0;
    } else {
      for (const key of ['title','role','tabindex','aria-expanded']) this.results.removeAttribute(key);
    }
  }

  close() {
    this.lifetime?.abort();
    this.lifetime = undefined;
    clearTimeout(this.timer);
    this.notice?.remove();
    this.notice = undefined;
  }

  private tip = (key:string) => {
    clearTimeout(this.timer);
    const {scroll} = this.host;
    const el = this.notice ??= document.createElement('div');
    el.className = 'editor-pdf-tip';
    el.setAttribute('role','status');
    el.textContent = this.text(key);
    const rect = scroll.getBoundingClientRect();
    el.style.left = rect.left + rect.width/2 + 'px';
    el.style.top = rect.top + 16 + 'px';
    document.body.append(el);
    this.timer = window.setTimeout(() => { el.remove(); this.notice = undefined; },1650);
  };

  show(kind: Tool) {
    const {viewer,scroll,find,total} = this.host;
    const anchor = kind === 'results' ? this.results : total;
    const toggle = kind !== 'region' && anchor.getAttribute('aria-expanded') === 'true';
    this.close();
    if (toggle || !viewer.getReaderDocument() || !scroll.clientHeight) return;
    if (kind !== 'results') this.host.prepare();
    viewer.hideLinkPreview();
    const session = this.lifetime = new AbortController();
    const {signal} = session;
    const doc = viewer.getReaderDocument();
    const stale = () => signal.aborted || !scroll.isConnected || doc !== viewer.getReaderDocument();
    const dismiss = () => { if (!signal.aborted) this.close(); };
    const root = document.createElement('div');
    root.className = kind === 'region' ? 'editor-pdf-clip' : 'editor-pdf-nav popover';
    const isDark = scroll.closest('.pdf-night-mode');
    if (isDark) root.classList.add('pdf-night-mode');
    document.body.append(root);
    let stop: (() => void) | undefined;
    if (kind !== 'region') anchor.setAttribute('aria-expanded','true');
    const observer = new ResizeObserver(() => {
      if (!scroll.clientWidth || !scroll.clientHeight) return dismiss();
      if (kind !== 'region') position();
    });
    const position = () => {
      const pane = scroll.getBoundingClientRect();
      const bottom = pane.bottom - (kind === 'thumbs' ? 66 : 12);
      const top = kind === 'results' ? find.getBoundingClientRect().bottom + 7 : pane.top + 12;
      const width = Math.min(kind === 'thumbs' ? Math.min(5,doc?.numPages || 1)*94+12 : 322,pane.width-20);
      const height = Math.min(kind === 'thumbs' ? 154 : Math.min(4, hits())*52+12, bottom-top);
      if (width < 96 || height < 60) return dismiss();
      const left = kind === 'thumbs' ? pane.left+(pane.width-width)/2 : find.getBoundingClientRect().right-width;
      Object.assign(root.style, {width:width+'px', height:height+'px',
        left:Math.max(pane.left+10,Math.min(pane.right-width-10,left))+'px',
        top:(kind === 'thumbs' ? bottom-height : top)+'px'});
    };
    const hits = () => {
      const last = viewer.readerMatches().at(-1);
      return last ? last.before+last.count : 0;
    };
    signal.addEventListener('abort',() => {
      observer.disconnect();
      if (kind !== 'region') anchor.setAttribute('aria-expanded','false');
      stop?.();
      detachLiquidGlassElement(root);
      root.remove();
    },{once:true});
    observer.observe(scroll);
    const inside = (node: EventTarget | null) => node instanceof Node &&
      (root.contains(node) || (kind !== 'region' && anchor.contains(node)));
    document.addEventListener('pointerdown',ev => { if (!inside(ev.target)) dismiss(); },{capture:true,signal});
    document.addEventListener('focusin',ev => { if (!inside(ev.target)) dismiss(); },{capture:true,signal});
    window.addEventListener('keydown',ev => {
      if (ev.isComposing || ev.keyCode === 229 || ev.key !== 'Escape') return;
      ev.stopImmediatePropagation();
      ev.preventDefault();
      dismiss();
      if (kind === 'results') find.querySelector('input')?.focus({preventScroll:true});
      if (kind === 'thumbs') scroll.focus({preventScroll:true});
    },{capture:true,signal});
    window.addEventListener('blur',dismiss,{signal});
    const open = async () => {
      if (kind === 'region') {
        const { startRegion } = await import('../reader/region');
        if (stale()) return dismiss();
        root.style.setProperty('--clip-width',Math.max(96,scroll.clientWidth-16)+'px');
        stop = startRegion({ desk:root, scroll, viewer, name:this.host.source(), t:this.text,
          tip:key => { if (key !== 'readerRegion.draw') this.tip(key); }, closed:dismiss, compact:true });
        return;
      }
      const { thumbnails, resultRows } = await import('../reader/navigation');
      if (stale()) return dismiss();
      const list = document.createElement('div');
      list.className = 'editor-pdf-list';
      list.setAttribute('role','group');
      list.setAttribute('aria-label',anchor.title);
      root.append(list);
      position();
      if (signal.aborted) return;
      root.classList.add('visible',kind);
      syncLiquidGlassElement(root);
      if (kind === 'thumbs') {
        stop = thumbnails(list,viewer,viewer.getCurrentPageNumber(),this.text,page => {
          if (stale()) return dismiss();
          dismiss();
          scroll.focus({preventScroll:true});
          viewer.goToPage(page);
        },undefined,true);
      } else {
        const input = find.querySelector('input')!;
        stop = resultRows(list,viewer,input.value,this.at,index => {
          if (stale()) return dismiss();
          const page = viewer.readerMatches().find(p => index < p.before+p.count);
          if (!page) return dismiss();
          this.at = index;
          dismiss();
          this.host.status.textContent = tr(this.host.lang(),'pdfPane.p',{
            currentIdx:index+1, matches:hits(), currentPage:page.page,
          });
          viewer.goToReaderHit(index);
          input.focus({preventScroll:true});
        });
      }
      list.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({preventScroll:true});
    };
    void open().catch(() => {
      if (!signal.aborted) { dismiss(); this.tip('pdfLoadErr'); }
    });
  }
}
