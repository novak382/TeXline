import { readingDock } from './pdfReadingDock';
import { bridge, AppSettings, PdfFitMode, PdfPaperColor, PdfSyncMetaPayload } from '../bridge/nativeBridge';
import { pdfSyncBeam } from './syncOptics';
import { PdfViewerController, type AiInspectionReticleSpec, type OpticalImpactSummary } from '../pdf/pdfViewer';
import {
  inferPhaseFromTool,
  sanitizeClientDisplayName,
  type AiPilotActivityEvent,
  type AiPilotPhase,
} from '../features/agent/agentActivity';
import type { PdfResolvedDest } from '../pdf/pdfLinkPreview';
import {
  CiteClickRequest, PointToCitePayload, PointToCiteResult,
  showCiteTargetRipple, showCiteFeedbackPill, showCiteCandidatePicker, closeCiteCandidatePicker,
  renderLightTableCapsule,
} from '../pdf/pointToCiteUi';
import { PdfAnnotationManager } from '../features/annotations/annotationManager';
import { monoIcon, renderShortcutKeycaps } from './icons';
import { Lang, tr } from './i18n';

export interface EmbeddedPdfPinLinkRequest {
  dest: PdfResolvedDest;
  labelText: string;
  previewWidth: number;
  previewHeight: number;
}

export interface EmbeddedPdfReadingState {
  pdfPage?: number;
  pdfScrollTop?: number;
  pdfFitMode?: PdfFitMode;
  pdfScale?: number;
  pdfPaperColor?: PdfPaperColor;
}

export interface EmbeddedPdfCallbacks {
  getLang: () => Lang;
  getSettings: () => AppSettings;
  onPatchSettings: (patch: Partial<AppSettings>) => void;
  onInverseSync: (file: string, line: number, col: number) => void;
  onSyncCancel: () => void;
  onReadingJump?: () => void;
  onPointToCite?: (payload: PointToCitePayload) => Promise<PointToCiteResult>;
  onPinLinkDest?: (req: EmbeddedPdfPinLinkRequest) => void;
  onRequestCompile: () => void;
  onRequestPublishPdf: () => void;
  onRequestPdfSource: (source: 'local' | 'sync') => void;
  onSwitchToDualWindow: () => void;
  onReturnToDocument: () => void;
  onOpenSettings: (tab: 'pdf') => void;
  onReadingStateChanged: (pdfPath: string, st: EmbeddedPdfReadingState) => void;
  onToast: (msg: string) => void;
}

const EMB_ICONS = {
  historyBack: monoIcon('arrowLeft'),
  back: monoIcon('back'),
  next: monoIcon('chevronRight'),
  search: monoIcon('search'),
  loupe: monoIcon('loupe'),
  view: monoIcon('pdf'),
  more: monoIcon('more'),
  close: monoIcon('close'),
  emptySheet: `<svg class="emb-empty-svg" viewBox="0 0 64 82" width="54" height="70" fill="none" aria-hidden="true">
    <rect x="6" y="4" width="52" height="74" rx="5" fill="var(--bg-canvas)" stroke="currentColor" stroke-opacity="0.16" stroke-width="1.2"/>
    <path d="M16 19h22M16 28h32M16 35h29M16 42h24" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.6" stroke-linecap="round"/>
    <rect x="16" y="51" width="32" height="12" rx="2.5" stroke="var(--accent-cool)" stroke-opacity="0.38" stroke-width="1.2" fill="var(--accent-cool)" fill-opacity="0.05"/>
    <path d="M23 57h18" stroke="var(--accent-cool)" stroke-opacity="0.55" stroke-width="1.5" stroke-linecap="round"/>
  </svg>`,
};

export class EmbeddedPdfPaneController {
  private viewer!: PdfViewerController;
  private annManager!: PdfAnnotationManager;
  private currentPdfPath = '';
  private loadedPdfPath = '';
  private displayedPdfPath = '';
  private inRevisionDiff = false;
  private loadSeq = 0;
  private annViewSeq = 0;
  private loupeSeq = 0;
  private lastLoadAt = 0;
  private isCompiling = false;
  private isStale = false;
  private watchingActive = false;
  private pendingExternalReload = false;
  private deferredReloadTimer: number | null = null;
  private transientChipTimer: number | null = null;
  private transientChipText = '';
  private stateReportTimer: number | null = null;
  private syncMeta: PdfSyncMetaPayload | null = null;
  private mouseTool: 'select' | 'grab' = 'select';
  private marqueeArmed = false;
  private marqueePointerId: number | null = null;
  private marqueeBoxEl: HTMLElement | null = null;
  private marqueeWrapEl: HTMLElement | null = null;
  private marqueeStartX = 0;
  private marqueeStartY = 0;
  private loupePinned = false;
  private altHeld = false;
  private loupeVisible = false;
  private loupeRaf: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private lastPointerOverPdf = false;
  private pendingSelection: { text: string; page: number; xPt: number; yPt: number; wPt: number; hPt: number; anchorX: number; anchorY: number } | null = null;
  private activePopover: HTMLElement | null = null;
  private blinkKeyHeld = false;
  private reflowWhisperActive = false;
  private reflowWhisperTimer: number | null = null;
  private aiControlEpoch = 0;
  private aiInspection: {
    operationId: string;
    clientName: string;
    phase: AiPilotPhase;
    page: number;
    action: AiInspectionReticleSpec['action'];
  } | null = null;
  private aiInspectionTimer: number | null = null;
  private citeReqSeq = 0;

  private stageEl!: HTMLElement;
  private scrollEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private emptyTitleEl!: HTMLElement;
  private emptyCompileBtn!: HTMLButtonElement;
  private diffPillBtn!: HTMLButtonElement;
  private ltBadgeEl!: HTMLElement;
  private annSegEl!: HTMLElement;
  private annOrigBtn!: HTMLButtonElement;
  private annViewBtn!: HTMLButtonElement;
  private statusChipBtn!: HTMLButtonElement;
  private findBarEl!: HTMLElement;
  private findInputEl!: HTMLInputElement;
  private findStatusEl!: HTMLElement;
  private findGoBtn!: HTMLButtonElement;
  private loupeEl!: HTMLElement;
  private loupeCanvasEl!: HTMLCanvasElement;
  private dockEl!: HTMLElement;
  private navBackBtn!: HTMLButtonElement;
  private prevPageBtn!: HTMLButtonElement;
  private nextPageBtn!: HTMLButtonElement;
  private updateReadingDock!: ReturnType<typeof readingDock>;
  private pageInputEl!: HTMLInputElement;
  private pageTotalEl!: HTMLElement;
  private zoomLabelEl!: HTMLButtonElement;
  private findToggleBtn!: HTMLButtonElement;
  private loupeBtn!: HTMLButtonElement;
  private viewMenuBtn!: HTMLButtonElement;
  private moreMenuBtn!: HTMLButtonElement;
  private selPillEl!: HTMLElement;
  private selCopyBtn!: HTMLButtonElement;
  private selAnnBtn!: HTMLButtonElement;
  private selCiteBtn!: HTMLButtonElement;
  private selSrcBtn!: HTMLButtonElement;
  private viewPopover!: HTMLElement;
  private morePopover!: HTMLElement;

  private cleanupFns: (() => void)[] = [];

  private get lang(): Lang { return this.cb.getLang(); }
  private get settings(): AppSettings { return this.cb.getSettings(); }
  private get loupeActive(): boolean { return (this.loupePinned || this.altHeld) && !this.marqueeArmed; }

  constructor(private hostEl: HTMLElement, private cb: EmbeddedPdfCallbacks) {
    this.mountDom();
    const viewerCallbacks: ConstructorParameters<typeof PdfViewerController>[2] & { onPinLinkDest?: (req: EmbeddedPdfPinLinkRequest) => void } = {
      onInverseSync: (p, x, y) => void this.handleInverseSync(p, x, y),
      onSyncBeam: pdfSyncBeam,
      onSyncCancel: cb.onSyncCancel,
      onPointToCite: (req) => void this.triggerPointToCite(req),
      onOpticalDeltaChange: (delta, hasReflow) => {
        if (delta.hasPrevBuild && hasReflow && !this.viewer.isBlinkActive() && !this.viewer.isOnionDiffActive() && !this.viewer.isSplitCompareActive()) {
          this.flashReflowWhisper();
        }
        this.syncLightTableBadge();
      },
      onStatusChange: (cur, total, zoom) => {
        this.updateReadingDock(cur, total, zoom);
        const percent = String(zoom) + '%';
        if (this.zoomLabelEl.textContent !== percent) this.zoomLabelEl.textContent = percent;
        const pages = '/ ' + total;
        if (this.pageTotalEl.textContent !== pages) this.pageTotalEl.textContent = pages;
        this.prevPageBtn.disabled = total <= 0 || cur <= 1;
        this.nextPageBtn.disabled = total <= 0 || cur >= total;
        this.scheduleReportReadingState();
      },
      onFindReset: () => {
        this.findStatusEl.textContent = '';
        this.findStatusEl.classList.remove('is-empty');
      },
      onReadingJump: () => { if (!this.inRevisionDiff) this.cb.onReadingJump?.(); },
      onHistoryChange: (canBack) => {
        this.navBackBtn.disabled = !canBack;
        this.navBackBtn.classList.toggle('emb-auto-hide', !canBack);
        this.hostEl.querySelector('#emb-back-sep')?.classList.toggle('emb-auto-hide', !canBack);
      },
      onOpenExternalUrl: (url) => { bridge.invoke('shell.openExternal', { url }).catch(() => {}); },
      onPageGeometryChange: (pageNum) => this.repositionAnnotationBadgesForPage(pageNum),
      onPagesRebuilt: () => this.renderAnnotationBadges(),
      getLang: () => this.lang,
      isOverlaySuppressed: () => this.marqueeArmed || this.loupeActive || this.viewer.isPointToCiteArmed(),
      isHoverPreviewEnabled: () => this.settings.pdfHoverPreviewEnabled !== false,
      ...(this.cb.onPinLinkDest ? { onPinLinkDest: (req) => this.cb.onPinLinkDest?.(req) } : {}),
    };
    this.viewer = new PdfViewerController(this.stageEl, this.scrollEl, viewerCallbacks);
    this.annManager = new PdfAnnotationManager(() => this.syncAnnotationUi());
    this.bindEvents();
    this.applySettings(this.settings);
    this.applyLanguageUi();
    this.syncEmptyVisibility();
  }

  private mountDom(): void {
    this.hostEl.innerHTML = `<div class="emb-pdf-stage pdf-window-body tint-white" id="emb-pdf-stage">
      <div class="pdf-pane-primary"><div class="pdf-scroll emb-pdf-scroll" id="emb-pdf-scroll" tabindex="-1"></div></div>
      <div class="emb-pdf-empty" id="emb-pdf-empty">
        <div class="emb-empty-sheet-card">
          ${EMB_ICONS.emptySheet}
          <div class="emb-empty-title" id="emb-empty-title">尚未编译 PDF</div>
          <button type="button" class="btn-subtle emb-empty-btn" id="emb-empty-compile">编译预览</button>
        </div>
      </div>
      <div class="emb-top-pills">
        <div class="emb-top-left">
          <button type="button" class="emb-top-pill emb-diff-pill" id="emb-diff-pill">修订稿 · 返回正文</button>
          <div class="emb-top-pill pdf-lt-badge emb-lt-badge" id="emb-lt-badge" aria-live="polite"></div>
          <div class="emb-top-pill pdf-ann-seg emb-ann-seg" id="emb-ann-seg">
            <button type="button" class="active" id="emb-ann-orig">原稿</button>
            <button type="button" id="emb-ann-view">批注稿</button>
          </div>
        </div>
        <button type="button" class="emb-top-pill emb-status-chip" id="emb-status-chip"></button>
      </div>
      <div class="pdf-find-bar emb-pdf-find-bar" id="emb-pdf-find-bar">
        <input class="pdf-find-input" id="emb-pdf-find-input" placeholder="查找" autocomplete="off" spellcheck="false" />
        <span class="pdf-find-status" id="emb-pdf-find-status" aria-live="polite"></span>
        <button type="button" class="pdf-find-go" id="emb-pdf-find-go">查找</button>
        <button type="button" class="pdf-dock-btn" id="emb-pdf-find-close">${EMB_ICONS.close}</button>
      </div>
      <div class="pdf-loupe" id="emb-pdf-loupe" aria-hidden="true">
        <canvas class="pdf-loupe-canvas" id="emb-pdf-loupe-canvas"></canvas>
        <div class="pdf-loupe-crosshair"></div>
        <span class="pdf-loupe-badge">2.5×</span>
      </div>
      <div class="pdf-float-dock emb-pdf-dock" id="emb-pdf-dock" role="toolbar" aria-label="PDF 控制栏">
        <button type="button" class="pdf-dock-btn emb-auto-hide" id="emb-btn-back" disabled>${EMB_ICONS.historyBack}</button>
        <span class="pdf-dock-sep emb-auto-hide" id="emb-back-sep" aria-hidden="true"></span>
        <div class="pdf-dock-group">
          <button type="button" class="pdf-dock-btn" id="emb-btn-prev">${EMB_ICONS.back}</button>
          <div class="pdf-dock-page"><input class="pdf-page-input" id="emb-page-input" value="0" /><span class="pdf-page-total" id="emb-page-total">/ 0</span></div>
          <button type="button" class="pdf-dock-btn" id="emb-btn-next">${EMB_ICONS.next}</button>
        </div>
        <span class="pdf-dock-sep emb-sep-zoom" aria-hidden="true"></span>
        <div class="pdf-dock-group emb-zoom-group">
          <button type="button" class="pdf-dock-btn emb-zoom-step" id="emb-zoom-out">−</button>
          <button type="button" class="pdf-dock-zoom" id="emb-zoom-label">100%</button>
          <button type="button" class="pdf-dock-btn emb-zoom-step" id="emb-zoom-in">+</button>
        </div>
        <span class="pdf-dock-sep" aria-hidden="true"></span>
        <div class="pdf-dock-group">
          <button type="button" class="pdf-dock-btn" id="emb-btn-find">${EMB_ICONS.search}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-loupe" aria-pressed="false">${EMB_ICONS.loupe}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-view">${EMB_ICONS.view}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-more">${EMB_ICONS.more}</button>
        </div>
      </div>
      <div class="pdf-sel-pill" id="emb-pdf-sel-pill" role="toolbar">
        <button type="button" class="pdf-sel-btn" id="emb-sel-copy">复制</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="emb-sel-ann">批注</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="emb-sel-cite">引用</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="emb-sel-src">源码</button>
      </div>
      <div class="popover" id="emb-popover-view"></div>
      <div class="popover" id="emb-popover-more"></div>
    </div>`;

    const $ = <T extends HTMLElement>(id: string) => this.hostEl.querySelector<T>(`#${id}`)!;
    this.stageEl = $('emb-pdf-stage'); this.scrollEl = $('emb-pdf-scroll');
    this.emptyEl = $('emb-pdf-empty'); this.emptyTitleEl = $('emb-empty-title'); this.emptyCompileBtn = $('emb-empty-compile');
    this.diffPillBtn = $('emb-diff-pill'); this.ltBadgeEl = $('emb-lt-badge'); this.annSegEl = $('emb-ann-seg');
    this.annOrigBtn = $('emb-ann-orig'); this.annViewBtn = $('emb-ann-view'); this.statusChipBtn = $('emb-status-chip');
    this.findBarEl = $('emb-pdf-find-bar'); this.findInputEl = $('emb-pdf-find-input');
    this.findStatusEl = $('emb-pdf-find-status'); this.findGoBtn = $('emb-pdf-find-go');
    this.loupeEl = $('emb-pdf-loupe'); this.loupeCanvasEl = $('emb-pdf-loupe-canvas');
    this.dockEl = $('emb-pdf-dock'); this.navBackBtn = $('emb-btn-back');
    this.prevPageBtn = $('emb-btn-prev'); this.nextPageBtn = $('emb-btn-next');
    this.updateReadingDock = readingDock($('emb-pdf-dock'));
    this.pageInputEl = $('emb-page-input'); this.pageTotalEl = $('emb-page-total');
    this.zoomLabelEl = $('emb-zoom-label'); this.findToggleBtn = $('emb-btn-find');
    this.loupeBtn = $('emb-btn-loupe'); this.viewMenuBtn = $('emb-btn-view'); this.moreMenuBtn = $('emb-btn-more');
    this.selPillEl = $('emb-pdf-sel-pill'); this.selCopyBtn = $('emb-sel-copy');
    this.selAnnBtn = $('emb-sel-ann'); this.selCiteBtn = $('emb-sel-cite'); this.selSrcBtn = $('emb-sel-src');
    this.viewPopover = $('emb-popover-view'); this.morePopover = $('emb-popover-more');
  }

  private onWin<K extends keyof WindowEventMap>(type: K, fn: (ev: WindowEventMap[K]) => void): void {
    window.addEventListener(type, fn);
    this.cleanupFns.push(() => window.removeEventListener(type, fn));
  }

  private bindEvents(): void {
    this.emptyCompileBtn.addEventListener('click', () => this.cb.onRequestCompile());
    this.diffPillBtn.addEventListener('click', () => {
      this.inRevisionDiff = false;
      this.diffPillBtn.classList.remove('visible');
      this.cb.onReturnToDocument();
    });
    this.statusChipBtn.addEventListener('click', () => {
      if (this.isCompiling) return;
      if (this.isStale) this.cb.onRequestCompile();
      else if (this.syncMeta?.isSyncDoc && this.syncMeta.pendingPublish) this.cb.onRequestPublishPdf();
    });

    this.navBackBtn.addEventListener('click', () => this.viewer.goBack());
    this.prevPageBtn.addEventListener('click', () => this.viewer.goToPage(Math.max(1, this.viewer.getCurrentPageNumber() - 1), true));
    this.nextPageBtn.addEventListener('click', () => this.viewer.goToPage(Math.min(this.viewer.getNumPages(), this.viewer.getCurrentPageNumber() + 1), true));
    this.pageInputEl.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key !== 'Enter') return;
      const p = parseInt(this.pageInputEl.value, 10);
      if (!Number.isNaN(p)) this.viewer.goToPage(p, true);
      this.scrollEl.focus({ preventScroll: true });
    });
    this.pageInputEl.addEventListener('focus', () => this.pageInputEl.select());

    this.hostEl.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (!this.isHostVisible()) return;
      const mod = ev.ctrlKey || ev.metaKey;
      const k = ev.key.toLowerCase();
      const editable = this.isEditableTarget(ev.target) || this.isEditableTarget(document.activeElement);
      if (!editable && !mod && !ev.altKey) {
        if (!ev.shiftKey && (k === 'b' || ev.key === '\\') && !ev.repeat) {
          if (this.viewer.hasPreviousBuild()) {
            ev.preventDefault();
            ev.stopPropagation();
            this.blinkKeyHeld = true;
            this.viewer.setBlinkMode(true);
            this.syncLightTableBadge();
          }
          return;
        }
        if (ev.shiftKey && k === 'b') {
          ev.preventDefault();
          ev.stopPropagation();
          this.toggleOnionDiff();
          return;
        }
      }
      if (mod && ev.altKey && !ev.shiftKey && k === 'r') {
        ev.preventDefault();
        ev.stopPropagation();
        this.setPointToCiteArmed(!this.viewer.isPointToCiteArmed());
        return;
      }
      if (mod && k === 'f') { ev.preventDefault(); ev.stopPropagation(); this.toggleFindBar(true); return; }
      if (mod && (ev.key === '=' || ev.key === '+')) { ev.preventDefault(); ev.stopPropagation(); this.viewer.zoomIn(); return; }
      if (mod && ev.key === '-') { ev.preventDefault(); ev.stopPropagation(); this.viewer.zoomOut(); return; }
      if (mod && ev.key === '0') { ev.preventDefault(); ev.stopPropagation(); this.cb.onPatchSettings({ pdfFitMode: 'actual' }); void this.viewer.setFitMode('actual'); return; }
      if (ev.key === 'Escape') {
        const hadAiPilot = Boolean(this.aiInspection || this.viewer.hasAiInspectionReticle());
        const hadPdfOverlay = hadAiPilot || this.marqueeArmed || Boolean(this.marqueeBoxEl) || this.loupePinned
          || this.findBarEl.classList.contains('visible') || Boolean(this.activePopover)
          || this.viewer.isPointToCiteArmed() || this.viewer.isBlinkActive()
          || this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive();
        if (hadPdfOverlay) {
          ev.preventDefault(); ev.stopPropagation();
          if (hadAiPilot) this.yieldAiPilot('pdf-esc');
          this.cancelMarquee();
          if (this.loupePinned) { this.setLoupePinned(false); this.hideLoupe(); }
          if (this.findBarEl.classList.contains('visible')) this.toggleFindBar(false);
          closeCiteCandidatePicker(this.stageEl);
          this.clearReflowWhisper();
          if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
          if (this.blinkKeyHeld || this.viewer.isBlinkActive()) { this.blinkKeyHeld = false; this.viewer.setBlinkMode(false); }
          if (this.viewer.isOnionDiffActive()) this.viewer.setOnionDiffMode(false);
          if (this.viewer.isSplitCompareActive()) this.viewer.setSplitCompareMode(false);
          this.syncLightTableBadge();
          this.closePopovers();
        }
      }
    });

    this.hostEl.querySelector('#emb-zoom-out')!.addEventListener('click', () => this.viewer.zoomOut());
    this.hostEl.querySelector('#emb-zoom-in')!.addEventListener('click', () => this.viewer.zoomIn());
    this.zoomLabelEl.addEventListener('click', () => {
      const next: PdfFitMode = this.viewer.getFitMode() === 'fitWidth' ? 'actual' : 'fitWidth';
      this.cb.onPatchSettings({ pdfFitMode: next });
      void this.viewer.setFitMode(next);
    });

    this.findToggleBtn.addEventListener('click', () => this.toggleFindBar(!this.findBarEl.classList.contains('visible')));
    this.hostEl.querySelector('#emb-pdf-find-close')!.addEventListener('click', () => this.toggleFindBar(false));
    const runFind = async (dir: 1 | -1 = 1) => {
      const hasQuery = Boolean(this.findInputEl.value.trim());
      const r = await this.viewer.findText(this.findInputEl.value, dir, hits => {
        this.findStatusEl.classList.remove('is-empty');
        this.findStatusEl.textContent = hits ? String(hits) + '…' : '…';
      });
      if (r.cancelled) return;
      const empty = hasQuery && r.matches === 0;
      this.findStatusEl.classList.toggle('is-empty', empty);
      this.findStatusEl.textContent = r.matches > 0
        ? (tr(this.lang, 'pdfPane.p', { currentIdx: r.currentIdx, matches: r.matches, currentPage: r.currentPage }))
        : (empty ? tr(this.lang, 'findNoMatch') : '');
    };
    this.findGoBtn.addEventListener('click', () => void runFind(1));
    this.findInputEl.addEventListener('input', () => this.viewer.clearFindHighlights());
    this.findInputEl.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter') { ev.preventDefault(); void runFind(ev.shiftKey ? -1 : 1); }
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); this.toggleFindBar(false); }
    });

    this.loupeBtn.addEventListener('click', () => {
      this.setLoupePinned(!this.loupePinned);
      if (this.loupePinned && this.lastPointerOverPdf) this.updateLoupeAt(this.lastPointerX, this.lastPointerY);
    });
    this.viewMenuBtn.addEventListener('click', (ev) => { ev.stopPropagation(); this.openViewMenu(ev.currentTarget as HTMLElement); });
    this.moreMenuBtn.addEventListener('click', (ev) => { ev.stopPropagation(); this.openMoreMenu(ev.currentTarget as HTMLElement); });

    this.annOrigBtn.addEventListener('click', async () => {
      const lSeq = this.loadSeq, vSeq = ++this.annViewSeq, target = this.currentPdfPath;
      if (!target) return;
      const ok = await this.viewer.loadPdf(target);
      if (lSeq !== this.loadSeq || vSeq !== this.annViewSeq) return;
      if (!ok) { this.showTransientChip(tr(this.lang, 'pdfLoadErr')); return; }
      this.displayedPdfPath = target;
      this.annManager.setViewMode('original');
    });
    this.annViewBtn.addEventListener('click', async () => {
      const lSeq = this.loadSeq, vSeq = ++this.annViewSeq;
      this.showTransientChip(tr(this.lang, 'pdfPane.buildingAnnotatedPdf'));
      const r = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
      if (lSeq !== this.loadSeq || vSeq !== this.annViewSeq) return;
      if (!r.ok || !r.pdfPath) { this.showTransientChip(r.error || (tr(this.lang, 'pdfPane.exportFailed'))); return; }
      const ok = await this.viewer.loadPdf(r.pdfPath);
      if (lSeq !== this.loadSeq || vSeq !== this.annViewSeq) return;
      if (!ok) { this.showTransientChip(tr(this.lang, 'pdfLoadErr')); return; }
      this.displayedPdfPath = r.pdfPath;
      this.annManager.setViewMode('annotated');
    });

    // Text selection pill
    this.selPillEl.addEventListener('mousedown', (ev) => ev.preventDefault());
    this.selCopyBtn.addEventListener('click', () => {
      if (!this.pendingSelection) return;
      const txt = this.pendingSelection.text;
      navigator.clipboard?.writeText(txt).catch(() => {});
      window.getSelection()?.removeAllRanges();
      this.hideSelectionPill();
      this.showTransientChip(tr(this.lang, 'pdfPane.copied'));
    });
    this.selAnnBtn.addEventListener('click', () => {
      const s = this.pendingSelection; if (!s) return;
      window.getSelection()?.removeAllRanges();
      this.hideSelectionPill();
      this.annManager.openComposerPopover({
        anchorX: Math.max(12, s.anchorX - 160), anchorY: Math.max(12, s.anchorY),
        page: s.page, xPt: s.xPt, yPt: s.yPt, wPt: s.wPt, hPt: s.hPt, excerpt: s.text.slice(0, 140),
      });
    });
    this.selCiteBtn.addEventListener('click', () => {
      const s = this.pendingSelection; if (!s) return;
      window.getSelection()?.removeAllRanges();
      this.hideSelectionPill();
      const wrap = this.scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${s.page}"]`);
      const wr = wrap?.getBoundingClientRect();
      const sc = this.viewer.getPageMeta(s.page)?.scale || (wr ? wr.width / 595.28 : 1);
      const xPt = s.xPt + s.wPt * 0.5;
      const yPt = s.yPt + s.hPt * 0.5;
      void this.triggerPointToCite({
        page: s.page,
        xPt,
        yPt,
        clientX: wr ? wr.left + xPt * sc : s.anchorX,
        clientY: wr ? wr.top + yPt * sc : s.anchorY,
      });
    });
    this.selSrcBtn.addEventListener('click', () => {
      const s = this.pendingSelection; if (!s) return;
      window.getSelection()?.removeAllRanges();
      this.hideSelectionPill();
      void this.handleInverseSync(s.page, s.xPt + s.wPt * 0.5, s.yPt + s.hPt * 0.5);
    });

    // Loupe + captured-pointer marquee + text selection tracking inside PDF scroll
    this.scrollEl.addEventListener('pointerdown', (ev) => {
      const tgt = ev.target as HTMLElement | null;
      if (!tgt?.closest('button, input, a, .pdf-ann-badge')) {
        this.scrollEl.focus({ preventScroll: true });
      }
      if (!this.marqueeArmed || ev.button !== 0) return;
      const wrap = tgt?.closest<HTMLElement>('.pdf-page-wrap');
      if (!wrap) return;
      ev.preventDefault(); ev.stopPropagation();
      this.marqueePointerId = ev.pointerId;
      try { this.scrollEl.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      this.marqueeWrapEl = wrap;
      const r = wrap.getBoundingClientRect();
      this.marqueeStartX = Math.max(0, Math.min(r.width, ev.clientX - r.left));
      this.marqueeStartY = Math.max(0, Math.min(r.height, ev.clientY - r.top));
      const box = document.createElement('div');
      box.className = 'pdf-marquee-box';
      box.style.left = `${this.marqueeStartX}px`;
      box.style.top = `${this.marqueeStartY}px`;
      wrap.appendChild(box);
      this.marqueeBoxEl = box;
    }, true);
    this.scrollEl.addEventListener('pointermove', (ev) => {
      this.lastPointerX = ev.clientX; this.lastPointerY = ev.clientY; this.lastPointerOverPdf = true;
      if (this.loupeActive) this.updateLoupeAt(ev.clientX, ev.clientY);
      if (this.marqueeBoxEl && this.marqueeWrapEl && this.marqueePointerId === ev.pointerId) {
        const r = this.marqueeWrapEl.getBoundingClientRect();
        const cx = Math.max(0, Math.min(r.width, ev.clientX - r.left));
        const cy = Math.max(0, Math.min(r.height, ev.clientY - r.top));
        this.marqueeBoxEl.style.left = `${Math.min(this.marqueeStartX, cx)}px`;
        this.marqueeBoxEl.style.top = `${Math.min(this.marqueeStartY, cy)}px`;
        this.marqueeBoxEl.style.width = `${Math.abs(cx - this.marqueeStartX)}px`;
        this.marqueeBoxEl.style.height = `${Math.abs(cy - this.marqueeStartY)}px`;
      }
    });
    this.scrollEl.addEventListener('mouseleave', () => { this.lastPointerOverPdf = false; this.loupeSeq++; if (this.loupeVisible) this.hideLoupe(); });
    this.scrollEl.addEventListener('scroll', () => { this.hideSelectionPill(); if (this.loupeVisible) this.hideLoupe(); }, { passive: true });
    this.scrollEl.addEventListener('pointerup', (ev) => {
      if (this.marqueeBoxEl && this.marqueeWrapEl && this.marqueePointerId === ev.pointerId) {
        const box = this.marqueeBoxEl, wrap = this.marqueeWrapEl;
        const w = parseFloat(box.style.width) || 0, h = parseFloat(box.style.height) || 0;
        const lx = parseFloat(box.style.left) || 0, ly = parseFloat(box.style.top) || 0;
        const page = parseInt(wrap.dataset.page || '1', 10), wr = wrap.getBoundingClientRect();
        const sc = this.viewer.getPageMeta(page)?.scale || (wr.width / 595.28);
        this.cancelMarquee();
        if (w > 12 && h > 12) {
          this.annManager.openComposerPopover({
            anchorX: wr.left + lx, anchorY: wr.top + ly + h + 8,
            page, xPt: lx / sc, yPt: ly / sc, wPt: w / sc, hPt: h / sc,
            excerpt: tr(this.lang, 'pdfPane.pageRegion', { page }),
          });
        }
        return;
      }
      window.setTimeout(() => this.inspectTextSelection(), 12);
    });
    this.scrollEl.addEventListener('pointercancel', () => this.cancelMarquee());
    this.scrollEl.addEventListener('lostpointercapture', () => { if (this.marqueeBoxEl) this.cancelMarquee(); });

    this.onWin('mousedown', (ev) => {
      const t = ev.target as Node;
      if (this.activePopover && !this.activePopover.contains(t) && !this.viewMenuBtn.contains(t) && !this.moreMenuBtn.contains(t)) {
        this.closePopovers();
      }
      if (this.selPillEl.classList.contains('visible') && !this.selPillEl.contains(t)) this.hideSelectionPill();
    });
    this.onWin('keydown', (ev) => {
      if (!this.isHostVisible()) return;
      if (ev.key === 'Alt' && !ev.ctrlKey && !ev.shiftKey && this.lastPointerOverPdf && !this.marqueeArmed) {
        this.altHeld = true;
        this.updateLoupeAt(this.lastPointerX, this.lastPointerY);
      }
      if (ev.key === 'Escape' && (this.aiInspection || this.viewer.hasAiInspectionReticle() || this.marqueeArmed || this.marqueeBoxEl || this.loupePinned || this.activePopover || this.viewer.isPointToCiteArmed() || this.viewer.isBlinkActive() || this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive())) {
        if (this.aiInspection || this.viewer.hasAiInspectionReticle()) this.yieldAiPilot('pdf-esc');
        this.cancelMarquee();
        if (this.loupePinned) { this.setLoupePinned(false); this.hideLoupe(); }
        closeCiteCandidatePicker(this.stageEl);
        this.clearReflowWhisper();
        if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
        if (this.blinkKeyHeld || this.viewer.isBlinkActive()) { this.blinkKeyHeld = false; this.viewer.setBlinkMode(false); }
        if (this.viewer.isOnionDiffActive()) this.viewer.setOnionDiffMode(false);
        if (this.viewer.isSplitCompareActive()) this.viewer.setSplitCompareMode(false);
        this.syncLightTableBadge();
        this.closePopovers();
      }
      if (!ev.defaultPrevented && !ev.isComposing && ev.altKey && !ev.shiftKey && !ev.metaKey &&
          !ev.ctrlKey && ev.key === 'ArrowLeft' && this.lastPointerOverPdf) {
        ev.preventDefault(); this.viewer.goBack();
      }
    });
    const endAlt = () => { this.altHeld = false; if (!this.loupePinned) this.hideLoupe(); };
    const endBlink = () => {
      if (!this.blinkKeyHeld && !this.viewer.isBlinkActive()) return;
      this.blinkKeyHeld = false;
      this.viewer.setBlinkMode(false);
      this.syncLightTableBadge();
    };
    this.onWin('keyup', (ev) => {
      if (ev.key === 'Alt') endAlt();
      if (ev.key.toLowerCase() === 'b' || ev.key === '\\') endBlink();
    });
    this.onWin('blur', () => { endAlt(); endBlink(); if (this.marqueeBoxEl) this.cancelMarquee(); });
  }

  private cancelMarquee(): void {
    if (this.marqueePointerId !== null) {
      try { this.scrollEl.releasePointerCapture(this.marqueePointerId); } catch { /* ignore */ }
      this.marqueePointerId = null;
    }
    if (this.marqueeBoxEl) { this.marqueeBoxEl.remove(); this.marqueeBoxEl = null; }
    this.marqueeWrapEl = null;
    if (this.marqueeArmed) {
      this.marqueeArmed = false;
      this.scrollEl.classList.remove('marquee-active');
      this.syncStatusChip();
    }
  }

  private isHostVisible(): boolean {
    return this.hostEl.offsetWidth > 0 && this.hostEl.offsetHeight > 0;
  }

  public applySettings(s: AppSettings): void {
    const color = s.pdfPaperColor || 'white';
    this.viewer.setPaperColor(color);
    this.stageEl.classList.toggle('pdf-night-mode', window.__TEXLINE_APPEARANCE__ ? document.documentElement.classList.contains('theme-dark') : color === 'night');
    if (s.pdfHoverPreviewEnabled === false) this.viewer.hideLinkPreview();
    if (s.pdfFitMode && s.pdfFitMode !== this.viewer.getFitMode()) void this.viewer.setFitMode(s.pdfFitMode);
  }

  public applyLanguageUi(): void {
    const l = this.lang;
    this.emptyTitleEl.textContent = tr(l, 'pdfSplitEmptyTitle');
    this.emptyCompileBtn.textContent = tr(l, 'pdfSplitEmptyAction');
    this.diffPillBtn.textContent = tr(l, 'pdfDiffReturn');
    this.annOrigBtn.textContent = tr(l, 'pdfOrig');
    this.annViewBtn.textContent = tr(l, 'pdfAnnotated');
    this.findInputEl.placeholder = tr(l, 'pdfFindPlaceholder');
    this.findGoBtn.textContent = tr(l, 'pdfFindGo');
    this.navBackBtn.title = tr(l, 'pdfBackTitle');
    this.prevPageBtn.title = tr(l, 'pdfPane.previousPage');
    this.nextPageBtn.title = tr(l, 'pdfPane.nextPage');
    this.pageInputEl.title = tr(l, 'pdfPageInputTitle');
    this.zoomLabelEl.title = tr(l, 'pdfPane.toggleFitWidth100');
    this.hostEl.querySelector<HTMLElement>('#emb-zoom-out')!.title = tr(l, 'pdfZoomOut');
    this.hostEl.querySelector<HTMLElement>('#emb-zoom-in')!.title = tr(l, 'pdfZoomIn');
    this.findToggleBtn.title = tr(l, 'pdfFindTitle');
    this.loupeBtn.title = tr(l, 'pdfLoupeTitle');
    this.viewMenuBtn.title = tr(l, 'pdfViewBtn');
    this.moreMenuBtn.title = tr(l, 'menuMoreTitle');
    this.selCopyBtn.textContent = tr(l, 'ctxCopy');
    this.selAnnBtn.textContent = tr(l, 'pdfPane.annotate');
    this.selCiteBtn.textContent = tr(l, 'pdfPane.cite');
    this.selSrcBtn.textContent = tr(l, 'pdfSourceBtn');
    this.dockEl.setAttribute('aria-label', tr(l, 'pdfPane.pdfControls'));
    this.syncStatusChip();
    this.syncLightTableBadge();
  }

  public getCurrentPdfPath(): string { return this.currentPdfPath; }
  public isInRevisionDiff(): boolean { return this.inRevisionDiff; }
  public getPerfStats() { return this.viewer.getPerfStats(); }
  public isFindOpen(): boolean { return this.findBarEl.classList.contains('visible'); }
  public openFindBar(): void { this.toggleFindBar(true); }
  public closePopovers(): void { [this.viewPopover, this.morePopover].forEach((p) => p.classList.remove('visible')); this.activePopover = null; }
  public closeOverlaysForHide(): void {
    this.annViewSeq++;
    this.annManager.closeComposerPopover(true);
    this.cancelMarquee();
    closeCiteCandidatePicker(this.stageEl);
    this.clearReflowWhisper();
    this.clearAiInspection();
    this.setPointToCiteArmed(false);
    this.blinkKeyHeld = false;
    this.viewer.setBlinkMode(false);
    this.viewer.setOnionDiffMode(false);
    this.viewer.setSplitCompareMode(false);
    this.syncLightTableBadge();
    this.closePopovers();
    this.hideSelectionPill();
    this.hideLoupe();
    this.viewer.hideLinkPreview();
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return true;
    return Boolean(target.closest('.cm-editor, .modal-overlay, .cmd-palette'));
  }

  private clearReflowWhisper(): void {
    this.reflowWhisperActive = false;
    if (this.reflowWhisperTimer !== null) {
      window.clearTimeout(this.reflowWhisperTimer);
      this.reflowWhisperTimer = null;
    }
  }

  private flashReflowWhisper(): void {
    this.clearReflowWhisper();
    this.reflowWhisperActive = true;
    this.reflowWhisperTimer = window.setTimeout(() => {
      this.reflowWhisperTimer = null;
      this.reflowWhisperActive = false;
      this.syncLightTableBadge();
    }, 2200);
  }

  public setPointToCiteArmed(armed: boolean): void {
    if (armed) {
      this.clearReflowWhisper();
      this.cancelMarquee();
      if (this.loupePinned) this.setLoupePinned(false);
      this.hideSelectionPill();
      closeCiteCandidatePicker(this.stageEl);
    }
    this.viewer.setPointToCiteArmed(armed);
    this.syncLightTableBadge();
  }
  public isPointToCiteArmed(): boolean { return this.viewer.isPointToCiteArmed(); }
  public setBlinkMode(active: boolean): boolean {
    if (!active) this.blinkKeyHeld = false;
    else this.clearReflowWhisper();
    const res = this.viewer.setBlinkMode(active);
    this.syncLightTableBadge();
    return res;
  }
  public setOnionDiffMode(active: boolean): boolean {
    if (active) this.clearReflowWhisper();
    const res = this.viewer.setOnionDiffMode(active);
    this.syncLightTableBadge();
    return res;
  }
  public setSplitCompareMode(active: boolean, initialRatio?: number): boolean {
    if (active) this.clearReflowWhisper();
    const res = this.viewer.setSplitCompareMode(active, initialRatio);
    this.syncLightTableBadge();
    return res;
  }
  public setSplitRatio(ratio: number): void { this.viewer.setSplitRatio(ratio); }
  public isBlinkActive(): boolean { return this.viewer.isBlinkActive(); }
  public isOnionDiffActive(): boolean { return this.viewer.isOnionDiffActive(); }
  public isSplitCompareActive(): boolean { return this.viewer.isSplitCompareActive(); }
  public hasPreviousBuild(): boolean { return this.viewer.hasPreviousBuild(); }
  public hasOpticalReflow(): boolean { return this.viewer.hasOpticalReflow(); }
  public getOpticalBuildDelta() { return this.viewer.getOpticalBuildDelta(); }
  public getOpticalImpactSummary(targetPages?: number[]): OpticalImpactSummary {
    return this.viewer.getOpticalImpactSummary(targetPages);
  }
  getReadingCenter(path: string) {
    if (!this.inRevisionDiff && path && this.loadedPdfPath === path) return this.viewer.getReadingCenter();
  }

  async restoreReadingCenter(path: string, center: import('../pdf/readingCenter').PdfReadingCenter) {
    if (!this.inRevisionDiff && this.loadedPdfPath === path) await this.viewer.restoreReadingCenter(center);
  }

  public getCurrentViewSummary(): { page: number; totalPages: number; zoom: number; stale: boolean } {
    const base = this.viewer.getCurrentViewSummary();
    return {
      ...base,
      stale: this.isStale || base.stale,
    };
  }
  public clearAiInspection(): void {
    if (this.aiInspectionTimer !== null) {
      window.clearTimeout(this.aiInspectionTimer);
      this.aiInspectionTimer = null;
    }
    this.aiInspection = null;
    this.viewer?.clearAiInspectionReticle();
  }
  private armAiInspectionTimeout(ms: number): void {
    if (this.aiInspectionTimer !== null) {
      window.clearTimeout(this.aiInspectionTimer);
      this.aiInspectionTimer = null;
    }
    this.aiInspectionTimer = window.setTimeout(() => {
      this.aiInspectionTimer = null;
      this.clearAiInspection();
    }, ms);
  }
  private yieldAiPilot(reason = 'pdf-esc'): void {
    this.clearAiInspection();
    if (bridge.transport === 'webview2' || bridge.transport === 'webkit') {
      bridge.invoke('localAgent.control', {
        op: 'yield',
        cooldownMs: 5000,
        reason,
      }).catch(() => {});
    }
  }
  public handleAgentActivity(ev: AiPilotActivityEvent): void {
    if (!ev || ev.silent) return;
    if (this.hostEl.closest('.shell.focus-mode, .pdf-shell.sync-hidden')) {
      this.clearAiInspection();
      return;
    }
    if (typeof ev.controlEpoch === 'number' && Number.isFinite(ev.controlEpoch)) {
      if (ev.controlEpoch < this.aiControlEpoch) return;
      if (ev.controlEpoch > this.aiControlEpoch) this.aiControlEpoch = ev.controlEpoch;
    }

    const stage = ev.stage;
    const pdfSignal = ev.pdf;
    const opId = ev.operationId || ev.reqId || '';

    if (
      stage === 'cancelled' ||
      stage === 'paused' ||
      stage === 'error' ||
      ev.phase === 'idle' ||
      pdfSignal?.action === 'clear'
    ) {
      this.clearAiInspection();
      return;
    }

    if (stage === 'end') {
      if (pdfSignal && (pdfSignal.action === 'capture' || pdfSignal.action === 'answer')) {
        const shown = this.viewer.showAiInspectionReticle(pdfSignal);
        if (shown) {
          this.aiInspection = {
            operationId: opId,
            clientName: sanitizeClientDisplayName(ev.client?.name),
            phase: inferPhaseFromTool(ev.tool, ev.phase),
            page: Number.isFinite(pdfSignal.page) && pdfSignal.page > 0 ? Math.trunc(pdfSignal.page) : (this.viewer.getCurrentPageNumber() || 1),
            action: pdfSignal.action,
          };
          this.armAiInspectionTimeout(pdfSignal.action === 'capture' ? 1400 : 1200);
          return;
        }
      }
      if (
        this.aiInspection &&
        opId &&
        this.aiInspection.operationId === opId &&
        (this.aiInspection.action === 'capture' || this.aiInspection.action === 'answer')
      ) {
        this.armAiInspectionTimeout(900);
        return;
      }
      this.clearAiInspection();
      return;
    }

    const phase = inferPhaseFromTool(ev.tool, ev.phase);
    const isPdfPhase = phase === 'inspecting_pdf' || phase === 'verifying' || (phase === 'navigating' && Boolean(pdfSignal));
    if (!pdfSignal && !isPdfPhase) {
      if (this.aiInspection || this.viewer.hasAiInspectionReticle()) {
        this.clearAiInspection();
      }
      return;
    }

    if (pdfSignal) {
      this.viewer.showAiInspectionReticle(pdfSignal);
    }

    const page = pdfSignal && Number.isFinite(pdfSignal.page) && pdfSignal.page > 0
      ? Math.trunc(pdfSignal.page)
      : (this.viewer.getCurrentPageNumber() || 1);
    this.aiInspection = {
      operationId: opId,
      clientName: sanitizeClientDisplayName(ev.client?.name),
      phase,
      page,
      action: pdfSignal?.action || 'inspect',
    };
    this.armAiInspectionTimeout(6000);
  }
  public toggleOnionDiff(): void {
    this.clearReflowWhisper();
    if (this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive()) {
      this.viewer.setOnionDiffMode(false);
      this.viewer.setSplitCompareMode(false);
      this.syncLightTableBadge();
      return;
    }
    if (!this.viewer.hasPreviousBuild()) {
      this.showTransientChip(tr(this.lang, 'pdfPane.compileAgainToCompare'));
      return;
    }
    if (this.viewer.hasOpticalReflow()) this.viewer.setSplitCompareMode(true, 0.5);
    else this.viewer.setOnionDiffMode(true);
    this.syncLightTableBadge();
  }

  private syncLightTableBadge(): void {
    if (!this.ltBadgeEl || !this.viewer) return;
    const delta = this.viewer.getOpticalBuildDelta();
    const mode = this.viewer.isBlinkActive() ? 'blink'
      : this.viewer.isSplitCompareActive() ? 'split'
      : this.viewer.isOnionDiffActive() ? 'onion'
      : this.viewer.isPointToCiteArmed() ? 'cite'
      : this.reflowWhisperActive ? 'reflowWhisper'
      : 'none';
    renderLightTableCapsule(this.ltBadgeEl, {
      mode,
      lang: this.lang,
      pageDelta: delta.pageDelta,
      changedPagesCount: delta.changedPages.length,
      hasReflow: this.viewer.hasOpticalReflow(),
      onSelectOnion: () => { this.clearReflowWhisper(); this.viewer.setOnionDiffMode(true); this.syncLightTableBadge(); },
      onSelectSplit: () => { this.clearReflowWhisper(); this.viewer.setSplitCompareMode(true, 0.5); this.syncLightTableBadge(); },
      onExit: () => {
        this.clearReflowWhisper();
        if (this.viewer.isBlinkActive()) { this.blinkKeyHeld = false; this.viewer.setBlinkMode(false); }
        else if (this.viewer.isSplitCompareActive()) this.viewer.setSplitCompareMode(false);
        else if (this.viewer.isOnionDiffActive()) this.viewer.setOnionDiffMode(false);
        else if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
        this.syncLightTableBadge();
      },
    });
  }

  public async triggerPointToCiteAtFraction(page: number, xFrac: number, yFrac: number, destName?: string): Promise<PointToCiteResult | null> {
    const p = page || this.viewer.getCurrentPageNumber() || 1;
    const wrap = this.scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${p}"]`);
    if (!wrap) return null;
    const r = wrap.getBoundingClientRect();
    const sc = this.viewer.getPageMeta(p)?.scale || (r.width / 595.28);
    const cx = r.left + r.width * xFrac;
    const cy = r.top + r.height * yFrac;
    return this.triggerPointToCite({
      page: p,
      xPt: (cx - r.left) / sc,
      yPt: (cy - r.top) / sc,
      clientX: cx,
      clientY: cy,
      destName,
    });
  }

  private async triggerPointToCite(req: CiteClickRequest): Promise<PointToCiteResult | null> {
    const snapPath = this.loadedPdfPath || this.currentPdfPath;
    if (!snapPath || !this.cb.onPointToCite) return null;
    const seq = this.loadSeq;
    const meta = this.viewer.getPageMeta(req.page);
    if (meta) {
      const wr = meta.wrap.getBoundingClientRect();
      showCiteTargetRipple(meta.wrap, req.clientX - wr.left, req.clientY - wr.top);
    }
    const basePayload: PointToCitePayload = {
      reqId: `emb-cite-${++this.citeReqSeq}-${Date.now()}`,
      pdfPath: snapPath,
      synctexPdfPath: this.syncMeta?.synctexPdfPath || undefined,
      docDir: this.syncMeta?.docDir || undefined,
      ...req,
    };
    const res = await this.cb.onPointToCite(basePayload);
    if (seq !== this.loadSeq) return null;
    this.presentCiteResult(basePayload, res);
    return res;
  }

  private presentCiteResult(basePayload: PointToCitePayload, res: PointToCiteResult): void {
    const en = this.lang === 'en';
    if (res.status === 'inserted') {
      if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
      const inserted = res.insertText || res.key || '';
      showCiteFeedbackPill(this.stageEl, basePayload.clientX, basePayload.clientY, tr(en ? 'en' : 'zh', 'pdfPane.inserted'), false, inserted);
      return;
    }
    if (res.status === 'ambiguous' && res.candidates && res.candidates.length > 0) {
      showCiteCandidatePicker(this.stageEl, basePayload.clientX, basePayload.clientY, res.candidates, this.lang, (cand) => {
        if (!this.cb.onPointToCite) return;
        const seq = this.loadSeq;
        const nextPayload: PointToCitePayload = {
          ...basePayload,
          reqId: `emb-cite-${++this.citeReqSeq}-${Date.now()}`,
          pickedKey: cand.key,
          pickedKind: cand.kind,
        };
        void this.cb.onPointToCite(nextPayload).then((pickRes) => {
          if (seq !== this.loadSeq) return;
          this.presentCiteResult(nextPayload, pickRes);
        });
      });
      return;
    }
    showCiteFeedbackPill(this.stageEl, basePayload.clientX, basePayload.clientY, res.message || (tr(en ? 'en' : 'zh', 'app.noFoundHere')), true);
  }

  public setSyncMeta(meta: PdfSyncMetaPayload | null): void {
    this.syncMeta = meta;
    this.annManager.setSyncContext(meta?.docDir || '', meta?.synctexPdfPath || '');
    if (this.watchingActive) this.updatePdfWatch();
    this.syncStatusChip();
  }

  public setStale(stale: boolean): void {
    this.isStale = stale;
    this.syncStatusChip();
  }

  public setCompiling(compiling: boolean, phase?: string): void {
    this.isCompiling = compiling;
    this.syncStatusChip(phase);
    if (!this.isCompiling && this.pendingExternalReload) void this.replayPendingExternalReload();
  }

  public async loadPdf(path: string, opts?: { syncMeta?: PdfSyncMetaPayload | null; restore?: EmbeddedPdfReadingState | null; isRevisionDiff?: boolean }): Promise<boolean> {
    const seq = ++this.loadSeq;
    this.annViewSeq++;
    const logicalDocId = opts?.syncMeta?.logicalDocId;
    const isPathChange = !this.loadedPdfPath || !path || !this.viewer.isSameDocument(path, logicalDocId);
    if (isPathChange) {
      this.toggleFindBar(false);
      this.annManager.closeComposerPopover(true);
      this.cancelMarquee();
      closeCiteCandidatePicker(this.stageEl);
      this.clearReflowWhisper();
      this.clearAiInspection();
      this.setPointToCiteArmed(false);
      this.blinkKeyHeld = false;
      this.hideSelectionPill();
      this.hideLoupe();
      this.viewer.clear();
      this.syncLightTableBadge();
      this.loadedPdfPath = '';
      this.displayedPdfPath = '';
      await this.annManager.loadForPdf('');
      if (seq !== this.loadSeq) return false;
    }
    this.currentPdfPath = path;
    this.lastLoadAt = Date.now();
    this.pendingExternalReload = false;
    this.inRevisionDiff = Boolean(opts?.isRevisionDiff);
    this.diffPillBtn.classList.toggle('visible', this.inRevisionDiff);
    if (opts?.syncMeta !== undefined) this.syncMeta = opts.syncMeta;
    this.annManager.setSyncContext(this.syncMeta?.docDir || '', this.syncMeta?.synctexPdfPath || '');
    this.syncEmptyVisibility();
    if (this.watchingActive) this.updatePdfWatch();
    if (!path) {
      this.viewer.clear();
      this.loadedPdfPath = '';
      this.displayedPdfPath = '';
      return false;
    }
    const ok = await this.viewer.loadPdf(path, { logicalDocId });
    if (seq !== this.loadSeq) return false;
    if (!ok) {
      if (isPathChange) {
        this.currentPdfPath = '';
        this.loadedPdfPath = '';
        this.displayedPdfPath = '';
        this.inRevisionDiff = false;
        this.diffPillBtn.classList.remove('visible');
        this.syncEmptyVisibility();
      }
      this.showTransientChip(tr(this.lang, 'pdfLoadErr'));
      return false;
    }
    this.loadedPdfPath = path;
    this.displayedPdfPath = path;
    await this.annManager.loadForPdf(path);
    if (seq !== this.loadSeq) return false;
    this.syncAnnotationUi();
    if (isPathChange && opts?.restore) await this.applySavedReadingState(opts.restore);
    this.syncEmptyVisibility();
    this.syncStatusChip();
    return true;
  }

  public clear(): void {
    this.loadSeq++;
    this.annViewSeq++;
    this.currentPdfPath = '';
    this.loadedPdfPath = '';
    this.displayedPdfPath = '';
    this.inRevisionDiff = false;
    this.isStale = false;
    this.diffPillBtn.classList.remove('visible');
    this.annSegEl.classList.remove('visible');
    this.annManager.closeComposerPopover(true);
    void this.annManager.loadForPdf('');
    this.cancelMarquee();
    closeCiteCandidatePicker(this.stageEl);
    this.clearReflowWhisper();
    this.clearAiInspection();
    this.setPointToCiteArmed(false);
    this.blinkKeyHeld = false;
    this.viewer.clear();
    this.syncLightTableBadge();
    this.toggleFindBar(false);
    this.closePopovers();
    this.hideSelectionPill();
    this.hideLoupe();
    this.pauseWatching();
    this.syncEmptyVisibility();
    this.syncStatusChip();
  }

  public pauseWatching(): void {
    if (this.deferredReloadTimer !== null) { window.clearTimeout(this.deferredReloadTimer); this.deferredReloadTimer = null; }
    this.pendingExternalReload = false;
    if (!this.watchingActive) return;
    this.watchingActive = false;
    if (bridge.isNative) bridge.invoke('pdf.watch', { path: '', target: 'editor' }).catch(() => {});
  }

  public resumeWatching(): void {
    this.watchingActive = true;
    this.updatePdfWatch();
  }

  public returnFromReview(page: number): void {
    if (Number.isInteger(page) && page > 0 && page <= this.viewer.getNumPages() && page !== this.viewer.getCurrentPageNumber())
      this.viewer.goToPage(page, true);
  }

  public reviewTarget() {
    return this.displayedPdfPath && this.viewer.getNumPages() > 0
      ? { path: this.displayedPdfPath, page: this.viewer.getCurrentPageNumber() || 1 } : null;
  }

  public async refit(): Promise<void> {
    if (!this.currentPdfPath || !this.isHostVisible()) return;
    if (this.viewer.getFitMode() !== 'actual') await this.viewer.setFitMode(this.viewer.getFitMode());
  }

  public clearSyncBox(): void { this.viewer.clearSyncBox(); }

  public highlightSyncBox(page: number, x: number, y: number, w: number, h: number): Promise<boolean> {
    return this.viewer.highlightSyncBox(page, x, y, w, h, true, 'forward');
  }

  public async applySavedReadingState(st: EmbeddedPdfReadingState): Promise<void> {
    if (st.pdfPaperColor && (st.pdfPaperColor === 'white' || st.pdfPaperColor === 'warm' || st.pdfPaperColor === 'cool' || st.pdfPaperColor === 'sage' || st.pdfPaperColor === 'night')) {
      this.viewer.setPaperColor(st.pdfPaperColor);
      this.stageEl.classList.toggle('pdf-night-mode', window.__TEXLINE_APPEARANCE__ ? document.documentElement.classList.contains('theme-dark') : st.pdfPaperColor === 'night');
    }
    if (st.pdfFitMode && st.pdfFitMode !== 'actual') await this.viewer.setFitMode(st.pdfFitMode);
    else if (st.pdfScale && st.pdfScale >= 0.4 && st.pdfScale <= 3.5) await this.viewer.setZoom(st.pdfScale);
    if (typeof st.pdfScrollTop === 'number' && st.pdfScrollTop > 0) this.viewer.setScrollTop(st.pdfScrollTop);
    else if (st.pdfPage && st.pdfPage > 1) this.viewer.goToPage(st.pdfPage, true);
  }

  public handleExternalChanged(changedPath: string): void {
    if (!changedPath || !this.currentPdfPath || !this.watchingActive) return;
    if (changedPath.toLowerCase() !== this.currentPdfPath.toLowerCase()) return;
    if (this.annManager.getViewMode() === 'annotated') return;
    if (this.isCompiling) { this.pendingExternalReload = true; return; }
    const elapsed = Date.now() - this.lastLoadAt;
    if (elapsed < 700) {
      this.pendingExternalReload = true;
      if (this.deferredReloadTimer !== null) window.clearTimeout(this.deferredReloadTimer);
      this.deferredReloadTimer = window.setTimeout(() => {
        this.deferredReloadTimer = null;
        if (this.pendingExternalReload && !this.isCompiling) void this.replayPendingExternalReload();
      }, 720 - elapsed);
      return;
    }
    void this.replayPendingExternalReload();
  }

  private async replayPendingExternalReload(): Promise<void> {
    this.pendingExternalReload = false;
    if (!this.watchingActive || !this.currentPdfPath || this.isCompiling || this.annManager.getViewMode() === 'annotated') return;
    const targetPath = this.currentPdfPath;
    const seq = this.loadSeq, view = ++this.annViewSeq;
    const ok = await this.viewer.loadPdf(targetPath);
    if (ok && seq === this.loadSeq && view === this.annViewSeq && targetPath === this.currentPdfPath) {
      this.lastLoadAt = Date.now();
      this.showTransientChip(tr(this.lang, 'pdfPane.updated'));
    }
  }

  private updatePdfWatch(): void {
    if (!bridge.isNative || !this.watchingActive || !this.currentPdfPath) {
      if (bridge.isNative) bridge.invoke('pdf.watch', { path: '', target: 'editor' }).catch(() => {});
      return;
    }
    bridge.invoke('pdf.watch', { path: this.currentPdfPath, isSync: Boolean(this.syncMeta?.isSyncDoc), target: 'editor' }).catch(() => {});
  }

  private syncEmptyVisibility(): void {
    const empty = !this.currentPdfPath;
    this.emptyEl.classList.toggle('visible', empty);
    this.dockEl.classList.toggle('emb-dock-hidden', empty);
  }

  private showTransientChip(msg: string): void {
    this.transientChipText = msg;
    if (this.transientChipTimer !== null) window.clearTimeout(this.transientChipTimer);
    this.syncStatusChip();
    this.transientChipTimer = window.setTimeout(() => {
      this.transientChipTimer = null;
      this.transientChipText = '';
      this.syncStatusChip();
    }, 1800);
  }

  private syncStatusChip(phase?: string): void {
    const en = this.lang === 'en';
    let text = '';
    let actionable = false;
    let accent = false;
    if (this.isCompiling) {
      text = phase === 'bibtex' || phase === 'biber'
        ? (tr(en ? 'en' : 'zh', 'pdfPane.bibliography'))
        : phase && phase.startsWith('tex') && phase !== 'tex1'
          ? (tr(en ? 'en' : 'zh', 'pdfPane.pass', { v0: phase.slice(3) }))
          : tr(this.lang, 'pdfCompiling');
    } else if (this.marqueeArmed) {
      text = tr(en ? 'en' : 'zh', 'pdfPane.dragToAnnotateEsc');
    } else if (this.transientChipText) {
      text = this.transientChipText;
    } else if (this.isStale && this.currentPdfPath) {
      text = tr(en ? 'en' : 'zh', 'pdfPane.updatedTypeset');
      actionable = true;
      accent = true;
    } else if (this.syncMeta?.isSyncDoc && this.syncMeta.pendingPublish && this.currentPdfPath) {
      text = tr(en ? 'en' : 'zh', 'pdfPane.localPreviewPublish');
      actionable = true;
    }
    this.statusChipBtn.textContent = text;
    this.statusChipBtn.classList.toggle('visible', Boolean(text));
    this.statusChipBtn.classList.toggle('is-actionable', actionable);
    this.statusChipBtn.classList.toggle('is-accent', accent);
    this.statusChipBtn.disabled = !actionable;
  }

  private scheduleReportReadingState(): void {
    if (!this.loadedPdfPath || this.viewer.getNumPages() <= 0 || this.inRevisionDiff) return;
    const snap = this.loadedPdfPath;
    if (this.stateReportTimer) window.clearTimeout(this.stateReportTimer);
    this.stateReportTimer = window.setTimeout(() => {
      this.stateReportTimer = null;
      if (this.loadedPdfPath !== snap || this.viewer.getNumPages() <= 0) return;
      this.cb.onReadingStateChanged(snap, {
        pdfPage: this.viewer.getCurrentPageNumber(),
        pdfScrollTop: Math.round(this.viewer.getScrollTop()),
        pdfFitMode: this.viewer.getFitMode(),
        pdfScale: Math.round(this.viewer.getActiveScale() * 1000) / 1000,
      });
    }, 450);
  }

  async inspectAt(x: number, y: number, path: string) {
    const seq = this.loadSeq;
    const current = () => seq === this.loadSeq && !this.inRevisionDiff && !this.isStale &&
      !this.isCompiling && path === this.loadedPdfPath && path === this.displayedPdfPath;
    if (!current()) return;
    const page = this.viewer.getPageMetaAtPoint(x, y);
    if (!page?.geometryVerified || !page.hydrated) return;
    const r = page.wrap.getBoundingClientRect();
    if (!r.width || !r.height) return;
    let target: { file: string; line: number; col: number } | undefined;
    await this.handleInverseSync(page.pageNum, (x-r.left)*page.widthPt/r.width, (y-r.top)*page.heightPt/r.height,
      (file,line,col) => { target = {file,line,col}; });
    return current() ? target : undefined;
  }

  private async handleInverseSync(page: number, xPt: number, yPt: number,
      inspect?: (file:string, line:number, col:number) => void): Promise<void> {
    this.cb.onSyncCancel();
    const current = this.viewer.beginInverseSync();
    const snapPath = this.loadedPdfPath || this.currentPdfPath;
    if (!snapPath || !bridge.isNative) return;
    const seq = this.loadSeq;
    const snapSync = this.syncMeta ? { ...this.syncMeta } : null;
    const fbDir = snapSync?.docDir || '';
    let res = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', {
      pdfPath: snapPath, page, x: xPt, y: yPt, fallbackDocDir: fbDir,
    }).catch(() => ({ ok: false } as { ok: boolean; file?: string; line?: number; col?: number }));
    if (seq !== this.loadSeq || !current()) return;
    if ((!res?.ok || !res.line) && snapSync?.synctexPdfPath && snapSync.synctexPdfPath.toLowerCase() !== snapPath.toLowerCase()) {
      res = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', {
        pdfPath: snapSync.synctexPdfPath, page, x: xPt, y: yPt, fallbackDocDir: fbDir,
      }).catch(() => ({ ok: false } as { ok: boolean; file?: string; line?: number; col?: number }));
      if (seq !== this.loadSeq || !current()) return;
    }
    if (res?.ok && res.line) {
      if (inspect) return inspect(res.file || '', res.line, res.col ?? 0);
      void this.viewer.highlightSyncBox(page, xPt, yPt, 0, 0, false, 'inverse');
      this.cb.onInverseSync(res.file || '', res.line, res.col ?? 0);
    } else if (!inspect) this.showTransientChip(tr(this.lang, 'pdfNoSyncData'));
  }

  private setLoupePinned(p: boolean): void {
    this.loupePinned = p;
    this.loupeBtn.classList.toggle('active', p);
    this.loupeBtn.setAttribute('aria-pressed', String(p));
    this.stageEl.classList.toggle('loupe-cursor', p);
    if (!p && !this.altHeld) this.hideLoupe();
  }

  private hideLoupe(): void {
    this.loupeSeq++;
    this.loupeVisible = false;
    this.loupeEl.classList.remove('visible');
    this.viewer.cancelLoupe();
  }

  private updateLoupeAt(clientX: number, clientY: number): void {
    if (!this.loupeActive || !this.currentPdfPath) return;
    const rect = this.stageEl.getBoundingClientRect();
    const lw = 224, lh = 156;
    const sx = rect.width > 0 ? this.stageEl.clientWidth / rect.width : 1;
    const sy = rect.height > 0 ? this.stageEl.clientHeight / rect.height : 1;
    const localX = (clientX - rect.left) * sx, localY = (clientY - rect.top) * sy;
    const px = Math.max(10, Math.min(this.stageEl.clientWidth - lw - 10, localX + 18));
    const py = Math.max(10, Math.min(this.stageEl.clientHeight - lh - 64, localY - lh - 18 < 10 ? localY + 20 : localY - lh - 18));
    this.loupeEl.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0)`;
    if (this.loupeRaf !== null) return;
    this.loupeRaf = window.requestAnimationFrame(async () => {
      this.loupeRaf = null;
      if (!this.loupeActive) return;
      const reqSeq = ++this.loupeSeq;
      const r = await this.viewer.renderVectorLoupe(this.lastPointerX, this.lastPointerY, this.loupeCanvasEl, 2.5);
      if (reqSeq !== this.loupeSeq) return;
      if (r.ok && this.loupeActive) { this.loupeVisible = true; this.loupeEl.classList.add('visible'); }
      else this.hideLoupe();
    });
  }

  private hideSelectionPill(): void {
    this.pendingSelection = null;
    this.selPillEl.classList.remove('visible');
  }

  private inspectTextSelection(): void {
    if (this.mouseTool === 'grab' || this.marqueeArmed || this.loupeActive) { this.hideSelectionPill(); return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) { this.hideSelectionPill(); return; }
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text) { this.hideSelectionPill(); return; }
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const ancEl = anc.nodeType === Node.ELEMENT_NODE ? (anc as HTMLElement) : anc.parentElement;
    if (!ancEl || !this.scrollEl.contains(ancEl)) { this.hideSelectionPill(); return; }
    const wrap = ancEl.closest<HTMLElement>('.pdf-page-wrap');
    if (!wrap) { this.hideSelectionPill(); return; }
    const rect = range.getBoundingClientRect();
    if (rect.width < 2 && rect.height < 2) { this.hideSelectionPill(); return; }
    const page = parseInt(wrap.dataset.page || '1', 10);
    const meta = this.viewer.getPageMeta(page);
    const wrapR = wrap.getBoundingClientRect();
    const scale = meta?.scale || (wrapR.width / 595.28);
    this.pendingSelection = {
      text, page,
      xPt: Math.max(0, (rect.left - wrapR.left) / scale),
      yPt: Math.max(0, (rect.top - wrapR.top) / scale),
      wPt: Math.max(10, rect.width / scale),
      hPt: Math.max(10, rect.height / scale),
      anchorX: rect.left + rect.width / 2,
      anchorY: rect.bottom + 8,
    };
    const stageR = this.stageEl.getBoundingClientRect();
    const sx = stageR.width > 0 ? this.stageEl.clientWidth / stageR.width : 1;
    const sy = stageR.height > 0 ? this.stageEl.clientHeight / stageR.height : 1;
    this.selPillEl.classList.add('visible');
    const pw = this.selPillEl.offsetWidth || 156, ph = this.selPillEl.offsetHeight || 32;
    const rLeft = (rect.left - stageR.left) * sx, rW = rect.width * sx;
    const rTop = (rect.top - stageR.top) * sy, rBot = (rect.bottom - stageR.top) * sy;
    const cx = Math.max(8, Math.min(this.stageEl.clientWidth - pw - 8, rLeft + rW / 2 - pw / 2));
    const above = rTop - ph - 8 > 8;
    const cy = above ? rTop - ph - 8 : Math.min(this.stageEl.clientHeight - ph - 62, rBot + 8);
    this.selPillEl.style.left = `${Math.round(cx)}px`;
    this.selPillEl.style.top = `${Math.round(cy)}px`;
  }

  private toggleFindBar(show: boolean): void {
    this.findBarEl.classList.toggle('visible', show);
    if (show) { this.findInputEl.focus(); this.findInputEl.select(); }
    else this.viewer.clearFindHighlights();
  }

  private syncAnnotationUi(): void {
    this.annSegEl.classList.toggle('visible', this.annManager.getAnnotations().length > 0);
    this.annOrigBtn.classList.toggle('active', this.annManager.getViewMode() === 'original');
    this.annViewBtn.classList.toggle('active', this.annManager.getViewMode() === 'annotated');
    this.renderAnnotationBadges();
  }

  private renderAnnotationBadges(): void {
    this.scrollEl.querySelectorAll('.pdf-ann-badge').forEach((n) => n.remove());
    if (this.annManager.getViewMode() !== 'original') return;
    for (const ann of this.annManager.getAnnotations()) {
      const wrap = this.scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ann.page}"]`);
      if (!wrap) continue;
      const badge = document.createElement('button');
      const sc = this.viewer.getPageMeta(ann.page)?.scale || (wrap.clientWidth / 595.28);
      badge.className = 'pdf-ann-badge';
      badge.dataset.yPt = String(ann.yPt);
      badge.style.top = `${Math.max(8, Math.min(wrap.clientHeight - 28, ann.yPt * sc))}px`;
      badge.textContent = `#${ann.id}`;
      badge.title = ann.comment;
      badge.onclick = (ev) => {
        ev.stopPropagation();
        const r = badge.getBoundingClientRect();
        this.annManager.openComposerPopover({
          anchorX: Math.max(12, r.left - 320), anchorY: r.top,
          page: ann.page, xPt: ann.xPt, yPt: ann.yPt, wPt: ann.wPt, hPt: ann.hPt, excerpt: ann.excerpt, editing: ann,
        });
      };
      wrap.appendChild(badge);
    }
  }

  private repositionAnnotationBadgesForPage(pageNum: number): void {
    const wrap = this.scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${pageNum}"]`);
    if (!wrap) return;
    const sc = this.viewer.getPageMeta(pageNum)?.scale || (wrap.clientWidth / 595.28);
    wrap.querySelectorAll<HTMLElement>('.pdf-ann-badge').forEach((badge) => {
      const yPt = parseFloat(badge.dataset.yPt || '0');
      if (!Number.isNaN(yPt)) badge.style.top = `${Math.max(8, Math.min(wrap.clientHeight - 28, yPt * sc))}px`;
    });
  }

  private placePopover(pop: HTMLElement, anchor: HTMLElement, alignRight = true): void {
    this.closePopovers();
    const sr = this.stageEl.getBoundingClientRect();
    const r = anchor.getBoundingClientRect();
    const sx = sr.width > 0 ? this.stageEl.clientWidth / sr.width : 1;
    const sy = sr.height > 0 ? this.stageEl.clientHeight / sr.height : 1;
    pop.classList.add('visible');
    const pw = pop.offsetWidth || 216, ph = pop.offsetHeight || 240;
    const aLeft = (r.left - sr.left) * sx, aRight = (r.right - sr.left) * sx;
    const aTop = (r.top - sr.top) * sy, aBot = (r.bottom - sr.top) * sy;
    const sw = this.stageEl.clientWidth, sh = this.stageEl.clientHeight;
    const spaceAbove = aTop - 10;
    const openUp = spaceAbove >= Math.min(ph, 220) || spaceAbove > sh - aBot;
    pop.style.left = `${Math.max(8, Math.min(sw - pw - 8, alignRight ? aRight - pw : aLeft))}px`;
    pop.style.transformOrigin = Math.max(0, Math.min(pw, (aLeft + aRight) / 2 - parseFloat(pop.style.left))) + 'px ' + (openUp ? 'bottom' : 'top');
    pop.style.setProperty('--pop-offset', openUp ? '5px' : '-5px');
    pop.style.top = `${openUp ? Math.max(8, aTop - ph - 8) : Math.min(sh - ph - 8, aBot + 8)}px`;
    pop.style.maxHeight = `${Math.max(140, openUp ? aTop - 18 : sh - aBot - 18)}px`;
    pop.style.overflowY = pop.scrollHeight > parseInt(pop.style.maxHeight, 10) ? 'auto' : '';
    this.activePopover = pop;
  }

  private mkPopHelper(pop: HTMLElement) {
    pop.innerHTML = '';
    const add = (label: string, sc: string, fn: () => void, checked = false) => {
      const b = document.createElement('button');
      b.className = `menu-item${checked ? ' active-check' : ''}`;
      b.innerHTML = `<span>${label}</span>${renderShortcutKeycaps(sc)}`;
      b.onclick = () => { this.closePopovers(); fn(); };
      pop.appendChild(b);
    };
    const sep = () => { const d = document.createElement('div'); d.className = 'popover-sep'; pop.appendChild(d); };
    const lbl = (text: string) => { const d = document.createElement('div'); d.className = 'popover-section-label'; d.textContent = text; pop.appendChild(d); };
    return { add, sep, lbl };
  }

  private openViewMenu(anchor: HTMLElement): void {
    const l = this.lang, { add, sep, lbl } = this.mkPopHelper(this.viewPopover), mode = this.viewer.getFitMode();
    const setMode = (m: PdfFitMode) => { this.cb.onPatchSettings({ pdfFitMode: m }); void this.viewer.setFitMode(m); };
    add(tr(l, 'setFitContent'), '', () => setMode('fitContent'), mode === 'fitContent');
    add(tr(l, 'setFitWidth'), '', () => setMode('fitWidth'), mode === 'fitWidth');
    add(tr(l, 'setFitPage'), '', () => setMode('fitPage'), mode === 'fitPage');
    add(tr(l, 'setFitActual'), '', () => setMode('actual'), mode === 'actual');
    sep();
    add(tr(l, 'pdfPane.zoomIn'), '', () => this.viewer.zoomIn());
    add(tr(l, 'pdfPane.zoomOut'), '', () => this.viewer.zoomOut());
    add(tr(l, 'pdfPane.lightTableDiff'), 'Shift+B', () => this.toggleOnionDiff(), this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive());
    sep();
    lbl(tr(l, 'setSecPdfPaper'));
    for (const [id, k] of [['white', 'setPdfWhite'], ['warm', 'setPdfWarm'], ['cool', 'setPdfCool'], ['sage', 'setPdfSage'], ['night', 'setPdfNight']] as [PdfPaperColor, Parameters<typeof tr>[1]][]) {
      add(tr(l, k), '', () => {
        this.cb.onPatchSettings({ pdfPaperColor: id });
        this.viewer.setPaperColor(id);
        this.stageEl.classList.toggle('pdf-night-mode', window.__TEXLINE_APPEARANCE__ ? document.documentElement.classList.contains('theme-dark') : id === 'night');
      }, this.settings.pdfPaperColor === id);
    }
    this.placePopover(this.viewPopover, anchor, true);
  }

  private openMoreMenu(anchor: HTMLElement): void {
    const l = this.lang, { add, sep, lbl } = this.mkPopHelper(this.morePopover);
    add(tr(l, 'menuCompile'), 'Ctrl+T', () => this.cb.onRequestCompile());
    if (this.syncMeta?.isSyncDoc) {
      add(tr(l, 'engDropboxPublishNow'), 'Ctrl+Shift+T', () => this.cb.onRequestPublishPdf());
      sep();
      lbl(tr(l, 'engDropboxTitle'));
      if (this.syncMeta.localPdfPath) {
        add(tr(l, 'pdfPane.localPreviewPdf'), '', () => this.cb.onRequestPdfSource('local'), this.syncMeta.activeSource === 'local');
      }
      if (this.syncMeta.syncPdfPath) {
        add(tr(l, 'pdfPane.syncFolderPdf'), '', () => this.cb.onRequestPdfSource('sync'), this.syncMeta.activeSource === 'sync');
      }
      sep();
    }
    add(tr(l, 'pdfPane.findInPdf'), '', () => this.toggleFindBar(true));
    add(tr(l, 'pdfPane.printOpenExternally'), '', () => {
      if (this.displayedPdfPath || this.currentPdfPath) bridge.invoke('pdf.print', { pdfPath: this.displayedPdfPath || this.currentPdfPath }).catch(() => {});
    });
    sep();
    add(tr(l, 'citeUi.pointToCite'), 'Ctrl+Alt+R', () => this.setPointToCiteArmed(!this.viewer.isPointToCiteArmed()), this.viewer.isPointToCiteArmed());
    add(tr(l, 'pdfPane.boxAnnotation'), '', () => {
      this.setPointToCiteArmed(false);
      this.marqueeArmed = true;
      this.scrollEl.classList.add('marquee-active');
      this.syncStatusChip();
    });
    if (this.annManager.getAnnotations().length > 0) {
      add(tr(l, 'pdfPane.exportAnnotatedPdf'), '', async () => {
        this.showTransientChip(tr(l, 'pdfPane.exporting'));
        const built = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
        if (!built.ok || !built.pdfPath) { this.cb.onToast(built.error || (tr(l, 'snipPack.exportFailed'))); return; }
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'annotated.pdf' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        const cp = await bridge.invoke<{ ok: boolean }>('file.exportCopy', { srcPath: built.pdfPath, dstPath: dst.path, overwrite: true });
        this.cb.onToast(cp.ok ? dst.path : (tr(l, 'snipPack.exportFailed')));
      });
      add(tr(l, 'pdfPane.exportNotesMd'), '', async () => {
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'review-comments.md' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        await bridge.invoke('file.write', { path: dst.path, content: this.annManager.formatItemizedMarkdown() });
        this.cb.onToast(dst.path);
      });
    }
    if (this.annManager.canUndoDelete()) add(tr(l, 'pdfPane.undoDeleteAnnotation'), '', () => this.annManager.undoDelete());
    sep();
    add(tr(l, 'pdfPane.selectTool'), '', () => { this.mouseTool = 'select'; this.viewer.setMouseTool('select'); }, this.mouseTool === 'select');
    add(tr(l, 'pdfPane.handTool'), '', () => { this.mouseTool = 'grab'; this.viewer.setMouseTool('grab'); }, this.mouseTool === 'grab');
    sep();
    add(tr(l, 'menuSwitchDual'), '', () => this.cb.onSwitchToDualWindow());
    add(tr(l, 'menuSettings'), 'Ctrl+,', () => this.cb.onOpenSettings('pdf'));
    this.placePopover(this.morePopover, anchor, true);
  }

  public destroy(): void {
    this.pauseWatching();
    this.clearReflowWhisper();
    this.clearAiInspection();
    closeCiteCandidatePicker(this.stageEl);
    if (this.stateReportTimer) window.clearTimeout(this.stateReportTimer);
    if (this.deferredReloadTimer) window.clearTimeout(this.deferredReloadTimer);
    if (this.transientChipTimer) window.clearTimeout(this.transientChipTimer);
    if (this.loupeRaf !== null) window.cancelAnimationFrame(this.loupeRaf);
    for (const fn of this.cleanupFns.splice(0)) fn();
    this.viewer.destroy();
    this.hostEl.innerHTML = '';
  }
}
