import { bridge, type AppSettings, type PdfSyncMetaPayload } from '../bridge/nativeBridge';
import { normalizePathForCompare as key } from '../bridge/platform';
import { readingCenter, type PdfReadingCenter } from '../pdf/readingCenter';
import type { OpticalImpactSummary } from '../pdf/pdfViewer';
import type { EmbeddedPdfReadingState } from './embeddedPdfPane';
import type { AiPilotActivityEvent } from '../features/agent/agentActivity';

import { embeddedDockMarkup, readingDock } from './pdfReadingDock';
import { tr, type Lang } from './i18n';

const overlays = '#emb-pdf-dock,.popover.visible,.submenu-panel.visible,.modal-backdrop.visible,.side-drawer.visible,.tex-preview-lens,.cm-tooltip,.tl-peek,.live-writing,.toast.visible,[role="dialog"]';

// No page bytes, viewer, canvas or worker. The host node is only a layout anchor.
export class NativePdfDock {
  private path = '';
  private sequence = 0;
  private paused = true;
  private revision = false;
  private stale = false;
  private armed = false;
  private page = 0;
  private pages = 0;
  private zoom = 100;
  private center?: PdfReadingCenter;
  private history: PdfReadingCenter[] = [];
  private updateBack() {
    const back = this.element('btn-back') as HTMLButtonElement;
    back.disabled = !this.history.length;
    back.classList.toggle('emb-auto-hide',back.disabled);
    this.element('back-sep').classList.toggle('emb-auto-hide',back.disabled);
  }
  private remember() {
    const c = this.center, last = this.history.at(-1);
    if (!c || (last && c.page === last.page && c.x === last.x && c.y === last.y && c.scale === last.scale)) return;
    if (this.history.length >= 64) this.history.shift();
    this.history.push(c);
    this.updateBack();
  }
  private showLoupe(active: boolean) {
    const btn=this.element('btn-loupe');
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-pressed',String(active));
  }
  private frame = 0;
  private sent = '';
  private resize = new ResizeObserver(() => this.schedule());
  private mutation = new MutationObserver(records => {
    for (const rec of records) {
      const t = rec.target;
      if (t instanceof Element && (t.id === 'shell' || t === document.body || t.matches(overlays) ||
          t.matches('.popover,.submenu-panel,.modal-backdrop,.side-drawer,.toast') ||
          (rec.type === 'childList' && [...rec.addedNodes, ...rec.removedNodes].some(n => n instanceof Element && n.matches(overlays))))) {
        this.schedule();
        break;
      }
    }
  });
  private readonly dock: HTMLElement;
  private readonly update: ReturnType<typeof readingDock>;
  private readonly input: HTMLInputElement;
  private readonly empty: HTMLElement;
  private element(id: string) { return this.host.querySelector<HTMLElement>('#emb-' + id)!; }
  constructor(private host: HTMLElement, private language: () => Lang, settings: () => void, compile: () => void) {
    host.innerHTML = `<div class="emb-pdf-stage pdf-window-body tint-white" id="emb-pdf-stage">
      <div class="emb-pdf-empty" id="emb-pdf-empty"><div class="emb-empty-sheet-card">
      <div class="emb-empty-title" id="emb-empty-title"></div>
      <button type="button" class="btn-subtle emb-empty-btn" id="emb-empty-compile"></button></div></div>
      ${embeddedDockMarkup()}</div>`;
    this.empty=this.element('pdf-empty');
    this.element('empty-compile').onclick=compile;
    this.dock=this.element('pdf-dock');
    this.dock.classList.add('emb-dock-hidden');
    this.input=this.element('page-input') as HTMLInputElement;
    this.update=readingDock(this.dock, page=>this.returnFromReview(page));
    this.applyLanguageUi();
    this.element('btn-prev').onclick=()=>this.returnFromReview(Math.max(1,this.page-1));
    this.element('btn-next').onclick=()=>this.returnFromReview(Math.min(this.pages,this.page+1));
    this.input.addEventListener('keydown', e=>e.stopPropagation());
    this.element('btn-find').onclick=()=>this.openFindBar();
    this.element('zoom-out').onclick=()=>this.action('out');
    this.element('zoom-in').onclick=()=>this.action('in');
    this.element('zoom-label').onclick=()=>this.action('fit');
    this.element('btn-view').onclick=settings;
    this.element('btn-more').onclick=()=>this.action('outline');
    this.element('btn-back').onclick=()=>{
      const target=this.history.pop();
      this.updateBack();
      if(target)void this.restoreReadingCenter(this.path,target);
    };
    this.element('btn-loupe').onclick=()=>{
      const active=this.element('btn-loupe').getAttribute('aria-pressed')!=='true';
      this.showLoupe(active);
      this.action(active?'lensOn':'lensOff');
    };
  }
  private action(action: string) {
    if(this.paused||!this.path)return;
    void bridge.invoke('window.pdfForwardSync',{embedded:true,control:action,focus:false}).catch(()=>{});
  }
  report(st: Record<string, unknown>) {
    if (!st.embedded || !this.path || key(String(st.pdfPath)) !== key(this.path)) return;
    this.center = readingCenter(st.pdfCenter);
    this.page = Number(st.pdfPage) || 0;
    this.pages = Number(st.pdfTotalPages) || 0;
    this.zoom = Number(st.pdfZoom) || 100;
    this.armed = !!st.armed;
    this.showLoupe(!!st.loupe);
    this.empty.style.display='none';
    this.dock.classList.toggle('emb-dock-hidden',!this.pages);
    this.element('page-total').textContent='/ '+this.pages;
    this.element('zoom-label').textContent=Math.round((this.center?.scale||1)*100)+'%';
    (this.element('btn-prev') as HTMLButtonElement).disabled=this.page<=1;
    (this.element('btn-next') as HTMLButtonElement).disabled=this.page>=this.pages;
    this.update(this.page,this.pages,Math.round((this.center?.scale||1)*100));
    this.schedule();
  }
  private geometry() {
    const r = this.host.getBoundingClientRect(), px = (n: number) => Math.round(n * window.devicePixelRatio);
    const rect = { x: px(r.left), y: px(r.top), width: px(r.width), height: px(r.height) };
    const cuts = [];
    if (this.paused) rect.width = 0;
    if (rect.width && rect.height) for (const el of document.querySelectorAll(overlays)) {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.right <= r.left || b.bottom <= r.top || b.left >= r.right || b.top >= r.bottom || getComputedStyle(el).visibility === 'hidden') continue;
      cuts.push({ rounded: el === this.dock, x: px(b.left - r.left), y: px(b.top - r.top), right: px(b.right - r.left), bottom: px(b.bottom - r.top) });
      if (cuts.length > 32) { rect.width = 0; break; }
    }
    return { rect, cuts };
  }
  private schedule = () => {
    if (!this.frame && this.path && !this.paused) this.frame = requestAnimationFrame(() => { this.frame = 0; void this.refit(); });
  };
  async refit() {
    if (!this.path) return;
    const g = this.geometry(), id = JSON.stringify(g);
    if (id === this.sent) return;
    this.sent = id;
    await bridge.invoke('window.openPdf', { embedded: true, layoutOnly: true, ...g }).catch(() => { this.sent = ''; });
  }
  pauseWatching() {
    if (this.paused) return;
    this.paused = true;
    ++this.sequence;
    this.resize.disconnect();
    this.mutation.disconnect();
    window.removeEventListener('resize', this.schedule);
    document.removeEventListener('transitionend', this.schedule, true);
    document.removeEventListener('animationend', this.schedule, true);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    void this.refit();
  }
  resumeWatching() {
    if (!this.paused) return;
    this.paused = false;
    this.resize.observe(this.host);
    this.resize.observe(this.dock);
    this.mutation.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    window.addEventListener('resize', this.schedule);
    document.addEventListener('transitionend', this.schedule, true);
    document.addEventListener('animationend', this.schedule, true);
    this.schedule();
  }
  async loadPdf(path: string, opts?: { syncMeta?: PdfSyncMetaPayload | null; restore?: EmbeddedPdfReadingState | null; isRevisionDiff?: boolean }) {
    if (!path) { this.clear(); return false; }
    const seq = ++this.sequence;
    this.resumeWatching();
    if (this.path !== path) { this.page = this.pages = 0; this.center = undefined; this.history=[]; this.updateBack(); this.showLoupe(false); }
    this.path = path;
    this.revision = !!opts?.isRevisionDiff;
    this.armed = false;
    const g = this.geometry();
    this.sent = JSON.stringify(g);
    await bridge.invoke('window.openPdf', { embedded: true, pdfPath: path, focus: false, syncMeta: opts?.syncMeta, ...g });
    if (this.sequence !== seq) return false;
    if (opts?.restore) await bridge.invoke('window.pdfRestoreState', { embedded: true, pdfPath: path, onlyOnOpen: true, ...opts.restore });
    return this.sequence === seq;
  }
  clear() {
    ++this.sequence;
    if (this.path) void bridge.invoke('window.closePdf', { embedded: true }).catch(() => {});
    this.path = this.sent = '';
    this.page = this.pages = 0;
    this.center = undefined; this.history=[]; this.updateBack(); this.showLoupe(false);
    this.empty.style.display='';
    this.dock.classList.add('emb-dock-hidden');
    this.armed = this.revision = false;
    this.pauseWatching();
  }
  getCurrentViewSummary() { return { page: this.page, totalPages: this.pages, zoom: this.zoom, stale: this.stale }; }
  getCurrentPdfPath() { return this.path; }
  getReadingCenter(path: string) { return key(path) === key(this.path) ? this.center : undefined; }
  async restoreReadingCenter(path: string, center: PdfReadingCenter) {
    if (key(path) === key(this.path)) await bridge.invoke('window.pdfRestoreState', { embedded: true, pdfPath: path, pdfCenter: center });
  }
  async highlightSyncBox(page: number, x: number, y: number, w: number, h: number) {
    const seq = this.sequence;
    if (!this.path || this.paused || this.revision) return false;
    this.remember();
    await bridge.invoke('window.pdfForwardSync', { embedded: true, pdfPath: this.path, page, x, y, w, h, focus: false });
    return this.sequence === seq;
  }
  clearSyncBox() { if (this.path && !this.paused) void bridge.invoke('window.pdfForwardSync', { embedded: true, clearSync: true }).catch(() => {}); }
  isInRevisionDiff() { return this.revision; }
  setStale(value: boolean) { this.stale = value; this.dock.classList.toggle('is-stale',value); }
  isPointToCiteArmed() { return this.armed; }
  setPointToCiteArmed(armed: boolean) {
    if (!this.path || this.paused || this.revision) return;
    this.armed = armed;
    void bridge.invoke('window.pdfForwardSync', { embedded: true, armCite: armed }).catch(() => { this.armed = false; });
  }
  openFindBar() { void bridge.invoke('window.pdfForwardSync', { embedded: true, find: true }).catch(() => {}); }
  reviewTarget() { return this.pages ? { path: this.path, page: this.page } : null; }
  returnFromReview(pdfPage: number) { if (this.page !== pdfPage) this.remember(); void bridge.invoke('window.pdfRestoreState', { embedded: true, pdfPage }).catch(() => {}); }
  getOpticalImpactSummary(_pages?: number[]): OpticalImpactSummary { return { coverage: 'none', changedPages: [], examinedPages: [] }; }
  // The editor still owns activity, language and compile state. File watching is native.
  handleExternalChanged(_path: string) {}
  closeOverlaysForHide() { this.pauseWatching(); }
  setSyncMeta(_meta: PdfSyncMetaPayload | null) {}
  applySettings(_settings: AppSettings) {}
  applyLanguageUi() {
    const l=this.language();
    this.element('empty-title').textContent=tr(l,'pdfSplitEmptyTitle');
    this.element('empty-compile').textContent=tr(l,'pdfSplitEmptyAction');
    this.dock.setAttribute('aria-label',tr(l,'pdfPane.pdfControls'));
    this.element('btn-prev').title=tr(l,'pdfPane.previousPage');
    this.element('btn-next').title=tr(l,'pdfPane.nextPage');
    this.input.title=tr(l,'pdfPageInputTitle');
    this.element('zoom-label').title=tr(l,'pdfPane.toggleFitWidth100');
    this.element('zoom-in').title=tr(l,'pdfZoomIn');
    this.element('zoom-out').title=tr(l,'pdfZoomOut');
    this.element('btn-loupe').title=tr(l,'pdfLoupeTitle');
    this.element('btn-back').title=tr(l,'pdfBackTitle');
    this.element('btn-find').title=tr(l,'pdfFindTitle');
    this.element('btn-view').title=tr(l,'pdfViewBtn');
    this.element('btn-more').title=tr(l,'menuMoreTitle');
  }
  setCompiling(_compiling: boolean, _phase?: string) {}
  clearAiInspection() {}
  handleAgentActivity(_event: AiPilotActivityEvent) {}
}
