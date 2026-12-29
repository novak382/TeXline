import type * as pdfjsLib from 'pdfjs-dist';
import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { PdfLinkHoverPopover, mountPdfLinkLayer } from '../../pdf/pdfLinkPreview';
import { monoIcon, renderShortcutKeycaps } from '../../ui/icons';
import { escHtml, mountModal, qs, selectSegment } from '../../ui/dom';
import { getCurrentLang, t, tr } from '../../ui/i18n';
import {
  BeamerFrame, BeamerLayoutCard, getBuiltinBeamerLayouts, parseBeamerFrames,
  extractBeamerDocMeta, applyBeamerDocMeta, updateFrameTitleInSource, updateFrameNotesInSource,
  documentStart, editableFrameTitle, hasBalancedBraces, singleFrame, hasExternalNote, maskBeamerLiterals, reorderBeamerFrameInSource, verifiedFramePages,
} from './beamerParser';
import { openOverlayWorkbench } from './overlayWorkbench';
import { SLIDE_ACTIONS, SLIDE_LABELS, type SlideAction, type Visibility } from '../../core/menuPreferences';

interface BeamerStamp { session: number; generation?: number; file: string; version: number }

export interface BeamerHostHooks {
  getGeneration?: () => number;
  canEdit?: () => boolean;
  slideMenu?: () => {
    visibility: Visibility;
    extras: { label: string; run(): void }[];
    customize(): void;
  };
  getLang?: () => 'zh' | 'en';
  getText: () => string; getFilePath: () => string; getPdfPath: () => string; getEngine: () => string;
  isDirtySinceCompile: () => boolean;
  replaceRangeAtomic: (from: number, to: number, insert: string, cursorPos?: number) => void;
  getVersion: () => number;
  setScopeLines: (range: { fromLine: number; toLine: number } | null, reveal?: boolean) => void;
  jumpToLine: (line: number, focus?: boolean) => void;
  showToast: (msg: string) => void;
  onExitRequested?: () => void;
}

export class BeamerModeController {
  private active = false;
  private session = 0;
  private notesStamp?: BeamerStamp;
  private dragStamp?: BeamerStamp;
  private frames: BeamerFrame[] = [];
  private selectedIndices = new Set<number>();
  private activeFrameIdx = 0;
  private viewMode: 'single' | 'full' | 'preamble' = 'single';
  private filterKind: 'all' | 'main' | 'backup' | 'sections' = 'all';
  private searchQuery = '';
  private expandedPreview = false;
  private notesOpen = false;
  private notesDraft = '';
  private notesBase: BeamerFrame | null = null;
  private parsedVersion = -1;
  private lastScope = '';
  private menuClose?: () => void;
  private overviewClose?: () => void;
  private overlay?: ReturnType<typeof openOverlayWorkbench>;
  private slideObserver?: ResizeObserver;
  private resizeTimer?: number;
  private loadTask?: pdfjsLib.PDFDocumentLoadingTask;
  private slideAbort?: AbortController;
  private lastSize = '';
  private previewError = false;
  private proof?: { file: string; version: number; frame: number; first: number; count: number; step: number };
  private proofTask?: pdfjsLib.PDFDocumentLoadingTask;
  private drawing = '';
  private pageRanges: number[][] | null = null;
  private previousSelection = new Set<number>();
  private previousActive = -1;
  private customLayouts: BeamerLayoutCard[] = [];
  private pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private currentPreviewPage = 1;
  private lastSlideScale = 1.0;
  private slideRenderToken = 0;
  private pdfLoadToken = 0;
  private linkPopover: PdfLinkHoverPopover | null = null;
  private framePageMap = new Map<number, number[]>();

  // Persistent DOM caches so 80-slide switching is O(1) with zero focus/scroll loss
  private sidebarMounted = false;
  private sidebarLang: 'zh' | 'en' | null = null;
  private frameListEl: HTMLElement | null = null;
  private rowElements = new Map<number, HTMLElement>();
  private previewMounted = false;
  private previewLang: 'zh' | 'en' | null = null;
  private reorderFlashTimer: number | null = null;
  private lastRenderedFramesSig = '';
  private lastRenderedCanvasPage = -1;
  private lastRenderedCanvasDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private dragFromIdx = -1;

  private readonly onWindowKeyDown = (ev: KeyboardEvent): void => {
    if (!this.active || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'Escape' && this.expandedPreview && !document.querySelector('.modal-backdrop.visible, .popover.visible') &&
        !(ev.target as HTMLElement)?.closest?.('input, textarea, select')) {
      ev.preventDefault();
      ev.stopPropagation();
      this.setExpanded(false);
      return;
    }
    const targetEl = ev.target as HTMLElement | null;
    if ((this.pdfDoc || this.liveProof()) && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey &&
        targetEl && this.previewEl.contains(targetEl) && !targetEl.closest('input, textarea, select, [contenteditable]') &&
        !document.querySelector('.modal-backdrop.visible, .popover.visible')) {
      const dir = ev.key === 'ArrowRight' || ev.key === 'PageDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'PageUp' ? -1 : 0;
      if (dir) {
        ev.preventDefault();
        ev.stopPropagation();
        this.advancePage(dir);
        return;
      }
    }
    if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    if (document.querySelector('body > .modal-backdrop.visible')) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('input, textarea, select')) return;
    // Trigger frame reorder whenever focus is within the Beamer sidebar or preview pane (never hijack editor line-move)
    if (!this.sidebarEl.contains(target) && !this.previewEl.contains(target)) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.moveFrame(this.activeFrameIdx, ev.key === 'ArrowUp' ? -1 : 1, true);
  };

  constructor(private sidebarEl: HTMLElement, private previewEl: HTMLElement, private hooks: BeamerHostHooks) {
    if (bridge.isNative) {
      bridge.invoke<{ exists: boolean; data: BeamerLayoutCard[] }>('store.readJson', { relPath: 'beamer-layouts.json' })
        .then((r) => { if (r?.exists && Array.isArray(r.data)) this.customLayouts = r.data.slice(0, 30); }).catch(() => {});
    }
  }

  public isActive(): boolean { return this.active; }
  public getSearchMode(): 'single' | 'preamble' | 'full' { return this.viewMode; }
  public getSearchFrameRange(): { from: number; to: number } | undefined {
    const frames = this.parsedVersion === this.hooks.getVersion() ? this.frames : parseBeamerFrames(this.hooks.getText());
    const frame = frames[this.activeFrameIdx];
    if (frame) return { from: frame.startOffset, to: frame.endOffset };
  }

  public showFullSourceForFind(): boolean {
    if (this.viewMode === 'full') return true;
    if (!this.commitNotesDraftIfNeeded()) return false;
    this.current();
    this.viewMode = 'full';
    this.syncScope(false);
    this.syncViewModeButtons();
    return true;
  }
  private getLang(): 'zh' | 'en' { return this.hooks.getLang?.() === 'en' ? 'en' : 'zh'; }

  private saveCustomLayouts() {
    if (bridge.isNative) return bridge.invoke('store.writeJson', { relPath: 'beamer-layouts.json', data: this.customLayouts.slice(0, 30) });
    return Promise.resolve();
  }

  private resumeIndex = 0;

  public enter(resume = false): void {
    if (this.active) return;
    this.active = true;
    this.session++;
    this.notesStamp = this.dragStamp = undefined;
    this.activeFrameIdx = 0;
    this.selectedIndices = new Set([0]);
    this.previousSelection.clear();
    this.previousActive = -1;
    this.currentPreviewPage = 1;
    this.filterKind = 'all';
    this.searchQuery = '';
    this.viewMode = 'single';
    this.previewError = false;
    this.sidebarMounted = false;
    this.previewMounted = false;
    this.lastRenderedFramesSig = '';
    this.lastRenderedCanvasPage = -1;
    this.sidebarEl.classList.add('beamer-active');
    this.previewEl.classList.add('visible');
    window.addEventListener('keydown', this.onWindowKeyDown, true);
    this.refreshFrames();
    this.selectFrame(resume ? Math.max(0, Math.min(this.frames.length - 1, this.resumeIndex)) : 0, false);
    if (this.hooks.isDirtySinceCompile()) {
      this.pdfDoc = null;
      this.syncPreviewChrome();
    } else {
      void this.loadVerifiedPdf(this.hooks.getPdfPath());
    }
  }

  public exit(commitNotes = true): boolean {
    if (!this.active) return true;
    if (commitNotes && !this.commitNotesDraftIfNeeded()) return false;
    this.menuClose?.();
    this.overviewClose?.();
    this.overlay?.close();
    this.slideObserver?.disconnect();
    this.slideObserver = undefined;
    window.clearTimeout(this.resizeTimer);
    this.cancelSlide();
    this.notesBase = null;
    this.lastScope = '';
    this.proof = undefined;
    this.parsedVersion = -1;
    this.dragFromIdx = -1;
    this.framePageMap.clear();
    this.pageRanges = null;
    this.selectedIndices.clear();
    window.removeEventListener('keydown', this.onWindowKeyDown, true);
    if (this.reorderFlashTimer !== null) {
      window.clearTimeout(this.reorderFlashTimer);
      this.reorderFlashTimer = null;
    }
    this.active = false;
    this.expandedPreview = false;
    this.notesOpen = false;
    this.notesDraft = '';
    this.resumeIndex = this.activeFrameIdx;
    this.activeFrameIdx = -1;
    this.frames = [];
    this.rowElements.clear();
    this.sidebarMounted = false;
    this.previewMounted = false;
    this.frameListEl = null;
    this.lastRenderedFramesSig = '';
    this.lastRenderedCanvasPage = -1;
    this.lastRenderedCanvasDoc = null;
    this.sidebarEl.classList.remove('beamer-active', 'bm-rail');
    this.previewEl.classList.remove('bm-stacked');
    this.previewEl.classList.remove('visible', 'expanded');
    this.hooks.setScopeLines(null);
    this.pdfLoadToken++;
    void this.loadTask?.destroy().catch(() => {});
    this.loadTask = undefined;
    this.linkPopover?.destroy();
    this.linkPopover = null;
    this.releasePdf();
    this.previewEl.replaceChildren();
    this.sidebarEl.replaceChildren();
    return true;
  }

  private syncScope(reveal = false): void {
    const f = this.frames[this.activeFrameIdx];
    let range = null;
    if (this.viewMode === 'preamble') {
      const text = this.hooks.getText(), start = documentStart(text);
      range = { fromLine: 1, toLine: text.slice(0, start < 0 ? text.length : start).split('\n').length };
    } else if (this.viewMode === 'single' && f) {
      range = { fromLine: f.startLine, toLine: f.endLine };
    }
    const key = range ? `${range.fromLine}-${range.toLine}` : 'all';
    if (reveal || key !== this.lastScope) this.hooks.setScopeLines(range, reveal);
    this.lastScope = key;
  }

  public refreshFrames(): void {
    if (!this.active) return;
    const old = this.frames[this.activeFrameIdx];
    const version = this.hooks.getVersion();
    if (version !== this.parsedVersion) {
      this.overlay?.invalidate();
      this.overviewClose?.();
    }
    if (version !== this.parsedVersion || this.sidebarLang !== this.getLang()) {
      const frames = parseBeamerFrames(this.hooks.getText());
      if (frames.length !== this.frames.length) {
        const same = old && frames.findIndex(f => f.rawSource === old.rawSource);
        if (same !== undefined && same >= 0) this.activeFrameIdx = same;
        this.activeFrameIdx = Math.max(0, Math.min(this.activeFrameIdx, frames.length - 1));
        this.selectedIndices = new Set(frames.length ? [this.activeFrameIdx] : []);
        this.pageRanges = null;
      }
      this.frames = frames;
      this.parsedVersion = version;
      if (this.pdfDoc) this.rebuildFramePageMap();
    }
    const current = this.frames[this.activeFrameIdx];
    if (!this.notesBase) this.notesDraft = current?.notes.join('\n\n') ?? '';
    this.syncScope();
    this.ensureSidebarChrome();
    this.renderFrameItems();
    this.syncPreviewChrome();
  }

  private current(): void {
    if (this.parsedVersion !== this.hooks.getVersion()) this.refreshFrames();
  }

  private editStamp(): BeamerStamp {
    return {
      file: this.hooks.getFilePath(), session: this.session,
      generation: this.hooks.getGeneration?.(), version: this.parsedVersion,
    };
  }

  private validEdit(stamp: BeamerStamp | undefined, notify = true): boolean {
    if (this.active && stamp && stamp.session === this.session &&
        stamp.file === this.hooks.getFilePath() && stamp.generation === this.hooks.getGeneration?.() &&
        stamp.version === this.hooks.getVersion() && this.hooks.canEdit?.() !== false) return true;
    if (notify) this.hooks.showToast(t('beamer.sourceChanged'));
    return false;
  }

  private stillCurrent(frame: BeamerFrame, stamp?: BeamerStamp): boolean {
    if (stamp && !this.validEdit(stamp)) return false;
    this.current();
    const live = this.frames[frame.index - 1];
    if (this.active && live?.startOffset === frame.startOffset && live.rawSource === frame.rawSource) return true;
    this.hooks.showToast(t('beamer.sourceChanged'));
    return false;
  }

  // A single isolated history transaction. Trim common prefix and suffix so
  // line anchors outside the changed field also survive CodeMirror remapping.
  private replaceField(stamp: BeamerStamp, at: number, before: string, after: string): boolean {
    if (!this.validEdit(stamp)) return false;
    if (this.hooks.getText().slice(at, at + before.length) !== before) {
      this.hooks.showToast(t('beamer.sourceChanged'));
      return false;
    }
    if (before === after) return true;
    let left = 0, to = before.length, end = after.length;
    while (left < to && left < end && before[left] === after[left]) left++;
    if (left && /[\ud800-\udbff\r]/.test(before[left - 1])) left--;
    while (to > left && end > left && before[to - 1] === after[end - 1]) { to--; end--; }
    if (to < before.length && (/[\udc00-\udfff]/.test(before[to]) || before[to] === '\n' && before[to - 1] === '\r')) { to++; end++; }
    this.hooks.replaceRangeAtomic(at + left, at + to, after.slice(left, end));
    return true;
  }


  private cancelSlide(): void {
    ++this.slideRenderToken;
    this.slideAbort?.abort();
    void this.proofTask?.destroy().catch(() => {});
    this.proofTask = undefined;
    this.slideAbort = undefined;
    this.drawing = '';
    this.previewEl.querySelector('#bm-pv-canvas-box')?.removeAttribute('aria-busy');
  }

  private releasePdf(): void {
    const doc = this.pdfDoc;
    this.pdfDoc = null;
    this.proof = undefined;
    this.lastRenderedCanvasDoc = null;
    this.lastRenderedCanvasPage = -1;
    if (doc) void doc.destroy().catch(() => {});
    for (const canvas of this.previewEl.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
    this.previewEl.querySelector('#bm-pv-canvas-box')?.replaceChildren();
    this.framePageMap.clear();
    this.pageRanges = null;
  }

  public async loadVerifiedPdf(pdfPath: string): Promise<void> {
    if (!this.active) return;
    const token = ++this.pdfLoadToken;
    void this.loadTask?.destroy().catch(() => {});
    this.loadTask = undefined;
    this.previewError = false;
    if (!pdfPath) {
      this.cancelSlide();
      this.releasePdf();
      this.syncPreviewChrome();
      return;
    }
    this.current();
    const file = this.hooks.getFilePath();
    const version = this.parsedVersion;
    const aux = bridge.invoke<{ auxTexts?: string[] }>('tex.readAuxLabels', {
      pdfPath, docDir: file.replace(/[\\/][^\\/]+$/, ''), rootPath: file,
    }).then(r => r.auxTexts ?? []).catch(() => [] as string[]);
    try {
      const task = this.loadTask = openAuthenticPdfTask(pdfPath);
      this.syncPreviewChrome();
      const [next, texts] = await Promise.all([task.promise, aux]);
      if (!this.active || token !== this.pdfLoadToken) return;
      this.loadTask = undefined;
      this.current();
      // A proof can have more overlays than the previous full build. Use
      // its logical step, never its temporary PDF page or the old page map.
      const proof = this.liveProof();
      const was = proof?.step ?? this.framePageMap.get(this.activeFrameIdx)?.indexOf(this.currentPreviewPage) ?? 0;
      this.overviewClose?.();
      this.cancelSlide();
      this.linkPopover?.hideNow();
      const previous = this.pdfDoc;
      // A single-slide result may have arrived while this older PDF loaded.
      if (!this.hooks.isDirtySinceCompile() || this.proof?.version !== this.hooks.getVersion()) this.proof = undefined;
      this.pdfDoc = next;
      this.lastRenderedCanvasDoc = null;
      this.lastRenderedCanvasPage = -1;
      if (previous) void previous.destroy().catch(() => {});
      this.pageRanges = version === this.parsedVersion && !this.hooks.isDirtySinceCompile()
        ? verifiedFramePages(texts, this.frames.length, next.numPages) : null;
      this.rebuildFramePageMap();
      const pages = this.framePageMap.get(this.activeFrameIdx);
      this.currentPreviewPage = pages?.[Math.max(0, Math.min(was, pages.length - 1))] ?? 1;
      this.syncPreviewChrome();
      await this.renderActiveSlideCanvas();
    } catch {
      if (!this.active || token !== this.pdfLoadToken) return;
      void this.loadTask?.destroy().catch(() => {});
      this.loadTask = undefined;
      this.previewError = true;
      this.syncPreviewChrome();
    }
  }

  private rebuildFramePageMap(): void {
    this.framePageMap.clear();
    if (!this.pdfDoc) return;
    if (this.pageRanges) {
      this.pageRanges.forEach((pages, i) => this.framePageMap.set(i, pages));
      return;
    }
    let p = 1;
    for (let i = 0; i < this.frames.length; i++) {
      const pages: number[] = [];
      const limit = i === this.frames.length - 1 ? this.pdfDoc.numPages
        : Math.max(p, Math.min(p + this.frames[i].estimatedSteps - 1, this.pdfDoc.numPages - (this.frames.length - 1 - i)));
      while (p <= limit && p <= this.pdfDoc.numPages) pages.push(p++);
      this.framePageMap.set(i, pages.length ? pages : [this.pdfDoc.numPages]);
    }
  }

  public openOverlayForActiveFrame(): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const f = this.frames[this.activeFrameIdx];
    if (!f || f.isAgainFrame) { this.hooks.showToast(t('beamer.selectASlideFirst')); return; }
    const fp = this.hooks.getFilePath();
    const pages = this.pageRanges?.[this.activeFrameIdx];
    const stamp = this.editStamp();
    this.overlay?.close();
    this.overlay = openOverlayWorkbench({
      onClose: () => { this.overlay = undefined; },
      isCurrent: () => this.validEdit(stamp, false),
      compiled: this.pdfDoc && pages && !this.hooks.isDirtySinceCompile() && !this.previewError
        ? { doc: this.pdfDoc, pages, index: Math.max(0, pages.indexOf(this.currentPreviewPage)) } : undefined,
      fullDoc: this.hooks.getText(), frame: f, workDir: fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', engine: this.hooks.getEngine(),
      onApply: (src) => {
        if (!this.stillCurrent(f, stamp)) return false;
        if (!singleFrame(src)) { this.hooks.showToast(t('beamer.sourceOnly')); return false; }
        if (!this.replaceField(stamp, f.startOffset, f.rawSource, src)) return false;
        this.refreshFrames();
        return true;
      },
    });
  }

  private getFilteredFrames(): BeamerFrame[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.frames.filter((f) => {
      if ((this.filterKind === 'main' && f.isBackup) || (this.filterKind === 'backup' && !f.isBackup)) return false;
      return !q || f.title.toLowerCase().includes(q) || f.sectionTitle.toLowerCase().includes(q) || String(f.index) === q;
    });
  }

  private selectFrame(idx: number, focusEditor = true, page?: number, fromNext = false): boolean {
    if (!this.commitNotesDraftIfNeeded()) return false;
    this.current();
    if (idx < 0 || idx >= this.frames.length) return false;
    this.activeFrameIdx = idx;
    this.selectedIndices = new Set([idx]);
    const f = this.frames[idx];
    this.notesDraft = f.notes.join('\n\n');
    if (this.viewMode === 'preamble') this.viewMode = 'single';
    this.syncViewModeButtons();
    this.syncScope(!focusEditor && this.viewMode === 'single');
    if (focusEditor || this.viewMode === 'full') this.hooks.jumpToLine(f.startLine, focusEditor);
    const pages = this.framePageMap.get(idx);
    const proof = this.liveProof();
    if (proof && page !== undefined) {
      // Re-entering from the next slide with Left should show the last step.
      proof.step = fromNext
        ? proof.count - 1 : Math.max(0, Math.min(proof.count - 1, pages?.indexOf(page) ?? 0));
    }
    this.currentPreviewPage = page ?? pages?.[Math.min(proof?.step ?? 0, pages.length - 1)] ?? 1;
    this.syncActiveFrameRows(true);
    this.syncPreviewChrome();
    void this.renderActiveSlideCanvas();
    return true;
  }

  // Called from a CodeMirror update. Never dispatch back into the editor here.
  public followSourceLine(line: number): void {
    if (this.viewMode !== 'full' || this.notesBase || this.parsedVersion !== this.hooks.getVersion()) return;
    let lo = 0, hi = this.frames.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1, frame = this.frames[mid];
      if (line < frame.startLine) hi = mid - 1;
      else if (line > frame.endLine) lo = mid + 1;
      else {
        if (mid === this.activeFrameIdx) return;
        this.activeFrameIdx = mid;
        this.selectedIndices = new Set([mid]);
        this.notesDraft = frame.notes.join('\n\n');
        this.currentPreviewPage = this.framePageMap.get(mid)?.[0] ?? 1;
        this.syncActiveFrameRows(true);
        this.syncPreviewChrome();
        void this.renderActiveSlideCanvas();
        return;
      }
    }
  }

  // Only an edit completely inside the currently selected slide is eligible.
  // This path never saves the document or replaces the authoritative page map.
  public slideEdit(from: number, to: number) {
    if (!this.active || this.viewMode === 'preamble' || this.notesBase || !this.previewEl.clientWidth) return;
    this.current();
    const frame = this.frames[this.activeFrameIdx];
    if (!frame || frame.isAgainFrame || frame.isFragile || from < frame.startOffset || to > frame.endOffset ||
        frame.rawSource.length > 60000 || !hasBalancedBraces(frame.rawSource) ||
        /\\(?:begin\s*\{(?:verbatim|lstlisting|minted|filecontents)\*?\}|(?:catcode|input|include|read|write|immediate|openout|global|gdef|xdef|newcommand|renewcommand|endofdump|againframe)\b)/.test(frame.rawSource)) return;
    const index = this.activeFrameIdx;
    const first = this.framePageMap.get(index)?.[0] ?? index + 1;
    return { frame, first, version: this.parsedVersion };
  }

  private liveProof() {
    return this.proof && this.proof.frame === this.activeFrameIdx &&
      this.proof.version === this.hooks.getVersion() ? this.proof : undefined;
  }

  public displaySlideProof(frame: BeamerFrame, version: number, file: string, first: number, count: number): void {
    if (!this.active || this.hooks.getVersion() !== version || this.frames[this.activeFrameIdx] !== frame ||
        !Number.isInteger(first) || !Number.isInteger(count) || first < 1 || count < 1 || count > 40) return;
    const previous = this.proof?.frame === this.activeFrameIdx ? this.proof.step :
      this.framePageMap.get(this.activeFrameIdx)?.indexOf(this.currentPreviewPage) ?? 0;
    const step = Math.min(count - 1, Math.max(0, previous));
    this.proof = { file, version, frame: this.activeFrameIdx, first, count, step };
    this.previewError = false;
    void this.renderActiveSlideCanvas();
  }

  private advancePage(delta: number): void {
    const proof = this.liveProof();
    if (!proof) { this.goToPage(this.currentPreviewPage + delta, delta < 0); return; }
    const step = proof.step + delta;
    if (step < 0 || step >= proof.count) {
      const index = this.activeFrameIdx + Math.sign(delta);
      this.selectFrame(index, false, delta < 0 ? this.framePageMap.get(index)?.at(-1) : undefined);
      return;
    }
    proof.step = step;
    const pages = this.framePageMap.get(this.activeFrameIdx);
    if (pages?.length) this.currentPreviewPage = pages[Math.min(step, pages.length - 1)];
    this.syncPreviewChrome();
    void this.renderActiveSlideCanvas();
  }

  private goToPage(page: number, fromNext = false): void {
    if (!this.active || !this.pdfDoc || page < 1 || page > this.pdfDoc.numPages) return;
    const idx = this.pageRanges?.findIndex(pages => pages.includes(page))
      ?? this.frames.findIndex((_, i) => this.framePageMap.get(i)?.includes(page));
    if (idx >= 0 && idx !== this.activeFrameIdx) { this.selectFrame(idx, false, page, fromNext); return; }
    this.currentPreviewPage = page;
    this.syncPreviewChrome();
    void this.renderActiveSlideCanvas();
  }

  private navigateVisibleFrame(delta: -1 | 1): void {
    const visible = this.getFilteredFrames();
    if (!visible.length) return;
    const pos = visible.findIndex((f) => f.index - 1 === this.activeFrameIdx);
    const nextPos = pos < 0
      ? (delta > 0 ? 0 : visible.length - 1)
      : Math.max(0, Math.min(visible.length - 1, pos + delta));
    const targetIdx = visible[nextPos].index - 1;
    if (targetIdx !== this.activeFrameIdx) {
      this.selectFrame(targetIdx, false);
    }
  }

  public hasPendingNotes(): boolean { return !!this.notesBase; }

  public commitNotesDraftIfNeeded(): boolean {
    const f = this.notesBase;
    if (!this.active || !f) return true;
    const fail = (reason: string) => {
      this.hooks.showToast(reason);
      const undo = this.previewEl.querySelector<HTMLButtonElement>('#bm-notes-reset');
      if (undo) undo.hidden = false;
      this.previewEl.querySelector<HTMLTextAreaElement>('#bm-notes-input')?.focus({ preventScroll: true });
      return false;
    };
    if (!hasBalancedBraces(this.notesDraft.trim())) return fail(t('beamer.invalidGroup'));
    this.current();
    const live = this.frames[this.activeFrameIdx];
    const stamp = this.notesStamp;
    if (!stamp || !this.validEdit(stamp, false) || !live || live.index !== f.index ||
        live.startOffset !== f.startOffset || live.rawSource !== f.rawSource) return fail(t('beamer.sourceChanged'));
    const updated = updateFrameNotesInSource(live.rawSource, this.notesDraft);
    if (updated === live.rawSource && this.notesDraft.trim() !== f.notes.join('\n\n').trim())
      return fail(t('beamer.noteStructure'));
    if (!this.replaceField(stamp, live.startOffset, live.rawSource, updated)) return false;
    this.notesBase = null;
    this.notesStamp = undefined;
    this.refreshFrames();
    return true;
  }

  private ensureSidebarChrome(): void {
    const lang = this.getLang();
    const en = lang === 'en';
    if (this.sidebarMounted && this.sidebarLang === lang && this.frameListEl?.isConnected) {
      this.syncViewModeButtons();
      return;
    }
    this.sidebarMounted = true;
    this.sidebarLang = lang;
    this.lastRenderedFramesSig = '';
    this.sidebarEl.innerHTML = `<div class="beamer-sb-top"><button class="beamer-sb-btn" id="bm-rail" title="${t('beamer.foldRail')}" aria-label="${t('beamer.foldRail')}" aria-pressed="${this.sidebarEl.classList.contains('bm-rail')}">≡</button><button class="beamer-sb-btn bm-primary" id="bm-new">${monoIcon('plus')}<span>${tr(en ? 'en' : 'zh', 'beamer.new')}</span></button><button class="beamer-sb-btn" id="bm-overview">${monoIcon('grid')}<span>${tr(en ? 'en' : 'zh', 'beamer.overview')}</span></button><button class="beamer-sb-btn bm-icon-only" id="bm-exit" title="${tr(en ? 'en' : 'zh', 'beamer.exitBeamerModeCtrl')}">${monoIcon('exit')}</button></div>
      <div class="beamer-sb-seg-row"><div class="seg-control" role="group"><button type="button" id="bm-single" class="${this.viewMode === 'single' ? 'active' : ''}">${tr(en ? 'en' : 'zh', 'beamer.slide')}</button><button type="button" id="bm-preamble" class="${this.viewMode === 'preamble' ? 'active' : ''}">${tr(en ? 'en' : 'zh', 'preambleLabel')}</button><button type="button" id="bm-full" class="${this.viewMode === 'full' ? 'active' : ''}">${tr(en ? 'en' : 'zh', 'fullDoc')}</button></div></div>
      <div class="beamer-sb-row2"><input class="beamer-sb-search" id="bm-search" placeholder="${tr(en ? 'en' : 'zh', 'filterPlaceholder')}" value="${escHtml(this.searchQuery)}" /><select class="beamer-sb-filter" id="bm-filter"><option value="all" ${this.filterKind === 'all' ? 'selected' : ''}>${tr(en ? 'en' : 'zh', 'beamer.all')}</option><option value="main" ${this.filterKind === 'main' ? 'selected' : ''}>${tr(en ? 'en' : 'zh', 'beamer.main')}</option><option value="backup" ${this.filterKind === 'backup' ? 'selected' : ''}>${tr(en ? 'en' : 'zh', 'beamer.backup')}</option><option value="sections" ${this.filterKind === 'sections' ? 'selected' : ''}>${tr(en ? 'en' : 'zh', 'beamer.section')}</option></select></div>
      <div class="beamer-frame-list" id="bm-frame-list" role="listbox" aria-multiselectable="true" aria-label="${tr(en ? 'en' : 'zh', 'beamer.slides')}" tabindex="0"></div>
      <div class="beamer-sb-foot"><button id="bm-show-preview" class="beamer-sb-btn">${t('beamer.previewDeck')}</button><button class="beamer-sb-btn" id="bm-doc-settings">${tr(en ? 'en' : 'zh', 'beamer.deckSettings')}</button></div>`;
    this.frameListEl = qs(this.sidebarEl, '#bm-frame-list');
    qs(this.sidebarEl, '#bm-new').onclick = (e) => { e.stopPropagation(); this.openNewSlideModal(); };
    qs(this.sidebarEl, '#bm-overview').onclick = () => this.openOverviewModal();
    qs(this.sidebarEl, '#bm-exit').onclick = () => { if (this.hooks.onExitRequested) this.hooks.onExitRequested(); else this.exit(); };
    for (const mode of ['single', 'preamble', 'full'] as const) {
      qs(this.sidebarEl, '#bm-' + mode).onclick = () => {
        if (this.viewMode === mode || !this.commitNotesDraftIfNeeded()) return;
        this.current();
        this.viewMode = mode;
        this.syncScope(true);
        this.syncViewModeButtons();
      };
    }
    const compact = qs(this.sidebarEl, '#bm-rail');
    compact.onclick = () => {
      compact.setAttribute('aria-pressed', String(this.sidebarEl.classList.toggle('bm-rail')));
      this.syncActiveFrameRows(true);
    };
    qs(this.sidebarEl, '#bm-show-preview').onclick = () => this.setExpanded(true);
    const search = qs<HTMLInputElement>(this.sidebarEl, '#bm-search');
    search.onkeydown = ev => {
      if (ev.isComposing || ev.keyCode === 229 || ev.altKey || ev.metaKey || ev.ctrlKey) return;
      if (ev.key === 'Escape' && search.value) {
        ev.preventDefault();
        ev.stopPropagation();
        search.value = '';
        search.dispatchEvent(new Event('input'));
        this.syncActiveFrameRows(true);
      } else if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
        const first = this.getFilteredFrames()[0];
        if (!first) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (this.selectFrame(first.index - 1, false)) this.frameListEl?.focus({ preventScroll: true });
      }
    };
    search.oninput = () => {
      this.searchQuery = search.value;
      this.lastRenderedFramesSig = '';
      this.renderFrameItems();
    };
    qs<HTMLSelectElement>(this.sidebarEl, '#bm-filter').onchange = (e) => {
      this.filterKind = (e.target as HTMLSelectElement).value as typeof this.filterKind;
      this.lastRenderedFramesSig = '';
      this.renderFrameItems();
    };
    qs(this.sidebarEl, '#bm-doc-settings').onclick = () => this.openDocSettingsModal();

    this.frameListEl.onkeydown = (ev) => {
      if (ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) return;
      if ((ev.target as HTMLElement | null)?.closest('input, textarea, select')) return;
      if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
        ev.preventDefault();
        ev.stopPropagation();
        this.moveFrame(this.activeFrameIdx, ev.key === 'ArrowUp' ? -1 : 1, true);
      } else if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
        ev.preventDefault();
        this.navigateVisibleFrame(ev.key === 'ArrowUp' ? -1 : 1);
      } else if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'Home' || ev.key === 'End')) {
        ev.preventDefault();
        const vis = this.getFilteredFrames();
        if (vis.length) this.selectFrame(ev.key === 'Home' ? vis[0].index - 1 : vis[vis.length - 1].index - 1, false);
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        const f = this.frames[this.activeFrameIdx];
        if (f) this.hooks.jumpToLine(f.startLine);
      } else if (ev.key === 'F2') {
        ev.preventDefault();
        this.startInlineRename(this.activeFrameIdx);
      } else if (ev.key === 'Insert') {
        ev.preventDefault();
        this.openNewSlideModal();
      } else if (ev.key === 'Delete') {
        ev.preventDefault();
        this.deleteSelectedFrames();
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd') {
        ev.preventDefault();
        this.duplicateSelectedFrames();
      }
    };
  }

  private syncViewModeButtons(): void {
    if (!this.sidebarMounted) return;
    selectSegment(this.sidebarEl.querySelector(`#bm-${this.viewMode}`));
  }

  private syncActiveFrameRows(reveal = false): void {
    if (!this.frameListEl) return;
    const changed = new Set([...this.previousSelection, ...this.selectedIndices, this.previousActive, this.activeFrameIdx]);
    for (const idx of changed) {
      const row = this.rowElements.get(idx);
      if (!row) continue;
      const selected = this.selectedIndices.has(idx);
      row.classList.toggle('active', idx === this.activeFrameIdx);
      row.classList.toggle('selected', selected);
      if (row.getAttribute('aria-selected') !== String(selected)) row.setAttribute('aria-selected', String(selected));
    }
    this.previousActive = this.activeFrameIdx;
    this.previousSelection = new Set(this.selectedIndices);
    const active = this.rowElements.get(this.activeFrameIdx);
    if (active) this.frameListEl.setAttribute('aria-activedescendant', active.id);
    else this.frameListEl.removeAttribute('aria-activedescendant');
    if (reveal) active?.scrollIntoView({ block: 'nearest' });
  }

  private flashReorderedRow(idx: number): void {
    const row = this.rowElements.get(idx);
    if (!row) return;
    this.frameListEl?.querySelector('.is-reordered')?.classList.remove('is-reordered');
    row.classList.add('is-reordered');
    row.scrollIntoView?.({ block: 'nearest' });
    if (this.reorderFlashTimer !== null) window.clearTimeout(this.reorderFlashTimer);
    this.reorderFlashTimer = window.setTimeout(() => {
      row.classList.remove('is-reordered');
      this.reorderFlashTimer = null;
    }, 430);
  }

  private renderFrameItems(): void {
    const listEl = this.frameListEl;
    if (!listEl) return;
    const visible = this.getFilteredFrames();
    const sig = `${this.filterKind}|${this.searchQuery}|${visible.map((f) => `${f.index}:${f.title}:${f.sectionTitle}:${f.isBackup ? 1 : 0}:${f.estimatedSteps}`).join('\x1f')}`;
    if (sig === this.lastRenderedFramesSig && this.rowElements.size === visible.length) {
      this.syncActiveFrameRows();
      return;
    }
    this.lastRenderedFramesSig = sig;
    const prevScrollTop = listEl.scrollTop;
    const frag = document.createDocumentFragment();
    this.rowElements.clear();
    let lastSec = '__NONE__';

    for (const f of visible) {
      const idx = f.index - 1;
      if (this.filterKind === 'sections' && f.sectionTitle !== lastSec) {
        lastSec = f.sectionTitle;
        const sh = document.createElement('div');
        sh.className = 'popover-section-label';
        sh.textContent = f.sectionTitle || t('beamer.unsectioned');
        frag.appendChild(sh);
      }
      const row = document.createElement('div');
      const isAct = idx === this.activeFrameIdx;
      row.className = `beamer-frame-row${isAct ? ' active' : ''}${this.selectedIndices.has(idx) ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.id = 'bm-frame-' + idx;
      row.setAttribute('aria-selected', String(this.selectedIndices.has(idx)));
      row.draggable = this.filterKind !== 'sections';
      row.dataset.idx = String(idx);
      row.title = `${f.index}. ${f.title}${f.estimatedSteps > 1 ? t('beamer.steps', { estimatedSteps: f.estimatedSteps }) : ''}`;
      row.setAttribute('aria-label',row.title);
      row.innerHTML = `<span class="bm-num">${f.index}</span><span class="bm-title">${escHtml(f.title)}${f.isBackup ? t('beamer.b') : ''}</span>`;
      row.onclick = (ev) => {
        if ((ev.target as HTMLElement).closest('input')) return;
        if (ev.ctrlKey || ev.metaKey) {
          if (this.selectedIndices.has(idx)) this.selectedIndices.delete(idx);
          else this.selectedIndices.add(idx);
          this.syncActiveFrameRows();
        } else if (ev.shiftKey) {
          this.selectedIndices.clear();
          for (const k of this.rowElements.keys())
            if (k >= Math.min(this.activeFrameIdx, idx) && k <= Math.max(this.activeFrameIdx, idx)) this.selectedIndices.add(k);
          this.syncActiveFrameRows();
        } else {
          if (this.selectFrame(idx, false)) this.frameListEl?.focus({ preventScroll: true });
        }
      };
      row.ondblclick = e => { if (!(e.target as HTMLElement).closest("input")) this.startInlineRename(idx); };
      row.oncontextmenu = (ev) => { ev.preventDefault(); if (!this.selectedIndices.has(idx) && !this.selectFrame(idx, false)) return; this.openFrameContextMenu(ev.clientX, ev.clientY, idx); };
      row.ondragstart = () => { this.dragStamp = this.editStamp(); this.dragFromIdx = idx; row.style.opacity = '0.45'; };
      row.ondragend = () => {
        this.dragFromIdx = -1;
        row.style.opacity = '';
        listEl.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
      };
      row.ondragover = (ev) => {
        if (this.dragFromIdx < 0 || this.dragFromIdx === idx) return;
        ev.preventDefault();
        const r = row.getBoundingClientRect();
        row.classList.toggle('drop-before', ev.clientY < r.top + r.height / 2);
        row.classList.toggle('drop-after', ev.clientY >= r.top + r.height / 2);
      };
      row.ondragleave = () => row.classList.remove('drop-before', 'drop-after');
      row.ondrop = (ev) => {
        ev.preventDefault();
        const before = row.classList.contains('drop-before');
        row.classList.remove('drop-before', 'drop-after');
        const from = this.dragFromIdx;
        this.dragFromIdx = -1;
        if (from >= 0 && from !== idx && this.validEdit(this.dragStamp)) this.reorderFrame(from, before ? idx : idx + 1, false);
      };
      this.rowElements.set(idx, row);
      frag.appendChild(row);
    }

    if (!visible.length) {
      const empty = document.createElement('div');
      empty.className = 'sidebar-empty';
      empty.textContent = t('beamer.noSlides');
      frag.appendChild(empty);
    }
    listEl.replaceChildren(frag);
    listEl.scrollTop = prevScrollTop;
    this.syncActiveFrameRows();
  }

  private startInlineRename(idx: number): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const f = this.frames[idx], row = this.rowElements.get(idx);
    if (!f || f.isAgainFrame || !row) return;
    const input = document.createElement('input');
    input.className = 'sidebar-filter-input';
    const stamp = this.editStamp();
    input.value = editableFrameTitle(f.rawSource);
    const original = input.value;
    row.draggable = false;
    row.querySelector('.bm-title')!.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const val = input.value.trim();
      if (commit && val && input.value !== original && this.stillCurrent(f, stamp)) {
        if (!hasBalancedBraces(val)) this.hooks.showToast(t('beamer.unbalancedBracesInTitle'));
        else {
          const updated = updateFrameTitleInSource(f.rawSource, val);
          if (updated === f.rawSource && val !== original.trim()) this.hooks.showToast(t('beamer.sourceOnly'));
          else this.replaceField(stamp, f.startOffset, f.rawSource, updated);
        }
      }
      this.lastRenderedFramesSig = '';
      this.refreshFrames();
      if (commit) this.frameListEl?.focus({ preventScroll: true });
    };
    input.onkeydown = (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    };
    input.onblur = () => finish(false);
  }

  private insertNewFrameAfter(idx: number, template: string): void {
    if (!this.validEdit(this.editStamp()) || !this.commitNotesDraftIfNeeded()) return;
    this.current();
    const txt = this.hooks.getText();
    const expected = this.frames.map(f => f.rawSource);
    const parsed = parseBeamerFrames(template);
    if (parsed.length !== 1 || parsed[0].rawSource !== template.trim() || hasExternalNote(txt, this.frames, idx)) {
      this.hooks.showToast(t('beamer.sourceOnly'));
      return;
    }
    let pos = this.frames[idx]?.endOffset ?? /\\end\s*\{document\}/.exec(maskBeamerLiterals(txt))?.index ?? txt.length;
    if (this.frames[idx] && /^[\t ]*%/.test(txt.slice(pos))) {
      const next = txt.indexOf('\n', pos);
      pos = next < 0 ? txt.length : next;
    }
    const insert = (pos > 0 && txt[pos - 1] !== '\n' ? '\n\n' : '\n') + template;
    expected.splice(idx + 1, 0, parsed[0].rawSource);
    if (!this.verifyStructure(txt.slice(0, pos) + insert + txt.slice(pos), expected)) return;
    this.hooks.replaceRangeAtomic(pos, pos, insert);
    this.refreshFrames();
    this.selectFrame(Math.min(this.frames.length - 1, idx + 1), true);
  }

  private verifyStructure(after: string, expected: string[]): boolean {
    const frames = parseBeamerFrames(after);
    if (frames.length === expected.length && frames.every((f, i) => f.rawSource === expected[i])) return true;
    this.hooks.showToast(t('beamer.sourceOnly'));
    return false;
  }


  private duplicateSelectedFrames(): void { this.editSelected('copy'); }
  private deleteSelectedFrames(): void { this.editSelected('delete'); }

  private editSelected(action: 'copy' | 'delete'): void {
    if (!this.validEdit(this.editStamp()) || !this.commitNotesDraftIfNeeded()) return;
    this.current();
    const targets = this.frames.filter(f => this.selectedIndices.has(f.index - 1) && this.rowElements.has(f.index - 1));
    if (!targets.length) return;
    if (action === 'copy' && targets.some(f => f.hasExplicitLabel)) {
      this.hooks.showToast(t('beamer.slideHasAnExplicit'));
      return;
    }
    const labels = new Set(targets.map(f => f.frameLabel).filter(Boolean));
    const unresolved = targets.some(f => f.unresolvedFrameLabel);
    if (action === 'delete' && (labels.size || unresolved) && this.frames.some(f =>
      f.againTarget && (unresolved || /[\\{}#%]/.test(f.againTarget) || labels.has(f.againTarget)) && !targets.includes(f))) {
      this.hooks.showToast(t('beamer.slideIsReferencedBy'));
      return;
    }
    const src = this.hooks.getText();
    if (targets.some(f => hasExternalNote(src, this.frames, f.index - 1))) {
      this.hooks.showToast(t('beamer.sourceOnly'));
      return;
    }
    const first = targets[0], last = targets[targets.length - 1];
    const parts: string[] = [];
    let cursor = first.startOffset;
    for (const frame of targets) {
      parts.push(src.slice(cursor, frame.startOffset));
      if (action === 'copy') parts.push(frame.rawSource, '\n\n', frame.rawSource);
      cursor = frame.endOffset;
    }
    const selected = new Set(targets);
    const expected = this.frames.flatMap(frame => !selected.has(frame) ? [frame.rawSource] :
      action === 'copy' ? [frame.rawSource, frame.rawSource] : []);
    const replacement = parts.join('');
    if (!this.verifyStructure(src.slice(0, first.startOffset) + replacement + src.slice(last.endOffset), expected)) return;
    this.hooks.replaceRangeAtomic(first.startOffset, last.endOffset, replacement, first.startOffset);
    this.refreshFrames();
    const idx = Math.min(this.frames.length - 1, first.index - 1 + (action === 'copy' ? 1 : 0));
    if (idx >= 0) this.selectFrame(idx, false);
    this.frameListEl?.focus({ preventScroll: true });
  }

  private moveFrame(idx: number, delta: -1 | 1, keepListFocus = false): void {
    if (!this.rowElements.has(idx)) return;
    const target = idx + delta;
    if (target < 0 || target >= this.frames.length) return;
    this.reorderFrame(idx, delta > 0 ? target + 1 : target, keepListFocus);
  }

  private reorderFrame(fromIdx: number, insertBeforeIdx: number, keepListFocus = false): void {
    if (this.selectedIndices.size > 1) { this.hooks.showToast(t('beamer.singleMove')); return; }
    if (!this.validEdit(this.editStamp()) || !this.commitNotesDraftIfNeeded()) return;
    this.current();
    const txt = this.hooks.getText();
    const res = reorderBeamerFrameInSource(txt, fromIdx, insertBeforeIdx);
    if (!res.ok) {
      if (res.reason === 'unsupported') this.hooks.showToast(t('beamer.sourceOnly'));
      else if (res.reason === 'cross-section') {
        this.hooks.showToast(t('beamer.cannotMoveAcrossBoundaries'));
      } else if (res.reason === 'cross-appendix') {
        this.hooks.showToast(t('beamer.cannotMoveSlidesAcross'));
      }
      return;
    }

    this.hooks.replaceRangeAtomic(res.changedFrom, res.changedTo, res.replacement);
    this.pageRanges = null;
    this.refreshFrames();
    this.selectFrame(res.newIndex, false);
    this.flashReorderedRow(this.activeFrameIdx);
    if (keepListFocus) this.frameListEl?.focus({ preventScroll: true });
  }

  private openFrameContextMenu(x: number, y: number, idx: number): void {
    this.menuClose?.();
    const pop = document.createElement('div');
    pop.className = 'popover visible';
    pop.style.maxHeight = `${Math.max(48, window.innerHeight - 16)}px`;
    pop.style.overflowY = 'auto';
    const onDown = (ev: MouseEvent) => { if (!pop.contains(ev.target as Node)) close(); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); };
    const close = () => { this.menuClose = undefined; window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); pop.remove(); };
    const add = (label: string, fn: () => void, shortcut?: string) => {
      const b = document.createElement('button');
      b.className = 'menu-item';
      const text = document.createElement('span');
      text.textContent = label;
      b.append(text);
      if (shortcut) b.insertAdjacentHTML('beforeend', renderShortcutKeycaps(shortcut));
      b.onclick = () => { close(); fn(); };
      pop.appendChild(b);
    };
    const hints: Partial<Record<SlideAction, string>> = {
      'slide.new': 'Insert', 'slide.rename': 'F2', 'slide.duplicate': 'Ctrl+D',
      'slide.up': 'Alt+↑', 'slide.down': 'Alt+↓', 'slide.delete': 'Delete',
    };
    const menu = this.hooks.slideMenu?.();
    const stamp = this.editStamp();
    for (const action of SLIDE_ACTIONS) {
      if (menu?.visibility?.['slides:' + action] === false) continue;
      add(t(SLIDE_LABELS[action]), () => {
        if (!this.validEdit(stamp)) return;
        this.runSlideAction(action, idx);
      }, hints[action]);
    }
    if (menu?.extras.length && pop.childElementCount) {
      const divider = document.createElement('div');
      divider.className = 'popover-sep';
      pop.append(divider);
    }
    for (const item of menu?.extras ?? []) add(item.label, item.run);
    if (menu && !pop.childElementCount) add(t('menus.customize'), menu.customize);
    document.body.appendChild(pop);
    pop.style.left = `${Math.max(8, Math.min(x, window.innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${Math.max(8, Math.min(y, window.innerHeight - pop.offsetHeight - 8))}px`;
    this.menuClose = close;
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
  }

  public runSlideAction(action: SlideAction, idx = this.activeFrameIdx): void {
    if (!this.active) return;
    switch (action) {
      case 'slide.new': return this.openNewSlideModal();
      case 'slide.rename': return this.startInlineRename(idx);
      case 'slide.duplicate': return this.duplicateSelectedFrames();
      case 'slide.up': return this.moveFrame(idx, -1, true);
      case 'slide.down': return this.moveFrame(idx, 1, true);
      case 'overlay': return this.openOverlayForActiveFrame();
      case 'slide.layout': return void this.saveSlideLayout(idx);
      case 'slide.delete': return this.deleteSelectedFrames();
    }
  }

  private async saveSlideLayout(idx: number): Promise<void> {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const f = this.frames[idx];
    if (!f || f.isAgainFrame || f.hasExplicitLabel) { this.hooks.showToast(t('beamer.slidesWithExplicitLabels')); return; }
    if (this.customLayouts.length >= 30) { this.hooks.showToast(t('beamer.layoutLimit')); return; }
    const layout = { id: `custom_${Date.now()}`, name: f.title.slice(0, 18), schematic: t('beamer.custom'), template: f.rawSource + '\n', isCustom: true };
    this.customLayouts.push(layout);
    try { await this.saveCustomLayouts(); }
    catch {
      this.customLayouts = this.customLayouts.filter(item => item !== layout);
      this.hooks.showToast(t('beamer.layoutError'));
      return;
    }
    this.hooks.showToast(t('beamer.savedLayout', { title: f.title }));
  }

  private ensurePreviewChrome(): void {
    const lang = this.getLang();
    const en = lang === 'en';
    if (this.previewMounted && this.previewLang === lang && this.previewEl.querySelector('#bm-pv-canvas-box')) {
      return;
    }
    this.cancelSlide();
    this.slideObserver?.disconnect();
    this.previewMounted = true;
    this.previewLang = lang;
    this.lastRenderedCanvasPage = -1;
    this.previewEl.innerHTML = `<div class="beamer-pv-head">
        <div style="display:flex;align-items:center;gap:7px;min-width:0"><span id="bm-pv-title" style="font-size:12.4px;font-weight:500;color:var(--ink-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span><span class="bm-stale-pill" id="bm-stale-pill" hidden>${tr(en ? 'en' : 'zh', 'beamer.stale')}</span></div>
        <button class="tb-btn" id="bm-stack" title="${t('beamer.stack')}" aria-label="${t('beamer.stack')}" aria-pressed="${this.previewEl.classList.contains('bm-stacked')}">⇅</button>
        <button class="tb-btn" id="bm-expand" style="height:24px;font-size:12px">${this.expandedPreview ? (tr(en ? 'en' : 'zh', 'beamer.back')) : (tr(en ? 'en' : 'zh', 'preambleFoldExpand'))}</button>
      </div>
      <div class="beamer-pv-canvas-box" id="bm-pv-canvas-box"></div>
      <div class="bm-steps" id="bm-step-line" role="group" aria-label="${t('beamer.overlays')}" hidden></div>
      <div class="beamer-pv-bar">
        <div style="display:flex;align-items:center;gap:4px"><button class="tb-btn" id="bm-step-prev" style="height:24px;min-width:24px;padding:0 4px">${monoIcon('arrowLeft')}</button><span id="bm-step-info" style="font-size:12px;color:var(--ink-secondary);font-variant-numeric:tabular-nums"></span><button class="tb-btn" id="bm-step-next" style="height:24px;min-width:24px;padding:0 4px">${monoIcon('arrowRight')}</button></div>
        <div style="display:flex;align-items:center;gap:3px"><button class="tb-btn" id="bm-overlay-btn" style="height:24px;font-size:12px">${tr(en ? 'en' : 'zh', 'beamer.overlays')}</button><button class="tb-btn${this.notesOpen ? ' active' : ''}" id="bm-notes-btn" style="height:24px;font-size:12px">${tr(en ? 'en' : 'zh', 'beamer.notes')}</button><button class="tb-btn" id="bm-export-btn" style="height:24px;font-size:12px">${tr(en ? 'en' : 'zh', 'beamer.export')}</button></div>
      </div>
      <div class="beamer-notes-box${this.notesOpen ? ' visible' : ''}" id="bm-notes-box"><button type="button" id="bm-notes-reset" class="btn-subtle" hidden>${t('beamer.restoreNotes')}</button><textarea id="bm-notes-input" placeholder="${tr(en ? 'en' : 'zh', 'beamer.speakerNotes')}"></textarea></div>`;
    qs(this.previewEl, '#bm-step-line').onclick = e => {
      const step = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-page]');
      if (!step) return;
      const proof = this.liveProof();
      if (proof) this.advancePage(Number(step.dataset.page) - proof.step - 1);
      else this.goToPage(Number(step.dataset.page));
    };
    const stage = qs(this.previewEl, '#bm-pv-canvas-box');
    this.slideObserver = new ResizeObserver(() => {
      window.clearTimeout(this.resizeTimer);
      if (!this.active || (!this.pdfDoc && !this.liveProof()) || !stage.clientWidth) return;
      this.resizeTimer = window.setTimeout(() => { void this.renderActiveSlideCanvas(); }, 80);
    });
    this.slideObserver.observe(stage);
    const stack = qs(this.previewEl, '#bm-stack');
    stack.onclick = () => {
      stack.setAttribute('aria-pressed', String(this.previewEl.classList.toggle('bm-stacked')));
      this.syncActiveFrameRows(true);
      void this.renderActiveSlideCanvas();
    };
    qs(this.previewEl, '#bm-expand').onclick = () => this.setExpanded(!this.expandedPreview);
    const prev = qs(this.previewEl, '#bm-step-prev'), next = qs(this.previewEl, '#bm-step-next');
    prev.title = t('beamer.prevPage');
    next.title = t('beamer.nextPage');
    prev.onclick = () => this.advancePage(-1);
    next.onclick = () => this.advancePage(1);
    qs(this.previewEl, '#bm-notes-reset').onclick = () => {
      this.notesBase = null;
      this.refreshFrames();
    };
    qs(this.previewEl, '#bm-overlay-btn').onclick = () => this.openOverlayForActiveFrame();
    qs(this.previewEl, '#bm-notes-btn').onclick = () => {
      if (!this.commitNotesDraftIfNeeded()) return;
      this.current();
      this.notesOpen = !this.notesOpen;
      this.syncPreviewChrome();
      if (this.notesOpen) qs(this.previewEl, '#bm-notes-input').focus({ preventScroll: true });
    };
    qs(this.previewEl, '#bm-export-btn').onclick = () => this.openExportModal();
    this.previewEl.querySelector<HTMLTextAreaElement>('#bm-notes-input')?.addEventListener('input', (e) => {
      const input = e.target as HTMLTextAreaElement;
      const f = this.notesBase ?? this.frames[this.activeFrameIdx];
      this.notesDraft = input.value;
      if (f) {
        if (!this.notesBase) this.notesStamp = this.editStamp();
        this.notesBase = this.notesDraft === f.notes.join('\n\n') ? null : f;
      }
    });
  }

  private setExpanded(expand: boolean): void {
    this.expandedPreview = expand;
    this.previewEl.classList.toggle('expanded', expand);
    this.syncPreviewChrome();
    if (expand) qs(this.previewEl, '#bm-expand').focus({ preventScroll: true });
    else if (!this.previewEl.offsetWidth) qs(this.sidebarEl, '#bm-show-preview').focus({ preventScroll: true });
    void this.renderActiveSlideCanvas();
  }

  private syncPreviewChrome(): void {
    if (!this.active) return;
    this.ensurePreviewChrome();
    const en = this.getLang() === 'en';
    const f = this.frames[this.activeFrameIdx];
    const stale = this.hooks.isDirtySinceCompile();
    const proof = this.liveProof();
    const titleEl = this.previewEl.querySelector<HTMLElement>('#bm-pv-title');
    if (titleEl) {
      titleEl.textContent = f
        ? (tr(en ? 'en' : 'zh', 'beamer.slide2', { index: f.index, title: f.title }))
        : (tr(en ? 'en' : 'zh', 'beamer.slidePreview'));
    }
    const staleEl = this.previewEl.querySelector<HTMLElement>('#bm-stale-pill');
    if (staleEl) {
      const uncertain = this.pdfDoc && !this.pageRanges;
      staleEl.hidden = !stale && !proof && !this.previewError && !uncertain;
      staleEl.textContent = this.previewError ? t('beamer.pageError') : proof ? t('beamer.liveSlide')
        : stale ? t('beamer.stale') : t('beamer.unverifiedPage');
    }
    const expandBtn = this.previewEl.querySelector<HTMLElement>('#bm-expand');
    if (expandBtn) {
      expandBtn.textContent = this.expandedPreview ? t('beamer.collapsePreview') : t('preambleFoldExpand');
      expandBtn.setAttribute('aria-expanded', String(this.expandedPreview));
    }
    const pages = proof ? Array.from({ length: proof.count }, (_, i) => i + 1) : this.framePageMap.get(this.activeFrameIdx);
    const step = proof ? proof.step : pages?.indexOf(this.currentPreviewPage) ?? -1;
    const line = qs(this.previewEl, '#bm-step-line');
    line.hidden = !pages || pages.length < 2 || step < 0;
    if (!line.hidden && pages) {
      const key = pages[0] + '/' + pages.length;
      if (line.dataset.range !== key) {
        line.replaceChildren();
        line.dataset.range = key;
        if (pages.length <= 12) {
          for (const [i, page] of pages.entries()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = `${t('beamer.overlays')}  ${i + 1} / ${pages.length}`;
            button.setAttribute('aria-label', button.title);
            button.dataset.page = String(page);
            line.appendChild(button);
          }
        }
      }
      line.classList.toggle('bm-many', pages.length > 12);
      if (pages.length > 12) line.textContent = '';
      else for (const [i, button] of Array.from(line.children).entries()) {
        button.setAttribute('aria-pressed', String(step === i));
        button.classList.toggle('passed', i < step);
      }
    }
    const info = qs(this.previewEl, '#bm-step-info');
    const known = pages && step >= 0;
    info.textContent = known && pages.length > 1
      ? t('beamer.stepCounter', {v0: step + 1, v1: pages.length})
      : f ? (this.activeFrameIdx + 1) + ' / ' + this.frames.length : '—';
    info.title = !proof && this.pdfDoc && !stale ? 'PDF · ' + this.currentPreviewPage + ' / ' + this.pdfDoc.numPages : '';
    line.style.setProperty('--bm-progress', known ? (step+1)/pages.length*100 + '%' : '0%');
    qs<HTMLButtonElement>(this.previewEl, '#bm-step-prev').disabled = proof ? !proof.step && !this.activeFrameIdx : !this.pdfDoc || this.currentPreviewPage < 2;
    qs<HTMLButtonElement>(this.previewEl, '#bm-step-next').disabled = proof ? proof.step + 1 === proof.count && this.activeFrameIdx + 1 === this.frames.length : !this.pdfDoc || this.currentPreviewPage >= this.pdfDoc.numPages;
    qs<HTMLButtonElement>(this.previewEl, '#bm-overlay-btn').disabled = !f || f.isAgainFrame;
    const notes = qs<HTMLButtonElement>(this.previewEl, '#bm-notes-btn');
    notes.disabled = (!f || f.isAgainFrame) && !this.notesOpen;
    notes.classList.toggle('active', this.notesOpen);
    notes.setAttribute('aria-expanded', String(this.notesOpen));
    const noteBox = qs(this.previewEl, '#bm-notes-box');
    noteBox.classList.toggle('visible', this.notesOpen);
    noteBox.inert = !this.notesOpen;
    const input = qs<HTMLTextAreaElement>(noteBox, '#bm-notes-input');
    input.disabled = !this.notesBase && (!f || f.isAgainFrame);
    if (input.value !== this.notesDraft) input.value = this.notesDraft;
    if (!this.notesBase) qs(noteBox, '#bm-notes-reset').hidden = true;
    if (!this.pdfDoc && !proof) {
      const box = qs(this.previewEl, '#bm-pv-canvas-box');
      // Keep the last real frame on screen while the next proof is
      // typesetting, even when a first full build doesn't exist yet.
      if (this.proof?.frame === this.activeFrameIdx && !this.previewError &&
          box.querySelector('.bm-slide-stage')?.hasAttribute('data-proof')) return;
      const hint = this.loadTask ? t('beamer.loadingDeck') : this.previewError ? t('beamer.pageError') : t('beamer.pressCtrlTTo');
      const text = f ? `${f.index} / ${this.frames.length}` : '';
      if (!box.querySelector('.bm-empty-slide-card'))
        box.innerHTML = '<div class="bm-empty-slide-card"><div class="bm-empty-slide-num"></div><div class="bm-empty-slide-title"></div><div class="bm-empty-slide-hint"></div></div>';
      qs(box, '.bm-empty-slide-num').textContent = text;
      qs(box, '.bm-empty-slide-title').textContent = f?.title ?? t('beamer.noSlides');
      qs(box, '.bm-empty-slide-hint').textContent = hint;
    }
  }

  private async renderActiveSlideCanvas(): Promise<void> {
    const box = this.previewEl.querySelector<HTMLElement>('#bm-pv-canvas-box');
    const proof = this.liveProof(), doc = this.pdfDoc;
    if (!this.active || !box || (!proof && !doc)) return;
    if (!box.clientWidth || !box.clientHeight) { this.cancelSlide(); return; }
    const pageNo = proof ? proof.first + proof.step : Math.max(1, Math.min(this.currentPreviewPage, doc!.numPages));
    const width = Math.max(1, box.clientWidth - 32), height = Math.max(1, box.clientHeight - 32);
    const size = `${width}/${height}/${window.devicePixelRatio}/${proof?.file ?? ''}`;
    const request = `${pageNo}/${size}/${this.pdfLoadToken}`;
    if (this.drawing === request) return;
    // Invalidate an in-flight B even when returning to an already painted A.
    this.cancelSlide();
    if (doc === this.lastRenderedCanvasDoc && pageNo === this.lastRenderedCanvasPage &&
        size === this.lastSize && box.querySelector('.bm-slide-stage')) return;
    const token = this.slideRenderToken;
    const controller = this.slideAbort = new AbortController();
    this.drawing = request;
    this.linkPopover?.hideNow();
    box.setAttribute('aria-busy', 'true');
    const valid = () => token === this.slideRenderToken && doc === this.pdfDoc && box.isConnected &&
      proof === this.liveProof() && (!proof || proof.first + proof.step === pageNo);
    let task: pdfjsLib.PDFDocumentLoadingTask | undefined;
    try {
      const source = proof ? await (task = this.proofTask = openAuthenticPdfTask(proof.file, true)).promise : doc!;
      if (!valid()) return;
      if (proof && source.numPages !== proof.first + proof.count - 1) throw new Error('Slide page count');
      const page = await source.getPage(pageNo);
      if (!valid()) return;
      const viewport = page.getViewport({ scale: 1 });
      const scale = Math.min(width / viewport.width, height / viewport.height);
      const canvas = await renderPdfPageToCanvas(page, scale, controller.signal);
      if (!valid()) { canvas.width = canvas.height = 0; return; }
      const stage = document.createElement('div');
      stage.className = 'bm-slide-stage';
      stage.dataset.page = String(proof ? proof.step + 1 : pageNo);
      if (proof) stage.dataset.proof = String(proof.version);
      stage.style.width = canvas.style.width;
      stage.style.height = canvas.style.height;
      stage.appendChild(canvas);
      const old = box.querySelector('canvas');
      box.replaceChildren(stage);
      if (old && !box.closest('.reduce-motion') && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        stage.animate([{opacity:.94},{opacity:1}],{duration:105,easing:'ease-out'});
      if (old) old.width = old.height = 0;
      this.lastSlideScale = scale;
      this.lastSize = size;
      this.lastRenderedCanvasPage = pageNo;
      this.lastRenderedCanvasDoc = doc;
      if (proof) { this.syncPreviewChrome(); return; }
      if (!doc) return;
      if (this.previewError) { this.previewError = false; this.syncPreviewChrome(); }
      const jump = (dest: { pageNum: number }) => { if (doc === this.pdfDoc) this.goToPage(dest.pageNum); };
      if (!this.linkPopover) {
        this.linkPopover = new PdfLinkHoverPopover(document.body, {
          getLang: () => this.getLang(), getDoc: () => this.pdfDoc,
          getPage: p => this.pdfDoc!.getPage(p), getScale: () => this.lastSlideScale,
          onJumpDest: d => this.goToPage(d.pageNum),
        });
      }
      await mountPdfLinkLayer({
        doc, page, wrap: stage, scale, popover: this.linkPopover, onJumpDest: jump,
        onOpenExternal: u => bridge.invoke('shell.openExternal', { url: u }).catch(() => {}),
      }).catch(() => {});
    } catch {
      if (!valid()) return;
      this.previewError = true;
      this.lastRenderedCanvasPage = -1;
      if (!proof) box.textContent = t('beamer.pageError');
      this.syncPreviewChrome();
    } finally {
      if (task && task === this.proofTask) {
        this.proofTask = undefined;
        void task.destroy().catch(() => {});
      }
      if (token === this.slideRenderToken) {
        this.drawing = '';
        this.slideAbort = undefined;
        box.removeAttribute('aria-busy');
      }
    }
  }

  private openNewSlideModal(): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const stamp = this.editStamp();
    const valid = () => this.validEdit(stamp);

    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:620px;height:auto;max-height:80vh',
      html: `<div style="display:flex;justify-content:space-between;align-items:center"><strong style="font-size:13.5px">${t('beamer.newSlide2')}</strong><button class="btn-subtle" id="bm-insert-img">${t('beamer.insertImage')}</button></div><div class="beamer-layout-grid" id="bm-card-grid"></div><div class="settings-footer"><span></span><button class="btn-subtle" id="bm-new-cancel">${t('setCancel')}</button></div>`,
    });
    const grid = qs(box, '#bm-card-grid');
    for (const c of [...getBuiltinBeamerLayouts(), ...this.customLayouts]) {
      const b = document.createElement('button');
      b.className = 'beamer-layout-card';
      b.innerHTML = `<pre class="bm-card-art">${escHtml(c.schematic)}</pre><div class="bm-card-name">${escHtml(c.name)}</div>`;
      b.onclick = () => { close(); if (valid()) this.insertNewFrameAfter(this.activeFrameIdx, c.template); };
      grid.appendChild(b);
    }
    qs(box, '#bm-insert-img').onclick = async () => {
      close();
      const imgs = await bridge.invoke<string[]>('file.pickImages').catch(() => []);
      if (!imgs?.length || !valid()) return;
      const fp = this.hooks.getFilePath(), cp = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', { docDir: fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', srcFile: imgs[0] });
      if (cp?.ok && cp.relPath && valid()) this.insertNewFrameAfter(this.activeFrameIdx, `\\begin{frame}{${t('beamer.figure')}}\n  \\centering\n  \\includegraphics[width=0.82\\linewidth]{${cp.relPath}}\n\\end{frame}\n`);
    };
    qs(box, '#bm-new-cancel').onclick = close;
  }

  private openOverviewModal(): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    this.overviewClose?.();
    const doc = this.pageRanges && !this.hooks.isDirtySinceCompile() ? this.pdfDoc : null;
    const visible = this.getFilteredFrames();
    const pending = new Map<HTMLElement, number>();
    const running = new Map<HTMLElement, AbortController>();
    let observer: IntersectionObserver | undefined;
    let closed = false;
    const release = (host: HTMLElement) => {
      pending.delete(host);
      running.get(host)?.abort();
      const canvas = host.querySelector('canvas');
      if (canvas) { canvas.width = canvas.height = 0; canvas.remove(); }
    };
    const { box, close } = mountModal({
      boxClass: 'settings-box bm-sheet bm-overview', boxStyle: 'width:860px;height:600px',
      html: `<div class="bm-overview-head bm-sheet-head"><strong>${t('beamer.overview')} · ${visible.length}</strong><button class="btn-subtle" id="bm-ov-close">${t('diagClose')}</button></div><div class="beamer-overview-grid" id="bm-ov-grid"></div>`,
      onClose: () => {
        closed = true;
        this.overviewClose = undefined;
        observer?.disconnect();
        pending.clear();
        for (const job of running.values()) job.abort();
        for (const canvas of box.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
      },
    });
    this.overviewClose = close;
    const grid = qs(box, '#bm-ov-grid');
    const pump = () => {
      if (!doc || closed || doc !== this.pdfDoc) return;
      while (running.size < 2 && pending.size) {
        // A card can re-enter before its aborted PDF.js job finishes.
        const host = Array.from(pending.keys()).find(key => !running.has(key));
        if (!host) return;
        const pageNo = pending.get(host)!;
        pending.delete(host);
        const job = new AbortController();
        running.set(host, job);
        void doc.getPage(pageNo).then(async page => {
          if (closed || job.signal.aborted || doc !== this.pdfDoc) return;
          const vp = page.getViewport({ scale: 1 });
          const canvas = await renderPdfPageToCanvas(page, Math.min(176 / vp.width, 104 / vp.height), job.signal, true);
          if (closed || job.signal.aborted || doc !== this.pdfDoc) { canvas.width = canvas.height = 0; return; }
          host.appendChild(canvas);
        }).catch(() => { /* Keep the title and page number available. */ }).finally(() => {
          running.delete(host);
          pump();
        });
      }
    };
    if (doc) {
      observer = new IntersectionObserver(entries => {
        if (closed) return;
        for (const entry of entries) {
          const host = entry.target as HTMLElement;
          if (!entry.isIntersecting) release(host);
          else if (!host.querySelector('canvas') && (!running.has(host) || running.get(host)?.signal.aborted))
            pending.set(host, Number(host.dataset.page));
        }
        pump();
      }, { root: grid, rootMargin: '32px 0px' });
    }
    const fragment = document.createDocumentFragment();
    for (const frame of visible) {
      const idx = frame.index - 1;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `beamer-ov-card${idx === this.activeFrameIdx ? ' active' : ''}`;
      card.title = frame.title;
      card.dataset.idx = String(idx);
      card.innerHTML = `<span class="bm-ov-thumb" data-num="${frame.index}"></span><span class="bm-ov-cap">${frame.index} · ${escHtml(frame.title)}</span>`;
      card.onclick = () => {
        if (!this.stillCurrent(frame)) { close(); return; }
        close();
        this.selectFrame(idx, true);
      };
      const host = card.firstElementChild as HTMLElement;
      const page = this.framePageMap.get(idx)?.[0];
      if (page) { host.dataset.page = String(page); observer?.observe(host); }
      fragment.appendChild(card);
    }
    if (!visible.length) grid.textContent = t('beamer.noSlides');
    grid.appendChild(fragment);
    qs(box, '#bm-ov-close').onclick = close;
    const active = grid.querySelector<HTMLElement>('.active') ?? grid.querySelector<HTMLElement>('button');
    active?.focus({ preventScroll: true });
    active?.scrollIntoView({ block: 'nearest' });
  }

  private openDocSettingsModal(): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const orig = this.hooks.getText(), meta = extractBeamerDocMeta(orig);
    const stamp = this.editStamp();
    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:560px;height:auto',
      html: `<strong style="font-size:13.5px">${t('beamer.beamerDeckSettings')}</strong>
        ${[['bm-m-title', t('beamer.title'), meta.title], ['bm-m-sub', t('beamer.subtitle'), meta.subtitle], ['bm-m-auth', t('beamer.author'), meta.author], ['bm-m-inst', t('beamer.institute'), meta.institute], ['bm-m-date', t('beamer.date'), meta.date]]
          .map(([id, lbl, val]) => `<div class="settings-field-row"><span class="settings-field-label">${lbl}</span><input class="settings-search" id="${id}" value="${escHtml(val)}" /></div>`).join('')}
        <div class="settings-field-row"><span class="settings-field-label">${t('beamer.themeColors')}</span><input class="settings-search" id="bm-m-theme" style="width:140px" value="${escHtml(meta.theme)}" placeholder="metropolis / Madrid" /><input class="settings-search" id="bm-m-color" style="width:140px" value="${escHtml(meta.colorTheme)}" placeholder="${t('beamer.colorTheme')}" /></div>
        <div class="settings-field-row"><span class="settings-field-label">${t('beamer.aspectRatio')}</span><select class="settings-select" id="bm-m-ar">${['169', '1610', '43'].includes(meta.aspectRatio) ? '' : `<option selected value="${meta.aspectRatio}">${meta.aspectRatio}</option>`}<option value="169" ${meta.aspectRatio === '169' ? 'selected' : ''}>${t('beamer.169Widescreen')}</option><option value="1610" ${meta.aspectRatio === '1610' ? 'selected' : ''}>16:10</option><option value="43" ${meta.aspectRatio === '43' ? 'selected' : ''}>${t('beamer.43Standard')}</option></select></div>
        <div class="settings-footer"><span></span><div class="settings-footer-right"><button class="btn-save" id="bm-m-apply">${t('beamer.apply')}</button><button class="btn-subtle" id="bm-m-cancel">${t('setCancel')}</button></div></div>`,
    });
    // A single-line input strips CR/LF. Preserve untouched multiline TeX verbatim.
    const original = new Map(Array.from(box.querySelectorAll<HTMLInputElement>('input'), el => [el.id, el.value]));
    qs(box, '#bm-m-cancel').onclick = close;
    qs(box, '#bm-m-apply').onclick = () => {
      const v = (id: string, previous: string) => {
        const value = qs<HTMLInputElement>(box, `#${id}`).value;
        return value === original.get(id) ? previous : value;
      };
      if (!this.validEdit(stamp, false) || orig !== this.hooks.getText()) {
        this.hooks.showToast(t('beamer.sourceChanged')); return;
      }
      const updated = {
        title: v('bm-m-title', meta.title), subtitle: v('bm-m-sub', meta.subtitle), author: v('bm-m-auth', meta.author),
        institute: v('bm-m-inst', meta.institute), date: v('bm-m-date', meta.date),
        theme: v('bm-m-theme', meta.theme).trim() || 'default', colorTheme: v('bm-m-color', meta.colorTheme).trim() || 'default', fontTheme: meta.fontTheme, aspectRatio: qs<HTMLSelectElement>(box, '#bm-m-ar').value,
      };
      if ((Object.keys(updated) as (keyof typeof updated)[]).some(k => updated[k] !== meta[k] && !hasBalancedBraces(updated[k]))) { this.hooks.showToast(t('beamer.invalidGroup')); return; }
      const changed = applyBeamerDocMeta(orig, updated);
      if (changed === orig && (Object.keys(updated) as (keyof typeof updated)[]).some(k => updated[k] !== meta[k])) {
        this.hooks.showToast(t('beamer.sourceOnly'));
        return;
      }
      if (changed !== orig) {
        const before = documentStart(orig), after = documentStart(changed);
        if (before < 0 || after < 0) return;
        if (!this.replaceField(stamp, 0, orig.slice(0, before), changed.slice(0, after))) return;
        this.refreshFrames();
      }
      close();
    };
  }

  private openExportModal(): void {
    if (!this.commitNotesDraftIfNeeded()) return;
    this.current();
    const stamp = this.editStamp();
    const fp = this.hooks.getFilePath(), defaultDir = fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', defaultPrefix = fp ? (fp.split(/[\\/]/).pop() || 'slides').replace(/\.tex$/i, '') : 'slides';
    const { box, close, isOpen } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:520px;height:auto',
      html: `<strong style="font-size:13.5px">${t('beamer.exportPdf')}</strong>
        <label class="rad-row"><input type="radio" name="bmexp" value="projection" checked /><span>${t('beamer.audience')} (<code>-projection.pdf</code>)</span></label>
        <label class="rad-row"><input type="radio" name="bmexp" value="speaker" /><span>${t('beamer.presenter')} (<code>-speaker.pdf</code>)</span></label>
        <label class="rad-row"><input type="radio" name="bmexp" value="both" /><span>${t('beamer.exportBoth')}</span></label>
        <div class="settings-field-row"><span class="settings-field-label">${t('beamer.filenamePrefix')}</span><input class="settings-search" id="bm-exp-prefix" value="${escHtml(defaultPrefix)}" /></div>
        <div id="bm-exp-status" style="font-size:12px;color:var(--ink-secondary);min-height:18px;overflow-wrap:anywhere;max-height:25vh;overflow:auto"></div>
        <div class="settings-footer"><span></span><div class="settings-footer-right"><button class="btn-save" id="bm-exp-run">${t('beamer.export2')}</button><button class="btn-subtle" id="bm-exp-cancel">${t('setCancel')}</button></div></div>`,
    });
    const statusEl = qs(box, '#bm-exp-status');
    qs(box, '#bm-exp-cancel').onclick = close;
    const run = qs<HTMLButtonElement>(box, '#bm-exp-run');
    const prefixField = qs<HTMLInputElement>(box, '#bm-exp-prefix');
    statusEl.setAttribute('role', 'status');
    run.onclick = async () => {
      if (run.disabled) return;
      const mode = qs<HTMLInputElement>(box, 'input[name="bmexp"]:checked').value;
      const prefix = prefixField.value.trim() || 'slides';
      if (/[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(prefix) || prefix.length > 180) {
        statusEl.textContent = t('beamer.invalidFile');
        prefixField.focus();
        return;
      }
      const raw = this.hooks.getText(), start = documentStart(raw), engine = this.hooks.getEngine();
      if (!this.validEdit(stamp, false) || start < 0) { statusEl.textContent = t('beamer.sourceChanged'); return; }
      const fields = box.querySelectorAll<HTMLInputElement>('input');
      const saved: string[] = [];
      const separator = getCurrentLang() === 'en' ? ', ' : '，';
      run.disabled = true;
      fields.forEach(f => f.disabled = true);
      try {
        const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: t('beamer.chooseExportFolder') });
        if (!isOpen()) return;
        if (!picked?.path) { statusEl.textContent = t('beamer.exportCanceled'); return; }
        if (!this.validEdit(stamp, false)) { statusEl.textContent = t('beamer.sourceChanged'); return; }
        const jobs: [string, string][] = [];
        if (mode !== 'speaker') jobs.push(['-projection', '\\setbeameroption{hide notes}']);
        if (mode !== 'projection') jobs.push(['-speaker', '\\usepackage{pgfpages}\n\\setbeameroption{show notes on second screen=right}']);
        const files: [string, string][] = [];
        for (const [tag, option] of jobs) {
          const suf = tag + '.pdf';
          statusEl.textContent = t('beamer.building', { prefix, suf });
          const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
            workDir: defaultDir, texSource: raw.slice(0, start) + option + '\n' + raw.slice(start),
            engine, jobTag: 'beamer_export', baseName: 'slides' + tag,
          });
          if (!isOpen()) return;
          if (!this.validEdit(stamp, false)) { statusEl.textContent = t('beamer.sourceChanged'); return; }
          if (!res?.ok || !res.pdfPath) { statusEl.textContent = t('beamer.failedToBuild', { prefix, suf }); return; }
          files.push([tag, res.pdfPath]);
        }
        for (const [tag, path] of files) {
          // Let the native atomic copy arbitrate collisions, including simultaneous exports.
          for (let copy = 1; ; ++copy) {
            if (!isOpen()) return;
            const dst = `${picked.path}\\${prefix}${tag}${copy === 1 ? '' : ' (' + copy + ')'}.pdf`;
            const res = await bridge.invoke<{ ok: boolean; exists?: boolean }>('file.exportCopy', {
              srcPath: path, dstPath: dst, overwrite: false,
            });
            if (res?.ok) { saved.push(dst); break; }
            if (!res?.exists || copy >= 100) throw new Error('export');
          }
        }
        statusEl.textContent = t('beamer.exportedFiles', { files: saved.join(separator) });
      } catch {
        if (isOpen()) statusEl.textContent = [t('beamer.exportFailed'), ...saved].join(separator);
      } finally {
        if (isOpen()) {
          run.disabled = false;
          fields.forEach(f => f.disabled = false);
        }
      }
    };
  }
}
