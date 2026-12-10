import { bridge, AppInitPayload, AppSettings, DEFAULT_SETTINGS, PdfFitMode, PdfPaperColor } from '../bridge/nativeBridge';
import { PdfViewerController } from '../pdf/pdfViewer';
import { monoIcon, playIcon, stopIcon, renderShortcutKeycaps } from './icons';
import { PdfAnnotationManager } from '../features/annotations/annotationManager';
import { Lang, tr } from './i18n';

const PDF_ICONS = {
  doc: monoIcon('doc', 'doc-icon'), back: monoIcon('back'), next: monoIcon('chevronRight'),
  arrowLeft: monoIcon('arrowLeft', 'pdf-src-ico'), search: monoIcon('search'),
  chevron: monoIcon('chevron', 'tiny-chev'), refresh: monoIcon('refresh'), loupe: monoIcon('loupe'),
  more: monoIcon('more'), play: playIcon, stop: stopIcon,
  min: `<svg viewBox="0 0 12 12"><line x1="2" y1="6" x2="10" y2="6"/></svg>`,
  max: `<svg viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="0.8"/></svg>`,
  restore: `<svg viewBox="0 0 12 12"><rect x="2" y="3.5" width="6.2" height="6.2" rx="0.7"/><path d="M4.2 3.5V2.2h5.6v5.6H8.5"/></svg>`,
  close: `<svg viewBox="0 0 12 12"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>`,
};

interface PdfSavedReadingState { pdfPage?: number; pdfScrollTop?: number; pdfFitMode?: PdfFitMode; pdfScale?: number; }

export class PdfWindowApp {
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private viewer!: PdfViewerController;
  private annManager!: PdfAnnotationManager;
  private currentPdfPath = '';
  private isCompiling = false;
  private isStale = false;
  private isFullscreen = false;
  private mouseTool: 'select' | 'grab' = 'select';
  private marqueeArmed = false;
  private loupePinned = false;
  private altHeld = false;
  private loupeVisible = false;
  private loupeRaf: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastPointerOverPdf = false;
  private stateReportTimer: number | null = null;
  private pendingRestoreState: PdfSavedReadingState | null = null;

  private shellEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private titleNameEl!: HTMLElement;
  private maxBtn!: HTMLButtonElement;
  private loupeBtn!: HTMLButtonElement;
  private recompileBtn!: HTMLButtonElement;
  private moreBtn!: HTMLButtonElement;
  private stalePillBtn!: HTMLButtonElement;
  private annSegEl!: HTMLElement;
  private annOrigBtn!: HTMLButtonElement;
  private annViewBtn!: HTMLButtonElement;
  private findBarEl!: HTMLElement;
  private findInputEl!: HTMLInputElement;
  private findStatusEl!: HTMLElement;
  private statusLeftEl!: HTMLElement;
  private zoomLabelEl!: HTMLButtonElement;
  private prevPageBtn!: HTMLButtonElement;
  private nextPageBtn!: HTMLButtonElement;
  private pageInputEl!: HTMLInputElement;
  private pageTotalEl!: HTMLElement;
  private loupeEl!: HTMLElement;
  private loupeCanvasEl!: HTMLCanvasElement;
  private activePopover: HTMLElement | null = null;
  private viewPopover!: HTMLElement;
  private morePopover!: HTMLElement;

  private get lang(): Lang { return this.settings.language === 'en' ? 'en' : 'zh'; }
  private get loupeActive(): boolean { return (this.loupePinned || this.altHeld) && !this.marqueeArmed; }

  async boot(init: AppInitPayload): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...(init.settings || {}) };
    this.mountDom();
    this.bindEvents();
    this.isFullscreen = Boolean((init as { fullscreen?: boolean }).fullscreen);
    this.shellEl.classList.toggle('maximized', Boolean(init.maximized));
    this.shellEl.classList.toggle('fullscreen', this.isFullscreen);
    this.updateMaxIcon(init.maximized);
    this.applyLanguageUi();
    this.shellEl.classList.toggle('reduce-motion', this.settings.reduceMotion);
    document.documentElement.classList.toggle('reduce-motion', this.settings.reduceMotion);

    this.viewer = new PdfViewerController(this.bodyEl, document.getElementById('pdf-scroll')!, {
      onInverseSync: (p, x, y) => void this.handleInverseSync(p, x, y),
      onStatusChange: (cur, total, zoom) => {
        this.zoomLabelEl.textContent = `${zoom}%`;
        this.pageInputEl.value = total > 0 ? String(cur) : '0';
        this.pageTotalEl.textContent = `/ ${total}`;
        this.prevPageBtn.disabled = total <= 0 || cur <= 1;
        this.nextPageBtn.disabled = total <= 0 || cur >= total;
        this.scheduleReportReadingState();
      },
    });
    this.annManager = new PdfAnnotationManager(() => this.syncAnnotationUi());
    this.applyPaperColor(this.settings.pdfPaperColor || 'white');
    this.viewer.setFitMode(this.settings.pdfFitMode || 'fitWidth');

    bridge.on('window.state', (st: { maximized?: boolean; fullscreen?: boolean }) => {
      if (typeof st.maximized === 'boolean') {
        this.updateMaxIcon(st.maximized);
        this.shellEl.classList.toggle('maximized', st.maximized);
      }
      if (typeof st.fullscreen === 'boolean') {
        this.isFullscreen = st.fullscreen;
        this.shellEl.classList.toggle('fullscreen', st.fullscreen);
      }
    });
    bridge.on('pdf.load', async (ev: { pdfPath: string; title?: string }) => { if (ev?.pdfPath) { this.setStale(false); await this.loadPdf(ev.pdfPath, ev.title); } });
    bridge.on('pdf.restoreState', async (st: PdfSavedReadingState) => {
      if (!st) return;
      if (!this.currentPdfPath || this.viewer.getNumPages() === 0) { this.pendingRestoreState = st; return; }
      await this.applySavedReadingState(st);
    });
    bridge.on('pdf.stale', (ev: { stale?: boolean }) => this.setStale(Boolean(ev?.stale)));
    bridge.on('pdf.highlightSync', (ev: { page: number; x: number; y: number; w: number; h: number; demoLoupe?: boolean }) => {
      if (ev?.page) this.viewer.highlightSyncBox(ev.page, ev.x, ev.y, ev.w, ev.h);
      if (ev?.demoLoupe === true) {
        window.setTimeout(() => {
          const wrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ev.page || 1}"]`);
          if (!wrap) return;
          const r = wrap.getBoundingClientRect();
          this.setLoupePinned(true); this.updateLoupeAt(r.left + r.width * 0.49, r.top + r.height * 0.395);
        }, 160);
      } else if (ev?.demoLoupe === false) { this.setLoupePinned(false); this.hideLoupe(); }
    });
    bridge.on('compile.state', (ev: { compiling: boolean; phase?: string }) => {
      this.isCompiling = Boolean(ev?.compiling);
      this.recompileBtn.classList.toggle('is-compiling', this.isCompiling);
      this.recompileBtn.innerHTML = this.isCompiling ? PDF_ICONS.stop : PDF_ICONS.refresh;
      this.recompileBtn.title = tr(this.lang, this.isCompiling ? 'stopTitle' : 'pdfRecompileTitle');
      this.recompileBtn.setAttribute('aria-label', this.recompileBtn.title);
      this.syncDockStatus(ev?.phase);
    });
    bridge.on('settings.updated', (next: Partial<AppSettings>) => {
      const prevLang = this.settings.language;
      this.settings = { ...this.settings, ...next };
      this.applyPaperColor(this.settings.pdfPaperColor || 'white');
      this.shellEl.classList.toggle('reduce-motion', this.settings.reduceMotion);
      document.documentElement.classList.toggle('reduce-motion', this.settings.reduceMotion);
      if (prevLang !== this.settings.language) this.applyLanguageUi();
    });

    if (init.pendingPdfRestore) this.pendingRestoreState = init.pendingPdfRestore as PdfSavedReadingState;
    if (init.activePdfPath) await this.loadPdf(init.activePdfPath, init.activePdfTitle);
    else this.viewer.clear();
  }

  private async handleInverseSync(page: number, xPt: number, yPt: number): Promise<void> {
    if (!this.currentPdfPath) return;
    const res = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', { pdfPath: this.currentPdfPath, page, x: xPt, y: yPt });
    if (res.ok && res.line) await bridge.invoke('window.editorInverseSync', { file: res.file || '', line: res.line, col: res.col || 0 });
    else this.statusLeftEl.textContent = tr(this.lang, 'pdfNoSyncData');
  }

  private applyPaperColor(color: PdfPaperColor): void {
    this.viewer.setPaperColor(color);
    this.shellEl.classList.toggle('pdf-night-mode', color === 'night');
  }
  private setStale(stale: boolean): void {
    this.isStale = stale;
    this.syncDockStatus();
  }
  private syncDockStatus(phase?: string): void {
    const showStale = this.isStale && !this.isCompiling;
    this.stalePillBtn.classList.toggle('visible', showStale);
    this.statusLeftEl.classList.toggle('hidden', showStale);
    if (this.isCompiling) {
      const en = this.lang === 'en';
      this.statusLeftEl.textContent = phase === 'bibtex' ? (en ? 'BibTeX…' : '参考文献…')
        : phase === 'biber' ? (en ? 'Biber…' : '参考文献…')
        : phase && phase.startsWith('tex') && phase !== 'tex1' ? (en ? `Pass ${phase.slice(3)}…` : `同步引用 (${phase.slice(3)})…`)
        : tr(this.lang, 'pdfCompiling');
    } else if (!showStale) this.statusLeftEl.textContent = this.currentPdfPath ? tr(this.lang, 'pdfSynced') : '';
  }
  private scheduleReportReadingState(): void {
    if (!this.currentPdfPath) return;
    if (this.stateReportTimer) window.clearTimeout(this.stateReportTimer);
    this.stateReportTimer = window.setTimeout(() => {
      this.stateReportTimer = null;
      bridge.invoke('window.pdfReportState', {
        pdfPage: this.viewer.getCurrentPageNumber(), pdfScrollTop: Math.round(this.viewer.getScrollTop()),
        pdfFitMode: this.viewer.getFitMode(), pdfScale: Math.round(this.viewer.getActiveScale() * 1000) / 1000,
      }).catch(() => {});
    }, 450);
  }
  private async applySavedReadingState(st: PdfSavedReadingState): Promise<void> {
    if (st.pdfFitMode && st.pdfFitMode !== 'actual') await this.viewer.setFitMode(st.pdfFitMode);
    else if (st.pdfScale && st.pdfScale >= 0.4 && st.pdfScale <= 3.5) await this.viewer.setZoom(st.pdfScale);
    if (typeof st.pdfScrollTop === 'number' && st.pdfScrollTop > 0) this.viewer.setScrollTop(st.pdfScrollTop);
    else if (st.pdfPage && st.pdfPage > 1) this.viewer.goToPage(st.pdfPage, true);
  }

  private mountDom(): void {
    document.getElementById('app')!.innerHTML = `<div class="shell pdf-shell" id="shell">
      <div class="top-resize-strip" id="top-resize-strip"></div>
      <header class="chrome-top pdf-header">
        <button class="tb-btn pdf-src-btn" id="btn-to-source">${PDF_ICONS.arrowLeft}<span id="pdf-src-lbl">源码</span></button>
        <button class="tb-btn icon-only" id="btn-nav-back">${PDF_ICONS.back}</button>
        <button class="tb-btn primary-text" id="btn-view-menu"><span id="pdf-view-lbl">查看</span> ${PDF_ICONS.chevron}</button>
        <button class="tb-btn icon-only" id="btn-pdf-find">${PDF_ICONS.search}</button>
        <div class="pdf-ann-seg" id="pdf-ann-seg"><button class="active" id="btn-ann-orig">原稿</button><button id="btn-ann-view">批注稿</button></div>
        <div class="titlebar-drag" id="titlebar-drag"><span id="pdf-title-name">PDF</span></div>
        <button class="tb-btn icon-only" id="btn-pdf-loupe" aria-pressed="false">${PDF_ICONS.loupe}</button>
        <button class="tb-btn icon-only pdf-recompile-btn" id="btn-pdf-recompile">${PDF_ICONS.refresh}</button>
        <button class="tb-btn icon-only" id="btn-more-menu">${PDF_ICONS.more}</button>
        <span class="chrome-rule" aria-hidden="true"></span>
        <div class="win-controls">
          <button class="win-btn" id="win-min">${PDF_ICONS.min}</button>
          <button class="win-btn" id="win-max">${PDF_ICONS.max}</button>
          <button class="win-btn close" id="win-close">${PDF_ICONS.close}</button>
        </div>
      </header>
      <div class="pdf-find-bar" id="pdf-find-bar">
        <input class="pdf-find-input" id="pdf-find-input" placeholder="在 PDF 中查找…" />
        <span class="pdf-find-status" id="pdf-find-status"></span>
        <button class="pdf-find-go" id="pdf-find-go">查找</button>
        <button class="pdf-dock-btn" id="pdf-find-close">${PDF_ICONS.close}</button>
      </div>
      <main class="pdf-window-body tint-white" id="pdf-window-body">
        <div class="pdf-pane-primary" id="pdf-pane-primary"><div class="pdf-scroll" id="pdf-scroll"></div></div>
        <div class="pdf-loupe" id="pdf-loupe" aria-hidden="true"><canvas class="pdf-loupe-canvas" id="pdf-loupe-canvas"></canvas><div class="pdf-loupe-crosshair"></div><span class="pdf-loupe-badge">2.5×</span></div>
      </main>
      <div class="pdf-float-dock" id="pdf-float-dock" role="toolbar" aria-label="PDF 控制栏">
        <div class="pdf-dock-group">
          <button class="pdf-dock-btn" id="btn-pdf-prev">${PDF_ICONS.back}</button>
          <div class="pdf-dock-page"><input class="pdf-page-input" id="pdf-page-input" value="0" /><span class="pdf-page-total" id="pdf-page-total">/ 0</span></div>
          <button class="pdf-dock-btn" id="btn-pdf-next">${PDF_ICONS.next}</button>
        </div>
        <span class="pdf-dock-sep" aria-hidden="true"></span>
        <div class="pdf-dock-group">
          <button class="pdf-dock-btn" id="btn-pdf-zoom-out">−</button>
          <button class="pdf-dock-zoom" id="pdf-zoom-label">100%</button>
          <button class="pdf-dock-btn" id="btn-pdf-zoom-in">+</button>
        </div>
        <span class="pdf-dock-sep" aria-hidden="true"></span>
        <div class="pdf-dock-status-wrap">
          <span class="pdf-dock-status" id="pdf-status-left"></span>
          <button class="pdf-stale-pill" id="pdf-stale-pill">重编</button>
        </div>
      </div>
      <div class="popover" id="popover-view"></div><div class="popover" id="popover-more"></div>
    </div>`;
    const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    this.shellEl = $('shell'); this.bodyEl = $('pdf-window-body'); this.titleNameEl = $('pdf-title-name');
    this.maxBtn = $('win-max'); this.loupeBtn = $('btn-pdf-loupe'); this.recompileBtn = $('btn-pdf-recompile');
    this.moreBtn = $('btn-more-menu'); this.stalePillBtn = $('pdf-stale-pill'); this.annSegEl = $('pdf-ann-seg');
    this.annOrigBtn = $('btn-ann-orig'); this.annViewBtn = $('btn-ann-view'); this.findBarEl = $('pdf-find-bar');
    this.findInputEl = $('pdf-find-input'); this.findStatusEl = $('pdf-find-status'); this.statusLeftEl = $('pdf-status-left');
    this.zoomLabelEl = $('pdf-zoom-label'); this.prevPageBtn = $('btn-pdf-prev'); this.nextPageBtn = $('btn-pdf-next');
    this.pageInputEl = $('pdf-page-input'); this.pageTotalEl = $('pdf-page-total');
    this.loupeEl = $('pdf-loupe'); this.loupeCanvasEl = $('pdf-loupe-canvas'); this.viewPopover = $('popover-view'); this.morePopover = $('popover-more');
  }

  private applyLanguageUi(): void {
    const l = this.lang;
    const src = document.getElementById('btn-to-source')!;
    document.getElementById('pdf-src-lbl')!.textContent = tr(l, 'pdfSourceBtn');
    src.title = tr(l, 'pdfSourceTitle');
    document.getElementById('btn-nav-back')!.title = tr(l, 'pdfBackTitle');
    document.getElementById('pdf-view-lbl')!.textContent = tr(l, 'pdfViewBtn');
    document.getElementById('btn-pdf-find')!.title = tr(l, 'pdfFindTitle');
    this.annOrigBtn.textContent = tr(l, 'pdfOrig'); this.annViewBtn.textContent = tr(l, 'pdfAnnotated');
    this.stalePillBtn.textContent = l === 'en' ? 'Typeset' : '重编'; this.stalePillBtn.title = tr(l, 'pdfStalePill');
    this.loupeBtn.title = tr(l, 'pdfLoupeTitle'); this.loupeBtn.setAttribute('aria-label', this.loupeBtn.title);
    this.recompileBtn.title = tr(l, this.isCompiling ? 'stopTitle' : 'pdfRecompileTitle'); this.recompileBtn.setAttribute('aria-label', this.recompileBtn.title);
    this.moreBtn.title = tr(l, 'menuMoreTitle'); this.moreBtn.setAttribute('aria-label', this.moreBtn.title);
    this.findInputEl.placeholder = tr(l, 'pdfFindPlaceholder'); document.getElementById('pdf-find-go')!.textContent = tr(l, 'pdfFindGo');
    this.prevPageBtn.title = l === 'en' ? 'Previous Page' : '上一页';
    this.nextPageBtn.title = l === 'en' ? 'Next Page' : '下一页';
    this.zoomLabelEl.title = l === 'en' ? 'Toggle Fit Width / 100%' : '切换适合页宽 / 100%';
    document.getElementById('btn-pdf-zoom-out')!.title = tr(l, 'pdfZoomOut'); document.getElementById('btn-pdf-zoom-in')!.title = tr(l, 'pdfZoomIn');
    this.pageInputEl.title = tr(l, 'pdfPageInputTitle');
    this.syncDockStatus();
  }

  private hideLoupe(): void {
    if (this.loupeRaf) { window.cancelAnimationFrame(this.loupeRaf); this.loupeRaf = null; }
    this.viewer.cancelLoupe(); this.loupeVisible = false;
    this.loupeEl.classList.remove('visible'); this.bodyEl.classList.remove('loupe-cursor');
  }
  private updateLoupeAt(x: number, y: number): void {
    if (!this.loupeActive || !this.viewer.getPageMetaAtPoint(x, y)) { this.hideLoupe(); return; }
    const r = this.bodyEl.getBoundingClientRect();
    let left = Math.max(8, Math.min(r.width - 248, x - r.left - 120));
    let top = y - r.top - 188; if (top < 8) top = y - r.top + 22;
    top = Math.max(8, Math.min(r.height - 178, top));
    this.loupeEl.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    if (!this.loupeVisible) { this.loupeVisible = true; this.loupeEl.classList.add('visible'); this.bodyEl.classList.add('loupe-cursor'); }
    if (this.loupeRaf) window.cancelAnimationFrame(this.loupeRaf);
    this.loupeRaf = window.requestAnimationFrame(() => { this.loupeRaf = null; void this.viewer.renderVectorLoupe(x, y, this.loupeCanvasEl, 2.5); });
  }
  public setLoupePinned(pinned: boolean): void {
    this.loupePinned = pinned; this.loupeBtn.classList.toggle('active', pinned); this.loupeBtn.setAttribute('aria-pressed', String(pinned));
    if (!pinned && !this.altHeld) this.hideLoupe(); else if (this.lastPointerOverPdf) this.updateLoupeAt(this.lastPointerX, this.lastPointerY);
  }

  private bindEvents(): void {
    const on = (id: string, ev: string, fn: (e: any) => void) => document.getElementById(id)!.addEventListener(ev, fn);
    on('top-resize-strip', 'mousedown', (e: MouseEvent) => { if (e.button === 0) bridge.invoke('window.startResize', { edge: 'top' }).catch(() => {}); });
    on('titlebar-drag', 'mousedown', (e: MouseEvent) => { if (e.button === 0 && e.detail === 1) bridge.invoke('window.startDrag').catch(() => {}); });
    on('titlebar-drag', 'dblclick', () => bridge.invoke('window.toggleMaximize').catch(() => {}));
    on('win-min', 'click', () => bridge.invoke('window.minimize').catch(() => {}));
    this.maxBtn.onclick = () => bridge.invoke('window.toggleMaximize').catch(() => {});
    on('win-close', 'click', () => bridge.invoke('window.close').catch(() => {}));
    on('btn-to-source', 'click', () => bridge.invoke('window.focusEditor').catch(() => {}));
    on('btn-nav-back', 'click', () => this.viewer.goBack());
    on('btn-view-menu', 'click', (e: Event) => { e.stopPropagation(); this.openViewMenu(e.currentTarget as HTMLElement); });
    on('btn-pdf-find', 'click', () => this.toggleFindBar(!this.findBarEl.classList.contains('visible')));
    on('btn-pdf-prev', 'click', () => { const cur = this.viewer.getCurrentPageNumber(); if (cur > 1) this.viewer.goToPage(cur - 1); });
    on('btn-pdf-next', 'click', () => { const cur = this.viewer.getCurrentPageNumber(); if (cur < this.viewer.getNumPages()) this.viewer.goToPage(cur + 1); });
    on('btn-pdf-zoom-out', 'click', () => this.viewer.zoomOut());
    on('btn-pdf-zoom-in', 'click', () => this.viewer.zoomIn());
    this.zoomLabelEl.onclick = () => {
      const next: PdfFitMode = this.viewer.getFitMode() === 'fitWidth' ? 'actual' : 'fitWidth';
      this.settings.pdfFitMode = next;
      void this.viewer.setFitMode(next);
      bridge.invoke('settings.save', this.settings as unknown as Record<string, unknown>).catch(() => {});
    };
    this.loupeBtn.onclick = () => this.setLoupePinned(!this.loupePinned);
    this.bodyEl.addEventListener('mousemove', (e) => { this.lastPointerX = e.clientX; this.lastPointerY = e.clientY; this.lastPointerOverPdf = true; if (this.loupeActive) this.updateLoupeAt(e.clientX, e.clientY); });
    this.bodyEl.addEventListener('mouseleave', () => { this.lastPointerOverPdf = false; this.hideLoupe(); });
    const triggerCompile = () => bridge.invoke(this.isCompiling ? 'tex.stop' : 'window.requestCompile').catch(() => {});
    this.recompileBtn.onclick = triggerCompile; this.stalePillBtn.onclick = triggerCompile;
    this.moreBtn.onclick = (e) => { e.stopPropagation(); this.openMoreMenu(e.currentTarget as HTMLElement); };

    this.annOrigBtn.onclick = async () => { this.annManager.setViewMode('original'); if (this.currentPdfPath) { await this.viewer.loadPdf(this.currentPdfPath); this.renderAnnotationBadges(); } };
    this.annViewBtn.onclick = async () => {
      this.statusLeftEl.textContent = this.lang === 'en' ? 'Building annotated PDF…' : '正在生成批注稿…';
      const built = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
      if (!built.ok || !built.pdfPath) { this.statusLeftEl.textContent = built.error || (this.lang === 'en' ? 'Failed' : '批注稿生成失败'); return; }
      this.annManager.setViewMode('annotated'); await this.viewer.loadPdf(built.pdfPath);
      this.statusLeftEl.textContent = this.lang === 'en' ? `Annotated (${this.annManager.getAnnotations().length})` : `批注稿（${this.annManager.getAnnotations().length}）`;
    };

    const scrollEl = document.getElementById('pdf-scroll')!;
    let marquee: { wrap: HTMLElement; page: number; sx: number; sy: number; rectEl: HTMLDivElement } | null = null;
    scrollEl.addEventListener('mousedown', (ev) => {
      if (!this.marqueeArmed || ev.button !== 0) return;
      const wrap = (ev.target as HTMLElement).closest<HTMLElement>('.pdf-page-wrap'); if (!wrap) return;
      ev.preventDefault();
      const r = wrap.getBoundingClientRect(), rectEl = document.createElement('div'); rectEl.className = 'pdf-marquee-rect'; wrap.appendChild(rectEl);
      marquee = { wrap, page: parseInt(wrap.dataset.page || '1', 10), sx: ev.clientX - r.left, sy: ev.clientY - r.top, rectEl };
    });
    window.addEventListener('mousemove', (ev) => {
      if (!marquee) return;
      const r = marquee.wrap.getBoundingClientRect(), cx = Math.max(0, Math.min(r.width, ev.clientX - r.left)), cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
      Object.assign(marquee.rectEl.style, { left: `${Math.min(marquee.sx, cx)}px`, top: `${Math.min(marquee.sy, cy)}px`, width: `${Math.abs(cx - marquee.sx)}px`, height: `${Math.abs(cy - marquee.sy)}px` });
    });
    window.addEventListener('mouseup', (ev) => {
      if (!marquee) return;
      const m = marquee; marquee = null; this.marqueeArmed = false; scrollEl.classList.remove('marquee-active');
      const r = m.wrap.getBoundingClientRect(), cx = Math.max(0, Math.min(r.width, ev.clientX - r.left)), cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
      m.rectEl.remove(); const scale = r.width / 595.28;
      this.annManager.openComposerPopover({ anchorX: ev.clientX, anchorY: ev.clientY, page: m.page, xPt: Math.min(m.sx, cx) / scale, yPt: Math.min(m.sy, cy) / scale, wPt: Math.max(12, Math.abs(cx - m.sx)) / scale, hPt: Math.max(12, Math.abs(cy - m.sy)) / scale, excerpt: `[第 ${m.page} 页框选区域]` });
    });

    const runFind = async () => {
      const q = this.findInputEl.value; if (!q.trim()) { this.findStatusEl.textContent = ''; return; }
      const r = await this.viewer.findText(q);
      this.findStatusEl.textContent = r.matches > 0 ? (this.lang === 'en' ? `${r.matches} page(s) · p.${r.firstPage}` : `${r.matches} 页匹配 · 第 ${r.firstPage} 页`) : tr(this.lang, 'findNoMatch');
    };
    on('pdf-find-go', 'click', runFind);
    this.findInputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') void runFind(); if (e.key === 'Escape') this.toggleFindBar(false); });
    on('pdf-find-close', 'click', () => this.toggleFindBar(false));
    this.pageInputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const n = parseInt(this.pageInputEl.value, 10); if (!Number.isNaN(n)) this.viewer.goToPage(n); this.pageInputEl.blur(); } });
    window.addEventListener('mousedown', (e) => { if (this.activePopover && !this.activePopover.contains(e.target as Node)) this.closePopovers(); });
    window.addEventListener('keydown', (ev) => {
      const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
      if (ev.key === 'Alt' && !ev.ctrlKey && !ev.shiftKey && !ev.repeat) { this.altHeld = true; if (this.lastPointerOverPdf) this.updateLoupeAt(this.lastPointerX, this.lastPointerY); }
      if (ev.key === 'Escape') { this.closePopovers(); this.toggleFindBar(false); if (this.loupePinned) this.setLoupePinned(false); this.marqueeArmed = false; scrollEl.classList.remove('marquee-active'); }
      if (ev.key === 'F11') { ev.preventDefault(); bridge.invoke('window.setFullscreen', { enabled: !this.isFullscreen }).catch(() => {}); }
      if (mod && k === 'f') { ev.preventDefault(); this.toggleFindBar(true); }
      if (mod && k === 't') { ev.preventDefault(); bridge.invoke('window.requestCompile').catch(() => {}); }
      if (mod && (ev.key === '=' || ev.key === '+')) { ev.preventDefault(); this.viewer.zoomIn(); }
      if (mod && ev.key === '-') { ev.preventDefault(); this.viewer.zoomOut(); }
      if (mod && ev.key === '0') { ev.preventDefault(); this.viewer.setFitMode('actual'); }
      if (mod && ev.key === "'") { ev.preventDefault(); bridge.invoke('window.focusEditor').catch(() => {}); }
    });
    const endAlt = () => { this.altHeld = false; if (!this.loupePinned) this.hideLoupe(); };
    window.addEventListener('keyup', (e) => { if (e.key === 'Alt') endAlt(); });
    window.addEventListener('blur', endAlt);
  }

  private async loadPdf(path: string, title?: string): Promise<void> {
    this.currentPdfPath = path;
    const base = title || path.split(/[\\/]/).pop() || 'PDF';
    this.titleNameEl.textContent = base;
    bridge.invoke('window.setTitle', { title: `${base} — TeXline` }).catch(() => {});
    const ok = await this.viewer.loadPdf(path);
    await this.annManager.loadForPdf(path); this.renderAnnotationBadges();
    if (this.pendingRestoreState) { const st = this.pendingRestoreState; this.pendingRestoreState = null; await this.applySavedReadingState(st); }
    this.statusLeftEl.textContent = ok ? tr(this.lang, 'pdfSynced') : tr(this.lang, 'pdfLoadErr');
  }

  private syncAnnotationUi(): void {
    this.annSegEl.classList.toggle('visible', this.annManager.getAnnotations().length > 0);
    this.annOrigBtn.classList.toggle('active', this.annManager.getViewMode() === 'original');
    this.annViewBtn.classList.toggle('active', this.annManager.getViewMode() === 'annotated');
    this.renderAnnotationBadges();
  }

  private renderAnnotationBadges(): void {
    const scrollEl = document.getElementById('pdf-scroll'); if (!scrollEl) return;
    scrollEl.querySelectorAll('.pdf-ann-badge').forEach((n) => n.remove());
    if (this.annManager.getViewMode() !== 'original') return;
    for (const ann of this.annManager.getAnnotations()) {
      const wrap = scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ann.page}"]`); if (!wrap) continue;
      const badge = document.createElement('button');
      badge.className = 'pdf-ann-badge'; badge.style.top = `${Math.max(8, Math.min(wrap.clientHeight - 28, ann.yPt * (wrap.clientWidth / 595.28)))}px`;
      badge.textContent = `#${ann.id}`; badge.title = ann.comment;
      badge.onclick = (ev) => { ev.stopPropagation(); const r = badge.getBoundingClientRect(); this.annManager.openComposerPopover({ anchorX: r.left - 320, anchorY: r.top, page: ann.page, xPt: ann.xPt, yPt: ann.yPt, wPt: ann.wPt, hPt: ann.hPt, excerpt: ann.excerpt, editing: ann }); };
      wrap.appendChild(badge);
    }
  }

  private updateMaxIcon(max: boolean): void {
    this.maxBtn.innerHTML = max ? PDF_ICONS.restore : PDF_ICONS.max;
    this.maxBtn.title = max ? (this.lang === 'en' ? 'Restore' : '还原') : (this.lang === 'en' ? 'Maximize' : '最大化');
  }
  private toggleFindBar(show: boolean): void { this.findBarEl.classList.toggle('visible', show); if (show) { this.findInputEl.focus(); this.findInputEl.select(); } }
  private closePopovers(): void { [this.viewPopover, this.morePopover].forEach((p) => p.classList.remove('visible')); this.activePopover = null; }
  private placePopover(pop: HTMLElement, anchor: HTMLElement, alignRight = false): void {
    this.closePopovers(); const r = anchor.getBoundingClientRect(); pop.classList.add('visible');
    const pw = pop.offsetWidth || 210, ph = pop.offsetHeight || 220;
    const spaceBelow = window.innerHeight - r.bottom - 8, openUp = spaceBelow < ph + 8 && r.top - 8 > spaceBelow;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pw - 8, alignRight ? r.right - pw : r.left))}px`;
    pop.style.top = `${openUp ? Math.max(8, r.top - ph - 5) : Math.min(window.innerHeight - ph - 8, r.bottom + 5)}px`;
    pop.style.maxHeight = `${Math.max(120, openUp ? r.top - 14 : window.innerHeight - r.bottom - 14)}px`;
    pop.style.overflowY = pop.scrollHeight > parseInt(pop.style.maxHeight, 10) ? 'auto' : '';
    this.activePopover = pop;
  }
  private mkPopHelper(pop: HTMLElement) {
    pop.innerHTML = '';
    const add = (label: string, sc: string, fn: () => void, checked = false) => {
      const b = document.createElement('button'); b.className = `menu-item${checked ? ' active-check' : ''}`;
      b.innerHTML = `<span>${label}</span>${renderShortcutKeycaps(sc)}`; b.onclick = () => { this.closePopovers(); fn(); }; pop.appendChild(b);
    };
    const sep = () => { const d = document.createElement('div'); d.className = 'popover-sep'; pop.appendChild(d); };
    return { add, sep };
  }

  private openViewMenu(anchor: HTMLElement): void {
    const l = this.lang, { add, sep } = this.mkPopHelper(this.viewPopover), mode = this.viewer.getFitMode();
    const setMode = (m: PdfFitMode) => { this.settings.pdfFitMode = m; this.viewer.setFitMode(m); bridge.invoke('settings.save', this.settings as unknown as Record<string, unknown>).catch(() => {}); };
    add(tr(l, 'setFitContent'), '', () => setMode('fitContent'), mode === 'fitContent');
    add(tr(l, 'setFitWidth'), '', () => setMode('fitWidth'), mode === 'fitWidth');
    add(tr(l, 'setFitPage'), '', () => setMode('fitPage'), mode === 'fitPage');
    add(tr(l, 'setFitActual'), 'Ctrl+0', () => setMode('actual'), mode === 'actual');
    sep();
    add(l === 'en' ? 'Vector Loupe' : '放大镜', 'Alt', () => this.setLoupePinned(!this.loupePinned), this.loupePinned);
    add(l === 'en' ? 'Full Screen' : '全屏显示', 'F11', () => bridge.invoke('window.setFullscreen', { enabled: !this.isFullscreen }).catch(() => {}), this.isFullscreen);
    sep();
    add(l === 'en' ? 'Zoom In' : '放大', 'Ctrl++', () => this.viewer.zoomIn());
    add(l === 'en' ? 'Zoom Out' : '缩小', 'Ctrl+-', () => this.viewer.zoomOut());
    sep();
    const lbl = document.createElement('div'); lbl.className = 'popover-section-label'; lbl.textContent = tr(l, 'setSecPdfPaper'); this.viewPopover.appendChild(lbl);
    for (const [id, k] of [['white', 'setPdfWhite'], ['warm', 'setPdfWarm'], ['cool', 'setPdfCool'], ['sage', 'setPdfSage'], ['night', 'setPdfNight']] as [PdfPaperColor, Parameters<typeof tr>[1]][]) {
      add(tr(l, k), '', () => { this.settings.pdfPaperColor = id; this.applyPaperColor(id); bridge.invoke('settings.save', this.settings as unknown as Record<string, unknown>).catch(() => {}); }, this.settings.pdfPaperColor === id);
    }
    this.placePopover(this.viewPopover, anchor, false);
  }

  private openMoreMenu(anchor: HTMLElement): void {
    const l = this.lang, { add, sep } = this.mkPopHelper(this.morePopover);
    add(tr(l, 'menuCompile'), 'Ctrl+T', () => bridge.invoke('window.requestCompile').catch(() => {}));
    add(l === 'en' ? 'Find' : '查找', 'Ctrl+F', () => this.toggleFindBar(true));
    add(tr(l, 'menuSideBySide'), '', () => bridge.invoke('window.sideBySide').catch(() => {}));
    add(l === 'en' ? 'Print / Open Externally…' : '打印 / 系统打开…', '', () => bridge.invoke('pdf.print').catch(() => {}));
    sep();
    add(l === 'en' ? 'Box Annotation…' : '框选批注…', '', () => {
      this.marqueeArmed = true; document.getElementById('pdf-scroll')?.classList.add('marquee-active');
      this.statusLeftEl.textContent = l === 'en' ? 'Drag to annotate (Esc)' : '拖动框选批注 (Esc)';
    });
    if (this.annManager.getAnnotations().length > 0) {
      add(l === 'en' ? 'Export Annotated PDF…' : '导出批注 PDF…', '', async () => {
        this.statusLeftEl.textContent = l === 'en' ? 'Exporting…' : '正在导出…';
        const built = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
        if (!built.ok || !built.pdfPath) { this.statusLeftEl.textContent = built.error || 'Failed'; return; }
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'annotated.pdf' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        const cp = await bridge.invoke<{ ok: boolean }>('file.exportCopy', { srcPath: built.pdfPath, dstPath: dst.path, overwrite: true });
        this.statusLeftEl.textContent = cp.ok ? dst.path : 'Export failed';
      });
      add(l === 'en' ? 'Export Notes (.md)…' : '导出批注 (.md)…', '', async () => {
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'review-comments.md' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        await bridge.invoke('file.write', { path: dst.path, content: this.annManager.formatItemizedMarkdown() });
        this.statusLeftEl.textContent = dst.path;
      });
    }
    if (this.annManager.canUndoDelete()) add(l === 'en' ? 'Undo Delete Annotation' : '撤销删除批注', '', () => this.annManager.undoDelete());
    sep();
    add(l === 'en' ? 'Select Tool' : '选择工具', '', () => { this.mouseTool = 'select'; this.viewer.setMouseTool('select'); }, this.mouseTool === 'select');
    add(l === 'en' ? 'Hand Tool' : '抓手工具', '', () => { this.mouseTool = 'grab'; this.viewer.setMouseTool('grab'); }, this.mouseTool === 'grab');
    sep();
    add(tr(l, 'menuSettings'), 'Ctrl+,', () => bridge.invoke('window.openSettingsOnEditor', { tab: 'pdf' }).catch(() => {}));
    this.placePopover(this.morePopover, anchor, true);
  }
}
