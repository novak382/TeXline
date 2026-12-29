import { EditorPdfTools } from './editorPdfTools';
import { readingDock } from './pdfReadingDock';
import { readingCenter, type PdfReadingCenter } from '../pdf/readingCenter';
import { bridge, AppInitPayload, AppSettings, DEFAULT_SETTINGS, PdfFitMode, PdfPaperColor, PdfSyncMetaPayload } from '../bridge/nativeBridge';
import { pdfSyncBeam } from './syncOptics';
import { PdfViewerController, type AiInspectionReticleSpec } from '../pdf/pdfViewer';
import {
  inferPhaseFromTool,
  sanitizeClientDisplayName,
  type AiPilotActivityEvent,
  type AiPilotPhase,
} from '../features/agent/agentActivity';
import {
  CiteClickRequest, PointToCitePayload, PointToCiteResult,
  showCiteTargetRipple, showCiteFeedbackPill, showCiteCandidatePicker, closeCiteCandidatePicker,
  renderLightTableCapsule,
} from '../pdf/pointToCiteUi';
import { monoIcon, playIcon, stopIcon, renderShortcutKeycaps } from './icons';
import { PdfAnnotationManager } from '../features/annotations/annotationManager';
import { Lang, type MessageKey, tr, setCurrentLang, applyI18nToDom } from './i18n';
import { applyAppearanceToDocument, nativeMode } from './appearanceRuntime';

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

interface PdfSavedReadingState { pdfPage?: number; pdfScrollTop?: number; pdfFitMode?: PdfFitMode; pdfScale?: number; pdfPaperColor?: PdfPaperColor; pdfCenter?: PdfReadingCenter; }

export class PdfWindowApp {
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private viewer!: PdfViewerController;
  private readerTools!: EditorPdfTools;
  private annManager!: PdfAnnotationManager;
  private currentPdfPath = '';
  private loadedPdfPath = '';
  private loadSeq = 0;
  private annViewSeq = 0;
  private displayedPdfPath = '';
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
  private pendingForwardSync: { page: number; x: number; y: number; w: number; h: number } | null = null;
  private loadingPdf = false;
  private syncVisuals?: BroadcastChannel;
  private syncId = 0;
  private inverseId = -Date.now();
  private cancelledForward = 0;
  private syncMeta: PdfSyncMetaPayload | null = null;
  private lastLoadAt = 0;
  private pendingExternalReload = false;
  private deferredReloadTimer: number | null = null;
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
  private pendingCiteReqs = new Map<string, PointToCitePayload>();

  private shellEl!: HTMLElement;
  private bodyEl!: HTMLElement;
  private titleNameEl!: HTMLElement;
  private navBackBtn!: HTMLButtonElement;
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
  private updateReadingDock!: ReturnType<typeof readingDock>;
  private pageInputEl!: HTMLInputElement;
  private pageTotalEl!: HTMLElement;
  private loupeEl!: HTMLElement;
  private loupeCanvasEl!: HTMLCanvasElement;
  private selPillEl!: HTMLElement;
  private selCopyBtn!: HTMLButtonElement;
  private selAnnBtn!: HTMLButtonElement;
  private selCiteBtn!: HTMLButtonElement;
  private selSrcBtn!: HTMLButtonElement;
  private ltBadgeEl!: HTMLElement;
  private pendingSelection: { text: string; page: number; xPt: number; yPt: number; wPt: number; hPt: number; anchorX: number; anchorY: number } | null = null;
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
    applyAppearanceToDocument(this.settings, this.shellEl);

    this.viewer = new PdfViewerController(this.bodyEl, document.getElementById('pdf-scroll')!, {
      onInverseSync: (p, x, y) => void this.handleInverseSync(p, x, y),
      onSyncBeam: pdfSyncBeam,
      onSyncCancel: () => this.syncVisuals?.postMessage({ type: 'cleared', id: this.syncId }),
      onPointToCite: (req) => this.triggerPointToCite(req),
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
        this.readerTools?.found(0);
        this.findStatusEl.textContent = '';
        this.findStatusEl.classList.remove('is-empty');
      },
      onReadingJump: () => this.reportReadingEvent('jump'),
      onHistoryChange: (canBack) => {
        this.navBackBtn.disabled = !canBack;
        this.navBackBtn.classList.toggle('pdf-toolbar-auto-hide', !canBack);
      },
      onOpenExternalUrl: (url) => { bridge.invoke('shell.openExternal', { url }).catch(() => {}); },
      onPageGeometryChange: (pageNum) => { this.repositionAnnotationBadgesForPage(pageNum); },
      onPagesRebuilt: () => { this.renderAnnotationBadges(); },
      getLang: () => this.lang,
      isOverlaySuppressed: () => this.marqueeArmed || this.loupeActive || this.viewer.isPointToCiteArmed(),
      isHoverPreviewEnabled: () => this.settings.pdfHoverPreviewEnabled !== false,
    });
    this.readerTools = new EditorPdfTools({
      viewer:this.viewer, scroll:document.getElementById('pdf-scroll')!, total:this.pageTotalEl,
      find:this.findBarEl, status:this.findStatusEl, lang:() => this.lang,
      source:() => this.displayedPdfPath || this.loadedPdfPath || this.currentPdfPath,
      prepare:() => {
        this.toggleFindBar(false);
        this.setPointToCiteArmed(false);
        this.hideSelectionPill();
        this.setLoupePinned(false);
        this.marqueeArmed = false;
        document.getElementById('pdf-scroll')?.classList.remove('marquee-active');
      },
    });
    this.navBackBtn.classList.add('pdf-toolbar-auto-hide');
    this.recompileBtn.classList.add('pdf-toolbar-auto-hide');
    this.annManager = new PdfAnnotationManager(() => this.syncAnnotationUi());
    this.applyPaperColor(this.settings.pdfPaperColor || 'white');
    this.viewer.setFitMode(this.settings.pdfFitMode || 'fitWidth');
    if (bridge.transport === 'webview2' && typeof BroadcastChannel !== 'undefined') {
      this.syncVisuals = new BroadcastChannel('texline.sync-visuals');
      this.syncVisuals.onmessage = ({ data }) => {
        if (data === 'hide' || data === 'show') {
          this.shellEl.classList.toggle('sync-hidden', data === 'hide');
          if (data === 'hide') this.clearAiInspection();
        }
        if (data?.type === 'cancel') {
          this.cancelledForward = Math.max(this.cancelledForward, data.id);
          if (data.id !== this.syncId) return;
        }
        if (data?.type === 'cancel' || data === 'hide') {
          this.pendingForwardSync = null;
          this.viewer.clearSyncBox();
        }
      };
      this.syncVisuals.postMessage('ready');
    }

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
    if (bridge.transport === 'webview2' || bridge.transport === 'webkit') {
      bridge.on('ipad.miss', () => { this.statusLeftEl.textContent = tr(this.lang, 'pdfNoSyncData'); });
      bridge.on('localAgent.activity', (ev) => this.handleAgentActivity(ev as unknown as AiPilotActivityEvent));
    }
    bridge.on('pdf.load', async (ev: { pdfPath: string; title?: string; syncMeta?: PdfSyncMetaPayload }) => {
      if (ev?.pdfPath) {
        if (ev.syncMeta !== undefined) this.syncMeta = ev.syncMeta;
        this.setStale(false);
        await this.loadPdf(ev.pdfPath, ev.title);
      }
    });
    bridge.on('pdf.restoreState', async (st: PdfSavedReadingState & { pdfPath?: string; onlyOnOpen?: boolean }) => {
      if (!st || (st.onlyOnOpen && this.loadedPdfPath && st.pdfPath &&
          this.viewer.isSameDocument(st.pdfPath, this.syncMeta?.logicalDocId))) return;
      if (!this.loadedPdfPath || this.viewer.getNumPages() === 0 || (st.pdfPath && st.pdfPath.toLowerCase() !== this.loadedPdfPath.toLowerCase())) {
        this.pendingRestoreState = st;
        return;
      }
      await this.applySavedReadingState(st);
    });
    bridge.on('pdf.stale', (ev: { stale?: boolean }) => this.setStale(Boolean(ev?.stale)));
    bridge.on('pdf.dockAction', (ev: { action?: string }) => {
      switch (ev?.action) {
        case 'prevPage': { const cur = this.viewer.getCurrentPageNumber(); if (cur > 1) this.viewer.goToPage(cur - 1); break; }
        case 'nextPage': { const cur = this.viewer.getCurrentPageNumber(); if (cur < this.viewer.getNumPages()) this.viewer.goToPage(cur + 1); break; }
        case 'zoomOut': this.viewer.zoomOut(); break;
        case 'zoomIn': this.viewer.zoomIn(); break;
        case 'toggleLightTable': this.toggleOnionDiff(); break;
        case 'toggleCiteMode': this.setPointToCiteArmed(!this.viewer.isPointToCiteArmed()); break;
      }
    });
    bridge.on('pdf.syncMeta', (meta: PdfSyncMetaPayload) => {
      if (!meta) return;
      // Only accept metadata matching the currently displayed PDF so switching editor tabs cannot hijack viewer actions
      const curLow = this.currentPdfPath.toLowerCase();
      if (meta.reloadPath && meta.logicalDocId && curLow && meta.reloadPath.toLowerCase() !== curLow &&
          this.viewer.isSameDocument(meta.reloadPath, meta.logicalDocId)) {
        this.syncMeta = meta;
        void this.loadPdf(meta.reloadPath);
        return;
      }
      const matchesCur = !curLow || !meta.isSyncDoc
        || (meta.localPdfPath && meta.localPdfPath.toLowerCase() === curLow)
        || (meta.syncPdfPath && meta.syncPdfPath.toLowerCase() === curLow);
      if (!matchesCur) return;
      this.syncMeta = meta;
      this.annManager?.setSyncContext(meta.docDir || '', meta.synctexPdfPath || '');
      this.updatePdfWatch();
      this.syncDockStatus();
    });
    bridge.on('pdf.externalChanged', (ev: { path?: string }) => {
      if (!ev?.path || !this.currentPdfPath) return;
      if (ev.path.toLowerCase() !== this.currentPdfPath.toLowerCase()) return;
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
    });
    bridge.on('pdf.citeResult', (res: PointToCiteResult) => this.handleCiteResult(res));
    bridge.on('pdf.highlightSync', (ev: { page: number; x: number; y: number; w: number; h: number; demoLoupe?: boolean; demoLoupeX?: number; demoLoupeY?: number; demoAnnNote?: { excerpt: string; comment: string; xFrac?: number; yFrac?: number } | false; demoLinkHover?: boolean | string; demoTextSelect?: boolean; demoGoPage?: number; demoClickLink?: string; demoGoBack?: boolean; demoFind?: string | false; demoPerfCmd?: 'stats' | 'jump' | 'zoom' | 'reload' | 'overlapZoom' | 'search' | 'dock'; query?: string; demoZoomScale?: number; demoReqId?: string; demoLightTable?: 'blink' | 'onion' | 'split' | 'off' | 'status'; demoSplitRatio?: number; armCite?: 'toggle' | boolean; demoArmCite?: boolean; demoPointToCite?: { page?: number; xFrac?: number; yFrac?: number; destName?: string } }) => {
      if (ev?.demoLightTable) {
        if (ev.demoLightTable === 'blink') this.viewer.setBlinkMode(true);
        else if (ev.demoLightTable === 'onion') this.viewer.setOnionDiffMode(true);
        else if (ev.demoLightTable === 'split') this.viewer.setSplitCompareMode(true, ev.demoSplitRatio ?? 0.5);
        else if (ev.demoLightTable === 'off') { this.blinkKeyHeld = false; this.viewer.setBlinkMode(false); this.viewer.setOnionDiffMode(false); this.viewer.setSplitCompareMode(false); }
        this.syncLightTableBadge();
        const onionEl = document.querySelector<HTMLCanvasElement>('.pdf-onion-overlay');
        bridge.invoke('window.pdfReportState', {
          verifyKind: 'lightTable',
          reqId: ev.demoReqId || '',
          mode: ev.demoLightTable,
          hasPrevBuild: this.viewer.hasPreviousBuild(),
          blinkActive: this.viewer.isBlinkActive(),
          onionActive: this.viewer.isOnionDiffActive(),
          splitActive: this.viewer.isSplitCompareActive(),
          delta: this.viewer.getOpticalBuildDelta(),
          blinkOverlays: document.querySelectorAll('.pdf-lighttable-overlay').length,
          onionOverlays: document.querySelectorAll('.pdf-onion-overlay').length,
          splitOverlays: document.querySelectorAll('.pdf-split-prev-canvas').length,
          onionFilter: onionEl ? window.getComputedStyle(onionEl).filter : '',
          badgeVisible: this.ltBadgeEl.classList.contains('visible'),
          badgeText: this.ltBadgeEl.textContent || '',
          badgeTop: Math.round(this.ltBadgeEl.getBoundingClientRect().top),
          paperColor: this.settings.pdfPaperColor || 'white',
        }).catch(() => {});
        return;
      }
      if (ev?.armCite !== undefined) {
        const next = ev.armCite === 'toggle' ? !this.viewer.isPointToCiteArmed() : Boolean(ev.armCite);
        this.setPointToCiteArmed(next);
        return;
      }
      if (ev?.demoArmCite !== undefined) {
        this.setPointToCiteArmed(Boolean(ev.demoArmCite));
        bridge.invoke('window.pdfReportState', {
          verifyKind: 'armCite',
          reqId: ev.demoReqId || '',
          armed: this.viewer.isPointToCiteArmed(),
          badgeVisible: this.ltBadgeEl.classList.contains('visible'),
          badgeText: this.ltBadgeEl.textContent || '',
        }).catch(() => {});
        return;
      }
      if (ev?.demoPointToCite) {
        const p = ev.demoPointToCite.page || this.viewer.getCurrentPageNumber() || 1;
        const wrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${p}"]`);
        if (wrap) {
          const r = wrap.getBoundingClientRect();
          const sc = this.viewer.getPageMeta(p)?.scale || (r.width / 595.28);
          const cx = r.left + r.width * (ev.demoPointToCite.xFrac ?? 0.45);
          const cy = r.top + r.height * (ev.demoPointToCite.yFrac ?? 0.42);
          this.triggerPointToCite({
            page: p,
            xPt: (cx - r.left) / sc,
            yPt: (cy - r.top) / sc,
            clientX: cx,
            clientY: cy,
            destName: ev.demoPointToCite.destName,
          });
        }
        return;
      }
      if (ev?.demoPerfCmd) {
        let geometry: unknown, lookup: unknown;
        void (async () => {
          const t0 = performance.now();
          let errMsg = '';
          try {
            if (ev.demoPerfCmd === 'search') {
              lookup = await this.viewer.findText(ev.query || '');
            } else if (ev.demoPerfCmd === 'dock') {
              this.pageInputEl.focus({ preventScroll: true });
              geometry = [this.pageInputEl, this.pageTotalEl, this.zoomLabelEl, document.getElementById('btn-pdf-zoom-in')!].map(el => {
                const { top, height } = el.getBoundingClientRect();
                const { fontSize, lineHeight } = getComputedStyle(el);
                return { id: el.id, center: top + height / 2, fontSize, lineHeight };
              });
            } else if (ev.demoPerfCmd === 'jump' && ev.demoGoPage) {
              this.viewer.goToPage(ev.demoGoPage, true);
              await this.viewer.ensureVisibleWindowHydrated();
            } else if (ev.demoPerfCmd === 'zoom' && ev.demoZoomScale) {
              await this.viewer.setZoom(ev.demoZoomScale);
            } else if (ev.demoPerfCmd === 'reload' && this.currentPdfPath) {
              await this.viewer.loadPdf(this.currentPdfPath, { opticalReveal: false });
            } else if (ev.demoPerfCmd === 'overlapZoom') {
              // Fire two rapid overlapping zoom requests to verify hydration queue drains the newest token cleanly
              const p1 = this.viewer.setZoom(1.1);
              const p2 = this.viewer.setZoom(1.42);
              await Promise.all([p1, p2]);
            } else {
              await this.viewer.ensureVisibleWindowHydrated();
            }
          } catch (err) {
            errMsg = String(err);
          }
          const stats = this.viewer.getPerfStats();
          bridge.invoke('window.pdfReportState', {
            verifyKind: 'pdfPerf', geometry, lookup,
            reqId: ev.demoReqId || '',
            cmd: ev.demoPerfCmd,
            elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
            currentPage: this.viewer.getCurrentPageNumber(),
            errMsg,
            ...stats,
          }).catch(() => {});
        })();
        return;
      }
      if (ev?.demoFind !== undefined) {
        if (ev.demoFind === false) {
          this.toggleFindBar(false);
          bridge.invoke('window.pdfReportState', { verifyKind: 'pdfFindClear', hitsLeft: document.querySelectorAll('.pdf-find-hit').length }).catch(() => {});
          return;
        }
        this.toggleFindBar(true);
        this.findInputEl.value = ev.demoFind;
        void this.viewer.findText(ev.demoFind, 1).then((r) => {
          this.findStatusEl.textContent = r.matches > 0
            ? (tr(this.lang, 'pdfWin.p', { currentIdx: r.currentIdx, matches: r.matches, currentPage: r.currentPage }))
            : tr(this.lang, 'findNoMatch');
          bridge.invoke('window.pdfReportState', {
            verifyKind: 'pdfFind', ...r, hitsCount: document.querySelectorAll('.pdf-find-hit').length,
          }).catch(() => {});
        });
        return;
      }
      if (ev?.demoGoPage) { this.viewer.goToPage(ev.demoGoPage, true); return; }
      if (ev?.demoClickLink) {
        const beforePage = this.viewer.getCurrentPageNumber();
        const clicked = this.viewer.demoClickLink(ev.demoClickLink);
        window.setTimeout(() => {
          bridge.invoke('window.pdfReportState', { verifyKind: 'linkJump', clicked, beforePage, afterPage: this.viewer.getCurrentPageNumber(), navBackDisabled: this.navBackBtn.disabled }).catch(() => {});
        }, 580);
        return;
      }
      if (ev?.demoGoBack) {
        const ok = this.viewer.goBack();
        window.setTimeout(() => {
          bridge.invoke('window.pdfReportState', { verifyKind: 'linkBack', ok, afterPage: this.viewer.getCurrentPageNumber(), navBackDisabled: this.navBackBtn.disabled }).catch(() => {});
        }, 580);
        return;
      }
      if (ev?.demoLinkHover !== undefined) {
        if (ev.demoLinkHover === false) { this.viewer.hideLinkPreview(); return; }
        void this.viewer.demoHoverLink(typeof ev.demoLinkHover === 'string' ? ev.demoLinkHover : 'equation').then((r) => {
          const spans = document.querySelectorAll('.pdf-text-layer span').length;
          bridge.invoke('window.pdfReportState', { verifyKind: 'linkHover', hint: ev.demoLinkHover, ...r, textLayerSpans: spans }).catch(() => {});
        });
        return;
      }
      if (ev?.demoTextSelect !== undefined) {
        if (!ev.demoTextSelect) { window.getSelection()?.removeAllRanges(); this.hideSelectionPill(); return; }
        const curPage = this.viewer.getCurrentPageNumber() || 1;
        const pageWrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${curPage}"]`) || document.querySelector<HTMLElement>('.pdf-page-wrap');
        const spans = Array.from((pageWrap || document).querySelectorAll<HTMLElement>('.pdf-text-layer span')).filter((s) => (s.textContent || '').trim().length >= 4);
        const startIdx = spans.findIndex((s) => /established|spectral|sharp|community|拉普拉斯|算子|Ihara/i.test(s.textContent || ''));
        const idx = startIdx >= 0 ? startIdx : Math.min(1, spans.length - 1);
        const firstSpan = spans[idx];
        const endSpan = spans[Math.min(spans.length - 1, idx + 1)] || firstSpan;
        if (firstSpan) {
          const range = document.createRange();
          range.setStartBefore(firstSpan);
          range.setEndAfter(endSpan);
          const sel = window.getSelection();
          if (sel) { sel.removeAllRanges(); sel.addRange(range); this.inspectTextSelection(); }
        }
        bridge.invoke('window.pdfReportState', {
          verifyKind: 'textSelect',
          textLayerSpans: document.querySelectorAll('.pdf-text-layer span').length,
          selPillVisible: this.selPillEl.classList.contains('visible'),
          selectedText: this.pendingSelection?.text || '',
        }).catch(() => {});
        return;
      }
      if (ev?.page) {
        if (this.loadingPdf) this.pendingForwardSync = ev;
        else void this.showForwardSync(ev);
      }
      if (ev?.demoLoupe === true) {
        window.setTimeout(() => {
          const wrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ev.page || 1}"]`);
          if (!wrap) return;
          const r = wrap.getBoundingClientRect();
          this.setLoupePinned(true); this.updateLoupeAt(r.left + r.width * (ev.demoLoupeX ?? 0.49), r.top + r.height * (ev.demoLoupeY ?? 0.395));
        }, 160);
      } else if (ev?.demoLoupe === false) { this.setLoupePinned(false); this.hideLoupe(); }
      if (ev?.demoAnnNote) {
        const note = ev.demoAnnNote;
        window.setTimeout(() => {
          const wrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ev.page || 1}"]`);
          if (!wrap) return;
          const r = wrap.getBoundingClientRect();
          const ax = r.left + r.width * (note.xFrac ?? 0.34);
          const ay = r.top + r.height * (note.yFrac ?? 0.36);
          this.annManager.openComposerPopover({
            anchorX: ax, anchorY: ay, page: ev.page || 1,
            xPt: 110, yPt: 260, wPt: 180, hPt: 24, excerpt: note.excerpt,
          });
          const ta = document.querySelector<HTMLTextAreaElement>('#ann-ta');
          if (ta) ta.value = note.comment;
        }, 160);
      } else if (ev?.demoAnnNote === false) {
        this.annManager.closeComposerPopover(false);
      }
    });
    bridge.on('compile.state', (ev: { compiling: boolean; phase?: string }) => {
      this.isCompiling = Boolean(ev?.compiling);
      this.recompileBtn.classList.toggle('is-compiling', this.isCompiling);
      this.recompileBtn.innerHTML = this.isCompiling ? PDF_ICONS.stop : PDF_ICONS.refresh;
      this.recompileBtn.title = tr(this.lang, this.isCompiling ? 'stopTitle' : 'pdfRecompileTitle');
      this.recompileBtn.setAttribute('aria-label', this.recompileBtn.title);
      this.syncDockStatus(ev?.phase);
      if (!this.isCompiling && this.pendingExternalReload) void this.replayPendingExternalReload();
    });
    bridge.on('settings.updated', (next: Partial<AppSettings>) => {
      const prevLang = this.settings.language;
      const prevFit = this.settings.pdfFitMode;
      this.settings = { ...this.settings, ...next };
      this.applyPaperColor(this.settings.pdfPaperColor || 'white');
      this.shellEl.classList.toggle('reduce-motion', this.settings.reduceMotion);
      document.documentElement.classList.toggle('reduce-motion', this.settings.reduceMotion);
      applyAppearanceToDocument(this.settings, this.shellEl);
      if (this.settings.pdfHoverPreviewEnabled === false) this.viewer.hideLinkPreview();
      if (next.pdfFitMode && next.pdfFitMode !== prevFit) void this.viewer.setFitMode(next.pdfFitMode);
      if (prevLang !== this.settings.language) this.applyLanguageUi();
    });

    if (init.pendingPdfRestore) this.pendingRestoreState = init.pendingPdfRestore as PdfSavedReadingState;
    if (init.pendingPdfSyncMeta) this.syncMeta = init.pendingPdfSyncMeta;
    if (init.activePdfPath) await this.loadPdf(init.activePdfPath, init.activePdfTitle, init.pendingForwardSync);
    else this.viewer.clear();
  }

  private async replayPendingExternalReload(): Promise<void> {
    this.pendingExternalReload = false;
    if (!this.currentPdfPath || this.isCompiling || this.annManager.getViewMode() === 'annotated') return;
    const targetPath = this.currentPdfPath;
    const seq = this.loadSeq, view = ++this.annViewSeq;
    const ok = await this.viewer.loadPdf(targetPath);
    if (ok && seq === this.loadSeq && view === this.annViewSeq && targetPath === this.currentPdfPath) {
      this.lastLoadAt = Date.now();
      this.statusLeftEl.textContent = tr(this.lang, 'pdfPane.updated');
      window.setTimeout(() => this.syncDockStatus(), 1800);
    }
  }

  private updatePdfWatch(): void {
    if (!bridge.isNative || !this.currentPdfPath) {
      bridge.invoke('pdf.watch', { path: '' }).catch(() => {});
      return;
    }
    const isSync = Boolean(this.syncMeta?.isSyncDoc);
    bridge.invoke('pdf.watch', { path: this.currentPdfPath, isSync }).catch(() => {});
  }

  private async showForwardSync({ page, x, y, w, h, syncId }: NonNullable<AppInitPayload['pendingForwardSync']> & { syncId?: number }): Promise<void> {
    this.pendingForwardSync = null;
    if (syncId && syncId <= this.cancelledForward) return;
    // Retire the old marker under its own ID before registering a new one.
    this.viewer.clearSyncBox();
    this.syncId = syncId ?? 0;
    if (await this.viewer.highlightSyncBox(page, x, y, w, h, true, 'forward') && syncId) {
      this.syncVisuals?.postMessage({ type: 'registered', id: syncId });
    }
  }

  private async handleInverseSync(page: number, xPt: number, yPt: number): Promise<void> {
    if (!this.currentPdfPath) return;
    this.reportReadingEvent('sync');
    this.pendingForwardSync = null;
    const current = this.viewer.beginInverseSync();
    // Negative IDs keep inverse clicks distinct from editor-originated jumps.
    this.syncId = --this.inverseId;
    this.syncVisuals?.postMessage({ type: 'inverse', id: this.syncId });
    const fbDir = this.syncMeta?.docDir || '';
    let res = await bridge.invoke<{ routed?: boolean; ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', { pdfPath: this.currentPdfPath, page, x: xPt, y: yPt, fallbackDocDir: fbDir });
    if (!current()) return;
    if (!res?.routed && (!res?.ok || !res.line) && this.syncMeta?.synctexPdfPath && this.syncMeta.synctexPdfPath.toLowerCase() !== this.currentPdfPath.toLowerCase()) {
      res = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', { pdfPath: this.syncMeta.synctexPdfPath, page, x: xPt, y: yPt, fallbackDocDir: fbDir });
      if (!current()) return;
    }
    if (res?.routed || (res?.ok && res.line)) {
      void this.viewer.highlightSyncBox(page, xPt, yPt, 0, 0, false, 'inverse');
      if (!res.routed) await bridge.invoke('window.editorInverseSync', { file: res.file || '', line: res.line, col: res.col || 0, syncId: this.syncId });
    } else this.statusLeftEl.textContent = tr(this.lang, 'pdfNoSyncData');
  }

  private applyPaperColor(color: PdfPaperColor): void {
    this.viewer.setPaperColor(color);
    // On Apple the native interface owns the dock and title bar. Paper only tints page content.
    this.shellEl.classList.toggle(nativeMode() ? 'pdf-paper-night' : 'pdf-night-mode', color === 'night');
  }
  private setStale(stale: boolean): void {
    this.isStale = stale;
    this.syncDockStatus();
  }
  private syncDockStatus(phase?: string): void {
    const showStale = this.isStale && !this.isCompiling;
    this.stalePillBtn.classList.toggle('visible', showStale);
    this.stalePillBtn.closest('.pdf-float-dock')?.classList.toggle('is-stale', showStale);
    this.recompileBtn.classList.toggle('pdf-toolbar-auto-hide', !showStale && !this.isCompiling);
    this.statusLeftEl.classList.toggle('hidden', showStale);
    if (this.isCompiling) {
      const en = this.lang === 'en';
      this.statusLeftEl.textContent = phase === 'bibtex' ? (tr(en ? 'en' : 'zh', 'pdfWin.bibtex'))
        : phase === 'biber' ? (tr(en ? 'en' : 'zh', 'pdfWin.biber'))
        : phase && phase.startsWith('tex') && phase !== 'tex1' ? (tr(en ? 'en' : 'zh', 'pdfPane.pass', { v0: phase.slice(3) }))
        : tr(this.lang, 'pdfCompiling');
    } else if (!showStale) this.statusLeftEl.textContent = this.currentPdfPath ? tr(this.lang, 'pdfSynced') : '';
  }
  private reportReadingEvent(readingEvent: 'jump' | 'sync' | 'back' | 'forward'): void {
    const pdfCenter = this.viewer.getReadingCenter();
    if (!this.loadedPdfPath || !pdfCenter) return;
    void bridge.invoke('window.pdfReportState', { pdfPath: this.loadedPdfPath, pdfCenter, readingEvent }).catch(() => {});
  }

  private scheduleReportReadingState(): void {
    if (!this.loadedPdfPath || this.viewer.getNumPages() <= 0) return;
    const snapPdfPath = this.loadedPdfPath;
    if (this.stateReportTimer) window.clearTimeout(this.stateReportTimer);
    this.stateReportTimer = window.setTimeout(() => {
      this.stateReportTimer = null;
      if (this.loadedPdfPath !== snapPdfPath || this.viewer.getNumPages() <= 0) return;
      bridge.invoke('window.pdfReportState', {
        pdfPath: snapPdfPath,
        totalPages: this.viewer.getNumPages(), pdfPage: this.viewer.getCurrentPageNumber(), pdfScrollTop: Math.round(this.viewer.getScrollTop()),
        pdfFitMode: this.viewer.getFitMode(), pdfScale: Math.round(this.viewer.getActiveScale() * 1000) / 1000,
        pdfCenter: this.viewer.getReadingCenter(),
        pdfPaperColor: this.settings.pdfPaperColor || 'white',
      }).catch(() => {});
    }, 450);
  }
  private async applySavedReadingState(st: PdfSavedReadingState): Promise<void> {
    const center = readingCenter(st.pdfCenter);
    if (center) {
      await this.viewer.restoreReadingCenter(center);
      this.reportReadingEvent('sync');
      return;
    }
    if (st.pdfPaperColor && (st.pdfPaperColor === 'white' || st.pdfPaperColor === 'warm' || st.pdfPaperColor === 'cool' || st.pdfPaperColor === 'sage' || st.pdfPaperColor === 'night')) {
      this.settings.pdfPaperColor = st.pdfPaperColor;
      this.applyPaperColor(st.pdfPaperColor);
    }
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
        <span class="pdf-find-status" id="pdf-find-status" aria-live="polite"></span>
        <button class="pdf-find-go" id="pdf-find-go">查找</button>
        <button class="pdf-dock-btn" id="pdf-find-close">${PDF_ICONS.close}</button>
      </div>
      <main class="pdf-window-body tint-white" id="pdf-window-body">
        <div class="pdf-pane-primary" id="pdf-pane-primary"><div class="pdf-scroll" id="pdf-scroll"></div></div>
        <div class="pdf-lt-badge" id="pdf-lt-badge" aria-live="polite"></div>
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
      <div class="pdf-sel-pill" id="pdf-sel-pill" role="toolbar">
        <button type="button" class="pdf-sel-btn" id="btn-sel-copy">复制</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="btn-sel-ann">批注</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="btn-sel-cite">引用</button>
        <span class="pdf-sel-sep" aria-hidden="true"></span>
        <button type="button" class="pdf-sel-btn" id="btn-sel-src">源码</button>
      </div>
      <div class="popover" id="popover-view"></div><div class="popover" id="popover-more"></div>
    </div>`;
    const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    this.shellEl = $('shell'); this.bodyEl = $('pdf-window-body'); this.titleNameEl = $('pdf-title-name');
    this.navBackBtn = $('btn-nav-back') as HTMLButtonElement; this.navBackBtn.disabled = true;
    this.maxBtn = $('win-max'); this.loupeBtn = $('btn-pdf-loupe'); this.recompileBtn = $('btn-pdf-recompile');
    this.moreBtn = $('btn-more-menu'); this.stalePillBtn = $('pdf-stale-pill'); this.annSegEl = $('pdf-ann-seg');
    this.annOrigBtn = $('btn-ann-orig'); this.annViewBtn = $('btn-ann-view'); this.findBarEl = $('pdf-find-bar');
    this.findInputEl = $('pdf-find-input'); this.findStatusEl = $('pdf-find-status'); this.statusLeftEl = $('pdf-status-left');
    this.zoomLabelEl = $('pdf-zoom-label'); this.prevPageBtn = $('btn-pdf-prev'); this.nextPageBtn = $('btn-pdf-next');
    this.updateReadingDock = readingDock($('pdf-float-dock'), n => this.viewer.goToPage(n));
    this.pageInputEl = $('pdf-page-input'); this.pageTotalEl = $('pdf-page-total');
    this.loupeEl = $('pdf-loupe'); this.loupeCanvasEl = $('pdf-loupe-canvas');
    this.ltBadgeEl = $('pdf-lt-badge');
    this.selPillEl = $('pdf-sel-pill'); this.selCopyBtn = $('btn-sel-copy'); this.selAnnBtn = $('btn-sel-ann'); this.selCiteBtn = $('btn-sel-cite'); this.selSrcBtn = $('btn-sel-src');
    this.viewPopover = $('popover-view'); this.morePopover = $('popover-more');
  }

  private applyLanguageUi(): void {
    this.readerTools?.localize();
    const l = this.lang;
    setCurrentLang(l);
    applyI18nToDom(document, l);
    const src = document.getElementById('btn-to-source')!;
    document.getElementById('pdf-src-lbl')!.textContent = tr(l, 'pdfSourceBtn');
    src.title = tr(l, 'pdfSourceTitle');
    document.getElementById('btn-nav-back')!.title = tr(l, 'pdfBackTitle');
    document.getElementById('pdf-view-lbl')!.textContent = tr(l, 'pdfViewBtn');
    document.getElementById('btn-pdf-find')!.title = tr(l, 'pdfFindTitle');
    this.annOrigBtn.textContent = tr(l, 'pdfOrig'); this.annViewBtn.textContent = tr(l, 'pdfAnnotated');
    this.stalePillBtn.textContent = tr(l, 'pdfWin.typeset'); this.stalePillBtn.title = tr(l, 'pdfStalePill');
    this.loupeBtn.title = tr(l, 'pdfLoupeTitle'); this.loupeBtn.setAttribute('aria-label', this.loupeBtn.title);
    this.recompileBtn.title = tr(l, this.isCompiling ? 'stopTitle' : 'pdfRecompileTitle'); this.recompileBtn.setAttribute('aria-label', this.recompileBtn.title);
    this.moreBtn.title = tr(l, 'menuMoreTitle'); this.moreBtn.setAttribute('aria-label', this.moreBtn.title);
    this.findInputEl.placeholder = tr(l, 'pdfFindPlaceholder'); document.getElementById('pdf-find-go')!.textContent = tr(l, 'pdfFindGo');
    this.prevPageBtn.title = tr(l, 'pdfPane.previousPage');
    this.nextPageBtn.title = tr(l, 'pdfPane.nextPage');
    this.zoomLabelEl.title = tr(l, 'pdfPane.toggleFitWidth100');
    document.getElementById('btn-pdf-zoom-out')!.title = tr(l, 'pdfZoomOut'); document.getElementById('btn-pdf-zoom-in')!.title = tr(l, 'pdfZoomIn');
    this.pageInputEl.title = tr(l, 'pdfPageInputTitle');
    this.selCopyBtn.textContent = tr(l, 'ctxCopy');
    this.selAnnBtn.textContent = tr(l, 'pdfPane.annotate');
    this.selCiteBtn.textContent = tr(l, 'pdfPane.cite');
    this.selSrcBtn.textContent = tr(l, 'pdfSourceBtn');
    document.getElementById('pdf-float-dock')?.setAttribute('aria-label', tr(l, 'pdfPane.pdfControls'));
    this.syncDockStatus();
    this.syncLightTableBadge();
  }

  private isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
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

  private clearAiInspection(): void {
    if (this.aiInspectionTimer !== null) {
      window.clearTimeout(this.aiInspectionTimer);
      this.aiInspectionTimer = null;
    }
    this.aiInspection = null;
    this.viewer?.clearAiInspectionReticle();
    this.syncLightTableBadge();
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

  private handleAgentActivity(ev: AiPilotActivityEvent): void {
    if (!ev || ev.silent) return;
    if (this.shellEl.classList.contains('sync-hidden')) {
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
          this.syncLightTableBadge();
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
    this.syncLightTableBadge();
    this.armAiInspectionTimeout(6000);
  }

  private renderAiInspectionBadge(): void {
    const info = this.aiInspection;
    if (!info || !this.ltBadgeEl) return;
    this.ltBadgeEl.classList.remove('visible', 'is-blink', 'is-onion', 'is-split', 'is-cite', 'is-whisper', 'is-ai-pilot');
    this.ltBadgeEl.innerHTML = '';
    this.ltBadgeEl.removeAttribute('title');
    this.ltBadgeEl.classList.add('visible', 'is-ai-pilot');
    this.ltBadgeEl.dataset.phase = info.phase;

    const needle = document.createElement('span');
    needle.className = 'pdf-lt-ai-needle';
    needle.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'pdf-lt-meta pdf-lt-ai-label';
    label.textContent = info.clientName;

    const sep = document.createElement('span');
    sep.className = 'pdf-lt-ai-sep';
    sep.setAttribute('aria-hidden', 'true');

    const takeoverBtn = document.createElement('button');
    takeoverBtn.type = 'button';
    takeoverBtn.className = 'pdf-lt-action pdf-lt-ai-takeover';
    takeoverBtn.textContent = tr(this.lang, 'aiPilot.takeover' as MessageKey);
    takeoverBtn.onclick = (ev) => {
      ev.stopPropagation();
      this.yieldAiPilot('pdf-esc');
    };

    this.ltBadgeEl.append(needle, label, sep, takeoverBtn);
  }

  private syncLightTableBadge(): void {
    if (!this.ltBadgeEl || !this.viewer) return;
    this.ltBadgeEl.classList.remove('is-ai-pilot');
    delete this.ltBadgeEl.dataset.phase;
    const delta = this.viewer.getOpticalBuildDelta();
    const mode = this.viewer.isBlinkActive() ? 'blink'
      : this.viewer.isSplitCompareActive() ? 'split'
      : this.viewer.isOnionDiffActive() ? 'onion'
      : this.viewer.isPointToCiteArmed() ? 'cite'
      : 'none';
    if (mode === 'none' && this.aiInspection && !this.shellEl.classList.contains('sync-hidden')) {
      this.renderAiInspectionBadge();
      return;
    }
    const finalMode = mode !== 'none' ? mode : (this.reflowWhisperActive ? 'reflowWhisper' : 'none');
    renderLightTableCapsule(this.ltBadgeEl, {
      mode: finalMode,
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

  private setPointToCiteArmed(armed: boolean): void {
    if (armed) {
      this.clearReflowWhisper();
      if (this.marqueeArmed) {
        this.marqueeArmed = false;
        document.getElementById('pdf-scroll')?.classList.remove('marquee-active');
      }
      if (this.loupePinned) this.setLoupePinned(false);
      this.hideSelectionPill();
      closeCiteCandidatePicker(this.bodyEl);
    }
    this.viewer.setPointToCiteArmed(armed);
    this.syncLightTableBadge();
  }

  private toggleOnionDiff(): void {
    this.clearReflowWhisper();
    if (this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive()) {
      this.viewer.setOnionDiffMode(false);
      this.viewer.setSplitCompareMode(false);
      this.syncLightTableBadge();
      return;
    }
    if (!this.viewer.hasPreviousBuild()) {
      showCiteFeedbackPill(this.bodyEl, window.innerWidth * 0.5, 76, tr(this.lang, 'pdfPane.compileAgainToCompare'), true);
      return;
    }
    if (this.viewer.hasOpticalReflow()) this.viewer.setSplitCompareMode(true, 0.5);
    else this.viewer.setOnionDiffMode(true);
    this.syncLightTableBadge();
  }

  private triggerPointToCite(req: CiteClickRequest): void {
    if (!this.currentPdfPath) return;
    const meta = this.viewer.getPageMeta(req.page);
    if (meta) {
      const wr = meta.wrap.getBoundingClientRect();
      showCiteTargetRipple(meta.wrap, req.clientX - wr.left, req.clientY - wr.top);
    }
    this.dispatchCiteRequest({
      reqId: `cite-${++this.citeReqSeq}-${Date.now()}`,
      pdfPath: this.currentPdfPath,
      synctexPdfPath: this.syncMeta?.synctexPdfPath || undefined,
      docDir: this.syncMeta?.docDir || undefined,
      ...req,
    });
  }

  private dispatchCiteRequest(payload: PointToCitePayload): void {
    this.pendingCiteReqs.set(payload.reqId, payload);
    if (this.pendingCiteReqs.size > 24) {
      const oldest = this.pendingCiteReqs.keys().next().value;
      if (oldest) this.pendingCiteReqs.delete(oldest);
    }
    bridge.invoke('window.editorPointToCite', payload as unknown as Record<string, unknown>).catch(() => {
      this.pendingCiteReqs.delete(payload.reqId);
    });
  }

  private handleCiteResult(res: PointToCiteResult): void {
    if (!res) return;
    const req = res.reqId ? this.pendingCiteReqs.get(res.reqId) : undefined;
    if (res.reqId) this.pendingCiteReqs.delete(res.reqId);
    const cx = req?.clientX ?? window.innerWidth * 0.5;
    const cy = req?.clientY ?? window.innerHeight * 0.35;
    const en = this.lang === 'en';
    if (res.status === 'inserted') {
      if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
      const inserted = res.insertText || res.key || '';
      showCiteFeedbackPill(this.bodyEl, cx, cy, tr(en ? 'en' : 'zh', 'pdfPane.inserted'), false, inserted);
      return;
    }
    if (res.status === 'ambiguous' && res.candidates && res.candidates.length > 0) {
      showCiteCandidatePicker(this.bodyEl, cx, cy, res.candidates, this.lang, (cand) => {
        const base = req || {
          reqId: '', pdfPath: this.currentPdfPath, synctexPdfPath: this.syncMeta?.synctexPdfPath || undefined,
          docDir: this.syncMeta?.docDir || undefined, page: this.viewer.getCurrentPageNumber() || 1,
          xPt: 0, yPt: 0, clientX: cx, clientY: cy,
        };
        this.dispatchCiteRequest({
          ...base,
          reqId: `cite-${++this.citeReqSeq}-${Date.now()}`,
          pickedKey: cand.key,
          pickedKind: cand.kind,
        });
      });
      return;
    }
    showCiteFeedbackPill(this.bodyEl, cx, cy, res.message || (tr(en ? 'en' : 'zh', 'app.noFoundHere')), true);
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
    const scrollEl = document.getElementById('pdf-scroll');
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const ancEl = anc.nodeType === Node.ELEMENT_NODE ? (anc as HTMLElement) : anc.parentElement;
    if (!scrollEl || !ancEl || !scrollEl.contains(ancEl)) { this.hideSelectionPill(); return; }
    const wrap = ancEl.closest<HTMLElement>('.pdf-page-wrap');
    if (!wrap) { this.hideSelectionPill(); return; }
    const rect = range.getBoundingClientRect();
    if (rect.width < 2 && rect.height < 2) { this.hideSelectionPill(); return; }

    const page = parseInt(wrap.dataset.page || '1', 10);
    const meta = this.viewer.getPageMeta(page);
    const wrapR = wrap.getBoundingClientRect();
    const scale = meta?.scale || (wrapR.width / 595.28);
    const xPt = Math.max(0, (rect.left - wrapR.left) / scale);
    const yPt = Math.max(0, (rect.top - wrapR.top) / scale);
    const wPt = Math.max(10, rect.width / scale);
    const hPt = Math.max(10, rect.height / scale);
    this.pendingSelection = { text, page, xPt, yPt, wPt, hPt, anchorX: rect.left + rect.width / 2, anchorY: rect.bottom + 8 };

    this.selPillEl.classList.add('visible');
    const pw = this.selPillEl.offsetWidth || 168, ph = this.selPillEl.offsetHeight || 32;
    const left = Math.max(10, Math.min(window.innerWidth - pw - 10, rect.left + rect.width / 2 - pw / 2));
    const preferTop = rect.top - ph - 10 >= 52 ? rect.top - ph - 10 : rect.bottom + 10;
    const top = Math.max(52, Math.min(window.innerHeight - ph - 64, preferTop));
    this.selPillEl.style.left = `${Math.round(left)}px`;
    this.selPillEl.style.top = `${Math.round(top)}px`;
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
    if (pinned) { this.viewer.hideLinkPreview(); this.hideSelectionPill(); }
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
      bridge.invoke('settings.save', { __patch: { pdfFitMode: next } }).catch(() => {
        this.statusLeftEl.textContent = tr(this.lang, 'pdfWin.settingsSaveFailed');
      });
    };
    this.loupeBtn.onclick = () => this.setLoupePinned(!this.loupePinned);
    this.bodyEl.addEventListener('mousemove', (e) => { this.lastPointerX = e.clientX; this.lastPointerY = e.clientY; this.lastPointerOverPdf = true; if (this.loupeActive) this.updateLoupeAt(e.clientX, e.clientY); });
    this.bodyEl.addEventListener('mouseleave', () => { this.lastPointerOverPdf = false; this.hideLoupe(); });
    const triggerCompile = () => bridge.invoke(this.isCompiling ? 'tex.stop' : 'window.requestCompile').catch(() => {});
    this.recompileBtn.onclick = triggerCompile; this.stalePillBtn.onclick = triggerCompile;
    this.moreBtn.onclick = (e) => { e.stopPropagation(); this.openMoreMenu(e.currentTarget as HTMLElement); };

    this.annOrigBtn.onclick = () => void this.showPdfVersion(false);
    this.annViewBtn.onclick = () => void this.showPdfVersion(true);

    const scrollEl = document.getElementById('pdf-scroll')!;
    scrollEl.addEventListener('scroll', () => this.hideSelectionPill(), { passive: true });
    scrollEl.addEventListener('mouseup', () => {
      if (this.marqueeArmed || this.mouseTool === 'grab' || this.loupeActive) return;
      window.requestAnimationFrame(() => this.inspectTextSelection());
    });
    scrollEl.addEventListener('dblclick', () => {
      if (this.marqueeArmed || this.mouseTool === 'grab' || this.loupeActive) return;
      window.requestAnimationFrame(() => this.inspectTextSelection());
    });
    this.selPillEl.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
    this.selCopyBtn.onclick = async () => {
      const p = this.pendingSelection; if (!p) return;
      try { await navigator.clipboard.writeText(p.text); } catch { /* ignore */ }
      this.hideSelectionPill();
      window.getSelection()?.removeAllRanges();
      if (!this.isCompiling && !this.isStale) {
        this.statusLeftEl.textContent = tr(this.lang, 'pdfPane.copied');
        window.setTimeout(() => this.syncDockStatus(), 1400);
      }
    };
    this.selAnnBtn.onclick = () => {
      const p = this.pendingSelection; if (!p) return;
      this.hideSelectionPill();
      window.getSelection()?.removeAllRanges();
      this.annManager.openComposerPopover({
        anchorX: p.anchorX, anchorY: p.anchorY, page: p.page,
        xPt: p.xPt, yPt: p.yPt, wPt: p.wPt, hPt: p.hPt,
        excerpt: p.text.slice(0, 180),
      });
    };
    this.selCiteBtn.onclick = () => {
      const p = this.pendingSelection; if (!p) return;
      this.hideSelectionPill();
      window.getSelection()?.removeAllRanges();
      const wrap = document.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${p.page}"]`);
      const wr = wrap?.getBoundingClientRect();
      const sc = this.viewer.getPageMeta(p.page)?.scale || (wr ? wr.width / 595.28 : 1);
      const xPt = p.xPt + p.wPt * 0.5;
      const yPt = p.yPt + p.hPt * 0.5;
      this.triggerPointToCite({
        page: p.page,
        xPt,
        yPt,
        clientX: wr ? wr.left + xPt * sc : p.anchorX,
        clientY: wr ? wr.top + yPt * sc : p.anchorY,
      });
    };
    this.selSrcBtn.onclick = () => {
      const p = this.pendingSelection; if (!p) return;
      this.hideSelectionPill();
      window.getSelection()?.removeAllRanges();
      void this.handleInverseSync(p.page, p.xPt + p.wPt / 2, p.yPt + p.hPt / 2);
    };
    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) this.hideSelectionPill();
    });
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
      m.rectEl.remove(); const scale = this.viewer.getPageMeta(m.page)?.scale || (r.width / 595.28);
      this.annManager.openComposerPopover({ anchorX: ev.clientX, anchorY: ev.clientY, page: m.page, xPt: Math.min(m.sx, cx) / scale, yPt: Math.min(m.sy, cy) / scale, wPt: Math.max(12, Math.abs(cx - m.sx)) / scale, hPt: Math.max(12, Math.abs(cy - m.sy)) / scale, excerpt: tr(this.lang, 'pdfPane.pageRegion', { page: m.page }) });
    });

    const runFind = async (dir: 1 | -1 = 1) => {
      const q = this.findInputEl.value;
      if (!q.trim()) {
        this.viewer.clearFindHighlights();
        return;
      }
      const r = await this.viewer.findText(q, dir, hits => {
        this.findStatusEl.classList.remove('is-empty');
        this.findStatusEl.textContent = hits ? String(hits) + '…' : '…';
      });
      if (r.cancelled) return;
      this.readerTools.found(r.currentIdx);
      this.findStatusEl.classList.toggle('is-empty', r.matches === 0);
      this.findStatusEl.textContent = r.matches > 0
        ? (tr(this.lang, 'pdfPane.p', { currentIdx: r.currentIdx, matches: r.matches, currentPage: r.currentPage }))
        : tr(this.lang, 'findNoMatch');
    };
    on('pdf-find-go', 'click', () => void runFind(1));
    this.findInputEl.addEventListener('input', () => this.viewer.clearFindHighlights());
    this.findInputEl.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); void runFind(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.toggleFindBar(false); }
    });
    on('pdf-find-close', 'click', () => this.toggleFindBar(false));
    window.addEventListener('mousedown', (e) => {
      const t = e.target as Node;
      if (this.activePopover && !this.activePopover.contains(t)) this.closePopovers();
      if (this.selPillEl.classList.contains('visible') && !this.selPillEl.contains(t)) this.hideSelectionPill();
      const annPop = document.querySelector('.ann-composer');
      if (annPop && !annPop.contains(t)) this.annManager.closeComposerPopover(true);
    });
    window.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
      const editable = this.isEditableTarget(ev.target);
      if (ev.key === 'Alt' && !ev.ctrlKey && !ev.shiftKey && !ev.repeat) { this.altHeld = true; this.viewer.hideLinkPreview(); this.hideSelectionPill(); if (this.lastPointerOverPdf) this.updateLoupeAt(this.lastPointerX, this.lastPointerY); }
      if (!editable && !mod && !ev.altKey) {
        if (!ev.shiftKey && (k === 'b' || ev.key === '\\') && !ev.repeat) {
          if (this.viewer.hasPreviousBuild()) {
            ev.preventDefault();
            this.blinkKeyHeld = true;
            this.viewer.setBlinkMode(true);
            this.syncLightTableBadge();
          }
          return;
        }
        if (ev.shiftKey && k === 'b') {
          ev.preventDefault();
          this.toggleOnionDiff();
          return;
        }
      }
      if (mod && ev.altKey && !ev.shiftKey && k === 'r') {
        ev.preventDefault();
        this.setPointToCiteArmed(!this.viewer.isPointToCiteArmed());
        return;
      }
      if (ev.key === 'Escape') {
        if (this.aiInspection || this.viewer.hasAiInspectionReticle()) {
          ev.preventDefault();
          this.yieldAiPilot('pdf-esc');
        }
        this.closePopovers(); this.annManager.closeComposerPopover(true); this.toggleFindBar(false);
        this.viewer.hideLinkPreview(); this.hideSelectionPill(); window.getSelection()?.removeAllRanges();
        closeCiteCandidatePicker(this.bodyEl);
        this.clearReflowWhisper();
        if (this.viewer.isPointToCiteArmed()) this.setPointToCiteArmed(false);
        if (this.blinkKeyHeld || this.viewer.isBlinkActive()) { this.blinkKeyHeld = false; this.viewer.setBlinkMode(false); }
        if (this.viewer.isOnionDiffActive()) this.viewer.setOnionDiffMode(false);
        if (this.viewer.isSplitCompareActive()) this.viewer.setSplitCompareMode(false);
        this.syncLightTableBadge();
        if (this.loupePinned) this.setLoupePinned(false);
        this.marqueeArmed = false; scrollEl.classList.remove('marquee-active');
      }
      if (ev.key === 'F11') { ev.preventDefault(); bridge.invoke('window.setFullscreen', { enabled: !this.isFullscreen }).catch(() => {}); }
      if (ev.altKey && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.defaultPrevented && !ev.isComposing &&
          !(ev.target as Element | null)?.closest?.('input, textarea, select, [contenteditable=true]') &&
          (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
        ev.preventDefault();
        if (!this.syncMeta?.docDir || !bridge.isNative) {
          if (ev.key === 'ArrowLeft') this.viewer.goBack();
        } else if (!ev.repeat) this.reportReadingEvent(ev.key === 'ArrowLeft' ? 'back' : 'forward');
      }
      if (mod && k === 'c' && this.pendingSelection && !this.isCompiling && !this.isStale) {
        this.statusLeftEl.textContent = tr(this.lang, 'pdfPane.copied');
        window.setTimeout(() => this.syncDockStatus(), 1200);
      }
      if (mod && k === 'f') { ev.preventDefault(); this.toggleFindBar(true); }
      else if (mod && !ev.shiftKey && !ev.altKey && k === 'g' && this.viewer.getNumPages() && this.pageInputEl.getClientRects().length) {
        ev.preventDefault(); this.pageInputEl.focus({ preventScroll: true }); this.pageInputEl.select();
      }
      if (mod && ev.shiftKey && k === 't') { ev.preventDefault(); bridge.invoke('window.requestPublishPdf', { localPdfPath: this.syncMeta?.localPdfPath || '' }).catch(() => {}); }
      else if (mod && k === 't') { ev.preventDefault(); bridge.invoke('window.requestCompile').catch(() => {}); }
      if (mod && (ev.key === '=' || ev.key === '+')) { ev.preventDefault(); this.viewer.zoomIn(); }
      if (mod && ev.key === '-') { ev.preventDefault(); this.viewer.zoomOut(); }
      if (mod && ev.key === '0') { ev.preventDefault(); this.viewer.setFitMode('actual'); }
      if (mod && ev.key === "'") { ev.preventDefault(); bridge.invoke('window.focusEditor').catch(() => {}); }
    });
    const endAlt = () => { this.altHeld = false; if (!this.loupePinned) this.hideLoupe(); };
    const endBlink = () => {
      if (!this.blinkKeyHeld && !this.viewer.isBlinkActive()) return;
      this.blinkKeyHeld = false;
      this.viewer.setBlinkMode(false);
      this.syncLightTableBadge();
    };
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Alt') endAlt();
      if (e.key.toLowerCase() === 'b' || e.key === '\\') endBlink();
    });
    window.addEventListener('blur', () => { endAlt(); endBlink(); });
  }

  private async showPdfVersion(annotated: boolean): Promise<void> {
    const original = this.currentPdfPath;
    if (!original || this.loadingPdf) return;
    const doc = this.loadSeq, view = ++this.annViewSeq;
    const current = () => doc === this.loadSeq && view === this.annViewSeq && original === this.currentPdfPath;
    let target = original;
    if (annotated) {
      this.statusLeftEl.textContent = tr(this.lang, 'pdfPane.buildingAnnotatedPdf');
      const built = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
      if (!current()) return;
      if (!built.ok || !built.pdfPath) {
        this.statusLeftEl.textContent = built.error || tr(this.lang, 'pdfWin.failed');
        return;
      }
      target = built.pdfPath;
    }
    const ok = await this.viewer.loadPdf(target);
    if (!current()) return;
    if (!ok) { this.statusLeftEl.textContent = tr(this.lang, 'pdfLoadErr'); return; }
    this.displayedPdfPath = target;
    this.annManager.setViewMode(annotated ? 'annotated' : 'original');
    this.renderAnnotationBadges();
    if (annotated) this.statusLeftEl.textContent = tr(this.lang, 'pdfWin.annotated', { count: this.annManager.getAnnotations().length });
    else this.syncDockStatus();
  }

  private async loadPdf(path: string, title?: string, initialSync?: AppInitPayload['pendingForwardSync']): Promise<void> {
    const seq = ++this.loadSeq;
    ++this.annViewSeq;
    this.loadingPdf = true;
    this.pendingForwardSync = initialSync ?? null;
    try {
      await this.loadPdfContent(path, seq, title);
    } finally {
      if (seq === this.loadSeq) {
        this.loadingPdf = false;
        this.pendingForwardSync = null;
      }
    }
  }

  private async loadPdfContent(path: string, seq: number, title?: string): Promise<void> {
    const logicalDocId = this.syncMeta?.logicalDocId;
    const isPathChange = !this.loadedPdfPath || !path || !this.viewer.isSameDocument(path, logicalDocId);
    if (isPathChange) {
      this.toggleFindBar(false);
      this.annManager?.closeComposerPopover(true);
      this.hideSelectionPill();
      closeCiteCandidatePicker(this.bodyEl);
      this.clearReflowWhisper();
      this.clearAiInspection();
      this.setPointToCiteArmed(false);
      this.blinkKeyHeld = false;
      this.viewer.clear();
      this.syncLightTableBadge();
      this.loadedPdfPath = '';
      this.displayedPdfPath = '';
      await this.annManager.loadForPdf('');
      if (seq !== this.loadSeq) return;
    }
    this.currentPdfPath = path;
    this.lastLoadAt = Date.now();
    this.pendingExternalReload = false;
    if (this.syncMeta) {
      const pLow = path.toLowerCase();
      const matches = (this.syncMeta.localPdfPath && this.syncMeta.localPdfPath.toLowerCase() === pLow)
        || (this.syncMeta.syncPdfPath && this.syncMeta.syncPdfPath.toLowerCase() === pLow);
      if (!matches) this.syncMeta = null;
    }
    this.annManager?.setSyncContext(this.syncMeta?.docDir || '', this.syncMeta?.synctexPdfPath || '');
    this.updatePdfWatch();
    const base = title || path.split(/[\\/]/).pop() || 'PDF';
    this.titleNameEl.textContent = base;
    bridge.invoke('window.setTitle', { title: `${base} — TeXline` }).catch(() => {});
    const ok = await this.viewer.loadPdf(path, { logicalDocId });
    if (seq !== this.loadSeq) return;
    if (!ok) {
      if (isPathChange) { this.currentPdfPath = ''; this.loadedPdfPath = ''; this.displayedPdfPath = ''; }
      this.statusLeftEl.textContent = tr(this.lang, 'pdfLoadErr');
      return;
    }
    this.loadedPdfPath = path;
    this.displayedPdfPath = path;
    await this.annManager.loadForPdf(path);
    if (seq !== this.loadSeq) return;
    this.renderAnnotationBadges();
    if (this.pendingRestoreState) {
      const st = this.pendingRestoreState as PdfSavedReadingState & { pdfPath?: string };
      if (!st.pdfPath || st.pdfPath.toLowerCase() === path.toLowerCase()) {
        this.pendingRestoreState = null;
        await this.applySavedReadingState(st);
      }
    }
    if (seq !== this.loadSeq) return;
    if (this.pendingForwardSync?.page) void this.showForwardSync(this.pendingForwardSync);
    this.reportReadingEvent('sync');
    // Initial status can arrive before loadedPdfPath is committed. Publish
    // the page count even if a newly detached reader never scrolls.
    this.scheduleReportReadingState();
    this.statusLeftEl.textContent = tr(this.lang, 'pdfSynced');
  }

  private syncAnnotationUi(): void {
    this.annSegEl.classList.toggle('visible', this.annManager.getAnnotations().length > 0);
    const annotated = this.annManager.getViewMode() === 'annotated';
    this.annOrigBtn.classList.toggle('active', !annotated);
    this.annViewBtn.classList.toggle('active', annotated);
    this.annOrigBtn.setAttribute('aria-pressed', String(!annotated));
    this.annViewBtn.setAttribute('aria-pressed', String(annotated));
    this.renderAnnotationBadges();
  }

  private renderAnnotationBadges(): void {
    const scrollEl = document.getElementById('pdf-scroll'); if (!scrollEl) return;
    scrollEl.querySelectorAll('.pdf-ann-badge').forEach((n) => n.remove());
    if (this.annManager.getViewMode() !== 'original') return;
    for (const ann of this.annManager.getAnnotations()) {
      const wrap = scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${ann.page}"]`); if (!wrap) continue;
      const badge = document.createElement('button');
      const sc = this.viewer.getPageMeta(ann.page)?.scale || (wrap.clientWidth / 595.28);
      badge.className = 'pdf-ann-badge';
      badge.dataset.yPt = String(ann.yPt);
      badge.style.top = `${Math.max(8, Math.min(wrap.clientHeight - 28, ann.yPt * sc))}px`;
      badge.textContent = `#${ann.id}`; badge.title = ann.comment;
      badge.onclick = (ev) => { ev.stopPropagation(); const r = badge.getBoundingClientRect(); this.annManager.openComposerPopover({ anchorX: r.left - 320, anchorY: r.top, page: ann.page, xPt: ann.xPt, yPt: ann.yPt, wPt: ann.wPt, hPt: ann.hPt, excerpt: ann.excerpt, editing: ann }); };
      wrap.appendChild(badge);
    }
  }

  private repositionAnnotationBadgesForPage(pageNum: number): void {
    const scrollEl = document.getElementById('pdf-scroll'); if (!scrollEl) return;
    const wrap = scrollEl.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${pageNum}"]`); if (!wrap) return;
    const sc = this.viewer.getPageMeta(pageNum)?.scale || (wrap.clientWidth / 595.28);
    wrap.querySelectorAll<HTMLElement>('.pdf-ann-badge').forEach((badge) => {
      const yPt = parseFloat(badge.dataset.yPt || '0');
      if (!Number.isNaN(yPt)) badge.style.top = `${Math.max(8, Math.min(wrap.clientHeight - 28, yPt * sc))}px`;
    });
  }

  private updateMaxIcon(max: boolean): void {
    this.maxBtn.innerHTML = max ? PDF_ICONS.restore : PDF_ICONS.max;
    this.maxBtn.title = max ? (tr(this.lang, 'app.restore')) : (tr(this.lang, 'app.maximize'));
  }
  private toggleFindBar(show: boolean): void {
    this.findBarEl.classList.toggle('visible', show);
    if (show) { this.findInputEl.focus(); this.findInputEl.select(); }
    else this.viewer.clearFindHighlights();
  }
  private closePopovers(): void { [this.viewPopover, this.morePopover].forEach((p) => p.classList.remove('visible')); this.activePopover = null; }
  private placePopover(pop: HTMLElement, anchor: HTMLElement, alignRight = false): void {
    this.closePopovers(); const r = anchor.getBoundingClientRect(); pop.classList.add('visible');
    const pw = pop.offsetWidth || 210, ph = pop.offsetHeight || 220;
    const spaceBelow = window.innerHeight - r.bottom - 8, openUp = spaceBelow < ph + 8 && r.top - 8 > spaceBelow;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - pw - 8, alignRight ? r.right - pw : r.left))}px`;
    pop.style.transformOrigin = Math.max(0, Math.min(pw, r.left + r.width / 2 - parseFloat(pop.style.left))) + 'px ' + (openUp ? 'bottom' : 'top');
    pop.style.setProperty('--pop-offset', openUp ? '5px' : '-5px');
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
    const setMode = (m: PdfFitMode) => { this.settings.pdfFitMode = m; this.viewer.setFitMode(m); bridge.invoke('settings.save', { __patch: { pdfFitMode: m } }).catch(() => {}); };
    add(tr(l, 'setFitContent'), '', () => setMode('fitContent'), mode === 'fitContent');
    add(tr(l, 'setFitWidth'), '', () => setMode('fitWidth'), mode === 'fitWidth');
    add(tr(l, 'setFitPage'), '', () => setMode('fitPage'), mode === 'fitPage');
    add(tr(l, 'setFitActual'), 'Ctrl+0', () => setMode('actual'), mode === 'actual');
    sep();
    add(tr(l, 'pdfWin.vectorLoupe'), 'Alt', () => this.setLoupePinned(!this.loupePinned), this.loupePinned);
    add(tr(l, 'pdfPane.lightTableDiff'), 'Shift+B', () => this.toggleOnionDiff(), this.viewer.isOnionDiffActive() || this.viewer.isSplitCompareActive());
    add(tr(l, 'pdfWin.fullScreen'), 'F11', () => bridge.invoke('window.setFullscreen', { enabled: !this.isFullscreen }).catch(() => {}), this.isFullscreen);
    sep();
    add(tr(l, 'pdfPane.zoomIn'), 'Ctrl++', () => this.viewer.zoomIn());
    add(tr(l, 'pdfPane.zoomOut'), 'Ctrl+-', () => this.viewer.zoomOut());
    sep();
    const lbl = document.createElement('div'); lbl.className = 'popover-section-label'; lbl.textContent = tr(l, 'setSecPdfPaper'); this.viewPopover.appendChild(lbl);
    for (const [id, k] of [['white', 'setPdfWhite'], ['warm', 'setPdfWarm'], ['cool', 'setPdfCool'], ['sage', 'setPdfSage'], ['night', 'setPdfNight']] as [PdfPaperColor, Parameters<typeof tr>[1]][]) {
      add(tr(l, k), '', () => { this.settings.pdfPaperColor = id; this.applyPaperColor(id); bridge.invoke('settings.save', { __patch: { pdfPaperColor: id } }).catch(() => {}); this.scheduleReportReadingState(); }, this.settings.pdfPaperColor === id);
    }
    this.placePopover(this.viewPopover, anchor, false);
  }

  private openMoreMenu(anchor: HTMLElement): void {
    const l = this.lang, { add, sep } = this.mkPopHelper(this.morePopover);
    add(tr(l, 'menuCompile'), 'Ctrl+T', () => bridge.invoke('window.requestCompile').catch(() => {}));
    if (this.syncMeta?.isSyncDoc) {
      add(tr(l, 'engDropboxPublishNow'), 'Ctrl+Shift+T', () => bridge.invoke('window.requestPublishPdf', { localPdfPath: this.syncMeta?.localPdfPath || '' }).catch(() => {}));
      sep();
      const lbl = document.createElement('div'); lbl.className = 'popover-section-label'; lbl.textContent = tr(l, 'engDropboxTitle'); this.morePopover.appendChild(lbl);
      if (this.syncMeta.localPdfPath) {
        add(tr(l, 'pdfPane.localPreviewPdf'), '', () => bridge.invoke('window.requestPdfSource', { source: 'local' }).catch(() => {}), this.syncMeta.activeSource === 'local');
      }
      if (this.syncMeta.syncPdfPath) {
        add(tr(l, 'pdfPane.syncFolderPdf'), '', () => bridge.invoke('window.requestPdfSource', { source: 'sync' }).catch(() => {}), this.syncMeta.activeSource === 'sync');
      }
      sep();
    }
    add(tr(l, 'findPlaceholder'), 'Ctrl+F', () => this.toggleFindBar(true));
    if (this.viewer.getReaderDocument()) {
      add(tr(l,'readerPro.thumbs'), '', () => this.readerTools.show('thumbs'));
      add(tr(l,'readerPro.region'), '', () => this.readerTools.show('region'));
    }
    add(tr(l, 'menuSideBySide'), '', () => bridge.invoke('window.sideBySide').catch(() => {}));
    add(tr(l, 'menuSwitchSingle'), '', () => bridge.invoke('window.requestLayoutMode', { mode: 'single' }).catch(() => {}));
    add(tr(l, 'pdfPane.printOpenExternally'), '', () => bridge.invoke('pdf.print', { pdfPath: this.displayedPdfPath || this.currentPdfPath }).catch(() => {}));
    sep();
    add(tr(l, 'citeUi.pointToCite'), 'Ctrl+Alt+R', () => this.setPointToCiteArmed(!this.viewer.isPointToCiteArmed()), this.viewer.isPointToCiteArmed());
    add(tr(l, 'pdfPane.boxAnnotation'), '', () => {
      this.setPointToCiteArmed(false);
      this.marqueeArmed = true; document.getElementById('pdf-scroll')?.classList.add('marquee-active');
      this.statusLeftEl.textContent = tr(l, 'pdfPane.dragToAnnotateEsc');
    });
    if (this.annManager.getAnnotations().length > 0) {
      add(tr(l, 'pdfPane.exportAnnotatedPdf'), '', async () => {
        this.statusLeftEl.textContent = tr(l, 'pdfPane.exporting');
        const built = await this.annManager.buildAnnotatedPdf(this.settings.preferredEngine);
        if (!built.ok || !built.pdfPath) { this.statusLeftEl.textContent = built.error || 'Failed'; return; }
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'annotated.pdf' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        const cp = await bridge.invoke<{ ok: boolean }>('file.exportCopy', { srcPath: built.pdfPath, dstPath: dst.path, overwrite: true });
        this.statusLeftEl.textContent = cp.ok ? dst.path : 'Export failed';
      });
      add(tr(l, 'pdfPane.exportNotesMd'), '', async () => {
        const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: 'review-comments.md' }).catch(() => ({ path: '' }));
        if (!dst?.path) return;
        await bridge.invoke('file.write', { path: dst.path, content: this.annManager.formatItemizedMarkdown() });
        this.statusLeftEl.textContent = dst.path;
      });
    }
    if (this.annManager.canUndoDelete()) add(tr(l, 'pdfPane.undoDeleteAnnotation'), '', () => this.annManager.undoDelete());
    sep();
    add(tr(l, 'pdfPane.selectTool'), '', () => { this.mouseTool = 'select'; this.viewer.setMouseTool('select'); }, this.mouseTool === 'select');
    add(tr(l, 'pdfPane.handTool'), '', () => { this.mouseTool = 'grab'; this.viewer.setMouseTool('grab'); }, this.mouseTool === 'grab');
    sep();
    add(tr(l, 'menuSettings'), 'Ctrl+,', () => bridge.invoke('window.openSettingsOnEditor', { tab: 'pdf' }).catch(() => {}));
    this.placePopover(this.morePopover, anchor, true);
  }
}
