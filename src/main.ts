import { EditorView } from '@codemirror/view';
import { ReviewMicroBar, isCurrentReviewRange, type ReviewTarget } from './editor/reviewMicroBar';
import { reviewStateField } from './editor/reviewExtension';
import type { ConnectionHost, LocalAgentStatusPayload } from './features/agent/localAgentPanel';
import { previewRpc, type PreviewDone } from './bridge/nativeBridge';
import { draftFormula, estimateCounters, extractPreamble, extractPreviewBlock, FragmentCache } from './features/preview/liveTexPreview';
import { sourceSyncBeam, fireInverseAgentBeam } from './ui/syncOptics';
import { PdfPreviewLens } from './pdf/pdfPreviewLens';
import {
  bridge, AppInitPayload, AppSettings, ConflictCopyEntry, CustomCommandSpec, DEFAULT_SETTINGS, sanitizeSettings,
  CompileDoneEvent, Diagnostic, PreloadedDoc, ProjectEntry, SyncFolderInfo, SyncProjectPolicy, WindowBounds, WindowLayoutMode,
} from './bridge/nativeBridge';
import './styles/ipad.css';
import './ui/lineMotion.css';
import { errorLine } from './ui/lineMotion';
import './ui/researchResume.css';
import { showResume, type ResumeAction } from './ui/researchResume';
import { lineAnchor, relocateWithStructure, remapEdit, type WritingStructure } from './features/collaboration/writingPosition';
import type { WorkspaceProjectState } from './features/collaboration/workspaceMemory';
import type { TimelineSource } from './features/collaboration/timelineStore';
import type { PaperGraph, PaperLevel, PaperNode } from './features/paperMap/types';
import type { PaperMapController } from './features/paperMap/controller';
import { IS_IPADOS, IS_MACOS, joinPlatformPath, normalizePathForCompare as mapKey } from './bridge/platform';
import { LatexEditorController, EditorCallbacks, OutlineHeading, LabelAnchor, EditorBufferSnapshot } from './editor/latexEditor';
import {
  parseAuxLabels, resolveLabelsByDestName, resolveLabelsAtSourceLine,
  detectDocumentUsesCleveref, buildCiteInsertion, type AuxLabelRecord,
} from './pdf/pointToCite';
import type { PointToCitePayload, PointToCiteResult } from './pdf/pointToCiteUi';
import type { Text } from '@codemirror/state';
import { agentSourceBytes, sourceBreaks, sourceBytes, syncDiskBreaks, type SourceBreaks } from './editor/sourceBytes';
import { DraftRecovery, type DraftCopy } from './features/collaboration/draftRecovery';
import { AmbientContextChipController, ContextActionKind } from './editor/contextChips';
import { parseBibPeekEntries, BibPeekEntry, resolveLabelInText, ResolvedLabelTarget } from './editor/hoverPeek';
import { installCitationEdit } from './features/citation/install';
import { findMathAtCursorInDoc, setDynamicKatexMacros } from './editor/mathPreview';
import { afterSurfaceExit, createModalShell, escHtml, mountModal, qs, takeSelection, settleSelection } from './ui/dom';
import { applyAppearanceToDocument } from './ui/appearanceRuntime';
import { monoIcon, playCloudIcon, playIcon, stopIcon, renderShortcutKeycaps } from './ui/icons';
import { PaletteResults } from './ui/paletteResults';
import { bufferDirectories, handleBufferKey } from './ui/bufferLabels';
import { Lang, tr, explainTexDiagnostic, setCurrentLang, applyI18nToDom } from './ui/i18n';
import type { MessageKey } from './ui/locales/zh-CN';
import {
  DiagQuickFixController, computeDeterministicTexFix, buildDiagQuickFixPrompt, computeErrorContextRange,
  type TranslatedDiagnostic,
} from './ui/diagQuickFix';

import type { SettingsModalController, SettingsTabId } from './ui/settingsModal';
import type { NativePdfDock } from './ui/nativePdfDock';
type PdfPane = EmbeddedPdfPaneController | NativePdfDock;
import type { EmbeddedPdfPaneController, EmbeddedPdfReadingState } from './ui/embeddedPdfPane';
import type { CustomFindBarController } from './ui/findBar';
import type { WelcomeViewController } from './ui/welcomeView';
import type { ArticleStructure, ArticleTheoremObj } from './features/article/articleManager';
import {
  DROPPABLE_IMAGE_EXTS,
  isDroppableImagePath,
  buildDropDedupSignature,
  detectDocumentUsesSubcaption,
  sanitizeFigureLabelStem,
  buildDroppedFiguresSnippet,
  fitFocusName,
} from './core/editorDropHelpers';
import { controlLocalAgent, isLocalAgentDesktopTransport, mountLocalAgentBridge } from './core/localAgentHost';
import { AgentActivityController, type AiPilotActivityEvent, type AiPilotState } from './features/agent/agentActivity';
import { mountAgentOptics, type AgentOpticsHandle } from './features/agent/agentOptics';
import type { OpticalImpactSummary } from './pdf/opticalDiffModel';
export {
  DROPPABLE_IMAGE_EXTS,
  isDroppableImagePath,
  buildDropDedupSignature,
  detectDocumentUsesSubcaption,
  sanitizeFigureLabelStem,
  buildDroppedFiguresSnippet,
};
import {
  buildPaletteCommands,
  COMMAND_BY_ID,
  menuExtras,
  dispatchCaptureReviewKeydown,
  dispatchGlobalKeydown,
  type CommandAppHost,
  type CommandItem,
} from './core/commandRegistry';
import {
  renderContextMenuPopover,
  renderEnginePopover,
  renderMainMenuPopover,
  type MenuUiPrimitives,
} from './core/menuBuilder';
import type { PinnedReferencePanel } from './features/article/pinnedRefPanel';
import { ReadingHistory, readingPoint, type ReadingPoint, type ReadingDirection } from './features/article/readingHistory';
import { readingCenter } from './pdf/readingCenter';
import type { BeamerModeController } from './features/beamer/beamerMode';
import { isBeamerDocument as isBeamerText, type BeamerFrame } from './features/beamer/beamerParser';
import type { WorkspaceMemoryManager } from './features/collaboration/workspaceMemory';
import type { CollabDrawerController, CollabTab } from './features/collaboration/collabDrawer';
import type { AgentDrawerController, AgentBackendId } from './features/agent/agentDrawer';
import type { LocalAgentBridgeController } from './features/agent/localAgentBridge';
import type { TexlabClient } from './features/lsp/texlabClient';

const desktopHost = bridge.transport === 'webview2' || (IS_MACOS && bridge.transport === 'webkit');
const supportsIpadSharing = desktopHost;
const formatEngineLabel = (eng: string, l: Lang): string =>
  ({ auto: tr(l, 'engineAuto'), xelatex: 'XeLaTeX', pdflatex: 'pdfLaTeX', lualatex: 'LuaLaTeX', latexmk: 'Latexmk' }[eng.toLowerCase()] || eng);

const ICONS = {
  doc: monoIcon('doc', 'doc-icon'), sidebar: monoIcon('sidebar'), search: monoIcon('search'),
  chevron: monoIcon('chevron', 'tiny-chev'), dualPane: monoIcon('dualPane'), more: monoIcon('more'),
  play: playIcon, playCloud: playCloudIcon, stop: stopIcon,
  min: `<svg viewBox="0 0 12 12"><line x1="2" y1="6" x2="10" y2="6"/></svg>`,
  max: `<svg viewBox="0 0 12 12"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="0.8"/></svg>`,
  restore: `<svg viewBox="0 0 12 12"><rect x="2" y="3.5" width="6.2" height="6.2" rx="0.7"/><path d="M4.2 3.5V2.2h5.6v5.6H8.5"/></svg>`,
  close: `<svg viewBox="0 0 12 12"><line x1="2.5" y1="2.5" x2="9.5" y2="9.5"/><line x1="9.5" y1="2.5" x2="2.5" y2="9.5"/></svg>`,
};

interface ExternalSyncSnapshot { filePath: string; syncVersion: number; prevText: string; nextText: string; added: number; removed: number; }
import { visualTarget } from './features/visual/visualTarget';
import { rootDirective } from './features/article/rootDirective';
import { literalPath, magicRootPath } from './features/paperMap/texScan';
import { PendingGraphs } from './features/paperMap/pendingGraph';
type CompilePhaseAttr = '' | 'pass1' | 'bib' | 'pass2' | 'sync' | 'warn' | 'success' | 'error';
type HoverPeekProviderV21 = EditorCallbacks['hoverPeek'] & {
  getAuxLabel?: (label: string) => AuxLabelRecord | null | undefined;
};
type EditorCallbacksV21 = Omit<EditorCallbacks, 'hoverPeek'> & {
  hoverPeek: HoverPeekProviderV21;
  onGutterDblClick?: (line: number) => void;
};
interface EditorV21AuxHooks {
  setAuxLabels?: (map: ReadonlyMap<string, AuxLabelRecord> | null) => void;
  setGhostLabelsVisible?: (visible: boolean) => void;
}
interface ExtendedCiteInsertion {
  insertText: string;
  commandUsed: string;
  replaceBefore?: number;
  replaceAfter?: number;
  duplicate?: boolean;
  merged?: boolean;
  displayText?: string;
  cursorOffset?: number;
}
interface PdfLinkPinRequestLike {
  dest?: {
    pageNum?: number;
    page?: number;
    xPt?: number | null;
    yPt?: number | null;
    destName?: string;
    kind?: string;
  };
  labelText?: string;
  previewWidth?: number;
  previewHeight?: number;
}
const VALID_PDF_PAPER_COLORS = new Set<AppSettings['pdfPaperColor']>(['white', 'warm', 'cool', 'sage', 'night']);
const isPdfPaperColorValue = (v: unknown): v is AppSettings['pdfPaperColor'] =>
  typeof v === 'string' && VALID_PDF_PAPER_COLORS.has(v as AppSettings['pdfPaperColor']);

export interface OpenBuffer {
  indexedChildren?: Set<string>;
  diskInvalidated?: boolean;
  mapScope?: 'project' | 'compile';
  draftKey: string; recoveredName?: string;
  id: string; filePath: string; untitledSeq: number; stateSnap: EditorBufferSnapshot | null;
  lastKnownMtime: number; lastKnownSha256: string; lastKnownHasBom: boolean;
  diagnostics: Diagnostic[]; lspDiagnostics: Diagnostic[]; currentPdfPath: string;
  dirtySinceCompile: boolean; lastExternalSyncSnapshot: ExternalSyncSnapshot | null;
  scopedHeading: OutlineHeading | null;
  isDropboxDoc: boolean; syncProvider: string; dropboxWriteBack: boolean;
  syncIncludeSynctex: boolean; followSyncPdf: boolean;
  localBuiltPdfPath: string; syncedPdfPath: string; pendingPublish: boolean;
  lastCompileRootPath: string; fullCompileLog: string;
  dirtyExtState: { add: number; del: number; sha256: string } | null;
}

class TeXEditorApp {
  public settings: AppSettings = { ...DEFAULT_SETTINGS };
  public editor!: LatexEditorController;
  public settingsModal: SettingsModalController | null = null;
  private trialAvailable = false;
  public findBar: CustomFindBarController | null = null;
  public welcomeView: WelcomeViewController | null = null;
  public contextChips!: AmbientContextChipController;
  private reviewBar?: ReviewMicroBar;
  public diagQuickFix: DiagQuickFixController | null = null;
  public pinnedRef: PinnedReferencePanel | null = null;
  public beamerCtrl: BeamerModeController | null = null;
  public collabDrawer: CollabDrawerController | null = null;
  public agentDrawer: AgentDrawerController | null = null;
  public localAgentBridge: LocalAgentBridgeController | null = null;
  public agentActivity: AgentActivityController | null = null;
  public agentOptics: AgentOpticsHandle | null = null;
  public texlab: TexlabClient | null = null;
  public embeddedPdf: PdfPane | null = null;
  private lastReportedPdfState: { pdfPath: string; open: boolean; page: number; totalPages: number; zoom: number; stale: boolean } = {
    pdfPath: '',
    open: false,
    page: 0,
    totalPages: 0,
    zoom: 100,
    stale: false,
  };

  private resetReportedPdfState(): void {
    this.readingPdf = undefined;
    this.lastReportedPdfState = {
      pdfPath: '',
      open: false,
      page: 0,
      totalPages: 0,
      zoom: 100,
      stale: false,
    };
  }

  public currentFilePath = '';
  public currentPdfPath = '';
  public openBuffers: OpenBuffer[] = [];
  public activeBufferId = '';
  public isCompiling = false;
  public focusMode = false;
  public focusBarVisible = false;
  public lastCompileResult: CompileDoneEvent | null = null;
  public activeHeading: OutlineHeading | null = null;
  public scopedHeading: OutlineHeading | null = null;
  public articleStruct: ArticleStructure | null = null;
  public startupMetrics = { nativeBootMs: 0, firstEditorPaintMs: 0, warmOpenCount: 0, lastWarmOpenMs: 0 };

  private nextBufferSeq = 1;
  private nextUntitledSeq = 1;
  private mapCompanion?: import('./features/paperMap/companion').Companion;
  private paperMap: PaperMapController | null = null;
  private mapRequest?: AbortController;
  private mapParent?: { path: string; root: string };
  private reading?: ReadingHistory;
  private readingPdf?: ReadingPoint['pdf'];
  private docGeneration = 0;
  private lastKnownMtime = 0;
  private lastKnownSha256 = '';
  private lastKnownHasBom = false;
  private lastReviewCounts = { comments: 0, changes: 0 };
  private activeCompileGen = -1;
  private activeCompileBufId = '';
  private activeCompilePath = '';
  private fixVersion = -1;
  private activeCompileVersion = -1;
  private compilePhaseTimer: number | null = null;
  private pendingAgentSelectionOverride: { from: number; to: number } | null = null;
  private currentAuxLabels: Map<string, AuxLabelRecord> | null = null;
  private lastImageDropSig = '';
  private lastImageDropNames = new Set<string>();
  private lastImageDropAt = 0;
  private layoutSwitchSeq = 0;
  private beamerPausedByFocus = false;
  private beamerRequest = 0;
  private sidebarAutoHiddenBySingle = false;
  private isDropboxDoc = false;
  private syncProvider = '';
  private dropboxWriteBack = false;
  private syncIncludeSynctex = false;
  private followSyncPdf = false;
  private localBuiltPdfPath = '';
  private syncedPdfPath = '';
  private activeProjectRootDir = '';
  private activeProjectRootPdf = '';
  private pendingPublish = false;
  private lastCompileRootPath = '';
  private dirtyExtState: OpenBuffer['dirtyExtState'] = null;
  private conflictCopies: ConflictCopyEntry[] = [];
  private activeConflictBanner: ConflictCopyEntry | null = null;
  private conflictDismissedPaths = new Set<string>();
  private externalBannerMode: 'dirty-ext' | 'conflict-copy' = 'dirty-ext';
  private dirtySinceCompile = false;
  private lastDirtyUiState: boolean | null = null;
  private sidebarDirty = false;
  private sidebarSignature: unknown[] = [];
  private sidebarObjects?: import('./features/paperMap/objectSidebar').ObjectSidebarState;
  private completionSymbolsDirty = false;
  private structTimer: number | null = null;
  private structIdle: number | null = null;
  private beamerRefreshTimer: number | null = null;
  private pauseCompileTimer: number | null = null;
  private workspaceSaveTimer: number | null = null;
  private workspaceDue = 0;
  private boundsDirty = false;
  private focusNameObserver: ResizeObserver | null = null;
  private externalReadCache = new Map<string, { mtimeMs: number; size: number; content: string }>();
  private analysisEpoch = 0;
  private inFlightAnalysis: { key: string; doc: Text; epoch: number; promise: Promise<void> } | null = null;
  private clearArticleParseCacheFn: (() => void) | null = null;
  private lastAnalysis?: {
    root: string; paths: string[]; pathKeys: string[]; generation: number; doc: Text; lang: Lang;
    bibPaths: string[]; complete: boolean; completionMode: AppSettings['completionMode'];
  };
  private bibEntriesCache = new Map<string, { mtimeMs: number; size: number; entries: BibPeekEntry[] }>();
  private lastBibTexts: string[] = [];
  private sbVirtual: {
    kind: 'sections' | 'theorems' | 'files' | 'labels';
    items: any[];
    rowH: number;
    lastStart: number;
    lastEnd: number;
    rafId: number | null;
    topSpacer: HTMLElement | null;
    botSpacer: HTMLElement | null;
    sliceHost: HTMLElement | null;
  } | null = null;
  private sidebarResize?: ResizeObserver;
  private sbViewH = 0;
  private sbScrollTop = 0;
  private externalSyncLock = false;
  private pendingExternalRecheck = false;
  private saveInFlight: Promise<boolean> | null = null;
  private recovery: DraftRecovery | null = null;
  private closingWindow = false;
  private lastExternalSyncSnapshot: ExternalSyncSnapshot | null = null;
  private lspDiagnostics: Diagnostic[] = [];
  private cachedBibEntries: BibPeekEntry[] = [];
  private workspaceMemory: WorkspaceMemoryManager | null = null;
  private verifyMode = false;
  private stageVerification = false;
  private lastEdit: { line: number; col: number } | null = null;
  private resumeError = 0;
  private resumeState: { external: boolean; error: number; cursor: number } | null = null;
  private removeResume?: () => void;
  private timelineTicket = 0;
  private closeTimeline?: () => void;
  private historyTail: Promise<void> = Promise.resolve();
  private restoredDocs = new WeakSet<Text>();
  private historyFailed = false;
  private warmOpenQueue: Promise<void> = Promise.resolve();

  private shellEl!: HTMLElement; private splitStageEl!: HTMLElement; private splitResizerEl!: HTMLElement; private embeddedPdfEl!: HTMLElement;
  private embeddedPdfEnsurePromise: Promise<PdfPane> | null = null;
  private bufferTabsEl!: HTMLElement; private fileNameEl!: HTMLElement; private fileDirtyEl!: HTMLElement;
  private sidebarBtn!: HTMLButtonElement; private scopeBtn!: HTMLButtonElement; private scopeRuleEl!: HTMLElement;
  private scopeBannerEl!: HTMLElement; private scopeBannerTextEl!: HTMLElement;
  private pdfBtn!: HTMLButtonElement; private problemBtn!: HTMLButtonElement; private compileMainBtn!: HTMLButtonElement;
  private menuTriggerBtn!: HTMLButtonElement; private maxBtn!: HTMLButtonElement; private focusMaxBtn!: HTMLButtonElement;
  private externalBannerEl!: HTMLElement; private statusDiffBtn!: HTMLButtonElement;
  private statusReviewBtn!: HTMLButtonElement; private agentTopBtn!: HTMLButtonElement;
  private statusWordCountBtn!: HTMLButtonElement; private statusPublishBtn!: HTMLButtonElement;
  private statusMsgEl!: HTMLElement; private statusEngineBtn!: HTMLButtonElement; private statusPosEl!: HTMLElement;
  private lastStatusRender: ((l: Lang) => string) | null = null;
  private statusTimer = 0;
  private setStatus(render: (l: Lang) => string, error = false, duration = 3500): void {
    window.clearTimeout(this.statusTimer);
    this.statusMsgEl.setAttribute('role', error ? 'alert' : 'status');
    const message = render(this.lang);
    const idle = message === tr(this.lang, 'ready');
    const note = this.statusMsgEl.parentElement!;
    note.classList.remove('is-leaving');
    this.lastStatusRender = idle ? null : render;
    this.statusMsgEl.textContent = idle ? '' : message;
    this.syncStatusChromeVisibility();
    if (!idle && !error && !this.isCompiling) {
      this.statusTimer = window.setTimeout(() => {
        note.classList.add('is-leaving');
        afterSurfaceExit(note, () => {
          if (!note.classList.contains('is-leaving')) return;
          this.lastStatusRender = null;
          this.statusMsgEl.textContent = '';
          note.classList.remove('is-leaving');
          this.syncStatusChromeVisibility();
        });
      }, duration);
    }
  }
  private wordCountTimer: number | null = null;
  private snippetPackSyncSeq = 0;
  private projectProfilesByDir = new Map<string, { name: string; rootPath: string; engine: AppSettings['preferredEngine'] } | null>();
  private profileLoadPromises = new Map<string, Promise<void>>();
  private layoutActionSeq = 0;
  private externalRetryCount = 0;
  private externalRetryTimer: number | null = null;
  private beamerAutoEntered = false;
  private sidebarEl!: HTMLElement; private sidebarFilterWrap!: HTMLElement; private sidebarFilterInput!: HTMLInputElement; private sidebarListEl!: HTMLElement;
  private diagDrawerEl!: HTMLElement; private diagBodyEl!: HTMLElement; private diagTabMode: 'issues' | 'log' = 'issues';
  private fullCompileLog = ''; private diagnostics: Diagnostic[] = []; private projectEntries: ProjectEntry[] = [];
  private cachedHeadings: OutlineHeading[] = []; private cachedLabels: LabelAnchor[] = [];
  private focusTopbarEl!: HTMLElement; private focusFileSlotEl!: HTMLElement; private focusIslandDirtyEl!: HTMLElement;
  private focusIslandSepEl!: HTMLElement; private focusIslandSecEl!: HTMLElement; private focusErrBtn!: HTMLButtonElement;
  private islandHideTimer: number | null = null; private toastEl!: HTMLElement; private toastTimer: number | null = null;

  private activePopover: HTMLElement | null = null; private activeSubmenu: HTMLElement | null = null;
  private activeSubmenuTrigger: HTMLElement | null = null; private submenuCloseTimer: number | null = null;
  private submenuPortal!: HTMLElement; private lastPopoverAnchor: HTMLElement | null = null;
  private projectPopover!: HTMLElement; private scopePopover!: HTMLElement; private enginePopover!: HTMLElement;
  private mainMenuPopover!: HTMLElement; private contextMenuPopover!: HTMLElement;
  private paletteBackdrop!: HTMLElement; private paletteInput!: HTMLInputElement;
  private paletteMenu?: AbortController;
  private paletteList!: HTMLElement;
  private paletteResults!: PaletteResults;
  private compileDoneResolvers: ((ev: CompileDoneEvent) => void)[] = [];

  public get lang(): Lang { return this.settings.language === 'en' ? 'en' : 'zh'; }

  async boot(init: AppInitPayload | null): Promise<void> {
    this.trialAvailable = init?.trialAvailable === true;
    this.verifyMode = Boolean(init?.verifyDir);
    if (bridge.isNative && !this.verifyMode) this.recovery = this.createRecovery();
    let migratedPatch: Partial<AppSettings> | null = null;
    if (init?.settings) {
      this.settings = sanitizeSettings(init.settings);
      const prevSchema = typeof init.settings.settingsSchemaVersion === 'number' && Number.isFinite(init.settings.settingsSchemaVersion)
        ? init.settings.settingsSchemaVersion
        : 1;
      if (prevSchema < 4) {
        const patch: Partial<AppSettings> = { settingsSchemaVersion: 4 };
        if (prevSchema < 2) {
          if (this.settings.editorFontFamily === 'editorial-sans') { this.settings.editorFontFamily = 'geist-mono'; patch.editorFontFamily = 'geist-mono'; }
          if (this.settings.editorFontSize === 15) { this.settings.editorFontSize = 14; patch.editorFontSize = 14; }
          if (this.settings.editorLineHeight === 1.72) { this.settings.editorLineHeight = 1.65; patch.editorLineHeight = 1.65; }
          this.settings.autoFoldPreamble = false; patch.autoFoldPreamble = false;
          this.settings.liveMathMode = false; patch.liveMathMode = false;
        }
        // Migrate to v2.0.0 schema 4: keep AI & Beamer auto-slides ON by default, quiet math preview & chips OFF
        this.settings.autoDetectSlides = true; patch.autoDetectSlides = true;
        this.settings.showStatusAi = true; patch.showStatusAi = true;
        this.settings.mathPreviewEnabled = false; patch.mathPreviewEnabled = false;
        this.settings.contextChipsEnabled = false; patch.contextChipsEnabled = false;
        if (this.settings.darkTheme && init.settings.enabledExtensions?.appearanceThemes === undefined) {
          this.settings.enabledExtensions = { ...this.settings.enabledExtensions, appearanceThemes: true };
          if (!this.settings.themePalette || this.settings.themePalette === 'light-classic') this.settings.themePalette = 'dark-obsidian';
          patch.enabledExtensions = this.settings.enabledExtensions;
          patch.themePalette = this.settings.themePalette;
        }
        this.settings.settingsSchemaVersion = 4;
        migratedPatch = patch;
      }
    }

    this.mountDom();
    document.documentElement.dataset.compilePhase = '';
    this.bindEvents();
    if (init) this.updateMaxIcons(init.maximized);

    const preloaded = init?.initialDoc;
    const editorPaneEl = document.getElementById('editor-pane')!;
    this.contextChips = new AmbientContextChipController(editorPaneEl, () => this.lang, (k) => this.handleContextChipAction(k));
    this.diagQuickFix = new DiagQuickFixController(editorPaneEl, {
      getLang: () => this.lang,
      isFocusMode: () => this.focusMode,
      canUseAiFix: () => !IS_IPADOS,
      onJumpToDiagnostic: (d) => void this.jumpToDiagnostic(d),
      onFixWithAi: (d, translated) => void this.triggerAiQuickFix(d, translated),
      getFix: d => this.getDiagnosticFix(d),
      applyFix: (d, shown) => {
        const fix = this.getDiagnosticFix(d);
        if (!fix || shown.from !== fix.from || shown.to !== fix.to || shown.replacement !== fix.replacement) return false;
        this.editor.replaceRangeAtomic(fix.from, fix.to, fix.replacement);
        return true;
      },
      onOpenLog: () => {
        document.getElementById('diag-tab-log')?.click();
        this.setDiagnosticsPanel(true);
        this.renderDiagBody();
      },
    });
    const editorCallbacks: EditorCallbacksV21 = {
      onReadingChange: update => this.reading?.remap(this.activeBufferId, update),
      onSavePointChange: (dirty) => {
        this.updateDirtyUi(dirty);
        this.stageDraft(dirty);
      },
      onDocChange: (dirty, edit) => {
        this.cancelSync();
        this.graphJobs.clear();
        this.editor.dismissObjectPeek?.();
        this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
        this.reviewBar?.hide();
        this.dismissResume();
        this.resumeError = 0;
        if (edit) {
          if (this.settings.rememberWorkspaceLayout && this.currentFilePath) {
            const doc = this.editor.view.state.doc;
            const pos = Math.min(edit.to, doc.length), ln = doc.lineAt(pos);
            this.lastEdit = { line: ln.number, col: pos - ln.from };
          }
          this.scheduleLivePreview(edit);
        }
        this.stageDraft(dirty);
        if (this.welcomeView?.isVisible() && this.editor.getDocLength() > 0) this.hideWelcome();
        if (!this.dirtySinceCompile && this.currentPdfPath) {
          this.pdfBtn.classList.add('is-stale');
          bridge.invoke('window.notifyPdfStale', { stale: true }).catch(() => {});
          this.embeddedPdf?.setStale(true);
        }
        this.dirtySinceCompile = true;
        this.updateDirtyUi(dirty);
        if (dirty && this.statusMsgEl.textContent === tr(this.lang, 'saved')) this.setStatus((l) => tr(l, 'ready'));
        if (this.lastExternalSyncSnapshot && this.editor.getDocVersion() !== this.lastExternalSyncSnapshot.syncVersion) {
          this.lastExternalSyncSnapshot = null; this.statusDiffBtn.style.display = 'none';
        }
        this.scheduleArticleAnalysis();
        this.scheduleWordCountUpdate();
        if (this.currentFilePath && this.texlab?.isRunning()) {
          const docSnap = this.editor.view.state.doc;
          this.texlab.didChange(this.currentFilePath, () => docSnap.toString());
        }
        if (dirty) this.schedulePauseAutoCompile();
        if (this.beamerCtrl?.isActive()) {
          if (this.beamerRefreshTimer) window.clearTimeout(this.beamerRefreshTimer);
          this.beamerRefreshTimer = window.setTimeout(() => { this.beamerRefreshTimer = null; if (this.beamerCtrl?.isActive()) this.beamerCtrl.refreshFrames(); }, 180);
        }
      },
      onCursorStats: (st) => {
        if (this.sidebarObjects) this.syncSidebarObjectLine(st.line, st.col);
        if (this.beamerCtrl?.isActive()) this.beamerCtrl.followSourceLine(st.line);
        const sel = st.selectedChars > 0 ? ' · ' + (st.selectedLines > 1 ? tr(this.lang, 'selCharsLines', { chars: st.selectedChars, lines: st.selectedLines }) : tr(this.lang, 'selChars', { chars: st.selectedChars })) : '';
        const label = tr(this.lang, 'linePos', { line: st.line, total: st.totalLines }) + sel;
        if (sel || this.statusPosEl.title) this.statusPosEl.closest('footer')?.classList.toggle('has-selection', !!sel);
        if (this.statusPosEl.textContent !== label) this.statusPosEl.textContent = label;
        if (this.statusPosEl.title !== sel.slice(3)) this.statusPosEl.title = sel.slice(3);
      },
      onOutlineChange: (h, l, act) => {
        this.cachedHeadings = h; this.cachedLabels = l; this.activeHeading = act;
        this.updateScopeChromeVisibility();
        // Project sections/theorems are published together by refreshArticleAndSymbols.
        if (this.settings.sidebarTab === 'labels' || (this.settings.sidebarTab === 'sections' && !this.articleStruct?.sections.length))
          this.renderSidebar();
        else this.syncActiveOutlineRow();
        this.syncFocusSectionPill(act);
      },
      onActiveHeadingChange: (act) => {
        if (this.activeHeading?.line === act?.line && this.activeHeading?.title === act?.title) return;
        this.activeHeading = act; this.syncActiveOutlineRow(); this.syncFocusSectionPill(act);
        if (this.settings.sidebarTab === 'sections' && this.articleStruct?.theorems.length && !this.fullOutline) {
          window.clearTimeout(this.outlineRefresh);
          this.outlineRefresh = window.setTimeout(() => {
            if (!this.editor.view.composing && !this.sidebarFilterInput?.value) this.renderSidebar();
          }, 180);
        }
      },
      onSyncBeam: sourceSyncBeam,
      onEditorScroll: () => {
        // Both controllers coalesce placement in their own rAF and recheck visibility.
        if (this.previewVisible) this.previewLens?.followCaret();
        if (this.settings.contextChipsEnabled && this.contextChips.getCurrent())
          this.contextChips.update(this.editor.view, this.focusMode);
        if (!this.currentFilePath || !this.settings.rememberWorkspaceLayout || this.verifyMode || !this.workspaceMemory) return;
        this.workspaceDue = performance.now() + 1500;
        if (this.workspaceSaveTimer === null) this.scheduleWorkspaceSnapshot(1500);
      },
      onCursorActivity: moved => {
        if (moved) { this.paperMap?.follow(); this.mapCompanion?.follow(); }
        if (this.previewVisible && moved) {
          const pos = this.editor.view.state.selection.main.head;
          if (!this.previewRange || pos < this.previewRange.from || pos > this.previewRange.to)
            this.scheduleLivePreview({ from: pos, to: pos, navigation: true });
          else this.previewLens?.followCaret();
        }
        if (this.settings.contextChipsEnabled) this.contextChips.update(this.editor.view, this.focusMode);
        this.scheduleWorkspaceSnapshot();
      },
      onUserKeystroke: () => {
        if (this.focusMode && this.focusBarVisible) this.setFocusBarVisible(false);
        if (this.agentActivity?.getState().active) this.yieldActiveAiPilot(0, 'editor-input');
      },
      onContextMenu: (x, y) => this.openContextMenu(x, y),
      onOpenFind: replace => void this.openFindBar(replace),
      onScopeMapped: (line, endLine) => {
        if (!this.scopedHeading || this.beamerCtrl?.isActive()) return;
        this.syncScopeTitle({ ...this.scopedHeading, line, endLine });
      },
      onFormatDocument: () => void this.formatCurrentDocument(),
      onGotoDefinition: (pos) => void this.gotoDefinitionAtCursor(pos),
      onGutterDblClick: (line) => {
        this.rememberReading();
        this.editor.jumpToLine(line, true);
        void this.triggerForwardSync({ line, col: 0, remembered: true });
      },
      onForwardSyncClick: (line, col) => {
        void this.triggerForwardSync({ line, col });
      },
      onRenameLabel: () => { if (!this.isExtEnabled('labelRefactor')) return false; void this.openLabelRefactor(); return true; },
      onDelimiterCycled: (lbl) => { this.setStatus((l) => `${tr(l, 'app.delimiters')} · ${lbl}`); },
      onMagicCommentClick: (act, el) => act === 'program' ? this.openMagicEnginePopover(el) : void this.openProjectFiles(),
      onReviewInspect: (id) => void this.inspectReviewTarget(id),
      onReviewUserSuggest: (edits) => {
        const gen = this.docGeneration;
        void this.ensureCollabDrawer().then((c) => {
          if (gen === this.docGeneration) return c.addAuthorSuggestedEdits(edits);
        });
      },
      onReviewStatusTransitions: (t) => this.collabDrawer?.syncStatusTransitions(t),
      hoverPeek: {
        getLang: () => this.lang,
        getPath: () => this.currentFilePath,
        getPaperGraph: (signal: AbortSignal) => this.getPaperGraph(undefined, signal).catch(() => null),
        onOpenPaperMap: (nodeId: string) => void this.openPaperMap(nodeId, 'relations'),
        getObjectBuild: () => this.mapBuild(),
        isEnabled: () => this.settings.editorHoverPeekEnabled !== false && !this.focusMode &&
          !this.beamerCtrl?.isActive() && !this.previewVisible && !this.paperMap,
        getArticleStruct: () => this.articleStruct, getBibEntries: () => this.cachedBibEntries,
        getAuxLabel: (label) => this.currentAuxLabels?.get(label) ?? null,
        onJumpToLine: async (fp, ln) => { await this.followReadingSource(fp, ln); },
        onPinTheorem: (thm) => void this.pinTheoremObject(thm),
        resolveLabelAcrossProject: (label) => this.resolveLabelAcrossProject(label),
        requestLspHover: (line0, col0) => this.texlab?.isRunning() && this.currentFilePath ? this.texlab.requestHover(this.currentFilePath, line0, col0) : Promise.resolve(null),
      },
    };
    editorPaneEl.addEventListener('click', ev => {
      const id = (ev.target as Element).closest<HTMLElement>('[data-tc-id]')?.dataset.tcId;
      if (id) void this.inspectReviewTarget(id);
    });
    this.editor = new LatexEditorController(document.getElementById('editor-host')!, preloaded?.content ?? '', editorCallbacks);
    installCitationEdit(this.editor, () => this.cachedBibEntries,
      () => this.canEditSource() && !this.focusMode && !this.paperMap && !this.previewVisible && !/\.bib$/i.test(this.currentFilePath),
      () => this.citationContext());
    this.agentActivity = new AgentActivityController({
      onYieldRequest: ({ cooldownMs, reason }) => {
        this.localAgentBridge?.noteLocalYield();
        this.embeddedPdf?.clearAiInspection();
        void controlLocalAgent('yield', { cooldownMs, reason });
      },
    });
    this.agentOptics = mountAgentOptics({
      container: editorPaneEl,
      editor: this.editor,
      onYield: () => { this.yieldActiveAiPilot(5000, 'capsule-click'); },
      t: (key, params) => tr(this.lang, key as MessageKey, params),
      isFocusMode: () => this.focusMode,
    });
    this.agentActivity.subscribe((st) => {
      this.mcpBusy = st.active;
      this.paintAgentState();
      if (this.focusMode) {
        this.agentOptics?.clearImmediate();
        return;
      }
      let caretPos: number | undefined;
      if (st.active && st.phase === 'editing' && typeof st.line === 'number') {
        const doc = this.editor.view.state.doc;
        const ln = Math.max(1, Math.min(doc.lines, Math.round(st.line)));
        caretPos = doc.line(ln).to;
      }
      this.agentOptics?.update(caretPos !== undefined ? { ...st, caretPos } : st);
    });
    this.editor.view.dom.addEventListener('keydown', (ev) => {
      if (!this.agentActivity?.getState().active) return;
      if (ev.key === 'Escape' || ev.key === 'Shift' || ev.key === 'Control' || ev.key === 'Alt' || ev.key === 'Meta') return;
      if (ev.key === 'Backspace' || ev.key === 'Delete' || ev.key === 'Enter' || ev.key === 'Tab') {
        this.yieldActiveAiPilot(0, 'editor-input');
      }
    }, { passive: true });
    this.editor.view.dom.addEventListener('compositionstart', () => {
      if (this.agentActivity?.getState().active) this.yieldActiveAiPilot(0, 'editor-ime');
    }, { passive: true });
    document.getElementById('editor-host')?.addEventListener('mousedown', () => {
      if (this.agentActivity?.getState().active) this.yieldActiveAiPilot(0, 'editor-pointer');
    }, { passive: true });
    if (init?.allowCapture) {
      (window as any).__texlineVerifyMcp = {
        emitActivity: (ev: AiPilotActivityEvent) => this.driveVerifyAgentActivity(ev),
        yieldNow: (cooldownMs = 5000, reason = 'verify-esc') => this.yieldActiveAiPilot(cooldownMs, reason),
        clearImmediate: () => {
          this.agentOptics?.clearImmediate();
          this.agentActivity?.clearImmediate();
          this.embeddedPdf?.clearAiInspection();
        },
        getState: () => this.agentActivity?.getState() ?? null,
        fireInverseBeam: (line: number) => this.fireInverseDefectBeamForLine(line),
      };
    }
    // The two local WebViews share only visual lifecycle events. All navigation uses the native bridge.
    if (!bridge.nativePreview && bridge.transport === 'webview2' && typeof BroadcastChannel !== 'undefined') {
      this.syncVisuals = new BroadcastChannel('texline.sync-visuals');
      this.syncVisuals.onmessage = ({ data }) => {
        if (data === 'ready') {
          this.syncVisuals?.postMessage(this.focusMode ? 'hide' : 'show');
        } else if (data?.type === 'inverse') {
          this.registerRemoteInverse(data.id);
        } else if (data?.type === 'registered') {
          // The native event and BroadcastChannel are independent queues.
          if (data.id !== this.remoteSyncId) {
            this.syncVisuals?.postMessage({ type: 'cancel', id: data.id });
            return;
          }
          if (!this.focusMode && this.pendingForwardLine !== null) this.editor.highlightSyncLine(this.pendingForwardLine, 'forward');
          this.pendingForwardLine = null;
        } else if (data?.type === 'cleared' && data.id === this.remoteSyncId) {
          this.remoteSyncId = null;
          this.pendingForwardLine = null;
          this.editor.highlightSyncLine(null);
        }
      };
    }

    if (IS_MACOS || IS_IPADOS) window.addEventListener('texline-paper-step', event => {
      if ((event as CustomEvent<number>).detail < 0 && this.previewVisible && !this.paperMap &&
          !this.mapRequest && !this.focusMode && !this.beamerCtrl?.isActive()) {
        void this.openPaperMap(undefined, 'relations');
      }
    });
    if(bridge.transport==='webview2'){
      const surface=this.editor.view.contentDOM;
      surface.addEventListener('click',e=>{
        if(e.detail!==1||e.altKey||e.shiftKey||e.ctrlKey||e.metaKey||e.button||this.writing||
           this.focusMode||!this.canEditSource()||this.editor.view.compositionStarted)return;
        const mark=(e.target as HTMLElement).closest<HTMLElement>('.lw-edited');
        if(mark&&this.editor.view.state.selection.main.empty)this.openRevision(mark);
      });
      const hideRevision=()=>{if(this.activePopover?.querySelector('.lw-revision'))this.closePopovers();};
      surface.addEventListener('keydown',hideRevision,true);
      this.editor.view.dom.addEventListener('texline-revision-retired',hideRevision);
      this.editor.view.scrollDOM.addEventListener('scroll',hideRevision,{passive:true});
    }
    this.editor.view.contentDOM.addEventListener('keydown', e => {
      if(bridge.transport==='webview2'&&e.altKey&&e.code==='KeyK'&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&
         !e.repeat&&!e.isComposing&&!this.focusMode&&this.canEditSource()){
        e.preventDefault();void this.startWriting();return;
      }
      if (e.altKey && e.code === 'KeyP' && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
          !e.repeat && !e.isComposing && this.previewAllowed()) {
        e.preventDefault();
        if (this.previewPending || (this.previewVisible && !this.previewLens?.hasDraft)) this.dismissPreview(false);
        else {
          const pos = this.editor.view.state.selection.main.head;
          this.scheduleLivePreview({ from: pos, to: pos, manual: true });
        }
      }
    }, true);
    // CodeMirror can deliver the final IME change while composing is still true.
    this.editor.view.contentDOM.addEventListener('compositionend', () => {
      const gen = this.docGeneration, revision = this.previewRevision;
      requestAnimationFrame(() => {
        if (gen !== this.docGeneration) return;
        if (this.pendingExternalRecheck) void this.handleExternalChange();
        if (revision !== this.previewRevision || !this.editor.isDirty()) return;
        const pos = this.editor.view.state.selection.main.head;
        this.scheduleLivePreview({ from: pos, to: pos });
        this.schedulePauseAutoCompile();
      });
    });
    const initialBuf = this.createEmptyBufferEntry();
    if (preloaded?.path) {
      initialBuf.filePath = preloaded.path;
      this.currentFilePath = preloaded.path;
      this.applyDiskMeta(preloaded);
      this.currentPdfPath = preloaded.existingPdf || '';
    }
    this.openBuffers = [initialBuf]; this.activeBufferId = initialBuf.id;
    this.syncActiveBufferMeta(false);
    this.applySettingsToDom(); this.syncEditorSettings(); this.applyLanguageUi();
    this.updateSidebarVisibility(); this.updateTitleUi();
    this.setStatus((l) => tr(l, 'ready'));
    if (preloaded?.path) this.editor.focus();

    this.startupMetrics.nativeBootMs = Math.round(init?.bootElapsedMs || 0);
    const coldBufId = initialBuf.id, coldGen = this.docGeneration;
    this.bindNativeEvents();
    const offDone = bridge.on(previewRpc.done, (ev: PreviewDone) => {
      const slide = this.slidePending;
      if (slide && ev.generation === this.docGeneration && ev.revision === this.previewRevision && slide.hash === ev.preambleHash) {
        this.slidePending = undefined;
        if (this.previewAllowed() && ev.outcome === 'ok' && ev.pdfPath && ev.slidePages) {
          this.lastProofAt = performance.now();
          this.beamerCtrl?.displaySlideProof(slide.frame, slide.version, ev.pdfPath, ev.previewPage, ev.slidePages);
        }
        return;
      }
      const pending = this.previewPending;
      if (!pending || ev.generation !== this.docGeneration || ev.revision !== this.previewRevision ||
          pending.hash !== ev.preambleHash || !this.previewAllowed()) return;
      this.previewPending = null;
      if (ev.outcome !== 'ok' || ev.previewPage !== 2 || !ev.pdfPath) { this.previewLens?.failed(); return; }
      this.previewCache.set(pending.key, ev.pdfPath);
      void this.paintPreview(ev.pdfPath, pending.frame);
    });
    const offReady = bridge.on(previewRpc.ready, (ev: {generation: number; preambleHash: string}) => {
      if (this.previewPending?.hash === ev.preambleHash && this.docGeneration === ev.generation)
        this.previewLens?.phase('previewWaiting');
    });
    this.previewOff = () => { offReady(); offDone(); };
    const priorDrafts = this.recovery?.list();
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      this.startupMetrics.firstEditorPaintMs = Math.round(performance.now());
      window.setTimeout(() => void this.hydratePostPaint(init, migratedPatch, coldBufId, coldGen, priorDrafts), 0);
    }));
  }

  private applyDiskMeta(rd: Partial<PreloadedDoc>): void {
    if (rd.stat?.mtimeMs) this.lastKnownMtime = rd.stat.mtimeMs;
    if (rd.sha256) this.lastKnownSha256 = rd.sha256;
    if (rd.hasBom !== undefined) this.lastKnownHasBom = Boolean(rd.hasBom);
  }

  private resolveExternalChange(rd: PreloadedDoc, diskDoc: Text): void {
    this.applyDiskMeta(rd);
    if (this.editor.view.state.doc.eq(diskDoc)) this.editor.view.dispatch(syncDiskBreaks(rd.content));
    this.recordHistory(this.currentFilePath, diskDoc, 'external');
    this.editor.markSaved(diskDoc);
    this.dirtyExtState = null;
    this.renderExternalBanner();
    this.syncActiveBufferMeta(false);
  }

  // A banner decision only covers the file revision that produced that banner.
  private async readConflictRevision() {
    const path = this.currentFilePath, conflict = this.dirtyExtState;
    if (!path || !conflict || !bridge.isNative || this.saveInFlight || this.editor.view.compositionStarted) return null;
    const gen = this.docGeneration, version = this.editor.getDocVersion();
    const current = () => gen === this.docGeneration && path === this.currentFilePath
      && conflict.sha256 === this.dirtyExtState?.sha256 && version === this.editor.getDocVersion() && !this.saveInFlight
      && !this.editor.view.compositionStarted;
    try {
      const rd = await bridge.invoke<PreloadedDoc>('file.read', { path });
      if (!current()) return null;
      if (!rd.sha256 || rd.sha256 !== conflict.sha256) {
        this.showToast(tr(this.lang, 'app.fileChangedAgainReview'));
        await this.handleExternalChange();
        return null;
      }
      return { rd, current };
    } catch (e: any) {
      if (current()) this.showToast(tr(this.lang, 'toastOpenErr', { err: e.message || e }));
      return null;
    }
  }

  private async hydratePostPaint(init: AppInitPayload | null, migratedPatch: Partial<AppSettings> | null, coldBufId: string, coldGen: number, priorDrafts?: Promise<DraftCopy[]>): Promise<void> {
    void import('./ui/liquidGlass').then((m) => m.initLiquidGlassMotion()).catch(() => {});
    if (bridge.isNative) {
      const { WorkspaceMemoryManager } = await import('./features/collaboration/workspaceMemory');
      this.workspaceMemory = new WorkspaceMemoryManager(bridge);
      await this.workspaceMemory.load();
      if (this.welcomeView?.isVisible()) this.welcomeView.show(this.lang, this.settings.recentFiles || [], this.settings.showRecentOnBlank);
      if (migratedPatch && !this.verifyMode) this.saveSettings(migratedPatch);
      if (!IS_IPADOS && !(window as any).__TEXLINE_STORE__) {
        void this.initLocalAgentBridge();
      }
    }
    const drafts = await priorDrafts;
    if (init?.initialDoc?.path) {
      if (this.activeBufferId === coldBufId && this.docGeneration === coldGen) {
        this.recordRecentFile(init.initialDoc.path, !this.verifyMode);
        await this.finishFileHydration(init.initialDoc.path, init.initialDoc.content, init.initialDoc.existingPdf || '', coldGen);
      }
    } else if (IS_IPADOS && init?.activePdfPath && !init.initialFile) {
      this.currentPdfPath = init.activePdfPath;
      await this.setPadMode('read');
    } else if (init?.initialFile) {
      if (this.activeBufferId === coldBufId && this.docGeneration === coldGen) await this.openFileByPath(init.initialFile);
    } else if(init?.wakeEditor){
      if(init.wakeEditor==='open')void this.openFileDialog();
      else if(init.wakeEditor==='new')this.editor.view.focus();
    } else if (!init?.verifyDir && !drafts?.length && this.activeBufferId === coldBufId && this.docGeneration === coldGen) {
      await this.showWelcome();
      if (this.settings.startupAction === 'template') void this.openTemplates();
      else if (this.settings.startupAction === 'open') void this.openFileDialog();
    }
    if (drafts?.length) await this.offerDrafts(drafts);
    else if (!init?.verifyDir && !this.settings.onboardingCompleted && !init?.initialDoc?.path && !init?.initialFile && !init?.activePdfPath) window.setTimeout(() => void this.openOnboardingGuide(), 220);
    if (init?.verifyDir && init.allowCapture) {
      window.setTimeout(async () => {
        try { const { runVerificationSuite } = await import('./verifySuite'); await runVerificationSuite(this, init.verifyDir); }
        catch (err) { console.error('Verification suite error:', err); bridge.invoke('window.close').catch(() => {}); }
      }, 280);
    }
  }

  private recordRecentFile(filePath: string, persist = true): void {
    this.settings.recentFiles = [filePath, ...this.settings.recentFiles.filter((x) => x.toLowerCase() !== filePath.toLowerCase())].slice(0, 10);
    if (persist) this.saveSettings({ recentFiles: this.settings.recentFiles });
  }

  public enqueueForwardedOpen(filePath: string): Promise<boolean> {
    let result = false;
    const job = this.warmOpenQueue.then(async () => {
      const t0 = performance.now();
      result = await this.openFileByPath(filePath);
      if (result) {
        this.startupMetrics.warmOpenCount++;
        this.startupMetrics.lastWarmOpenMs = Math.round(performance.now() - t0);
      }
    });
    this.warmOpenQueue = job.catch(() => {});
    return job.then(() => result);
  }

  private bindNativeEvents(): void {
    bridge.on('window.state', (st: { maximized: boolean }) => {
      this.updateMaxIcons(st.maximized); this.shellEl.classList.toggle('maximized', st.maximized); this.scheduleBoundsSnapshot();
    });
    bridge.on('remote.connectionState', (ev: { connected: boolean }) => {
      if (!ev.connected) return;
      const path = this.currentFilePath;
      if (path) void bridge.invoke('file.watch', { path, isSync: this.isDropboxDoc })
        .then(() => { if (this.currentFilePath === path) void this.handleExternalChange(); }).catch(() => {});
      if (IS_IPADOS && this.isSingleWindowSplitVisible()) {
        if (this.currentPdfPath) void this.syncEmbeddedPdfForCurrentDoc();
        else this.watchFirstPadPdf();
      } else if (IS_IPADOS && this.padChoice === 'source' && this.currentPdfPath) {
        void bridge.invoke('display.present', {path:this.currentPdfPath}).catch(() => {});
      } else if (this.currentPdfPath && this.isSingleWindowSplitVisible()) {
        void bridge.invoke('pdf.watch', { path: this.currentPdfPath, target: 'editor' }).catch(() => {});
      }
    });
    bridge.on('app.beforeClose', () => void this.requestWindowClose());
    bridge.on('app.openFile', (ev: { path?: string }) => {
      if (ev?.path) void this.enqueueForwardedOpen(ev.path);
    });
    bridge.on('file.dropped', (ev: { path?: string; paths?: string[] }) => {
      const paths = Array.isArray(ev?.paths) && ev.paths.length
        ? ev.paths.filter((p): p is string => typeof p === 'string' && p.length > 0)
        : (ev?.path ? [ev.path] : []);
      if (paths.length) void this.handleDroppedFiles(paths);
    });
    bridge.on('file.externalChanged', (ev: { path?: string; stat?: { mtimeMs?: number }; dependency?: boolean; owner?: string }) => {
      if (ev?.dependency) { this.paperDependencyChanged(ev.owner, ev.path); return; }
      if (ev?.path && this.currentFilePath && ev.path.toLowerCase() === this.currentFilePath.toLowerCase()) void this.handleExternalChange(ev.stat?.mtimeMs);
    });
    bridge.on('pdf.stateChanged', (st: Record<string, unknown>) => {
      if (this.embeddedPdf && 'report' in this.embeddedPdf && st.open !== false) this.embeddedPdf.report(st);
      if (st.closeDock && this.isSingleWindowSplitVisible()) { void this.toggleSingleWindowPdf(false); return; }
      const repPdf = typeof st.pdfPath === 'string' ? st.pdfPath : '';
      const activePdf = this.resolveApprovedActivePdfPath() || this.currentPdfPath;
      const matchesPdf = !repPdf || (Boolean(activePdf) && mapKey(repPdf) === mapKey(activePdf));
      // The displayed PDF can differ from the copy in the build cache
      // authorized for the local agent. Do not substitute one for the other.
      const center = readingCenter(st.pdfCenter);
      const shown = repPdf && mapKey(repPdf) === mapKey(this.currentPdfPath);
      if (shown && center && (this.settings.windowLayoutMode === 'dual' || st.embedded)) {
        this.readingPdf = { path: this.currentPdfPath, center };
        if (st.readingEvent === 'jump') this.rememberReading(false);
        if (st.readingEvent === 'back' || st.readingEvent === 'forward') this.readingTravel(st.readingEvent === 'back' ? -1 : 1);
      }
      if (st.readingEvent) return;
      if ((!repPdf || shown) && st.open === false && !bridge.nativePreview) this.readingPdf = undefined;
      if (matchesPdf || shown) {
        const nextTotalPages = typeof st.totalPages === 'number'
          ? st.totalPages
          : typeof st.pdfTotalPages === 'number'
            ? st.pdfTotalPages
            : this.lastReportedPdfState.totalPages;
        const reportedOpen = typeof st.open === 'boolean' ? st.open : true;
        this.lastReportedPdfState = {
          pdfPath: reportedOpen ? (repPdf || activePdf) : '',
          open: reportedOpen,
          page: reportedOpen
            ? (typeof st.pdfPage === 'number' ? st.pdfPage : this.lastReportedPdfState.page)
            : 0,
          totalPages: reportedOpen ? nextTotalPages : 0,
          zoom: typeof st.pdfZoom === 'number'
            ? st.pdfZoom
            : typeof st.pdfScale === 'number'
              ? Math.round(st.pdfScale * 100)
              : this.lastReportedPdfState.zoom,
          stale: this.dirtySinceCompile,
        };
      }
      if (!this.currentFilePath || !this.settings.rememberWorkspaceLayout || !this.workspaceMemory) return;
      if ((!matchesPdf && !shown) || st.open === false) return;
      this.workspaceMemory.patch(this.currentFilePath, {
        pdfOpen: true, pdfPage: typeof st.pdfPage === 'number' ? st.pdfPage : undefined,
        pdfScrollTop: typeof st.pdfScrollTop === 'number' ? st.pdfScrollTop : undefined,
        pdfFitMode: st.pdfFitMode as AppSettings['pdfFitMode'], pdfScale: typeof st.pdfScale === 'number' ? st.pdfScale : undefined,
        pdfPaperColor: isPdfPaperColorValue(st.pdfPaperColor) ? st.pdfPaperColor : this.settings.pdfPaperColor,
      });
    });
    bridge.on('compile.log', (ev: { chunk: string }) => {
      this.fullCompileLog += ev.chunk || '';
      if (this.diagDrawerEl.classList.contains('visible') && this.diagTabMode === 'log') this.renderDiagBody();
    });
    bridge.on('compile.state', (ev: { compiling?: boolean; phase?: string; stage?: string; rawPhase?: string; pass?: number; tool?: string }) => {
      this.handleCompilePhaseEvent(ev);
    });
    bridge.on('compile.phase', (ev: { compiling?: boolean; phase?: string; stage?: string; rawPhase?: string; pass?: number; tool?: string }) => {
      this.handleCompilePhaseEvent(ev);
    });
    bridge.on('compile.done', (ev: CompileDoneEvent) => this.handleCompileDone(ev));
    bridge.on('pdf.externalChanged', (ev: { path?: string }) => {
      if (IS_IPADOS && ev?.path && !this.currentPdfPath && this.padPdfVisible() && !this.isCompiling &&
          ev.path === this.currentFilePath.replace(/\.tex$/i, '.pdf')) {
        this.currentPdfPath = ev.path;
        void this.syncEmbeddedPdfForCurrentDoc();
      } else if (ev?.path) this.embeddedPdf?.handleExternalChanged(ev.path);
    });
    bridge.on('editor.requestLayoutMode', (ev: { mode?: WindowLayoutMode }) => {
      if (ev?.mode === 'single' || ev?.mode === 'dual') void this.setWindowLayoutMode(ev.mode, true);
    });
    bridge.on('editor.inverseSync', async (ev: { file?: string; line?: number; syncId?: number }) => {
      this.resetPaperMap();
      if (ev?.syncId && this.syncVisuals && !this.registerRemoteInverse(ev.syncId)) return;
      if (ev?.line) this.rememberReading();
      if (this.padReading()) await this.setPadMode('source');
      if (ev?.file) {
        const same = IS_MACOS
          ? ev.file.replace(/\\/g, '/') === this.currentFilePath.replace(/\\/g, '/')
          : ev.file.toLowerCase() === this.currentFilePath.toLowerCase();
        if (!same) {
          const opened = await this.openFileByPath(ev.file);
          if (!opened) return;
        }
      }
      if (ev?.line) this.inverseJump(ev.line);
    });
    bridge.on('editor.pointToCite', async (payload: PointToCitePayload) => {
      if (!payload) return;
      const res = await this.handlePointToCite(payload);
      bridge.invoke('window.pdfCiteResult', res as unknown as Record<string, unknown>).catch(() => {});
    });
    bridge.on('editor.pinLinkDest', (req: PdfLinkPinRequestLike) => {
      if (req) void this.pinPdfLinkDestination(req);
    });
    bridge.on('editor.requestCompile', () => void this.compileCurrentFile());
    bridge.on('editor.requestPublishPdf', (ev?: { localPdfPath?: string }) => {
      if (ev?.localPdfPath && this.localBuiltPdfPath && ev.localPdfPath.toLowerCase() !== this.localBuiltPdfPath.toLowerCase()) {
        this.showToast(tr(this.lang, 'app.switchToTheMatching'));
        return;
      }
      void this.publishCurrentPdf();
    });
    bridge.on('editor.requestPdfSource', async (ev: { source?: 'local' | 'sync' }) => {
      if (!ev?.source) return;
      const target = ev.source === 'sync' ? this.syncedPdfPath : this.localBuiltPdfPath;
      if (!target) {
        this.showToast(ev.source === 'sync'
          ? (tr(this.lang, 'app.noSyncedPdfIn'))
          : (tr(this.lang, 'app.compileLocallyFirst')));
        return;
      }
      this.followSyncPdf = (ev.source === 'sync');
      this.saveSyncPolicyForCurrentDir({ followSyncPdf: this.followSyncPdf });
      this.currentPdfPath = target;
      this.syncActiveBufferMeta(false);
      await this.openSeparatePdfWindow(false);
    });
    bridge.on('file.conflictDetected', (ev: { path?: string; name?: string }) => {
      if (!ev?.path || !this.currentFilePath) return;
      void this.checkConflictCopiesForActiveDoc();
    });
    bridge.on('editor.openSettings', (ev: { tab?: SettingsTabId }) => void this.openSettings(ev?.tab || 'general'));
    bridge.on('settings.updated', (next: Partial<AppSettings>) => {
      const langChanged = next.language && next.language !== this.settings.language;
      const prevLayout = this.settings.windowLayoutMode || 'dual';
      this.settings = { ...this.settings, ...next };
      if (next.localTimeline === false || next.rememberWorkspaceLayout === false || langChanged) this.dismissStage();
      if (next.localAgentEnabled === false) { this.agentRunning = false; this.paintAgentState(); }
      if ('liveTexPreview' in next || 'preferredEngine' in next || 'pdfPaperColor' in next) {
        this.dismissPreview(true);
        this.scheduleLivePreview();
      }
      if (isPdfPaperColorValue(next.pdfPaperColor) && this.currentFilePath && this.settings.rememberWorkspaceLayout && this.workspaceMemory) {
        this.workspaceMemory.patch(this.currentFilePath, { pdfPaperColor: next.pdfPaperColor });
      }
      this.applySettingsToDom(); this.syncEditorSettings();
      if (langChanged) this.applyLanguageUi();
      if (next.windowLayoutMode && next.windowLayoutMode !== prevLayout) {
        void this.setWindowLayoutMode(next.windowLayoutMode, false, prevLayout);
      }
    });
  }

  // ---- Lazy Accessors ----
  public async ensureFindBar(): Promise<CustomFindBarController> {
    if (!this.findBar) {
      const { CustomFindBarController } = await import('./ui/findBar');
      this.findBar ??= new CustomFindBarController(document.getElementById('editor-pane')!, this.editor.view, () => this.lang, this,
        (b, transaction) => {
          this.reading?.remap(b.id, transaction);
          this.recovery?.stage(b.draftKey, this.getBufferDisplayName(b).base, this.isBufferDirty(b) ? b.stateSnap!.state.doc : null);
        }, () => this.rememberReading(false));
    }
    return this.findBar;
  }
  public async openFindBar(withReplace = false): Promise<void> { (await this.ensureFindBar()).open(withReplace); }

  public async ensureWelcomeView(): Promise<WelcomeViewController> {
    if (!this.welcomeView) {
      const { WelcomeViewController } = await import('./ui/welcomeView');
      this.welcomeView = new WelcomeViewController(document.getElementById('editor-pane')!, {
        getWorkspace: path => this.settings.rememberWorkspaceLayout ? this.workspaceMemory?.get(path) : null,
        onNewBlank: () => { this.hideWelcome(); void this.newDocument(false); },
        onOpenFile: () => void this.openFileDialog(), onFromTemplate: () => void this.openTemplates(), onOpenRecent: (p) => void this.openFileByPath(p),
      });
    }
    return this.welcomeView;
  }
  private hideWelcome(): void {
    this.welcomeView?.hide();
    this.syncLayoutClasses();
  }
  public async showWelcome(): Promise<void> {
    (await this.ensureWelcomeView()).show(this.lang, this.settings.recentFiles || [], this.settings.showRecentOnBlank);
    this.syncLayoutClasses();
  }

  public async ensurePinnedRef(): Promise<PinnedReferencePanel> {
    if (!this.pinnedRef) {
      const { PinnedReferencePanel } = await import('./features/article/pinnedRefPanel');
      this.pinnedRef = new PinnedReferencePanel(document.getElementById('pinned-ref-drawer')!, async (fp, ln) => {
        await this.followReadingSource(fp, ln);
      });
    }
    return this.pinnedRef;
  }

  public async ensureTexlab(): Promise<TexlabClient> {
    if (!this.texlab) {
      const { TexlabClient } = await import('./features/lsp/texlabClient');
      this.texlab = new TexlabClient();
      this.texlab.setDiagnosticsHandler((filePath, diags) => {
        const tgt = this.openBuffers.find((b) => b.filePath?.toLowerCase() === filePath.toLowerCase());
        if (tgt) { tgt.lspDiagnostics = diags; if (tgt.id === this.activeBufferId) { this.lspDiagnostics = diags; this.applyCombinedDiagnostics(); } }
      });
      this.editor.completion.setExternalProvider((l, c) => this.texlab?.isRunning() && this.currentFilePath ? this.texlab.requestCompletions(this.currentFilePath, l, c) : Promise.resolve([]));
    }
    return this.texlab;
  }

  private getDocDir(): string {
    if (!this.currentFilePath) return '';
    const d = this.currentFilePath.replace(/[\\/][^\\/]+$/, '');
    return /^[a-zA-Z]:$/.test(d) ? `${d}\\` : d;
  }
  private getDocRelPath(): string {
    const dir = this.getDocDir();
    if (!this.currentFilePath) return 'untitled.tex';
    return (dir ? this.currentFilePath.slice(dir.length).replace(/^[\\/]+/, '') : this.currentFilePath.split(/[\\/]/).pop() || 'untitled.tex').replace(/\\/g, '/') || 'untitled.tex';
  }

  private async validateReviewSource(): Promise<boolean> {
    const gen = this.docGeneration, version = this.editor.getDocVersion();
    const path = this.currentFilePath, sha = this.lastKnownSha256;
    const current = () => gen === this.docGeneration && version === this.editor.getDocVersion() &&
      path === this.currentFilePath && sha === this.lastKnownSha256 && !this.dirtyExtState && !this.saveInFlight &&
      !this.editor.view.compositionStarted;
    if (!path || !bridge.isNative || !current()) return current();
    const rd = await bridge.invoke<PreloadedDoc>('file.read', { path }).catch(() => null);
    if (!current()) return false;
    if (sha && rd?.sha256 === sha) return true;
    void this.handleExternalChange();
    return false;
  }

  public async ensureCollabDrawer(): Promise<CollabDrawerController> {
    if (!this.collabDrawer) {
      const { CollabDrawerController } = await import('./features/collaboration/collabDrawer');
      if (this.collabDrawer) return this.ensureCollabDrawer();
      this.collabDrawer = new CollabDrawerController(this.shellEl, {
        getLang: () => this.lang,
        getAuthor: () => ({ id: 'local-author', display: this.settings.authorName?.trim() || (tr(this.lang, 'beamer.author')) }),
        getDocDir: () => this.getDocDir(), getDocGen: () => this.docGeneration, getDocVersion: () => this.editor.getDocVersion(),
        getMappedSuggestions: () => this.editor.view.state.field(reviewStateField, false)?.suggestions || [],
        canReview: () => !this.dirtyExtState && !this.editor.view.compositionStarted,
        validateReviewSource: () => this.validateReviewSource(),
        getCurrentFilePath: () => this.currentFilePath, getDocRelPath: () => this.getDocRelPath(), getText: () => this.editor.getText(),
        isDirty: () => this.editor.isDirty(), saveBeforeMilestone: () => this.saveCurrentFile(true),
        getSelection: () => { const s = this.editor.view.state.selection.main; return { from: s.from, to: s.to, text: this.editor.view.state.doc.sliceString(s.from, s.to) }; },
        onScopedReview: id => {
          if (!this.focusMode) void this.inspectReviewTarget(id);
        },
        openPaperTimeline: IS_IPADOS ? undefined : () => void this.openPaperTimeline(),
        getPreferredEngine: () => this.settings.preferredEngine, jumpToOffset: (f, t) => this.editor.jumpToOffset(f, t),
        setReviewDecorations: (sug, cmt, act) => this.editor.setReviewItems(sug, cmt, act),
        setSuggestingMode: (en) => { this.editor.setSuggestingMode(en); if (en) this.dismissPreview(true); else this.scheduleLivePreview(); }, isSuggestingMode: () => this.editor.isSuggestingMode(),
        acceptSuggestion: (id) => this.editor.acceptSuggestion(id),
        acceptAllSuggestions: () => this.editor.acceptAllSuggestions(), rejectSuggestions: (ids) => this.editor.rejectAllSuggestions(ids),
        restoreFileAtomic: (c) => {
          if (!this.editor.view.state.doc.eq(this.editor.view.state.toText(c)))
            this.editor.replaceRangeAtomic(0, this.editor.getText().length, c);
        },
        openDiffPreview: async (title, oldText, newText, onApply) => {
          const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
          openExternalMergeModal({ fileName: title, currentText: oldText, diskText: newText, mode: 'review-synced', onJumpToLine: (ln) => this.editor.jumpToLine(ln, true), onApplyMerged: onApply });
        },
        openPdfFile: async (pdfPath, title) => { await this.openRevisionOrExternalPdf(pdfPath, title); },
        openFullGitModal: () => void this.openGitModal(),
        openClonedProject: async (dir) => {
          const entries = await bridge.invoke<ProjectEntry[]>('project.listFiles', { dir }).catch(() => []);
          const mainTex = entries.find((e) => !e.isDir && /(?:^|[\\/])main\.tex$/i.test(e.relPath)) || entries.find((e) => !e.isDir && /\.tex$/i.test(e.relPath));
          if (mainTex) { await this.openFileByPath(mainTex.fullPath); this.showToast(tr(this.lang, 'app.clonedAndOpenedProject')); }
          else this.showToast(tr(this.lang, 'app.clonedRepositoryCleanly'));
        },
        onCountsChanged: (c, ch) => this.updateReviewStatusBadge(c, ch), showToast: (m) => this.showToast(m),
      });
      await this.collabDrawer.loadForCurrentProject();
    }
    await this.collabDrawer.ready();
    return this.collabDrawer;
  }

  public async ensureAgentDrawer(): Promise<AgentDrawerController> {
    if (!this.agentDrawer) {
      const { AgentDrawerController } = await import('./features/agent/agentDrawer');
      this.agentDrawer = new AgentDrawerController(this.shellEl, {
        connections: this.connectionHost,
        onStreaming: busy => { this.aiBusy = busy; this.paintAgentState(); },
        getLang: () => this.lang, getFileName: () => this.getDocRelPath(), getDocPath: () => this.currentFilePath,
        getDocGen: () => this.docGeneration, getDocVersion: () => this.editor.getDocVersion(), getText: () => this.editor.getText(),
        getSelection: () => {
          if (this.pendingAgentSelectionOverride) return this.pendingAgentSelectionOverride;
          const s = this.editor.view.state.selection.main;
          return { from: s.from, to: s.to };
        },
        getDiagnostics: () => this.diagnostics,
        getBackendConfig: () => ({
          backend: (this.settings.agentBackend || (window.__TEXLINE_STORE__ ? 'openai' : 'codex')) as AgentBackendId,
          model: this.settings.agentModel || '',
          effort: this.settings.agentEffort || '',
          serviceTier: (this.settings.agentServiceTier || '') as '' | 'standard' | 'fast' | 'flex',
          compatUrl: this.settings.agentCompatUrl || '',
          ollamaUrl: this.settings.agentOllamaUrl || 'http://127.0.0.1:11434',
        }),
        saveBackendConfig: (patch) => { Object.assign(this.settings, patch); this.saveSettings(patch); },
        routePatchesToReview: async (patches, agentName) => {
          const gen = this.docGeneration, version = this.editor.getDocVersion();
          const drawer = await this.ensureCollabDrawer();
          if (gen !== this.docGeneration || version !== this.editor.getDocVersion()) {
            this.showToast(tr(this.lang, 'app.documentChangedDuringPatch'));
            return false;
          }
          const res = await drawer.addBatchSuggestions(patches, 'agent', { id: 'agent', display: agentName });
          if (!res.ok) { this.showToast(res.error || tr(this.lang, 'review.sourceTextChanged')); return false; }
          if (gen !== this.docGeneration) return false;
          this.agentDrawer?.close();
          this.showToast(tr(this.lang, 'app.addedSuggestionS', { count: res.count }));
          return true;
        },
        readProjectAgentsMd: async () => {
          const docDir = this.getDocDir();
          if (!bridge.isNative || !docDir) return { exists: false, content: '', path: '' };
          const target = joinPlatformPath(docDir, 'AGENTS.md');
          const rd = await bridge.invoke<{ content?: string }>('file.read', { path: target }).catch(() => null);
          if (typeof rd?.content === 'string') return { exists: true, content: rd.content, path: target };
          return { exists: false, content: '', path: target };
        },
        createProjectAgentsMd: async (content: string) => {
          const docDir = this.getDocDir();
          if (!bridge.isNative || !docDir) return { ok: false, error: tr(this.lang, 'agent.agentsMdSaveFirst') };
          const target = joinPlatformPath(docDir, 'AGENTS.md');
          const wr = await bridge.invoke<{ ok?: boolean; conflict?: boolean; error?: string }>('file.write', {
            path: target,
            content,
            expectedSha256: '__ABSENT__',
          }).catch((e): { ok?: boolean; conflict?: boolean; error?: string } => ({ ok: false, error: String(e) }));
          if (wr?.conflict) return { ok: true, existed: true, path: target };
          return wr?.ok ? { ok: true, path: target } : { ok: false, error: wr?.error };
        },
        showToast: (m) => this.showToast(m),
      });
    }
    return this.agentDrawer;
  }

  // ---- Shell DOM & Language ----
  private mountDom(): void {
    document.getElementById('app')!.innerHTML = `
      <div class="shell" id="shell">
        <div class="top-resize-strip" id="top-resize-strip"></div>
        <header class="chrome-top" id="chrome-top">
          <button class="tb-btn" id="btn-sidebar" aria-controls="sidebar" aria-pressed="true">${ICONS.sidebar}</button>
          <button class="title-file-btn" id="btn-file-tree">${ICONS.doc}<span class="title-file-name" id="file-name">未命名.tex</span><span class="title-dirty dirty-dot" id="file-dirty" style="display:none" aria-label="未保存"></span>${ICONS.chevron}</button>
          <div class="buffer-tabs" id="buffer-tabs" role="tablist" aria-label="${tr(this.lang, 'openEditors')}"></div>
          <span class="chrome-rule" id="scope-rule" aria-hidden="true"></span>
          <button class="tb-btn primary-text" id="btn-scope"><span id="scope-label">全文</span>${ICONS.chevron}</button>
          <div class="titlebar-drag" id="titlebar-drag"></div>
          ${IS_IPADOS ? `<div id="pad-modes" role="group" aria-label="工作区">
            <button data-pad="source" title="⌘⌥1">源码</button>
            <button data-pad="split" title="⌘⌥2">并排</button>
            <button data-pad="read" title="⌘⌥3">阅读</button>
          </div>
          <button class="tb-btn" id="pad-ink" aria-label="手写批注" title="手写批注 ⌘⇧M">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M7.5 20 12 6l4.5 14M10 12h4M9 16h6"/></svg>
          </button>` : ''}
          <button class="tb-btn error-pill" id="btn-problems" style="display:none"></button>
          <button class="tb-btn icon-only" id="btn-find">${ICONS.search}</button>
          <button class="tb-btn icon-only" id="btn-agent-top" data-ai-state="idle">${monoIcon('agent')}</button>
          <button class="tb-btn icon-only compile-pill-btn" id="btn-compile-main">${ICONS.play}</button>
          <button class="tb-btn icon-only pdf-icon-btn muted-text" id="btn-pdf-window">${ICONS.dualPane}</button>
          <button class="tb-btn icon-only" id="btn-main-menu">${ICONS.more}</button>
          <span class="chrome-rule" aria-hidden="true"></span>
          <div class="win-controls"><button class="win-btn" id="win-min">${ICONS.min}</button><button class="win-btn" id="win-max">${ICONS.max}</button><button class="win-btn close" id="win-close">${ICONS.close}</button></div>
        </header>
        <div class="external-banner" id="external-banner">
          <span id="ext-banner-text">文件已在外部修改</span>
          <div class="external-banner-actions"><button class="btn-subtle" id="btn-ext-merge">合并更改…</button><button class="btn-subtle" id="btn-ext-keep">保留本地</button><button class="btn-save" id="btn-ext-reload">采用磁盘版本</button></div>
        </div>
        <div class="scope-banner" id="scope-banner"><span id="scope-banner-text"></span><span id="scope-banner-range"></span><button class="btn-link-muted" id="btn-scope-reset">返回全文</button></div>
        <main class="workspace" id="workspace">
          ${IS_IPADOS ? '<button id="pad-shade" aria-label="收起侧栏"></button>' : ''}
          <aside class="sidebar" id="sidebar">${this.buildNormalSidebarHtml()}</aside>
          <div class="split-stage" id="split-stage">
            <section class="editor-pane" id="editor-pane">
              <div class="editor-host" id="editor-host"></div>
              <footer class="statusbar">
                <div class="status-group status-note"><span class="bubble-glass" aria-hidden="true"></span><span id="status-msg"></span><button class="status-diff-btn" id="status-diff-btn" style="display:none"></button></div>
                <div class="status-group status-info">
                  <button class="status-btn" id="status-ipad-btn" style="display:none">iPad</button>
                  <button class="status-btn" id="status-wordcount-btn" style="display:none"></button>
                  <button class="status-btn" id="status-publish-btn" style="display:none">待发布</button>
                  <button class="status-btn" id="status-review-btn" style="display:none"></button>
                  <span id="status-pos"></span><button class="status-btn" id="status-engine-btn"></button>
                </div>
              </footer>
              <div class="focus-edge-fade-top" aria-hidden="true"></div>
              <div class="focus-edge-fade-bottom" aria-hidden="true"></div>
            </section>
            <div class="split-resizer" id="split-resizer" role="separator" aria-orientation="vertical"></div>
            <aside class="embedded-pdf-pane" id="embedded-pdf-pane"></aside>
            <aside class="beamer-preview-pane" id="beamer-preview-pane"></aside>
          </div>
        </main>
        <section class="pinned-ref-drawer" id="pinned-ref-drawer"></section>
        <section class="diag-drawer" id="diag-drawer">
          <div class="diag-header">
            <div class="diag-tabs"><button class="tb-btn active" id="diag-tab-issues" style="height:24px;font-size:12px">问题</button><button class="tb-btn" id="diag-tab-log" style="height:24px;font-size:12px">日志</button></div>
            <button class="tb-btn" id="diag-close" style="height:24px;font-size:12px">关闭</button>
          </div>
          <div class="diag-body" id="diag-body"></div>
        </section>
        <div class="focus-dwell-zone" id="focus-dwell-zone"></div>
        <div class="focus-topbar" id="focus-topbar" inert>
          <div class="focus-capsule focus-cap-left">
            <button class="tb-btn icon-only" id="focus-compile-btn">${ICONS.play}</button><span class="focus-cap-sep" aria-hidden="true"></span>
            <button class="tb-btn icon-only" id="focus-menu-btn">${ICONS.more}</button><button class="tb-btn error-pill focus-err-btn" id="focus-err-btn" style="display:none"></button>
          </div>
          <div class="focus-capsule focus-island-pill" id="focus-island-pill">
            ${ICONS.doc}<span class="focus-file-slot" id="focus-file-slot" data-name="未命名.tex"><span id="focus-island-title">未命名.tex</span></span>
            <span class="focus-island-dirty dirty-dot" id="focus-island-dirty" style="display:none" aria-label="未保存"></span>
            <span class="focus-island-sep" id="focus-island-sep" style="display:none">›</span><span class="focus-island-sec" id="focus-island-sec" style="display:none"></span>
          </div>
          <div class="focus-capsule focus-cap-right"><button class="win-btn" id="focus-win-min">${ICONS.min}</button><button class="win-btn" id="focus-win-max">${ICONS.max}</button><button class="win-btn close" id="focus-win-close">${ICONS.close}</button></div>
        </div>
        <div class="popover project-popover" id="popover-project"></div><div class="popover" id="popover-scope"></div>
        <div class="popover" id="popover-engine"></div><div class="popover" id="popover-menu"></div><div class="popover" id="popover-context"></div>
        <div class="modal-backdrop" id="palette-backdrop"><div class="palette-box">
          <div class="palette-head">${ICONS.search}<input class="palette-input" id="palette-input" role="combobox" aria-controls="palette-list" aria-autocomplete="list" aria-expanded="false" autocomplete="off" spellcheck="false" /></div>
          <div class="palette-list-wrap" id="palette-list-wrap"><div class="palette-list" id="palette-list" role="listbox"></div></div>
        </div></div>
        <div class="modal-backdrop" id="settings-backdrop"></div><div class="toast" id="toast"><span class="bubble-glass" aria-hidden="true"></span><span class="toast-label"></span></div>
      </div>`;

    const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
    this.shellEl = $('shell'); this.splitStageEl = $('split-stage'); this.splitResizerEl = $('split-resizer'); this.embeddedPdfEl = $('embedded-pdf-pane');
    this.bufferTabsEl = $('buffer-tabs'); this.fileNameEl = $('file-name'); this.fileDirtyEl = $('file-dirty');
    this.sidebarBtn = $('btn-sidebar'); this.scopeBtn = $('btn-scope'); this.scopeRuleEl = $('scope-rule');
    this.scopeBannerEl = $('scope-banner'); this.scopeBannerTextEl = $('scope-banner-text');
    this.pdfBtn = $('btn-pdf-window'); this.problemBtn = $('btn-problems'); this.compileMainBtn = $('btn-compile-main');
    this.menuTriggerBtn = $('btn-main-menu'); this.maxBtn = $('win-max'); this.focusMaxBtn = $('focus-win-max');
    this.externalBannerEl = $('external-banner'); this.sidebarEl = $('sidebar'); this.bindNormalSidebarRefs();
    this.statusMsgEl = $('status-msg'); this.statusDiffBtn = $('status-diff-btn');
    this.statusWordCountBtn = $('status-wordcount-btn'); this.statusPublishBtn = $('status-publish-btn');
    this.statusReviewBtn = $('status-review-btn'); this.agentTopBtn = $('btn-agent-top');
    if (IS_IPADOS) this.agentTopBtn.style.display = 'none';
    this.statusEngineBtn = $('status-engine-btn'); this.statusPosEl = $('status-pos');
    this.statusWordCountBtn.addEventListener('click', () => void this.openWordCountModal());
    this.statusPublishBtn.addEventListener('click', () => void this.publishCurrentPdf());
    this.diagDrawerEl = $('diag-drawer'); this.diagBodyEl = $('diag-body');
    this.focusTopbarEl = $('focus-topbar'); this.focusFileSlotEl = $('focus-file-slot');
    this.focusIslandDirtyEl = $('focus-island-dirty'); this.focusIslandSepEl = $('focus-island-sep');
    this.focusIslandSecEl = $('focus-island-sec'); this.focusErrBtn = $('focus-err-btn'); this.toastEl = $('toast');
    this.projectPopover = $('popover-project'); this.scopePopover = $('popover-scope');
    this.enginePopover = $('popover-engine'); this.mainMenuPopover = $('popover-menu'); this.contextMenuPopover = $('popover-context');
    this.paletteBackdrop = $('palette-backdrop'); this.paletteInput = $('palette-input');
    this.paletteList = $('palette-list');
    this.paletteResults = new PaletteResults(this.paletteList, this.paletteInput,
      id => COMMAND_BY_ID.has(id), cmd => { this.closeCommandPalette(); cmd.run(); });

    if (typeof ResizeObserver !== 'undefined') {
      this.focusNameObserver?.disconnect();
      this.focusNameObserver = new ResizeObserver(() => fitFocusName(this.focusFileSlotEl));
      this.focusNameObserver.observe(this.focusFileSlotEl);
    }
    document.fonts?.ready?.then(() => fitFocusName(this.focusFileSlotEl)).catch(() => {});
  }

  private sidebarModes(): [AppSettings['sidebarTab'], string][] {
    const l = this.lang;
    return [['sections', tr(l, 'tabSections')], ['theorems', tr(l, 'tabTheorems')], ['files', tr(l, 'tabFiles')], ['labels', tr(l, 'tabLabels')]];
  }

  private fullOutline = false;
  private outlineOverrides = new Map<string, boolean>();
  private outlineRefresh = 0;
  private expandedTheorems = new Set<string>();
  private buildNormalSidebarHtml(): string {
    const l = this.lang;
    const title = this.sidebarModes().find(([id]) => id === this.settings.sidebarTab)![1];
    return `<div class="sidebar-head sidebar-tabs-head">
      <button class="tb-btn" id="btn-sidebar-mode" aria-haspopup="menu">${escHtml(title)}${ICONS.chevron}</button>
      <button class="tb-btn" id="btn-sidebar-filter" aria-expanded="false" aria-controls="sidebar-filter-wrap" title="${tr(l, 'filterTitle')}" style="width:24px;height:24px;flex:none">${ICONS.search}${monoIcon('close')}</button></div>
    <div class="sidebar-filter-wrap" id="sidebar-filter-wrap" inert><input class="sidebar-filter-input" id="sidebar-filter-input" aria-label="${tr(l, 'filterTitle')}" placeholder="${tr(l, 'filterPlaceholder')}" /></div>
    <div class="sidebar-list" id="sidebar-list"></div>`;
  }

  private bindNormalSidebarRefs(): void {
    this.sidebarObjects?.controller.abort();
    this.sidebarObjects = undefined;
    this.sidebarFilterWrap = document.getElementById('sidebar-filter-wrap')!;
    this.sidebarFilterInput = document.getElementById('sidebar-filter-input') as HTMLInputElement;
    this.sidebarListEl = document.getElementById('sidebar-list')!;
    this.sidebarSignature = [];
    if (this.sbVirtual?.rafId != null) window.cancelAnimationFrame(this.sbVirtual.rafId);
    this.sbVirtual = null;
    this.sbScrollTop = 0;
    const mode = document.getElementById('btn-sidebar-mode')!;
    mode.onclick = ev => {
      ev.stopPropagation();
      this.scopePopover.replaceChildren();
      for (const [id, title] of this.sidebarModes()) {
        const choice = this.mkMenuBtn(title, '', () => {
          this.settings.sidebarTab = id;
          this.saveSettings({ sidebarTab: id });
          mode.innerHTML = escHtml(title) + ICONS.chevron;
          this.sidebarListEl.scrollTop = 0;
          this.sbScrollTop = 0;
          this.renderSidebar();
        }, id === this.settings.sidebarTab);
        choice.dataset.tab = id;
        this.scopePopover.append(choice);
      }
      if (this.settings.sidebarTab === 'sections' && this.articleStruct?.theorems.length) {
        this.scopePopover.append(this.mkSep(), this.mkMenuBtn(tr(this.lang, 'outline.showAllTheorems'), '', () => {
          this.fullOutline = !this.fullOutline;
          this.outlineOverrides.clear();
          this.sidebarSignature = [];
          this.renderSidebar();
        }, this.fullOutline));
      }
      this.placePopover(this.scopePopover, mode);
    };
    const filterButton = document.getElementById('btn-sidebar-filter')!;
    const setFilterOpen = (open: boolean) => {
      this.sidebarFilterWrap.classList.toggle('visible', open);
      this.sidebarFilterWrap.inert = !open;
      filterButton.setAttribute('aria-expanded', String(open));
      filterButton.title = tr(this.lang, open ? 'diagClose' : 'filterTitle');
      if (open) this.sidebarFilterInput.focus({ preventScroll: true });
      else if (this.sidebarFilterInput.value) {
        this.sidebarFilterInput.value = '';
        this.renderSidebar();
      }
    };
    filterButton.addEventListener('click', () => setFilterOpen(this.sidebarFilterWrap.inert));
    this.sidebarFilterInput.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      setFilterOpen(false);
      filterButton.focus({ preventScroll: true });
    });
    this.sidebarFilterInput?.addEventListener('input', () => this.renderSidebar());
    this.sidebarResize?.disconnect();
    this.sidebarResize = new ResizeObserver(() => {
      const height = this.sidebarListEl.clientHeight;
      if (!height || height === this.sbViewH) return;
      this.sbViewH = height;
      this.paintVirtualSidebarWindow(false);
    });
    this.sidebarResize.observe(this.sidebarListEl);
    this.sidebarListEl.addEventListener('scroll', () => {
      this.sbScrollTop = this.sidebarListEl.scrollTop;
      if (!this.sbVirtual?.sliceHost || this.sbVirtual.rafId !== null) return;
      this.sbVirtual.rafId = window.requestAnimationFrame(() => {
        if (!this.sbVirtual) return;
        this.sbVirtual.rafId = null;
        this.paintVirtualSidebarWindow(false);
      });
    }, { passive: true });
    this.sidebarListEl.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.sidebar-item[data-sb-idx]');
      if (!btn || !this.sbVirtual) return;
      const item = this.sbVirtual.items[parseInt(btn.dataset.sbIdx || '-1', 10)];
      if (!item) return;
      if (item.foldKey && (ev.target as Element).closest('.ol-expand')) {
        const {filePath, line, title} = item.h;
        this.outlineOverrides.set(JSON.stringify([filePath, line, title]), !item.showObjects);
        if (this.outlineOverrides.size > 256) this.outlineOverrides.delete(this.outlineOverrides.keys().next().value!);
        this.renderSidebar();
        return;
      }
      if (item.target) {
        if ((ev.target as Element).closest('.ol-expand')) {
          const id = item.target.id;
          if (!this.expandedTheorems.delete(id)) this.expandedTheorems.add(id);
          this.renderSidebar();
          return;
        }
        void this.followReadingSource(item.target.filePath, item.target.startLine);
        return;
      }
      if (this.sbVirtual.kind === 'theorems') {
        const map = ev.altKey || (ev.target as Element).closest('.ol-map');
        void this.activateSidebarObject(item, map ? 'map' : 'source');
      } else if (this.sbVirtual.kind === 'files') {
        this.rememberReading(false);
        void this.openFileByPath(item.fullPath);
      } else if (this.sbVirtual.kind === 'labels') {
        void this.followReadingSource('', item.line);
      } else if (this.sbVirtual.kind === 'sections') {
        const h = item.h;
        void this.followReadingSource(h.isExternal ? h.filePath : '', h.line);
      }
    });
    const editHeading = (ev: MouseEvent | KeyboardEvent) => {
      if (this.sbVirtual?.kind !== 'sections' || this.focusMode) return;
      const btn = (ev.target as Element | null)?.closest<HTMLElement>('.ol-sec[data-sb-idx]');
      if (!btn) return;
      const h = this.sbVirtual.items[Number(btn.dataset.sbIdx)]?.h;
      if (!h || h.isPreamble || h.isAbstract ||
          (h.filePath && mapKey(h.filePath) !== mapKey(this.currentFilePath))) return;
      ev.preventDefault();
      ev.stopPropagation();
      void this.renameOutlineSection(h);
    };
    this.sidebarListEl.addEventListener('keydown', ev => {
      if (ev.key === 'F2' && !ev.isComposing && !ev.repeat) editHeading(ev);
    });
    this.sidebarListEl.addEventListener('contextmenu', (ev) => {
      if (this.sbVirtual?.kind === 'sections') return editHeading(ev);
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.sidebar-item[data-sb-idx]');
      if (!btn || !this.sbVirtual || this.sbVirtual.kind !== 'theorems') return;
      const item = this.sbVirtual.items[parseInt(btn.dataset.sbIdx || '-1', 10)];
      if (!item) return;
      ev.preventDefault();
      void this.activateSidebarObject(item, item.pinId || !item.paperId ? 'pin' : 'map');
    });
  }

  public applyLanguageUi(): void {
    this.resetPaperMap?.();
    this.mapCompanion?.invalidate();
    this.editor?.dismissObjectPeek?.();
    const l = this.lang;
    setCurrentLang(l);
    applyI18nToDom(document, l);
    this.pinnedRef?.refreshLanguage();
    this.diagQuickFix?.refreshLanguage();
    if (this.agentDrawer?.isVisible()) this.agentDrawer.render();
    if (this.collabDrawer?.isVisible()) this.collabDrawer.render();
    const setT = (id: string, key: Parameters<typeof tr>[1]) => { document.getElementById(id)!.textContent = tr(l, key); };
    const setTip = (el: HTMLElement, tip: string, aria = false) => { el.title = tip; if (aria) el.setAttribute('aria-label', tip); };
    setTip(this.sidebarBtn, tr(l, 'sidebarToggleTitle')); setTip(document.getElementById('btn-file-tree')!, tr(l, 'fileTreeTitle'));
    setTip(this.scopeBtn, tr(l, 'scopeTitle')); if (!this.scopedHeading) setT('scope-label', 'fullDoc');
    setTip(document.getElementById('btn-find')!, tr(l, 'findTitle'));
    this.updatePdfButtonChrome();
    this.embeddedPdf?.applyLanguageUi();
    this.compileTip(this.isCompiling);
    setTip(this.menuTriggerBtn, tr(l, 'menuMoreTitle'), true);
    setTip(document.getElementById('focus-menu-btn')!, tr(l, 'menuMoreTitle'), true);
    setTip(document.getElementById('focus-island-pill')!, tr(l, 'focusPillTitle'));
    for (const [id, k] of [['ext-banner-text', 'extBannerText'], ['btn-ext-merge', 'extMerge'], ['btn-ext-keep', 'extKeep'], ['btn-ext-reload', 'extReload'], ['btn-scope-reset', 'scopeReset'], ['diag-tab-issues', 'diagIssues'], ['diag-tab-log', 'diagLog'], ['diag-close', 'diagClose']] as const) setT(id, k);
    this.fileDirtyEl.setAttribute('aria-label', tr(l, 'app.unsaved'));
    this.focusIslandDirtyEl.setAttribute('aria-label', tr(l, 'app.unsaved'));
    if (this.scopedHeading) this.syncScopeTitle(this.scopedHeading);
    this.renderExternalBanner();
    this.focusErrBtn.textContent = tr(l, 'focusErrHint');
    const errN = this.diagnostics.filter((d) => d.severity === 'error').length;
    if (errN) {
      this.problemBtn.textContent = tr(l, 'errorPill', { n: errN > 99 ? '99+' : errN });
      this.problemBtn.title = tr(l, 'errorPillTitle', { n: errN });
    }
    this.statusDiffBtn.textContent = tr(l, 'extReviewDiff');
    if (this.diagDrawerEl.classList.contains('visible')) this.renderDiagBody();
    this.statusEngineBtn.textContent = formatEngineLabel(this.settings.preferredEngine, l);
    this.statusReviewBtn.title = tr(l, 'app.reviewCollaborationCtrlShift');
    this.updateReviewStatusBadge(this.lastReviewCounts.comments, this.lastReviewCounts.changes);
    setTip(this.agentTopBtn, tr(l, 'app.aiAssistantCtrlShift'));
    this.bufferTabsEl.setAttribute('aria-label', tr(l, 'openEditors'));
    this.syncStatusChromeVisibility();
    if (this.isExtEnabled('wordCount')) this.scheduleWordCountUpdate(true);
    if (this.editor?.view) {
      const st = this.editor.view.state;
      const sel = st.selection.main;
      const ln = st.doc.lineAt(sel.head).number;
      const selChars = sel.empty ? 0 : sel.to - sel.from;
      const selLines = sel.empty ? 0 : st.doc.lineAt(sel.to).number - st.doc.lineAt(sel.from).number + 1;
      const selTxt = selChars > 0 ? ' · ' + (selLines > 1 ? tr(l, 'selCharsLines', { chars: selChars, lines: selLines }) : tr(l, 'selChars', { chars: selChars })) : '';
      this.statusPosEl.textContent = tr(l, 'linePos', { line: ln, total: st.doc.lines }) + selTxt;
      this.statusPosEl.title = selTxt.slice(3);
      this.statusPosEl.closest('footer')?.classList.toggle('has-selection', !!selTxt);
    } else {
      this.statusPosEl.textContent = tr(l, 'linePos', { line: 1, total: 1 });
    }
    if (this.collabDrawer?.isVisible()) this.collabDrawer.render();
    if (this.agentDrawer?.isVisible()) this.agentDrawer.render();
    if (this.lastStatusRender) this.statusMsgEl.textContent = this.lastStatusRender(l);
    if (!this.currentFilePath) { this.fileNameEl.textContent = tr(l, 'untitled'); this.focusFileSlotEl.dataset.name = tr(l, 'untitled'); fitFocusName(this.focusFileSlotEl); }
    if (!this.beamerCtrl?.isActive()) { this.sidebarEl.innerHTML = this.buildNormalSidebarHtml(); this.bindNormalSidebarRefs(); this.renderSidebar(); }
    else this.beamerCtrl.refreshFrames();
    this.editor?.setLanguage(l); this.findBar?.refreshLang();
    this.diagQuickFix?.refreshLanguage();
    if (this.welcomeView?.isVisible()) this.welcomeView.show(l, this.settings.recentFiles || [], this.settings.showRecentOnBlank);
    this.renderBufferTabs();
    if (this.settings.contextChipsEnabled) this.contextChips?.update(this.editor.view, this.focusMode);
    else this.contextChips?.hide();
  }

  private bindEvents(): void {
    const on = (id: string, ev: string, fn: (e: any) => void) => document.getElementById(id)!.addEventListener(ev, fn);
    on('top-resize-strip', 'mousedown', (ev: MouseEvent) => { if (ev.button === 0) bridge.invoke('window.startResize', { edge: 'top' }).catch(() => {}); });
    on('titlebar-drag', 'mousedown', (ev: MouseEvent) => { if (ev.button === 0 && ev.detail === 1) bridge.invoke('window.startDrag').catch(() => {}); });
    on('titlebar-drag', 'dblclick', () => bridge.invoke('window.toggleMaximize').catch(() => {}));
    for (const [m, x, c] of [['win-min', 'win-max', 'win-close'], ['focus-win-min', 'focus-win-max', 'focus-win-close']]) {
      on(m, 'click', () => bridge.invoke('window.minimize').catch(() => {}));
      on(x, 'click', () => bridge.invoke('window.toggleMaximize').catch(() => {}));
      on(c, 'click', () => void this.requestWindowClose());
    }
    this.bufferTabsEl.addEventListener('wheel', (ev) => { if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) { ev.preventDefault(); this.bufferTabsEl.scrollLeft += ev.deltaY; } }, { passive: false });
    this.bufferTabsEl.addEventListener('keydown', ev => handleBufferKey(ev, this.bufferTabsEl));
    on('btn-file-tree', 'click', (ev: Event) => { ev.stopPropagation(); void this.openProjectPopover(ev.currentTarget as HTMLElement); });
    this.sidebarBtn.addEventListener('click', () => this.toggleSidebar());
    on('btn-find', 'click', () => this.padReading() ? this.embeddedPdf?.openFindBar() : void this.openFindBar(false));
    if (IS_IPADOS) this.bindPad();
    if (supportsIpadSharing) {
      if (IS_MACOS) window.addEventListener('texline-ipad-connect', () => void this.openIpadRemote(true));
      bridge.on('ipad.review', ({ name }) => this.showToast((tr(this.lang, 'app.received')) + name));
      const connected = document.getElementById('status-ipad-btn')!;
      connected.onclick = () => void this.openIpadRemote();
      connected.title = tr(this.lang, 'app.manageIosSharing');
      bridge.on('ipad.state', ({ clients, phase, error }) => {
        connected.style.display = clients ? '' : 'none';
        if (error && !document.getElementById('ipad-remote')) this.showToast(tr(this.lang, 'app.iosRemoteStopped'));
      });
    }
    this.scopeBtn.addEventListener('click', (ev) => { ev.stopPropagation(); this.openScopePopover(ev.currentTarget as HTMLElement); });
    on('btn-scope-reset', 'click', () => this.setSectionScope(null));
    this.problemBtn.addEventListener('click', () => { this.setDiagnosticsPanel(!this.diagDrawerEl.classList.contains('visible')); this.renderDiagBody(); });
    this.focusErrBtn.addEventListener('click', () => { this.setFocusMode(false); this.setDiagnosticsPanel(true); this.renderDiagBody(); });
    this.pdfBtn.addEventListener('click', () => void this.handlePdfButtonClick());
    this.bindSplitResizer();
    this.compileMainBtn.addEventListener('click', e => {
      if (e.altKey) { this.problemBtn.click(); return; }
      if (this.isCompiling) this.stopCompile();
      else void this.compileCurrentFile();
    });
    this.compileMainBtn.addEventListener('contextmenu', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.openEnginePopover(ev.currentTarget as HTMLElement); });
    this.statusReviewBtn.addEventListener('click', () => void this.toggleCollabDrawer());
    this.agentTopBtn.onclick = ev => {
      ev.stopPropagation();
      if (this.agentDrawer?.isVisible()) { this.agentDrawer.close(); return; }
      if (this.writing) { this.writing.resume(); return; }
      const state = this.editor.view.state;
      const range = state.selection.main;
      const hasReview = this.hasPendingReviewHunks();
      if (range.empty && !hasReview) {
        void this.openAgentDrawer('assist');
        return;
      }
      const l = this.lang;
      const menu = this.scopePopover;
      menu.replaceChildren();
      if (hasReview) menu.append(this.mkMenuBtn(tr(l, 'agent.nextChange'), '', () => void this.navigateReviewHunk(1)));
      if (!range.empty) {
        if(bridge.transport==='webview2'&&this.canEditSource()){
          menu.append(this.mkMenuBtn(tr(l,'live.rewrite'),'',()=>{
            if(state.doc===this.editor.view.state.doc&&range.eq(this.editor.view.state.selection.main))void this.startWriting({attach:true});
          }),this.mkMenuBtn(tr(l,'live.title'),'Alt+K',()=>{
            if(state.doc===this.editor.view.state.doc&&range.eq(this.editor.view.state.selection.main))void this.startWriting();
          }));
        }
        const choices: Array<[string, string]> = [
          [tr(l, 'agent.selPolish'), tr(l, 'agent.selPolishPrompt')],
          [tr(l, 'agent.selExplain'), tr(l, 'agent.selExplainPrompt')],
          [tr(l, 'agent.selCheck'), tr(l, 'agent.selCheckPrompt')],
        ];
        for (const [label, prompt] of choices) menu.append(this.mkMenuBtn(label, '', () => {
          void this.ensureAgentDrawer().then(drawer => {
            if (this.editor.view.state.doc !== state.doc || !this.editor.view.state.selection.main.eq(range)) return;
            this.collabDrawer?.close();
            drawer.addPromptDraft(prompt);
          });
        }));
        menu.append(this.mkSep());
      }
      menu.append(this.mkMenuBtn(tr(l, 'agent.chat'), '', () => void this.openAgentDrawer('assist')),
        this.mkMenuBtn(tr(l, 'agent.connectTab'), '', () => void this.openAgentDrawer('connect')));
      this.placePopover(menu, this.agentTopBtn, true);
    };
    this.agentTopBtn.oncontextmenu = ev => { ev.preventDefault(); ev.stopPropagation(); void this.openAgentDrawer('connect'); };
    this.statusEngineBtn.addEventListener('click', (ev) => { ev.stopPropagation(); this.openEnginePopover(ev.currentTarget as HTMLElement); });
    this.statusDiffBtn.addEventListener('click', () => void this.openLastExternalSyncReview());
    this.menuTriggerBtn.addEventListener('click', (ev) => { ev.stopPropagation(); this.openMainMenu(ev.currentTarget as HTMLElement, true); });

    // External change / sync conflict copy banner
    on('btn-ext-merge', 'click', async () => {
      if (this.externalBannerMode === 'conflict-copy' && this.activeConflictBanner) {
        const entry = this.activeConflictBanner;
        await this.openConflictCopyMerge(entry);
        return;
      }
      const revision = await this.readConflictRevision();
      if (!revision) return;
      const { rd, current } = revision, targetPath = rd.path;
      const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
      const { computeLineDiffHunks } = await import('./features/collaboration/hunkDiff');
      if (!current()) return;
      openExternalMergeModal({
        fileName: targetPath.split(/[\\/]/).pop() || targetPath, currentText: this.editor.getText(), diskText: rd.content, mode: 'conflict',
        onJumpToLine: (ln) => { if (current()) this.editor.jumpToLine(ln, true); },
        onApplyMerged: async (merged) => {
          const fresh = current() && await this.readConflictRevision();
          if (!fresh || !current() || fresh.rd.sha256 !== rd.sha256) {
            this.showToast(tr(this.lang, 'app.documentChangedReopenMerge'));
            return;
          }
          const before = this.editor.getText();
          if (merged !== before) this.editor.applyExternalSync(merged, false, computeLineDiffHunks(before, merged));
          if (this.editor.getText() !== merged) { this.showToast(tr(this.lang, 'app.documentChangedReopenMerge')); return; }
          this.resolveExternalChange(rd, this.editor.view.state.toText(rd.content));
        },
      });
    });
    on('btn-ext-keep', 'click', async () => {
      if (this.externalBannerMode === 'conflict-copy' && this.activeConflictBanner) {
        this.conflictDismissedPaths.add(this.activeConflictBanner.path.toLowerCase());
        this.activeConflictBanner = null;
        this.renderExternalBanner();
        return;
      }
      const revision = await this.readConflictRevision();
      if (revision?.current()) this.resolveExternalChange(revision.rd, this.editor.view.state.toText(revision.rd.content));
    });
    on('btn-ext-reload', 'click', async () => {
      const [revision, { computeLineDiffHunks }] = await Promise.all([
        this.readConflictRevision(), import('./features/collaboration/hunkDiff'),
      ]);
      if (!revision) return;
      if (!revision.current()) return;
      const content = revision.rd.content.replace(/\r\n?/g, '\n');
      this.dismissPreview(true);
      const diff = computeLineDiffHunks(this.editor.getText(), content);
      this.lastEdit = remapEdit(this.lastEdit, diff.hunks);
      this.editor.applyExternalSync(content, false, diff, revision.rd.content);
      if (this.editor.getText() !== content) { this.showToast(tr(this.lang, 'app.documentChangedReopenMerge')); return; }
      this.resolveExternalChange(revision.rd, this.editor.view.state.doc);
      void this.refreshArticleAndSymbols();
    });

    on('diag-close', 'click', () => this.setDiagnosticsPanel(false));
    for (const m of ['issues', 'log'] as const) {
      on(`diag-tab-${m}`, 'click', () => {
        this.diagTabMode = m;
        document.getElementById('diag-tab-issues')!.classList.toggle('active', m === 'issues');
        document.getElementById('diag-tab-log')!.classList.toggle('active', m === 'log');
        this.renderDiagBody();
      });
    }

    const dwell = document.getElementById('focus-dwell-zone')!;
    const cancelHide = () => { if (this.islandHideTimer) { window.clearTimeout(this.islandHideTimer); this.islandHideTimer = null; } };
    const scheduleHide = () => { cancelHide(); this.islandHideTimer = window.setTimeout(() => { if (!this.activePopover) this.setFocusBarVisible(false); }, 650); };
    dwell.addEventListener('mouseenter', () => { if (this.focusMode) { cancelHide(); this.setFocusBarVisible(true); } });
    this.focusTopbarEl.addEventListener('mouseenter', cancelHide);
    this.focusTopbarEl.addEventListener('mouseleave', () => { if (this.focusMode) scheduleHide(); });
    dwell.addEventListener('mouseleave', () => { if (this.focusMode) scheduleHide(); });
    on('focus-compile-btn', 'click', () => this.isCompiling ? this.stopCompile() : void this.compileCurrentFile());
    on('focus-menu-btn', 'click', (ev: Event) => { ev.stopPropagation(); this.openMainMenu(ev.currentTarget as HTMLElement, false); });
    on('focus-island-pill', 'mousedown', (ev: MouseEvent) => { if (ev.button === 0 && ev.detail === 1) bridge.invoke('window.startDrag').catch(() => {}); });
    on('focus-island-pill', 'dblclick', () => this.setFocusMode(false));

    window.addEventListener('mousedown', (ev) => {
      const tgt = ev.target as Node;
      if (this.activePopover && !this.activePopover.contains(tgt) && !this.activeSubmenu?.contains(tgt)) this.closePopovers();
    });
    this.paletteBackdrop.addEventListener('mousedown', (ev) => { if (ev.target === this.paletteBackdrop) this.closeCommandPalette(); });
    this.paletteList.addEventListener('contextmenu', ev => {
      const row = (ev.target as Element).closest<HTMLElement>('.palette-row[data-command]');
      if (!row) return;
      ev.preventDefault();
      void this.showMenuChoices(row, ev.clientX, ev.clientY);
    });
    this.paletteInput.addEventListener('input', () => { this.paletteMenu?.abort(); this.paletteResults.filter(); });
    this.paletteInput.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)) {
        ev.preventDefault();
        const row = this.paletteList.querySelector<HTMLElement>('.selected[data-command]');
        if (row) void this.showMenuChoices(row);
        return;
      }
      if (ev.key === 'Escape') { ev.preventDefault(); this.closeCommandPalette(); }
      else this.paletteResults.keydown(ev);
    });
    window.addEventListener('focus', () => void this.handleExternalChange());
    window.addEventListener('resize', () => this.scheduleBoundsSnapshot());
    window.addEventListener('beforeunload', () => { this.disposeAppObservers(); void this.captureWorkspaceStateNow(true); });
    window.addEventListener('pagehide', () => this.disposeAppObservers());
    window.addEventListener('blur', () => void this.recovery?.flush());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      void this.recovery?.flush();
      if (this.beamerCtrl?.isActive()) this.dismissPreview(true);
    });

    // Capture-phase keyboard-first AI diff review (Alt+], Alt+[, Alt+Y, Alt+N) & bubble-phase global shortcuts
    // are both dispatched strictly from src/core/commandRegistry.ts.
    window.addEventListener('keydown', (ev) => dispatchCaptureReviewKeydown(ev, this.getCommandHost()), true);
    window.addEventListener('keydown', (ev) => dispatchGlobalKeydown(ev, this.getCommandHost()));

    document.getElementById('editor-host')!.addEventListener('paste', async (ev) => {
      const items = ev.clipboardData?.items;
      if (items && bridge.isNative) {
        for (const it of Array.from(items)) {
          if (it.kind === 'file' && it.type.startsWith('image/')) {
            const file = it.getAsFile(); if (!file) continue;
            ev.preventDefault();
            if (!this.currentFilePath) { this.showToast(tr(this.lang, 'toastSaveBeforePaste')); return; }
            const ext = it.type.includes('jpeg') || it.type.includes('jpg') ? 'jpg' : it.type.includes('webp') ? 'webp' : 'png';
            const b64 = await new Promise<string>((resolve) => {
              const r = new FileReader();
              r.onload = () => { const s = String(r.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
              r.onerror = () => resolve('');
              r.readAsDataURL(file);
            });
            if (!b64) return;
            const res = await bridge.invoke<{ ok: boolean; relPath?: string; error?: string }>('file.saveClipboardImage', { docDir: this.getDocDir(), base64Data: b64, ext }).catch(() => ({ ok: false, error: 'RPC error' } as { ok: boolean; relPath?: string; error?: string }));
            if (res.ok && res.relPath) { this.insertFigureSnippet(res.relPath); this.showToast(tr(this.lang, 'toastImgInserted', { path: res.relPath })); }
            else if (res.error) this.showToast(res.error);
            return;
          }
        }
      }
    });

    // Capture before CodeMirror pastes. preventDefault after import() is too
    // late and leaves both the TSV and the generated table in the document.
    document.getElementById('editor-host')!.addEventListener('paste', async (ev) => {
      const view = this.editor.view;
      if (ev.defaultPrevented || view.composing || this.editor.isSuggestingMode() || view.state.readOnly ||
          view.state.selection.ranges.length !== 1 || !view.contentDOM.contains(ev.target as Node)) return;
      const plain = ev.clipboardData?.getData('text/plain') || '', html = ev.clipboardData?.getData('text/html') || '';
      if ((!/\S\t[^\r\n\t]/.test(plain) && !/<table[\s>]/i.test(html)) ||
          /\\(?:begin|end)\s*\{|\\\\/.test(plain) || plain.length > 1048576 || html.length > 4194304) return;
      ev.preventDefault();
      ev.stopPropagation();
      const live = this.visualGuard(), selection = view.state.selection;
      const insert = this.applyOrInsert();
      const current = () => live() && view.state.selection.eq(selection);
      const { parseSpreadsheetClipboard, openTableWorkbench } = await import('./features/visual/tableEditor');
      if (!current()) { this.showToast(tr(this.lang, 'table.stale')); return; }
      const rows = parseSpreadsheetClipboard(plain, html);
      if (rows) openTableWorkbench({ initialRows: rows, onApply: latex => current() ? insert(latex) : false });
      else if (plain) insert(plain);
    }, true);

    const editorHostEl = document.getElementById('editor-host')!;
    editorHostEl.addEventListener('focusin', () => this.shellEl.classList.add('source-focused'));
    editorHostEl.addEventListener('focusout', () => this.shellEl.classList.remove('source-focused'));
    editorHostEl.addEventListener('dragover', (ev) => {
      const types = ev.dataTransfer?.types ? Array.from(ev.dataTransfer.types) : [];
      if (!types.includes('Files')) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
    });
    editorHostEl.addEventListener('drop', (ev) => {
      const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
      if (!files.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      const imageFiles = files.filter((f) => isDroppableImagePath(f.name) || f.type.startsWith('image/'));
      if (!imageFiles.length) {
        const firstPath = (files[0] as File & { path?: string })?.path;
        if (files.length === 1 && firstPath) void this.handleDroppedFiles([firstPath]);
        return;
      }
      const dropPos = this.editor.view.posAtCoords({ x: ev.clientX, y: ev.clientY });
      void this.handleDroppedDomImages(imageFiles, dropPos);
    });
  }

  public applySettingsToDom(): void {
    const root = document.documentElement;
    const fMap: Record<AppSettings['editorFontFamily'], string> = {
      'editorial-sans': 'var(--font-editorial-sans)', 'editorial-serif': 'var(--font-editorial-serif)',
      'geist-mono': 'var(--font-mono-geist)', 'jetbrains-mono': 'var(--font-mono-jb)', consolas: 'var(--font-mono-consolas)',
    };
    root.style.setProperty('--editor-font', fMap[this.settings.editorFontFamily] || 'var(--font-mono-geist)');
    root.style.setProperty('--editor-size', `${this.settings.editorFontSize}px`);
    root.style.setProperty('--editor-lh', String(this.settings.editorLineHeight));
    root.style.setProperty('--focus-max-width', `${this.settings.focusMaxWidth}px`);
    this.shellEl.classList.remove('editor-hybrid');
    this.shellEl.classList.toggle('focus-warm', this.settings.focusPaperWarm);
    this.shellEl.classList.toggle('no-hl-line', !this.settings.highlightCurrentLine);
    this.shellEl.classList.toggle('reduce-motion', this.settings.reduceMotion);
    root.classList.toggle('reduce-motion', this.settings.reduceMotion);
    applyAppearanceToDocument(this.settings, this.shellEl);
    if (this.statusEngineBtn) this.statusEngineBtn.textContent = formatEngineLabel(this.settings.preferredEngine, this.lang);
    this.syncLayoutClasses();
    this.embeddedPdf?.applySettings(this.settings);
    this.syncStatusChromeVisibility();
  }

  public async syncSnippetPacksForActiveDoc(): Promise<void> {
    const seq = ++this.snippetPackSyncSeq;
    if (!this.editor) return;
    if (!this.isExtEnabled('snippetPacks')) {
      this.editor.completion.setPackSnippets([]);
      return;
    }
    const docDir = this.getDocDir();
    try {
      const { loadSnippetPackStore, loadProjectLocalSnippetPacks, resolveActivePackSnippets } = await import('./features/extensions/snippetPacks');
      if (seq !== this.snippetPackSyncSeq || !this.isExtEnabled('snippetPacks')) return;
      const [storeRes, localPacks] = await Promise.all([loadSnippetPackStore(), loadProjectLocalSnippetPacks(docDir)]);
      if (seq !== this.snippetPackSyncSeq || !this.isExtEnabled('snippetPacks')) return;
      const active = storeRes.ok
        ? resolveActivePackSnippets(storeRes.data, docDir, localPacks)
        : resolveActivePackSnippets({ version: 1, packs: [], projectOverrides: {} }, docDir, localPacks);
      this.editor.completion.setPackSnippets(active);
    } catch { /* ignore */ }
  }

  public isExtEnabled(id: string): boolean {
    return Boolean(this.settings.enabledExtensions?.[id]);
  }

  private syncStatusChromeVisibility(): void {
    const showWc = this.isExtEnabled('wordCount');
    const showPub = Boolean(this.isDropboxDoc && this.pendingPublish && this.localBuiltPdfPath);
    const hasPendingRev = (this.lastReviewCounts.comments + this.lastReviewCounts.changes) > 0;
    const showRev = Boolean(this.settings.showStatusReview) || hasPendingRev;
    const footer = this.statusMsgEl?.closest('footer');
    footer?.classList.toggle('auto-hide', this.settings.autoHideStatusBar);
    // A transient build message shouldn't expose the editing controls.
    footer?.classList.toggle('relevant', hasPendingRev || showPub);
    if (this.statusWordCountBtn) {
      this.statusWordCountBtn.style.display = showWc ? '' : 'none';
      if (!showWc) this.statusWordCountBtn.textContent = '';
    }
    if (this.statusPublishBtn) {
      this.statusPublishBtn.textContent = tr(this.lang, 'statusPublishPending');
      this.statusPublishBtn.style.display = showPub ? '' : 'none';
    }
    if (this.statusReviewBtn) this.statusReviewBtn.style.display = showRev ? '' : 'none';
  }

  private scheduleWordCountUpdate(immediate = false): void {
    if (this.wordCountTimer !== null) { window.clearTimeout(this.wordCountTimer); this.wordCountTimer = null; }
    if (!this.isExtEnabled('wordCount') || !this.editor) return;
    const delay = immediate ? 0 : (this.editor.getLineCount() > 1500 ? 1500 : 380);
    this.wordCountTimer = window.setTimeout(() => {
      this.wordCountTimer = null;
      if (!this.isExtEnabled('wordCount') || !this.editor) return;
      void import('./features/extensions/wordCount').then(({ computeLatexWordCount, formatWordCountBadge }) => {
        if (!this.isExtEnabled('wordCount') || !this.statusWordCountBtn) return;
        const summary = computeLatexWordCount(this.editor.getText());
        this.statusWordCountBtn.textContent = formatWordCountBadge(summary, this.lang);
        this.statusWordCountBtn.style.display = '';
      }).catch(() => {});
    }, delay);
  }

  private updateScopeChromeVisibility(): void {
    const inBeamer = Boolean(this.beamerCtrl?.isActive());
    const hasMultiSec = this.cachedHeadings.filter((h) => !h.isPreamble).length >= 2;
    const showScope = !inBeamer && (Boolean(this.scopedHeading) || hasMultiSec);
    if (this.scopeBtn) this.scopeBtn.style.display = showScope ? '' : 'none';
    if (this.scopeRuleEl) this.scopeRuleEl.style.display = showScope ? '' : 'none';
  }

  public syncEditorSettings(): void {
    if (!this.editor) return;
    this.editor.setLineNumbersVisible(this.focusMode ? this.settings.focusShowLineNumbers : this.settings.showLineNumbers);
    this.editor.setWordWrap(this.settings.wordWrap); this.editor.setAutoIndent(this.settings.autoIndent);
    this.editor.setIndentWidth(this.settings.indentWidth); this.editor.setSpotlightEnabled(this.settings.spotlightEnabled);
    this.editor.setTypewriterEnabled(this.settings.typewriterMode); this.editor.setAutoWrapEnabled(this.settings.autoWrapBrackets);
    this.editor.setMathDisplayConfig(this.settings.liveMathMode, this.settings.mathPreviewEnabled);
    this.editor.setCompletionMode(this.settings.completionMode); this.editor.setLanguage(this.lang);
    if (!this.settings.contextChipsEnabled) this.contextChips?.hide();
    if (!this.settings.texlabEnabled && this.texlab) {
      void this.texlab.shutdown();
    } else if (this.settings.texlabEnabled && this.currentFilePath && !this.texlab?.isRunning()) {
      void this.ensureTexlab().then((t) => t.didOpen(this.currentFilePath, this.editor.getText())).catch(() => {});
    }
    if (this.settings.completionMode !== 'off' && this.completionSymbolsDirty) {
      this.completionSymbolsDirty = false;
      this.editor.refreshCompletionSymbols(this.lastBibTexts);
    }
    this.syncStatusChromeVisibility();
    void this.syncSnippetPacksForActiveDoc();
    if (this.isExtEnabled('wordCount')) this.scheduleWordCountUpdate(true);
    else if (this.wordCountTimer !== null) { window.clearTimeout(this.wordCountTimer); this.wordCountTimer = null; }
  }

  public saveSettings(patch?: Partial<AppSettings>): void {
    if (!bridge.isNative) return;
    const payload = patch && Object.keys(patch).length
      ? { __patch: patch }
      : (this.settings as unknown as Record<string, unknown>);
    bridge.invoke('settings.save', payload).catch((err: any) => {
      this.showToast(tr(this.lang, 'app.failedToSaveSettings', { err: err?.message || err }));
    });
  }

  private isSidebarEffectivelyVisible(): boolean {
    const inBeamer = Boolean(this.beamerCtrl?.isActive());
    if (IS_IPADOS && !inBeamer) return this.padSidebar && !this.focusMode;
    return inBeamer ? !this.focusMode : (this.settings.showOutline && !this.sidebarAutoHiddenBySingle && !this.focusMode);
  }

  public toggleSidebar(): void {
    this.resetPaperMap?.();
    if (IS_IPADOS) {
      this.padSidebar = !this.padSidebar;
      this.updateSidebarVisibility();
      return;
    }
    if (this.sidebarAutoHiddenBySingle) {
      this.sidebarAutoHiddenBySingle = false;
      this.settings.showOutline = true;
    } else {
      this.settings.showOutline = !this.settings.showOutline;
    }
    this.saveSettings({ showOutline: this.settings.showOutline });
    this.updateSidebarVisibility();
  }

  private updateSidebarVisibility(): void {
    const inBeamer = Boolean(this.beamerCtrl?.isActive());
    this.updateScopeChromeVisibility();
    const show = this.isSidebarEffectivelyVisible();
    if ((!show || inBeamer) && this.sidebarObjects) this.releaseSidebarObjects();
    if (!show && this.sidebarEl.contains(document.activeElement)) (document.activeElement as HTMLElement | null)?.blur?.();
    this.sidebarEl.classList.toggle('hidden', !show);
    if (IS_IPADOS) this.shellEl.classList.toggle('pad-sidebar', show && !inBeamer);
    (this.sidebarEl as any).inert = !show;
    this.sidebarBtn.classList.toggle('active', show);
    this.sidebarBtn.setAttribute('aria-pressed', String(show));
    if (show && !inBeamer && this.sidebarDirty) { this.sidebarDirty = false; this.renderSidebar(); }
  }

  public setFocusMode(enable: boolean): void {
    if (enable) { this.dismissStage(); this.resetPaperMap?.(); this.editor.dismissObjectPeek?.(); }
    if (enable && this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return;
    this.focusMode = enable; this.closePopovers();
    this.writing?.quiet(enable);
    if (enable) {
      this.reviewBar?.hide();
      if (this.findBar?.isOpen()) this.findBar.close();
      this.cancelSync();
      this.agentOptics?.clearImmediate();
      this.embeddedPdf?.clearAiInspection();
    } else if (this.agentActivity?.getState().active) {
      this.agentOptics?.update(this.agentActivity.getState());
    }
    this.syncVisuals?.postMessage(enable ? 'hide' : 'show');
    if (enable) this.dismissPreview(true);
    else this.scheduleLivePreview();
    if (enable) { this.collabDrawer?.close(); this.agentDrawer?.close(); }
    this.diagQuickFix?.setFocusMode(enable);
    this.editor?.setReviewPresentationVisible(!enable);
    this.applyGhostLabelsVisible(!enable);
    if (enable && this.beamerCtrl?.isActive()) { this.beamerPausedByFocus = true; this.beamerCtrl.exit(); }
    else if (!enable && this.beamerPausedByFocus) { this.beamerPausedByFocus = false; this.beamerCtrl?.enter(true); }
    document.body.classList.toggle('focus-mode', enable);
    this.shellEl.classList.toggle('focus-mode', enable); this.setFocusBarVisible(false);
    this.layoutSwitchSeq++;
    this.syncLayoutClasses();
    if (enable) {
      this.embeddedPdf?.pauseWatching();
      this.embeddedPdf?.closeOverlaysForHide();
    } else if (this.isSingleWindowSplitVisible()) {
      void this.syncEmbeddedPdfForCurrentDoc();
    }
    this.syncEditorSettings(); this.updateSidebarVisibility(); this.renderBufferTabs();
    if (this.settings.contextChipsEnabled) this.contextChips.update(this.editor.view, enable);
    else this.contextChips.hide();
    this.editor.focus();
  }

  public setFocusBarVisible(visible: boolean): void {
    this.focusBarVisible = visible;
    const shown = visible && this.focusMode;
    this.focusTopbarEl.classList.toggle('visible', shown); (this.focusTopbarEl as any).inert = !shown;
    if (shown) this.scheduleFocusName();
  }

  private syncScopeTitle(heading: OutlineHeading | null): void {
    this.scopedHeading = heading;
    document.getElementById('scope-label')!.textContent = heading ? heading.title : tr(this.lang, 'fullDoc');
    this.scopeBtn.title = heading ? heading.title : tr(this.lang, 'scopeTitle');
    this.scopeBannerEl.classList.toggle('visible', Boolean(heading));
    this.scopeBannerTextEl.textContent = this.scopeBannerTextEl.title = heading?.title || '';
    document.getElementById('scope-banner-range')!.textContent = heading
      ? tr(this.lang, 'scope.lines', { from: heading.line, to: heading.endLine }) : '';
  }

  public setSectionScope(heading: OutlineHeading | null, reveal?: boolean): void {
    this.syncScopeTitle(heading);
    this.editor.setSectionScope(heading ? { fromLine: heading.line, toLine: heading.endLine } : null, reveal);
    this.updateScopeChromeVisibility();
  }

  private updateMaxIcons(maximized: boolean): void {
    const svg = maximized ? ICONS.restore : ICONS.max, title = maximized ? (tr(this.lang, 'app.restore')) : (tr(this.lang, 'app.maximize'));
    this.maxBtn.innerHTML = svg; this.maxBtn.title = title; this.focusMaxBtn.innerHTML = svg; this.focusMaxBtn.title = title;
  }
  private updateDirtyUi(dirty: boolean, force = false): void {
    if (!force && this.lastDirtyUiState === dirty) return;
    this.lastDirtyUiState = dirty;
    this.fileDirtyEl.style.display = dirty ? '' : 'none'; this.updateTitleUi(); this.renderBufferTabs();
  }

  private updateTitleUi(): void {
    const base = this.currentFilePath ? this.currentFilePath.split(/[\\/]/).pop() || tr(this.lang, 'untitled') : this.getActiveBuffer()?.recoveredName || tr(this.lang, 'untitled');
    const dirty = Boolean(this.editor?.isDirty());
    if (this.fileNameEl.textContent !== base) this.fileNameEl.textContent = base;
    if (this.focusFileSlotEl.dataset.name !== base || this.focusFileSlotEl.title !== base) {
      this.focusFileSlotEl.dataset.name = base; this.focusFileSlotEl.title = base;
    }
    this.focusIslandDirtyEl.style.display = dirty ? '' : 'none';
    this.scheduleFocusName();
    this.pdfBtn.classList.toggle('primary-text', Boolean(this.currentPdfPath)); this.pdfBtn.classList.toggle('muted-text', !this.currentPdfPath);
    this.pdfBtn.dataset.available = String(Boolean(this.currentPdfPath));
    if (bridge.isNative) {
      const title = `${dirty ? '* ' : ''}${base} — TeXline`;
      const workspaceEmpty = !this.currentFilePath && !dirty && this.openBuffers.length === 1 &&
        !this.editor?.getDocLength() && !this.currentPdfPath;
      bridge.invoke('window.setTitle', bridge.transport === 'webview2' ? { title, workspaceEmpty } : { title }).catch(() => {});
    }
  }

  private syncFocusSectionPill(active: OutlineHeading | null): void {
    const sec = active && !active.isPreamble ? `§ ${active.title}` : '';
    this.focusIslandSecEl.textContent = sec;
    this.focusIslandSepEl.style.display = sec ? '' : 'none'; this.focusIslandSecEl.style.display = sec ? '' : 'none';
    this.scheduleFocusName();
  }

  private focusNameFrame = 0;
  private scheduleFocusName(): void {
    // A hidden island has no title to measure. Avoid flushing the editor's
    // layout synchronously during a selection change or an inverse edit.
    if (!this.focusMode || !this.focusBarVisible || this.focusNameFrame) return;
    this.focusNameFrame = requestAnimationFrame(() => {
      this.focusNameFrame = 0;
      if (this.focusMode && this.focusBarVisible) fitFocusName(this.focusFileSlotEl);
    });
  }

  private syncActiveOutlineRow(): void {
    if (this.beamerCtrl?.isActive() || this.settings.sidebarTab !== 'sections') return;
    const prev = this.sidebarListEl.querySelector<HTMLElement>('.sidebar-item.ol-sec.active');
    const next = this.activeHeading && this.sidebarListEl.querySelector<HTMLElement>(`.sidebar-item.ol-sec[data-sec-key="${CSS.escape(`${this.currentFilePath.toLowerCase()}#${this.activeHeading.line}`)}"]`);
    if (prev === next) return;
    if (prev) { prev.classList.remove('active'); prev.removeAttribute('aria-current'); }
    if (next) { next.classList.add('active'); next.setAttribute('aria-current', 'location'); }
  }

  public getSidebarDomStats(): { renderedButtons: number; totalItems: number; virtualized: boolean } {
    return {
      renderedButtons: this.sidebarListEl ? this.sidebarListEl.querySelectorAll('.sidebar-item').length : 0,
      totalItems: this.sbVirtual?.items.length || 0,
      virtualized: Boolean(this.sbVirtual && this.sbVirtual.sliceHost),
    };
  }

  private releaseSidebarObjects(): void {
    this.sidebarObjects?.controller.abort();
    this.sidebarObjects = undefined;
    this.sidebarDirty = true;
    this.sidebarListEl.removeAttribute('aria-busy');
    if (this.sbVirtual?.kind !== 'theorems') return;
    if (this.sbVirtual.rafId != null) window.cancelAnimationFrame(this.sbVirtual.rafId);
    this.sbVirtual = null;
    this.sidebarSignature = [];
    this.sidebarListEl.classList.remove('is-virtualized');
    this.sidebarListEl.replaceChildren();
  }

  private syncSidebarObjectLine(line?: number, column = 1): void {
    const state = this.sidebarObjects, list = this.sbVirtual;
    if (!state?.rows || list?.kind !== 'theorems' || state.generation !== this.docGeneration ||
        state.version !== this.editor.getDocVersion()) return;
    if (line === undefined) {
      const cursor = this.editor.getCurrentLineCol();
      line = cursor.line;
      column = cursor.col + 1;
    }
    // Only inspect the mounted window. A caret move never scans the graph.
    let index = -1;
    for (let i = list.lastStart; i < list.lastEnd; ++i) {
      const row = list.items[i];
      if (line < row.startLine || line > row.endLine) continue;
      if (mapKey(row.filePath || 'untitled.tex') !== mapKey(state.filePath || 'untitled.tex')) continue;
      if (index < 0 || row.startLine < line || (row.startColumn ?? 1) <= column) index = i;
    }
    const host = list.sliceHost || this.sidebarListEl;
    const prev = host.querySelector('.ol-object[aria-current]');
    const next = index >= 0 ? host.children[index - list.lastStart] : null;
    if (prev === next) return;
    prev?.removeAttribute('aria-current');
    next?.setAttribute('aria-current', 'location');
  }

  private getSidebarObjects(): import('./features/paperMap/objectSidebar').ObjectRow[] | undefined {
    const generation = this.docGeneration, version = this.editor.getDocVersion(), filePath = this.currentFilePath;
    const article = this.articleStruct, lang = this.lang, aux = this.currentAuxLabels;
    const rootPath = this.paperRoot() || 'untitled.tex';
    const last = this.sidebarObjects;
    if (last && last.generation === generation && last.version === version && last.filePath === filePath &&
        last.article === article && last.lang === lang && last.rootPath === rootPath && last.aux === aux) return last.rows;
    if (last && (last.generation !== generation || last.filePath !== filePath)) this.releaseSidebarObjects();
    else last?.controller.abort();
    const controller = new AbortController();
    const state: NonNullable<typeof this.sidebarObjects> = { generation, version, filePath, rootPath, article, lang, aux, controller };
    this.sidebarObjects = state;
    this.sidebarListEl.setAttribute('aria-busy', 'true');
    const current = () => this.sidebarObjects === state && generation === this.docGeneration &&
      version === this.editor.getDocVersion() && filePath === this.currentFilePath &&
      article === this.articleStruct && lang === this.lang && this.settings.sidebarTab === 'theorems' &&
      !this.beamerCtrl?.isActive() && this.isSidebarEffectivelyVisible();
    state.ready = (async () => {
      try {
        const { objectRows } = await import('./features/paperMap/objectSidebar');
        if (!current()) return;
        const graph = await this.getPaperGraph(undefined, controller.signal);
        if (!current()) return;
        state.rows = objectRows(graph, article, lang);
      } catch {
        if (!current()) return;
        // A missing map chunk must not disable the existing theorem navigator.
        state.rows = article?.theorems ?? [];
      }
      this.sidebarListEl.removeAttribute('aria-busy');
      this.renderSidebar();
    })();
    return;
  }

  private async activateSidebarObject(row: import('./features/paperMap/objectSidebar').ObjectRow, action: 'map' | 'source' | 'pin'): Promise<void> {
    const initial = this.sidebarObjects;
    if (!initial || initial.generation !== this.docGeneration || initial.filePath !== this.currentFilePath) return;
    if (initial.version !== this.editor.getDocVersion() || initial.article !== this.articleStruct) this.renderSidebar();
    const state = this.sidebarObjects;
    if (!state) return;
    if (!state.rows) await state.ready;
    if (this.sidebarObjects !== state || this.docGeneration !== state.generation || this.editor.getDocVersion() !== state.version) return;
    // Graph ids are local to a snapshot. Never follow a reused ordinal after
    // a text insertion moved another object to the same position.
    let item = state.rows?.find(r => r.id === row.id && r.filePath === row.filePath &&
      r.startLine === row.startLine && r.label === row.label && r.title === row.title && r.displayKind === row.displayKind);
    if (!item && row.label) {
      const matches = state.rows?.filter(r => r.label === row.label && r.filePath === row.filePath);
      if (matches?.length === 1) item = matches[0];
    }
    if (!item) return;
    if (action === 'map' && item.paperId) {
      await this.openPaperMap(item.paperId, 'relations');
      return;
    }
    if (action === 'pin') {
      const pinId = item.pinId || item.id;
      const theorem = state.article?.theorems.find(t => t.id === pinId);
      if (theorem) await this.pinTheoremObject(theorem);
      return;
    }
    await this.revealPaperNode(item, 'source', state.rootPath);
  }

  private buildSidebarRow(kind: 'sections' | 'theorems' | 'files' | 'labels', item: any, idx: number, l: Lang): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.sbIdx = String(idx);
    const titleEl = document.createElement('span');
    titleEl.className = 'ol-title';
    b.append(titleEl);
    if (kind === 'sections' && item.target) {
      const obj: ArticleTheoremObj = item.target;
      b.className = 'sidebar-item ' + (item.caption ? 'ol-detail' : 'ol-theorem');
      b.title = obj.filePath + ' · L' + obj.startLine;
      if (obj.linkedProofLine || obj.refSites?.length) {
        const arrow = document.createElement('span');
        arrow.className = 'ol-expand';
        const open = this.expandedTheorems.has(obj.id);
        b.setAttribute('aria-expanded', String(open));
        arrow.textContent = open ? '▾' : '▸';
        b.append(arrow);
        b.onkeydown = ev => {
          if (ev.key === (open ? 'ArrowLeft' : 'ArrowRight')) { ev.preventDefault(); arrow.click(); }
        };
      }
      titleEl.textContent = item.caption || [obj.displayKind, obj.title || obj.label].filter(Boolean).join(' · ');
      return b;
    }
    if (kind === 'theorems') {
      b.className = 'sidebar-item ol-object';
      const caption = item.title || item.label;
      if (caption) {
        const type = document.createElement('span');
        type.className = 'ol-category';
        type.textContent = item.displayKind;
        titleEl.append(type, ' ' + caption);
      } else titleEl.textContent = item.displayKind;
      b.title = [item.displayKind, caption].filter(Boolean).join(' ') + '\n' + (item.filePath ? item.filePath + ' · ' : '') + 'L' + item.startLine;
      if (item.paperId) {
        b.dataset.paperId = item.paperId;
        const link = document.createElement('span');
        link.className = 'ol-map';
        link.dataset.line = String(item.startLine);
        link.setAttribute('aria-hidden', 'true');
        link.title = tr(l, 'map.open') + ' · Alt+Enter';
        link.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25"><path d="M4 8C8 8 7 4 11 4M4 8C8 8 7 12 11 12"/><circle cx="2.75" cy="8" r="1.35"/><circle cx="12.5" cy="4" r="1.35"/><circle cx="12.5" cy="12" r="1.35"/></svg>';
        b.append(link);
        b.setAttribute('aria-keyshortcuts', 'Alt+Enter');
        b.setAttribute('aria-description', link.title);
        b.onkeydown = ev => {
          if (ev.altKey && ev.key === 'Enter' && !ev.isComposing) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) link.click();
          }
        };
      }
      return b;
    }
    if (kind === 'files') {
      b.className = `sidebar-item${item.fullPath.toLowerCase() === this.currentFilePath.toLowerCase() ? ' active' : ''}`;
      titleEl.textContent = item.relPath; b.title = item.fullPath;
      return b;
    }
    if (kind === 'labels') {
      b.className = 'sidebar-item'; titleEl.textContent = item.name; b.title = `L${item.line}`;
      return b;
    }
    const { h, idx: numIdx } = item;
    const isAct = Boolean(this.activeHeading?.line === h.line && !h.isExternal);
    b.dataset.secKey = `${(h.filePath || this.currentFilePath).toLowerCase()}#${h.line}`;
    b.className = `sidebar-item ol-sec level-${h.level}${h.isPreamble ? ' ol-preamble' : ''}${isAct ? ' active' : ''}`;
    if (isAct) b.setAttribute('aria-current', 'location');
    if (item.foldKey) {
      const arrow = document.createElement('span');
      arrow.className = 'ol-expand';
      arrow.textContent = item.showObjects ? '▾' : '▸';
      b.setAttribute('aria-expanded', String(item.showObjects));
      b.append(arrow);
      b.onkeydown = ev => {
        if (ev.key === (item.showObjects ? 'ArrowLeft' : 'ArrowRight')) { ev.preventDefault(); arrow.click(); }
      };
    }
    const rawTitle = h.isPreamble ? tr(l, 'preambleLabel') : h.title;
    b.title = `${rawTitle} (L${h.line})`;
    if (!h.isPreamble && !h.isAbstract && (!h.filePath || mapKey(h.filePath) === mapKey(this.currentFilePath))) {
      b.setAttribute('aria-keyshortcuts', 'F2');
      b.title += '\n' + tr(l, 'section.rename') + ' · F2';
    }
    titleEl.textContent = h.isExternal ? `${rawTitle} ↗` : rawTitle;
    const folioEl = document.createElement('span');
    folioEl.className = 'ol-folio';
    folioEl.setAttribute('aria-hidden', 'true');
    const idxEl = document.createElement('span');
    idxEl.className = 'ol-index';
    idxEl.textContent = numIdx;
    const lnEl = document.createElement('span');
    lnEl.className = 'ol-line';
    lnEl.textContent = `L${h.line}`;
    folioEl.append(idxEl, lnEl);
    b.append(folioEl);
    return b;
  }

  private paintVirtualSidebarWindow(force = false, viewport?: { height: number; top: number }): void {
    const v = this.sbVirtual;
    if (!v || !v.sliceHost || !v.topSpacer || !v.botSpacer) return;
    const total = v.items.length;
    const viewH = viewport?.height ?? (this.sbViewH || (this.sbViewH = this.sidebarListEl.clientHeight || 600));
    const top = Math.min(viewport?.top ?? this.sbScrollTop, Math.max(0, total * v.rowH - viewH));
    const overscan = 12;
    const start = Math.max(0, Math.floor(top / v.rowH) - overscan);
    const end = Math.min(total, Math.ceil((top + viewH) / v.rowH) + overscan);
    if (!force && start === v.lastStart && end === v.lastEnd) return;
    const oldStart = v.lastStart, oldEnd = v.lastEnd;
    v.lastStart = start; v.lastEnd = end;
    v.topSpacer.style.height = `${start * v.rowH}px`;
    v.botSpacer.style.height = `${Math.max(0, total - end) * v.rowH}px`;
    // Wheel scrolling usually moves the slice by one row. Keep overlapping
    // buttons (including focus) and only build the newly exposed edges.
    if (!force && start < oldEnd && end > oldStart) {
      const host = v.sliceHost;
      for (let i = oldStart; i < start; i++) host.firstElementChild?.remove();
      for (let i = oldEnd; i > end; i--) host.lastElementChild?.remove();
      for (let i = oldStart - 1; i >= start; i--) host.prepend(this.buildSidebarRow(v.kind, v.items[i], i, this.lang));
      for (let i = oldEnd; i < end; i++) host.append(this.buildSidebarRow(v.kind, v.items[i], i, this.lang));
      if (v.kind === 'theorems') this.syncSidebarObjectLine();
      return;
    }
    const frag = document.createDocumentFragment(), l = this.lang;
    for (let i = start; i < end; i++) frag.appendChild(this.buildSidebarRow(v.kind, v.items[i], i, l));
    v.sliceHost.replaceChildren(frag);
    if (v.kind === 'theorems') this.syncSidebarObjectLine();
  }

  public renderSidebar(): void {
    const kind = this.settings.sidebarTab;
    const beamer = this.beamerCtrl?.isActive();
    const hidden = kind === 'theorems' ? !this.isSidebarEffectivelyVisible() : !this.settings.showOutline || this.focusMode;
    if (this.sidebarObjects && (kind !== 'theorems' || hidden || beamer)) this.releaseSidebarObjects();
    if (beamer) return;
    if (hidden) { this.sidebarDirty = true; return; }
    this.sidebarDirty = false;
    const prevVirt = this.sbVirtual;
    const l = this.lang, q = (this.sidebarFilterInput?.value || '').trim().toLowerCase();
    // Exact primitive tuple, excluding source excerpts and the moving cursor.
    // Single-pass comparison against the previous flat tuple avoids allocating
    // a 20k+ array on no-op refreshes while still detecting in-place mutations.
    const unchanged = (rows: any[]) => {
      const prev = this.sidebarSignature;
      if (kind === 'theorems') {
        // Projected rows are immutable. Reuse the virtualizer's references
        // instead of allocating a second tuple of properties per object.
        const old = prevVirt?.items;
        if (prev[0] === kind && prev[1] === q && prev[2] === l && prev[3] === this.currentFilePath &&
            prev[4] === rows.length && (!rows.length || old === rows || old && rows.every((row, i) => {
              const a = old[i];
              return a?.id === row.id && a.filePath === row.filePath && a.startLine === row.startLine &&
                a.title === row.title && a.label === row.label && a.displayKind === row.displayKind;
            }))) {
          if (prevVirt) prevVirt.items = rows;
          this.syncSidebarObjectLine();
          return true;
        }
        this.sidebarSignature = [kind, q, l, this.currentFilePath, rows.length];
        if (prevVirt?.rafId != null) window.cancelAnimationFrame(prevVirt.rafId);
        return false;
      }
      let same = prev.length > 0 && prev[0] === kind && prev[1] === q && prev[2] === l
        && prev[3] === this.currentFilePath && prev[4] === rows.length && prev[5] === this.expandedTheorems.size;
      let k = 6;
      if (same) {
        for (const id of this.expandedTheorems) {
          if (prev[k++] !== id) { same = false; break; }
        }
      }
      if (same) {
        for (let i = 0; i < rows.length; ++i) {
          const row = rows[i];
          if (row.h) {
            const h = row.h;
            if (prev[k] !== 1 || prev[k + 1] !== h.filePath || prev[k + 2] !== h.line || prev[k + 3] !== h.level
              || prev[k + 4] !== h.title || prev[k + 5] !== h.isPreamble || prev[k + 6] !== h.isExternal || prev[k + 7] !== row.idx || prev[k + 8] !== row.showObjects || prev[k + 9] !== row.foldKey) {
              same = false; break;
            }
            k += 10;
          } else if (kind === 'files') {
            if (prev[k] !== row.fullPath || prev[k + 1] !== row.relPath) { same = false; break; }
            k += 2;
          } else if (kind === 'labels') {
            if (prev[k] !== row.name || prev[k + 1] !== row.line) { same = false; break; }
            k += 2;
          } else {
            const obj = row.target ?? row;
            if (prev[k] !== 2 || prev[k + 1] !== obj.id || prev[k + 2] !== obj.filePath || prev[k + 3] !== obj.startLine
              || prev[k + 4] !== obj.displayKind || prev[k + 5] !== obj.title || prev[k + 6] !== obj.label
              || prev[k + 7] !== obj.linkedProofFile || prev[k + 8] !== obj.linkedProofLine
              || prev[k + 9] !== obj.refSites?.length || prev[k + 10] !== row.caption) {
              same = false; break;
            }
            k += 11;
          }
        }
      }
      if (same && k === prev.length) {
        if (prevVirt) prevVirt.items = rows;
        this.syncActiveOutlineRow();
        return true;
      }
      const signature: unknown[] = [kind, q, l, this.currentFilePath, rows.length, this.expandedTheorems.size];
      for (const id of this.expandedTheorems) signature.push(id);
      for (let i = 0; i < rows.length; ++i) {
        const row = rows[i];
        if (row.h) {
          const h = row.h;
          signature.push(1, h.filePath, h.line, h.level, h.title, h.isPreamble, h.isExternal, row.idx, row.showObjects, row.foldKey);
        } else if (kind === 'files') signature.push(row.fullPath, row.relPath);
        else if (kind === 'labels') signature.push(row.name, row.line);
        else {
          const obj = row.target ?? row;
          signature.push(2, obj.id, obj.filePath, obj.startLine, obj.displayKind, obj.title, obj.label,
            obj.linkedProofFile, obj.linkedProofLine, obj.refSites?.length, row.caption);
        }
      }
      this.sidebarSignature = signature;
      if (prevVirt?.rafId != null) window.cancelAnimationFrame(prevVirt.rafId);
      return false;
    };
    const resetDom = () => {
      this.sbVirtual = null;
      this.sidebarListEl.classList.remove('is-virtualized');
      this.sidebarListEl.replaceChildren();
    };
    const empty = (key: Parameters<typeof tr>[1]) => {
      if (unchanged([])) return;
      resetDom();
      this.sidebarListEl.innerHTML = `<div class="sidebar-empty"><span>${tr(l, key)}</span></div>`;
    };

    let items: any[] = [];
    if (kind === 'theorems') {
      const rows = this.getSidebarObjects();
      if (!rows) {
        if (this.sidebarSignature.length && this.sidebarSignature[0] !== kind) {
          if (prevVirt?.rafId != null) window.cancelAnimationFrame(prevVirt.rafId);
          this.sidebarSignature = [];
          resetDom();
        }
        return;
      }
      items = q ? rows.filter(t => t.displayKind.toLowerCase().includes(q) || t.title.toLowerCase().includes(q) ||
        t.label.toLowerCase().includes(q) || t.aliases?.includes(q)) : rows;
      if (!items.length) return empty('emptyTheorems');
    } else if (kind === 'files') {
      items = this.projectEntries.filter((e) => !e.isDir && (!q || e.relPath.toLowerCase().includes(q)));
      if (!items.length) return empty('emptyFiles');
    } else if (kind === 'labels') {
      items = this.cachedLabels.filter((x) => !q || x.name.toLowerCase().includes(q));
      if (!items.length) return empty('emptyLabels');
    } else {
      const allSecs = this.articleStruct?.sections.length ? this.articleStruct.sections : this.cachedHeadings.map((h) => ({ ...h, filePath: this.currentFilePath, isExternal: false, isAbstract: false }));
      let n1 = 0, n2 = 0, n3 = 0, inChapter = false;
      const objects = this.articleStruct?.theorems ?? [];
      const previous = prevVirt?.kind === 'sections' ? prevVirt.items : undefined;
      const linked = new Map<string, Set<number>>();
      const expanded = this.expandedTheorems.size ? new Set<string>() : this.expandedTheorems;
      for (let i = 0; i < objects.length; ++i) {
        const obj = objects[i];
        if (obj.linkedProofLine && obj.linkedProofFile) {
          let lines = linked.get(obj.linkedProofFile);
          if (!lines) linked.set(obj.linkedProofFile, lines = new Set());
          lines.add(obj.linkedProofLine);
        }
        if (this.expandedTheorems.size && this.expandedTheorems.has(obj.id)) expanded.add(obj.id);
      }
      this.expandedTheorems = expanded;
      let pos = 0;
      for (let i = -1; i < allSecs.length; ++i) {
        const h = i >= 0 ? allSecs[i] : null;
        let idx = '';
        if (h?.cmd === 'chapter') inChapter = true;
        else if (h?.cmd === 'part') inChapter = false;
        if (h && !h.isPreamble && !h.isAbstract && !h.starred && h.cmd !== 'part' &&
            h.cmd !== 'paragraph' && h.cmd !== 'subparagraph' && (!inChapter || h.cmd !== 'subsubsection')) {
          if (h.level === 1) { n1++; n2 = 0; n3 = 0; idx = n1 < 10 ? '0' + n1 : String(n1); }
          else if (h.level === 2) { n1 ||= 1; n2++; n3 = 0; idx = `${n1}.${n2}`; }
          else { n1 ||= 1; n2 ||= 1; n3++; idx = `${n1}.${n2}.${n3}`; }
        }
        const matches = Boolean(h && (!q || h.title.toLowerCase().includes(q)));
        const foldKey = !!(!q && h && pos < objects.length && objects[pos].sectionIndex === i);
        // The common unmodified outline needs no per-heading string keys.
        const override = foldKey && h && this.outlineOverrides?.size
          ? this.outlineOverrides.get(JSON.stringify([h.filePath, h.line, h.title])) : undefined;
        const showObjects = !foldKey || (override ??
          (this.fullOutline || !this.activeHeading || (h && !h.isExternal && this.activeHeading.line === h.line)));
        if (matches) {
          const prior = previous?.[items.length];
          items.push(prior && prior.h === h && prior.idx === idx && prior.foldKey === foldKey &&
            prior.showObjects === showObjects ? prior : { h, idx, foldKey, showObjects });
        }
        while (pos < objects.length && (objects[pos].sectionIndex ?? -1) <= i) {
          const obj = objects[pos++];
          if (!showObjects) continue;
          if (obj.env === 'proof' && linked.get(obj.filePath)?.has(obj.startLine)) continue;
          if (!matches && q && ![obj.displayKind, obj.title, obj.label].some(x => x.toLowerCase().includes(q))) continue;
          const prior = previous?.[items.length];
          items.push(prior?.target === obj ? prior : { target: obj });
          if (!expanded.size || !expanded.has(obj.id)) continue;
          if (obj.linkedProofLine) items.push({ target: { filePath: obj.linkedProofFile, startLine: obj.linkedProofLine }, caption: tr(l, 'outlineProof') });
          for (const site of obj.refSites ?? []) items.push({ target: { filePath: site.filePath, startLine: site.line }, caption: tr(l, 'outlineRef') + ' · L' + site.line });
        }
      }
      if (!items.length) {
        if (!q) return empty('emptySections');
        if (unchanged([])) return;
        resetDom();
        const div = document.createElement('div'); div.className = 'sidebar-empty';
        div.innerHTML = `<span>${tr(l, 'emptySectionsFilter')}</span><button type="button" class="btn-link-muted" id="sb-clear-filter" style="padding:2px 0">${tr(l, 'clearFilter')}</button>`;
        qs(div, '#sb-clear-filter').addEventListener('click', () => { this.sidebarFilterInput.value = ''; this.renderSidebar(); });
        this.sidebarListEl.appendChild(div); return;
      }
    }

    if (unchanged(items)) return;
    if (items.length > 80) {
      const reuse = Boolean(prevVirt?.sliceHost && prevVirt.topSpacer && prevVirt.botSpacer && prevVirt.sliceHost.isConnected);
      let topSpacer: HTMLElement, sliceHost: HTMLElement, botSpacer: HTMLElement;
      if (reuse) {
        topSpacer = prevVirt!.topSpacer!;
        sliceHost = prevVirt!.sliceHost!;
        botSpacer = prevVirt!.botSpacer!;
        this.sbScrollTop = this.sidebarListEl.scrollTop;
      } else {
        this.sbViewH = this.sidebarListEl.clientHeight || 600;
        this.sbScrollTop = this.sidebarListEl.scrollTop;
        resetDom();
        topSpacer = document.createElement('div');
        sliceHost = document.createElement('div');
        botSpacer = document.createElement('div');
        topSpacer.className = 'sb-virt-spacer';
        sliceHost.className = 'sb-virt-slice';
        botSpacer.className = 'sb-virt-spacer';
        this.sidebarListEl.classList.add('is-virtualized');
        this.sidebarListEl.append(topSpacer, sliceHost, botSpacer);
      }
      const viewport = { height: this.sbViewH || 600, top: this.sbScrollTop };
      this.sbVirtual = { kind, items, rowH: 29, lastStart: -1, lastEnd: -1, rafId: null, topSpacer, botSpacer, sliceHost };
      this.paintVirtualSidebarWindow(true, viewport);
      if (!reuse && viewport.top) this.sidebarListEl.scrollTop = viewport.top;
      return;
    }

    const prevTop = this.sbScrollTop;
    resetDom();
    this.sbVirtual = { kind, items, rowH: 29, lastStart: 0, lastEnd: items.length, rafId: null, topSpacer: null, botSpacer: null, sliceHost: null };
    const frag = document.createDocumentFragment();
    for (let i = 0; i < items.length; i++) frag.appendChild(this.buildSidebarRow(kind, items[i], i, l));
    this.sidebarListEl.appendChild(frag);
    if (kind === 'theorems') this.syncSidebarObjectLine();
    if (prevTop) this.sidebarListEl.scrollTop = prevTop;
  }

  public showToast(msg: string): void {
    if (this.focusMode) return;
    this.toastEl.querySelector('.toast-label')!.textContent = msg;
    this.toastEl.classList.add('visible');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('visible'), 2200);
  }

  // ---- Multi-File In-Memory Buffers ----
  private createRecovery(): DraftRecovery {
    return new DraftRecovery(() => this.showToast(tr(this.lang, 'app.localDraftStorageIs')));
  }

  private stageDraft(dirty: boolean): void {
    if (!this.recovery || !this.activeBufferId || !this.editor) return;
    const buf = this.getActiveBuffer();
    if (!buf) return;
    const name = this.currentFilePath.split(/[\\/]/).pop() || buf.recoveredName || this.getBufferDisplayName(buf).base;
    this.recovery.stage(buf.draftKey, name, dirty ? this.editor.view.state.doc : null);
  }

  private async offerDrafts(drafts: DraftCopy[]): Promise<void> {
    const en = this.lang === 'en';
    const choice = await new Promise<'restore' | 'discard' | 'later'>((resolve) => {
      const modal = mountModal({
        boxStyle: 'width:460px;height:auto;max-height:80vh',
        onClose: () => resolve('later'),
        html: '<div class="wb-header"><strong class="wb-header-title">' +
          (tr(en ? 'en' : 'zh', 'app.unsavedDrafts')) + '</strong></div>' +
          '<div style="padding:16px 18px;overflow:auto;font-size:13px;line-height:1.7">' +
          (tr(en ? 'en' : 'zh', 'app.openTheseDraftsAs')) +
          '<ul style="padding-left:18px;overflow-wrap:anywhere">' + drafts.map(d =>
            '<li>' + escHtml(d.name) + ' · ' + escHtml(new Date(d.time).toLocaleString()) + '</li>').join('') +
          '</ul></div><div class="workbench-foot" style="justify-content:flex-end;gap:8px">' +
          '<button type="button" class="btn-subtle" id="draft-discard">' + (tr(en ? 'en' : 'zh', 'app.discardAll')) + '</button>' +
          '<button type="button" class="btn-subtle" id="draft-later">' + (tr(en ? 'en' : 'zh', 'app.later')) + '</button>' +
          '<button type="button" class="btn-save" id="draft-restore">' + (tr(en ? 'en' : 'zh', 'app.openCopies')) + '</button></div>',
      });
      for (const action of ['restore', 'discard', 'later'] as const) {
        qs(modal.box, '#draft-' + action).addEventListener('click', () => { resolve(action); modal.close(); });
      }
    });
    if (choice === 'discard') await this.recovery?.forget(drafts.map(d => d.key));
    if (choice !== 'restore') return;
    for (const draft of drafts) {
      // Do not hydrate the old file path or inherit a disk hash, even if the
      // same file has already been opened by a shell association.
      await this.newDocument();
      const buf = this.getActiveBuffer();
      if (!buf || this.currentFilePath || this.editor.isDirty() || this.editor.getDocLength()) return;
      buf.draftKey = draft.key;
      buf.recoveredName = draft.name;
      this.editor.resetDocument(draft.text, false, true);
      this.syncActiveBufferMeta(false);
      this.updateDirtyUi(true, true);
    }
  }

  private createEmptyBufferEntry(): OpenBuffer {
    return {
      // Safari over LAN HTTP may expose getRandomValues without randomUUID.
      draftKey: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''),
      id: `buf-${this.nextBufferSeq++}`, filePath: '', untitledSeq: this.nextUntitledSeq++, stateSnap: null,
      lastKnownMtime: 0, lastKnownSha256: '', lastKnownHasBom: false, diagnostics: [], lspDiagnostics: [],
      currentPdfPath: '', dirtySinceCompile: false, lastExternalSyncSnapshot: null, scopedHeading: null,
      isDropboxDoc: false, syncProvider: '', dropboxWriteBack: false,
      syncIncludeSynctex: Boolean(this.settings.syncIncludeSynctexDefault), followSyncPdf: false,
      localBuiltPdfPath: '', syncedPdfPath: '', pendingPublish: false,
      lastCompileRootPath: '', fullCompileLog: '', dirtyExtState: null,
    };
  }
  private getActiveBuffer(): OpenBuffer | null { return this.openBuffers.find((b) => b.id === this.activeBufferId) || null; }
  private isBufferDirty(buf: OpenBuffer): boolean {
    return buf.id === this.activeBufferId ? Boolean(this.editor?.isDirty()) : Boolean(buf.stateSnap && (!buf.stateSnap.savedDoc || !buf.stateSnap.state.doc.eq(buf.stateSnap.savedDoc)));
  }
  private getBufferDisplayName(buf: OpenBuffer, dirs?: Map<string,string>): { base: string; dirPrefix: string } {
    if (!buf.filePath && buf.recoveredName) return { base: buf.recoveredName, dirPrefix: tr(this.lang, 'app.recovered') };
    if (!buf.filePath) return { base: `${tr(this.lang, 'untitled')}${buf.untitledSeq > 1 ? ` (${buf.untitledSeq})` : ''}`, dirPrefix: '' };
    const parts = buf.filePath.split(/[\\/]/).filter(Boolean), base = parts[parts.length - 1] || tr(this.lang, 'untitled');
    return { base, dirPrefix: dirs?.get(buf.filePath) ?? '' };
  }
  private syncActiveBufferMeta(captureEditor: boolean): void {
    const cur = this.getActiveBuffer(); if (!cur) return;
    Object.assign(cur, {
      filePath: this.currentFilePath, lastKnownMtime: this.lastKnownMtime, lastKnownSha256: this.lastKnownSha256,
      lastKnownHasBom: this.lastKnownHasBom, diagnostics: this.diagnostics, lspDiagnostics: this.lspDiagnostics,
      currentPdfPath: this.currentPdfPath, dirtySinceCompile: this.dirtySinceCompile,
      lastExternalSyncSnapshot: this.lastExternalSyncSnapshot, scopedHeading: this.scopedHeading,
      isDropboxDoc: this.isDropboxDoc, syncProvider: this.syncProvider, dropboxWriteBack: this.dropboxWriteBack,
      syncIncludeSynctex: this.syncIncludeSynctex, followSyncPdf: this.followSyncPdf,
      localBuiltPdfPath: this.localBuiltPdfPath, syncedPdfPath: this.syncedPdfPath, pendingPublish: this.pendingPublish,
      lastCompileRootPath: this.lastCompileRootPath, fullCompileLog: this.fullCompileLog, dirtyExtState: this.dirtyExtState,
    });
    if (captureEditor && this.editor) {
      // CodeMirror snapshots retain widgets and their session callbacks.
      // Clear the projection before stashing the outgoing tab.
      this.endWriting();
      cur.stateSnap = this.editor.captureBufferState();
    }
  }

  public renderBufferTabs(): void {
    if (!this.bufferTabsEl) return;
    const show = this.openBuffers.length >= 2 && !this.focusMode;
    this.shellEl.classList.toggle('has-buffer-tabs', show);
    this.bufferTabsEl.classList.toggle('visible', show);
    if (!show) { if (this.bufferTabsEl.childElementCount) this.bufferTabsEl.innerHTML = ''; return; }
    const dirs = bufferDirectories(this.openBuffers);
    // Preserve tab identity, keyboard focus and manual scrolling on saves.
    const bar = this.bufferTabsEl;
    const prev = bar.querySelector<HTMLElement>('.buffer-tab.active');
    const changed = prev?.dataset.bufferId !== this.activeBufferId;
    const from = changed ? takeSelection(prev) : undefined;
    const closeTitle = tr(this.lang, 'tabCloseTitle');
    const unsaved = tr(this.lang, 'app.unsaved');
    // Remove obsolete tabs first so closing a neighbor leaves the focused tab mounted.
    const tabs = new Map<string, HTMLElement | null>();
    for (const { id } of this.openBuffers) tabs.set(id, null);
    for (let i = bar.children.length - 1; i >= 0; --i) {
      const tab = bar.children[i] as HTMLElement;
      const id = tab.dataset.bufferId!;
      if (tabs.has(id)) tabs.set(id, tab);
      else tab.remove();
    }
    let activeEl: HTMLElement | undefined;
    let index = 0;
    for (const buf of this.openBuffers) {
      const { id } = buf;
      const current = id === this.activeBufferId, dirty = this.isBufferDirty(buf);
      const { base, dirPrefix } = this.getBufferDisplayName(buf, dirs);
      let tab = tabs.get(id);
      if (!tab) {
        tab = document.createElement('div');
        tab.className = 'buffer-tab';
        tab.setAttribute('role', 'tab');
        tab.dataset.bufferId = id;
        tab.innerHTML = `<span class="buffer-tab-name"></span><span class="buffer-tab-tail"><button type="button" class="buffer-tab-close">${ICONS.close}</button></span>`;
        tab.querySelector('.buffer-tab-close')!.addEventListener('click', ev => { ev.stopPropagation(); void this.closeBuffer(id); });
        tab.addEventListener('click', () => {
          if (id !== this.activeBufferId) { this.rememberReading(false); void this.switchToBuffer(id); }
          else if (this.paperMap) this.closePaperMap();
        });
        tab.addEventListener('auxclick', ev => { if (ev.button === 1) { ev.preventDefault(); void this.closeBuffer(id); } });
        tab.addEventListener('mousedown', ev => { if (ev.button === 0 || ev.button === 1) ev.preventDefault(); });
      }
      const name = tab.firstElementChild!;
      const tail = tab.lastElementChild!;
      const close = tail.lastElementChild as HTMLButtonElement;
      if (name.textContent !== dirPrefix + base || (name.firstElementChild?.textContent ?? '') !== dirPrefix) {
        name.textContent = base;
        if (dirPrefix) {
          const prefix = document.createElement('span');
          prefix.className = 'buffer-tab-dir';
          prefix.textContent = dirPrefix;
          const filename = document.createElement('span');
          filename.textContent = base;
          name.replaceChildren(prefix, filename);
        }
      }
      if (tab.title !== (buf.filePath || base)) tab.title = buf.filePath || base;
      if (close.title !== closeTitle) { close.title = closeTitle; close.setAttribute('aria-label', closeTitle); }
      const label = dirPrefix + base + (dirty ? ' · ' + unsaved : '');
      if (tab.getAttribute('aria-label') !== label) tab.setAttribute('aria-label',label);
      if (tab.tabIndex !== (current ? 0 : -1) || !tab.hasAttribute('tabindex')) tab.tabIndex = current ? 0 : -1;
      if (close.tabIndex !== (current ? 0 : -1)) close.tabIndex = current ? 0 : -1;
      tab.classList.toggle('active', current);
      if (tab.getAttribute('aria-selected') !== String(current)) tab.setAttribute('aria-selected', String(current));
      tab.classList.toggle('is-dirty', dirty);
      let dot = tail.querySelector('.buffer-tab-dirty');
      if (dirty) {
        if (!dot) {
          dot = document.createElement('span');
          dot.className = 'buffer-tab-dirty dirty-dot';
          tail.prepend(dot);
        }
        if (dot.getAttribute('aria-label') !== unsaved) dot.setAttribute('aria-label', unsaved);
      } else dot?.remove();
      if (bar.children[index] !== tab) bar.insertBefore(tab, bar.children[index] ?? null);
      if (current) activeEl = tab;
      index++;
    }
    if (activeEl && changed) {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      settleSelection(activeEl, from);
    }
  }

  private applyCombinedDiagnostics(): void {
    const seen = new Set(this.diagnostics.map((d) => `${d.line}:${d.severity}:${d.message}`));
    const merged = [...this.diagnostics, ...this.lspDiagnostics.filter((d) => { const k = `${d.line}:${d.severity}:${d.message}`; return seen.has(k) ? false : (seen.add(k), true); })];
    this.editor.setDiagnostics(merged);
  }

  private async activateBufferWithoutStash(target: OpenBuffer): Promise<void> {
    this.cancelSync();
    this.resetResearchSession();
    this.closePopovers();
    this.reviewBar?.hide();
    this.diagQuickFix?.hide();
    this.applyAuxLabelsToEditor(null);
    this.dismissPreview(true);
    this.endWriting();
    const gen = ++this.docGeneration;
    this.activeBufferId = target.id;
    const docDir = target.filePath ? target.filePath.replace(/[\\/][^\\/]+$/, '') : '';
    const normDocDir = /^[a-zA-Z]:$/.test(docDir) ? `${docDir}\\` : docDir;
    const livePolicy = target.isDropboxDoc && normDocDir ? this.loadSyncPolicyForDir(normDocDir) : null;
    Object.assign(this, {
      currentFilePath: target.filePath, lastKnownMtime: target.lastKnownMtime, lastKnownSha256: target.lastKnownSha256,
      lastKnownHasBom: target.lastKnownHasBom, diagnostics: target.diagnostics, lspDiagnostics: target.lspDiagnostics,
      currentPdfPath: target.currentPdfPath, dirtySinceCompile: target.dirtySinceCompile,
      lastExternalSyncSnapshot: target.lastExternalSyncSnapshot,
      isDropboxDoc: target.isDropboxDoc, syncProvider: target.syncProvider,
      dropboxWriteBack: livePolicy ? (livePolicy.mode === 'auto-writeback') : target.dropboxWriteBack,
      syncIncludeSynctex: livePolicy ? Boolean(livePolicy.includeSynctex) : target.syncIncludeSynctex,
      followSyncPdf: livePolicy ? Boolean(livePolicy.followSyncPdf) : target.followSyncPdf,
      localBuiltPdfPath: target.localBuiltPdfPath, syncedPdfPath: target.syncedPdfPath, pendingPublish: target.pendingPublish,
      lastCompileRootPath: target.lastCompileRootPath || '', fullCompileLog: target.fullCompileLog || '',
      dirtyExtState: target.dirtyExtState || null,
      conflictCopies: [], activeConflictBanner: null, externalBannerMode: 'dirty-ext', lastCompileResult: null,
    });
    this.cancelScheduledArticleAnalysis();
    this.renderExternalBanner();
    this.statusDiffBtn.style.display = this.lastExternalSyncSnapshot ? 'inline-flex' : 'none';
    this.pdfBtn.classList.toggle('is-stale', this.dirtySinceCompile && Boolean(this.currentPdfPath));
    const errN = this.diagnostics.filter((d) => d.severity === 'error').length;
    this.problemBtn.style.display = errN ? '' : 'none'; this.focusErrBtn.style.display = errN ? '' : 'none';
    if (errN) { this.problemBtn.textContent = tr(this.lang, 'errorPill', { n: errN > 99 ? '99+' : errN }); this.problemBtn.title = tr(this.lang, 'errorPillTitle', { n: errN }); }
    this.hideWelcome();
    this.resetBeamerForDocument();
    target.diskInvalidated = false;
    if (target.stateSnap) { this.editor.restoreBufferState(target.stateSnap); target.stateSnap = null; } else this.editor.resetDocument('', false);
    this.scheduleLivePreview();
    const savedTabState = (!this.verifyMode || this.stageVerification) && this.settings.rememberWorkspaceLayout && this.currentFilePath
      ? this.workspaceMemory?.get(this.currentFilePath) ?? null
      : null;
    this.resumeError = savedTabState?.lastErrorLine || 0;
    if (savedTabState?.editLine) this.lastEdit = { line: savedTabState.editLine, col: savedTabState.editCol || 0 };
    if (savedTabState?.pdfPaperColor) this.applyPerFilePdfPaperColor(savedTabState.pdfPaperColor);
    this.setSectionScope(target.scopedHeading); this.applyCombinedDiagnostics();
    if (bridge.isNative) {
      bridge.invoke('file.watch', { path: this.currentFilePath, isSync: this.isDropboxDoc }).catch(() => {});
      bridge.invoke('window.notifyPdfStale', { stale: this.dirtySinceCompile && Boolean(this.currentPdfPath) }).catch(() => {});
    }
    this.setCompileUi(this.isCompiling); this.syncStatusChromeVisibility(); this.pushPdfSyncMeta();
    if (this.isSingleWindowSplitVisible()) {
      const loading = this.syncEmbeddedPdfForCurrentDoc();
      if (this.reading?.busy) {
        await loading;
        if (gen !== this.docGeneration) return;
      }
    }
    if (this.currentFilePath && this.isDropboxDoc) void this.checkConflictCopiesForActiveDoc();
    this.updateDirtyUi(this.editor.isDirty(), true); this.setStatus((l) => tr(l, 'ready')); this.renderBufferTabs();
    if (this.isExtEnabled('wordCount')) this.scheduleWordCountUpdate(true);
    this.snippetPackSyncSeq++;
    this.editor.completion.setPackSnippets([]);
    void this.syncSnippetPacksForActiveDoc();
    void this.collabDrawer?.loadForCurrentProject();
    if (this.currentFilePath && bridge.isNative) {
      if (this.isExtEnabled('projectProfiles')) void this.ensureProjectProfileLoaded(this.getDocDir());
      const entries = await bridge.invoke<ProjectEntry[]>('project.listFiles', { dir: this.getDocDir() }).catch(() => this.projectEntries);
      if (gen !== this.docGeneration) return;
      this.projectEntries = entries;
    this.editor.setCompletionProjectFiles(entries.filter((e) => !e.isDir).map((e) => e.relPath));
    }
    const txt = this.editor.getText();
    if (this.settings.autoDetectSlides && isBeamerText(txt) && !this.focusMode) { this.beamerAutoEntered = true; await this.setBeamerMode(true); }
    else if (this.beamerCtrl?.isActive() && !isBeamerText(txt)) { this.beamerAutoEntered = false; await this.setBeamerMode(false); }
    if (gen !== this.docGeneration) return;
    await this.refreshArticleAndSymbols();
    if (gen !== this.docGeneration) return;
    if (this.currentFilePath) void this.refreshAuxGhostLabels(gen);
    if (savedTabState && !this.reading?.busy) void this.restorePinned(savedTabState, gen);
    this.renderSidebar(); this.editor.focus();
    this.localAgentBridge?.syncWorkspaceToNative();
    if (this.agentDrawer?.isVisible()) { void this.agentDrawer.refreshProjectAgentsMd(); this.agentDrawer.render(); }
    if (this.currentFilePath) void this.handleExternalChange();
  }

  public async switchToBuffer(bufferId: string): Promise<void> {
    if (bufferId === this.activeBufferId) { this.hideWelcome(); this.editor.focus(); return; }
    const target = this.openBuffers.find((b) => b.id === bufferId); if (!target) return;
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return;
    this.cancelScheduledArticleAnalysis();
    void this.recovery?.flush();
    if (this.currentFilePath) void this.captureWorkspaceStateNow(false);
    this.resetBeamerForDocument();
    this.syncActiveBufferMeta(true);
    this.resetReportedPdfState();
    await this.activateBufferWithoutStash(target);
  }

  public cycleBuffer(delta: 1 | -1): void {
    if (this.openBuffers.length < 2) return;
    this.rememberReading(false);
    const idx = this.openBuffers.findIndex((b) => b.id === this.activeBufferId);
    void this.switchToBuffer(this.openBuffers[(idx + delta + this.openBuffers.length) % this.openBuffers.length].id);
  }

  public async closeBuffer(bufferId = this.activeBufferId): Promise<boolean> {
    while (this.saveInFlight) await this.saveInFlight;
    const idx = this.openBuffers.findIndex((b) => b.id === bufferId); if (idx < 0) return false;
    if (bufferId === this.activeBufferId && this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return false;
    const target = this.openBuffers[idx];
    if (this.isBufferDirty(target) && !this.verifyMode) {
      if (target.id !== this.activeBufferId) await this.switchToBuffer(target.id);
      if (this.activeBufferId !== target.id) return false;
      if (!(await this.confirmDiscardDirtyIfNeeded(this.getBufferDisplayName(target).base, target.id))) return false;
    }
    const liveIdx = this.openBuffers.findIndex((b) => b.id === bufferId); if (liveIdx < 0) return false;
    const wasActive = target.id === this.activeBufferId, closedPath = target.filePath;
    if (wasActive && closedPath) void this.captureWorkspaceStateNow(false);
    this.openBuffers.splice(liveIdx, 1);
    this.reading?.forget(target.id);
    const forgotten=this.recovery?.forget([target.draftKey]);
    if (closedPath) this.texlab?.didClose(closedPath);
    if (!this.openBuffers.length) {
      const fresh=this.createEmptyBufferEntry();this.openBuffers.push(fresh);
      await this.activateBufferWithoutStash(fresh);
      if(bridge.transport==='webview2'){
        const gen=this.docGeneration;
        let interrupted=false;
        const cancel=()=>{interrupted=true;};
        const activity=['pointerdown','keydown','compositionstart','drop','focusin'];
        for(const kind of activity)window.addEventListener(kind,cancel,true);
        const park=async()=>{
          try {await Promise.all([this.historyTail,forgotten,this.recovery?.flush()]);}
          catch {return;}
          finally {for(const kind of activity)window.removeEventListener(kind,cancel,true);}
          if(interrupted||this.activeBufferId!==fresh.id||this.docGeneration!==gen||this.openBuffers.length!==1||
             this.currentFilePath||this.currentPdfPath||this.editor.getDocLength()||this.isBufferDirty(fresh)||
             this.saveInFlight||this.isCompiling||this.closingWindow||this.writing||this.paperMap||
             this.editor.view.composing||Array.from(document.querySelectorAll('dialog[open],[aria-modal="true"]')).some(el=>el.getClientRects().length>0))return;
          document.body.inert=true;
          const parked=await bridge.invoke<boolean>('window.setTitle',{title:'TeXline',workspaceEmpty:true,park:true}).catch(()=>false);
          if(!parked)document.body.inert=false;
        };
        window.setTimeout(()=>void park(),550);
      }
    }
    else if (wasActive) await this.activateBufferWithoutStash(this.openBuffers[Math.min(liveIdx, this.openBuffers.length - 1)]);
    else this.renderBufferTabs();
    return true;
  }

  private async requestWindowClose(): Promise<void> {
    if (this.closingWindow) return;
    this.closingWindow = true;
    try {
      if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return;
      while (this.saveInFlight) await this.saveInFlight;
      const approved = new Map<string, Text>();
      for (const buf of [...this.openBuffers]) {
        if (!this.openBuffers.some((b) => b.id === buf.id) || !this.isBufferDirty(buf)) continue;
        if (buf.id !== this.activeBufferId) await this.switchToBuffer(buf.id);
        if (this.activeBufferId !== buf.id) return;
        const doc = this.editor.view.state.doc;
        if (!(await this.confirmDiscardDirtyIfNeeded(this.getBufferDisplayName(buf).base, buf.id))) return;
        approved.set(buf.id, doc);
      }
      const changed = () => this.openBuffers.some(buf => this.isBufferDirty(buf) &&
        approved.get(buf.id) !== (buf.id === this.activeBufferId ? this.editor.view.state.doc : buf.stateSnap?.state.doc));
      await this.captureWorkspaceStateNow(true);
      await this.historyTail;
      if (changed() || this.saveInFlight) return;
      await this.recovery?.forget(this.openBuffers.map(buf => buf.draftKey));
      if (changed() || this.saveInFlight) {
        for (const buf of this.openBuffers) {
          if (!this.isBufferDirty(buf)) continue;
          const doc = buf.id === this.activeBufferId ? this.editor.view.state.doc : buf.stateSnap?.state.doc;
          if (doc) this.recovery?.stage(buf.draftKey, this.getBufferDisplayName(buf).base, doc);
        }
        return;
      }
      await bridge.invoke('window.close');
    } finally {
      this.closingWindow = false;
    }
  }

  private async confirmDiscardDirtyIfNeeded(fileLabel?: string, expectedBufferId = this.activeBufferId): Promise<boolean> {
    if (this.verifyMode) return true;
    const targetBuf = this.openBuffers.find((b) => b.id === expectedBufferId);
    if (!targetBuf || !this.isBufferDirty(targetBuf)) return true;
    const prompted = this.editor.view.state.doc;
    const en = this.lang === 'en', name = escHtml(fileLabel || this.fileNameEl.textContent || tr(this.lang, 'untitled'));
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (v: boolean) => { if (!settled) { settled = true; modal.close(); resolve(v); } };
      const modal = mountModal({
        boxStyle: 'width:400px;height:auto;max-height:220px',
        onClose: () => { if (!settled) { settled = true; resolve(false); } },
        html: `<div class="wb-header"><strong class="wb-header-title">${tr(en ? 'en' : 'zh', 'app.unsavedChanges')}</strong></div>
          <div style="padding:16px 18px;font-size:13px;line-height:1.55;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'app.saveChangesToBefore', { name })}</div>
          <div class="workbench-foot" style="justify-content:flex-end;gap:8px"><button type="button" class="btn-subtle" id="uc-cancel">${tr(en ? 'en' : 'zh', 'setCancel')}</button><button type="button" class="btn-subtle" id="uc-discard">${tr(en ? 'en' : 'zh', 'app.donTSave')}</button><button type="button" class="btn-save" id="uc-save">${tr(en ? 'en' : 'zh', 'menuSave')}</button></div>`,
      });
      qs(modal.box, '#uc-cancel').addEventListener('click', () => done(false));
      qs(modal.box, '#uc-discard').addEventListener('click', () =>
        done(this.activeBufferId === expectedBufferId && this.editor.view.state.doc === prompted && !this.saveInFlight));
      qs(modal.box, '#uc-save').addEventListener('click', async () => {
        if (this.activeBufferId !== expectedBufferId) {
          if (!this.openBuffers.some((b) => b.id === expectedBufferId)) { done(false); return; }
          await this.switchToBuffer(expectedBufferId);
          if (this.activeBufferId !== expectedBufferId) { done(false); return; }
        }
        const savedOk = await this.saveCurrentFile();
        done(savedOk && this.activeBufferId === expectedBufferId && !this.editor.isDirty());
      });
    });
  }

  async newDocument(showWelcome = false): Promise<void> {
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return;
    const curBuf = this.getActiveBuffer();
    if (!showWelcome && curBuf && !this.currentFilePath && !this.editor.isDirty() && !this.editor.getText()) {
      this.hideWelcome();
      if (this.isSingleWindowSplitVisible()) void this.syncEmbeddedPdfForCurrentDoc();
      this.editor.focus();
      return;
    }
    await this.captureWorkspaceStateNow(true);
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return;
    this.resetBeamerForDocument();
    if (!showWelcome) { this.syncActiveBufferMeta(true); const next = this.createEmptyBufferEntry(); this.openBuffers.push(next); this.activeBufferId = next.id; }
    else if (curBuf) { if (!(await this.confirmDiscardDirtyIfNeeded())) return; curBuf.filePath = ''; curBuf.stateSnap = null; curBuf.recoveredName = undefined; }
    this.dismissPreview(true);
    this.resetResearchSession();
    this.endWriting();
    this.docGeneration++;
    if (bridge.isNative) bridge.invoke('file.watch', { path: '' }).catch(() => {});
    Object.assign(this, {
      currentFilePath: '', currentPdfPath: '', lastKnownMtime: 0, lastKnownSha256: '', lastKnownHasBom: false,
      diagnostics: [], lspDiagnostics: [], lastCompileResult: null, lastExternalSyncSnapshot: null,
      isDropboxDoc: false, syncProvider: '', dropboxWriteBack: false,
      syncIncludeSynctex: Boolean(this.settings.syncIncludeSynctexDefault), followSyncPdf: false,
      localBuiltPdfPath: '', syncedPdfPath: '', pendingPublish: false,
      activeProjectRootDir: '', activeProjectRootPdf: '',
      lastCompileRootPath: '', fullCompileLog: '', dirtyExtState: null,
      conflictCopies: [], activeConflictBanner: null, externalBannerMode: 'dirty-ext', dirtySinceCompile: false,
      projectEntries: [], cachedBibEntries: [],
    });
    this.setCompileUi(this.isCompiling); this.syncStatusChromeVisibility(); this.renderExternalBanner();
    this.statusDiffBtn.style.display = 'none'; this.externalBannerEl.classList.remove('visible');
    this.problemBtn.style.display = 'none'; this.focusErrBtn.style.display = 'none'; this.pdfBtn.classList.remove('is-stale');
    this.setSectionScope(null); this.editor.resetDocument('', false); this.editor.completion.resetForDocumentSwitch(true); this.syncActiveBufferMeta(false);
    this.localAgentBridge?.syncWorkspaceToNative(true);
    if (this.agentDrawer?.isVisible()) { void this.agentDrawer.refreshProjectAgentsMd(true); this.agentDrawer.render(); }
    this.reviewBar?.hide();
    this.diagQuickFix?.hide();
    this.applyAuxLabelsToEditor(null);
    this.snippetPackSyncSeq++;
    this.editor.completion.setPackSnippets([]);
    void this.syncSnippetPacksForActiveDoc();
    void this.collabDrawer?.loadForCurrentProject();
    this.updateTitleUi(); this.renderBufferTabs(); this.setStatus((l) => tr(l, 'ready'));
    if (showWelcome) void this.showWelcome(); else { this.hideWelcome(); this.editor.focus(); }
    if (showWelcome && bridge.transport === 'webview2') {
      void import('./ui/liquidGlass').then(m => m.trimUnusedLensFilters()).catch(() => {});
    }
    if (this.embeddedPdf) this.embeddedPdf.clear();
    else if (!showWelcome && this.isSingleWindowSplitVisible()) void this.syncEmbeddedPdfForCurrentDoc();
  }

  async openFileDialog(): Promise<void> {
    if (!bridge.isNative) return;
    const res = await bridge.invoke<{ path: string }>('file.openDialog');
    if (res.path) await this.openFileByPath(res.path);
  }

  private async hydrateReviewDecorationsLazy(filePath: string, gen: number): Promise<void> {
    if (!bridge.isNative || !filePath) return;
    const docDir = filePath.replace(/[\\/][^\\/]+$/, '');
    const [stC, stS] = await Promise.all([
      bridge.invoke<{ exists: boolean }>('file.stat', { path: joinPlatformPath(docDir, '.texline-collab', 'comments.json') }).catch(() => ({ exists: false })),
      bridge.invoke<{ exists: boolean }>('file.stat', { path: joinPlatformPath(docDir, '.texline-collab', 'suggestions.json') }).catch(() => ({ exists: false })),
    ]);
    if (gen !== this.docGeneration || this.collabDrawer) return;
    if (!stC?.exists && !stS?.exists) { this.updateReviewStatusBadge(0, 0); return; }
    const rel = filePath.slice(docDir.length + 1).replace(/\\/g, '/');
    const [{ ReviewStore }, { resolveTextAnchor, resolveSuggestionAnchor }] = await Promise.all([
      import('./features/collaboration/reviewStore'),
      import('./features/collaboration/reviewModel'),
    ]);
    if (gen !== this.docGeneration || this.collabDrawer) return;
    const store = new ReviewStore(); store.setDocDir(docDir);
    if (!(await store.loadAll()) || gen !== this.docGeneration || this.collabDrawer) return;
    const docText = this.editor.getText();
    const activeSug = store.suggestions
      .filter((s) => s.status === 'pending' && s.anchor.docRelPath === rel)
      .map((s) => ({ s, r: resolveSuggestionAnchor(docText, s) }))
      .filter(({ r }) => r.status === 'anchored')
      .map(({ s, r }) => ({ id: s.id, from: r.from, to: r.to, oldText: s.oldText, replacement: s.replacement, source: s.source, author: s.actor.display, note: s.note }));
    const activeCmt = store.threads
      .filter((t) => t.anchor.docRelPath === rel)
      .map((t) => ({ t, r: resolveTextAnchor(docText, t.anchor) }))
      .filter(({ r }) => r.status === 'anchored')
      .map(({ t, r }) => ({ id: t.id, from: r.from, to: r.to, resolved: t.resolved, author: t.actor.display, count: 1 + t.replies.length }));
    this.editor.setReviewItems(activeSug, activeCmt, null);
    this.updateReviewStatusBadge(
      store.threads.filter((t) => !t.resolved && (!rel || t.anchor.docRelPath === rel)).length,
      store.suggestions.filter((s) => s.status === 'pending' && (!rel || s.anchor.docRelPath === rel)).length,
    );
  }

  private async ensureProjectProfileLoaded(docDir: string): Promise<{ name: string; rootPath: string; engine: AppSettings['preferredEngine'] } | null> {
    if (!docDir || !this.isExtEnabled('projectProfiles')) return null;
    const key = docDir.toLowerCase();
    if (this.projectProfilesByDir.has(key)) return this.projectProfilesByDir.get(key) ?? null;
    let p = this.profileLoadPromises.get(key);
    if (!p) {
      p = import('./features/extensions/projectProfiles').then(async ({ loadProjectProfiles, resolveProfileRootPath }) => {
        const mf = await loadProjectProfiles(docDir);
        const def = mf?.profiles.find((x) => x.name === mf.defaultProfile) || mf?.profiles[0];
        this.projectProfilesByDir.set(key, def ? { name: def.name, rootPath: resolveProfileRootPath(docDir, def.root), engine: def.engine } : null);
      }).catch(() => {
        this.projectProfilesByDir.set(key, null);
      }).finally(() => {
        this.profileLoadPromises.delete(key);
      });
      this.profileLoadPromises.set(key, p);
    }
    await p;
    return this.projectProfilesByDir.get(key) ?? null;
  }

  private async finishFileHydration(filePath: string, content: string, existingPdf: string, gen: number, boundsAlreadyApplied = false): Promise<void> {
    if (gen !== this.docGeneration) return;
    const saved = (!this.verifyMode || this.stageVerification) && this.settings.rememberWorkspaceLayout ? this.workspaceMemory?.get(filePath) : null;
    this.recordHistory(filePath, content, 'open', saved?.cursorLine);
    const layoutSnap = this.layoutActionSeq;
    const docDir = filePath.replace(/[\\/][^\\/]+$/, '');
    const [projEntries, dbx] = await Promise.all([
      bridge.invoke<ProjectEntry[]>('project.listFiles', { dir: docDir }).catch(() => []),
      bridge.invoke<SyncFolderInfo>('file.isDropboxPath', { path: filePath, customDirs: this.settings.syncCustomDirs || [] }).catch(() => ({ isDropbox: false, isSync: false, provider: '', rootDir: '' })),
    ]);
    if (gen !== this.docGeneration) return;
    this.projectEntries = projEntries;
    this.editor.setCompletionProjectFiles(projEntries.filter((e) => !e.isDir).map((e) => e.relPath));
    this.isDropboxDoc = Boolean(dbx?.isSync ?? dbx?.isDropbox);
    this.scheduleLivePreview();
    this.syncProvider = dbx?.provider || '';
    const policy = this.loadSyncPolicyForDir(docDir);
    this.dropboxWriteBack = this.isDropboxDoc ? (policy.mode === 'auto-writeback') : false;
    this.syncIncludeSynctex = policy.includeSynctex ?? Boolean(this.settings.syncIncludeSynctexDefault);
    this.followSyncPdf = Boolean(policy.followSyncPdf);
    this.localBuiltPdfPath = '';
    this.syncedPdfPath = existingPdf || '';
    if (!existingPdf || (this.lastReportedPdfState.pdfPath && this.lastReportedPdfState.pdfPath.toLowerCase() !== existingPdf.toLowerCase())) {
      this.resetReportedPdfState();
    }
    this.pendingPublish = false;
    this.conflictCopies = [];
    this.activeConflictBanner = null;
    this.externalBannerMode = 'dirty-ext';
    bridge.invoke('file.watch', { path: filePath, isSync: this.isDropboxDoc }).catch(() => {});
    this.dirtySinceCompile = this.editor.getDocVersion() !== 0;
    this.mapCompanion?.invalidate();
    this.pdfBtn.classList.toggle('is-stale', this.dirtySinceCompile && Boolean(existingPdf)); this.currentPdfPath = existingPdf || '';
    if (IS_IPADOS) { this.padCompiled = false; this.syncLayoutClasses(); }
    this.setCompileUi(this.isCompiling); this.syncStatusChromeVisibility(); this.pushPdfSyncMeta();
    this.syncActiveBufferMeta(false);
    if (this.isDropboxDoc) void this.checkConflictCopiesForActiveDoc();
    if (this.collabDrawer) void this.collabDrawer.loadForCurrentProject();
    else void this.hydrateReviewDecorationsLazy(filePath, gen);
    if (this.settings.texlabEnabled) void this.ensureTexlab().then((t) => t.didOpen(filePath, content)).catch(() => {});
    await this.refreshArticleAndSymbols();
    if (gen !== this.docGeneration) return;
    void this.refreshAuxGhostLabels(gen);
    this.renderSidebar();
    if (this.settings.autoDetectSlides && isBeamerText(content) && !this.focusMode) { this.beamerAutoEntered = true; await this.setBeamerMode(true); }
    else if (this.beamerCtrl?.isActive() && !isBeamerText(content)) { this.beamerAutoEntered = false; await this.setBeamerMode(false); }
    if (gen !== this.docGeneration) return;
    this.updateTitleUi(); bridge.invoke('window.notifyPdfStale', { stale: false }).catch(() => {});
    this.localAgentBridge?.syncWorkspaceToNative();
    if (this.agentDrawer?.isVisible()) { void this.agentDrawer.refreshProjectAgentsMd(); this.agentDrawer.render(); }
    if (this.isExtEnabled('wordCount')) this.scheduleWordCountUpdate(true);
    if (this.isExtEnabled('snippetPacks')) void this.syncSnippetPacksForActiveDoc();
    if (this.isExtEnabled('projectProfiles')) void this.ensureProjectProfileLoaded(filePath.replace(/[\\/][^\\/]+$/, ''));

    const wantFold = saved?.preambleFolded !== undefined ? saved.preambleFolded : this.settings.autoFoldPreamble;
    if (wantFold && !isBeamerText(content)) this.editor.setPreambleFolded(true);
    if (saved) {
      if (saved.pdfPaperColor) this.applyPerFilePdfPaperColor(saved.pdfPaperColor);
      if (!this.verifyMode && saved.editorBounds && !boundsAlreadyApplied && layoutSnap === this.layoutActionSeq) {
        bridge.invoke('window.setBounds', { target: 'editor', ...saved.editorBounds, animate: !this.settings.reduceMotion }).catch(() => {});
      }
      if (!this.editor.isDirty()) {
        this.restoreWritingPosition(saved, gen);
        void this.restorePinned(saved, gen);
      }
    }
    if (this.settings.windowLayoutMode === 'single') {
      if (this.isSingleWindowSplitVisible()) {
        const lSeq = this.layoutSwitchSeq;
        const emb = await this.ensureEmbeddedPdfPane();
        if (gen !== this.docGeneration || lSeq !== this.layoutSwitchSeq || !this.isSingleWindowSplitVisible()) return;
        emb.resumeWatching();
        const restore: EmbeddedPdfReadingState | null = saved && (saved.pdfPage || saved.pdfScrollTop || saved.pdfScale)
          ? { pdfPage: saved.pdfPage, pdfScrollTop: saved.pdfScrollTop, pdfFitMode: saved.pdfFitMode, pdfScale: saved.pdfScale }
          : null;
        if (this.currentPdfPath) await emb.loadPdf(this.currentPdfPath, { syncMeta: this.buildCurrentPdfSyncMeta(), restore });
        else { emb.clear(); this.watchFirstPadPdf(); }
      } else if (IS_IPADOS && this.padChoice === 'source' && this.currentPdfPath) {
        void bridge.invoke('display.present', {path:this.currentPdfPath}).catch(() => {});
      }
      return;
    }
    const shouldOpenPdf = saved?.pdfOpen ?? this.settings.openPdfOnStart;
    if (shouldOpenPdf && this.currentPdfPath && !this.verifyMode) {
      await this.openSeparatePdfWindow(false);
      if (gen !== this.docGeneration) return;
      if (saved?.pdfBounds && layoutSnap === this.layoutActionSeq) bridge.invoke('window.setBounds', { target: 'pdf', ...saved.pdfBounds, animate: !this.settings.reduceMotion }).catch(() => {});
      if (saved && (saved.pdfPage || saved.pdfScrollTop || saved.pdfScale || saved.pdfPaperColor)) {
        bridge.invoke('window.pdfRestoreState', { pdfPath: this.currentPdfPath, pdfPage: saved.pdfPage, pdfScrollTop: saved.pdfScrollTop, pdfFitMode: saved.pdfFitMode, pdfScale: saved.pdfScale, pdfPaperColor: saved.pdfPaperColor }).catch(() => {});
      }
    }
  }

  async openFileByPath(filePath: string, opts?: { forceReload?: boolean }): Promise<boolean> {
    if (!bridge.isNative) return false;
    if (bridge.transport === 'webview2' && /\.pdf$/i.test(filePath)) return this.openReader(filePath);
    const existing = this.openBuffers.find((b) => b.filePath?.toLowerCase() === filePath.toLowerCase());
    if (existing && !opts?.forceReload) {
      if (existing.id !== this.activeBufferId) await this.switchToBuffer(existing.id);
      else { this.hideWelcome(); this.editor.focus(); }
      return existing.id === this.activeBufferId;
    }
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return false;
    if (opts?.forceReload && this.saveInFlight) return false;
    if (existing && opts?.forceReload) {
      if (existing.id !== this.activeBufferId) await this.switchToBuffer(existing.id);
      if (existing.id !== this.activeBufferId) return false;
      if (!(await this.confirmDiscardDirtyIfNeeded(this.getBufferDisplayName(existing).base, existing.id))) return false;
      if (existing.id !== this.activeBufferId) return false;
    }
    const reloadDoc = this.editor.view.state.doc;
    this.dismissPreview(true);
    this.endWriting();
    const gen = ++this.docGeneration;
    this.cancelScheduledArticleAnalysis();
    try {
      if (this.currentFilePath && this.currentFilePath.toLowerCase() !== filePath.toLowerCase()) { await this.captureWorkspaceStateNow(true); if (gen !== this.docGeneration) return false; }
      const res = await bridge.invoke<PreloadedDoc>('file.read', { path: filePath });
      if (gen !== this.docGeneration) return false;
      if (opts?.forceReload && (this.saveInFlight || reloadDoc !== this.editor.view.state.doc)) {
        this.showToast(tr(this.lang, 'app.reloadStoppedBecauseThe'));
        return false;
      }
      const canon = this.openBuffers.find((b) => b.filePath?.toLowerCase() === res.path.toLowerCase());
      if (canon && !opts?.forceReload) { await this.switchToBuffer(canon.id); return true; }
      if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return false;
      this.resetBeamerForDocument();
      if (this.currentFilePath && opts?.forceReload) void this.captureWorkspaceStateNow(false);
      this.resetResearchSession();
      const curBuf = this.getActiveBuffer();
      const pristine = Boolean(!canon && curBuf && this.openBuffers.length === 1 && !curBuf.filePath && !this.editor.isDirty() && !this.editor.getText());
      if (canon) { this.activeBufferId = canon.id; canon.stateSnap = null; }
      else if (pristine && curBuf) { curBuf.filePath = res.path; curBuf.stateSnap = null; }
      else { this.syncActiveBufferMeta(true); const nb = this.createEmptyBufferEntry(); nb.filePath = res.path; this.openBuffers.push(nb); this.activeBufferId = nb.id; }

      const wasWelcome = Boolean(this.welcomeView?.isVisible());
      this.hideWelcome();
      this.lastCompileRootPath = ''; this.currentFilePath = res.path; this.currentPdfPath = res.existingPdf || ''; this.lastKnownMtime = 0; this.lastKnownSha256 = ''; this.lastKnownHasBom = false; this.applyDiskMeta(res);
      this.snippetPackSyncSeq++;
      this.editor.completion.setPackSnippets([]);
      this.diagnostics = []; this.lspDiagnostics = []; this.lastCompileResult = null; this.lastExternalSyncSnapshot = null;
      this.reviewBar?.hide();
      this.diagQuickFix?.hide();
      this.applyAuxLabelsToEditor(null);
      this.problemBtn.style.display = 'none'; this.focusErrBtn.style.display = 'none'; this.statusDiffBtn.style.display = 'none';
      this.dirtyExtState = null; this.activeConflictBanner = null;
      this.renderExternalBanner(); this.setSectionScope(null);

      const saved = !this.verifyMode && this.settings.rememberWorkspaceLayout ? this.workspaceMemory?.get(res.path) : null;
      let boundsAlreadyApplied = false;
      if (saved?.editorBounds && (wasWelcome || !this.verifyMode)) {
        boundsAlreadyApplied = true;
        bridge.invoke('window.setBounds', { target: 'editor', ...saved.editorBounds, animate: !this.settings.reduceMotion }).catch(() => {});
      }
      const shouldFold = saved?.preambleFolded !== undefined ? saved.preambleFolded && !isBeamerText(res.content) : this.settings.autoFoldPreamble && !isBeamerText(res.content);
      this.reading?.forget(this.activeBufferId);
      this.editor.resetDocument(res.content, shouldFold); this.syncActiveBufferMeta(false); this.renderBufferTabs(); this.updateTitleUi();
      this.setStatus((l) => tr(l, 'ready')); this.editor.focus();
      this.recordRecentFile(res.path);
      await this.finishFileHydration(res.path, res.content, res.existingPdf || '', gen, boundsAlreadyApplied);
      return true;
    } catch (e: any) { if (gen === this.docGeneration) this.showToast(tr(this.lang, 'toastOpenErr', { err: e.message || e })); return false; }
  }

  private async saveCurrentFileDetailed(silent = false, saveAs = false) {
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false)
      return { ok: false, docGen: this.docGeneration, savedVersion: this.editor.getDocVersion(), filePath: this.currentFilePath };
    const docGen = this.docGeneration, savedVersion = this.editor.getDocVersion(), path = this.currentFilePath;
    const doc = this.editor.view.state.doc, previous = this.saveInFlight, buffer = this.getActiveBuffer();
    const breaks = this.editor.view.state.field(sourceBreaks);
    // Capture the requested text now, but use the SHA returned by the preceding
    // write. A queued save must never follow the user into another tab.
    const write = async () => {
      if (previous) await previous;
      if (!bridge.isNative || !buffer || !this.openBuffers.includes(buffer)) return false;
      if (saveAs || !path) return docGen === this.docGeneration && path === this.currentFilePath ? this.writeFileAs(doc, breaks) : false;
      if (buffer.filePath !== path) return false;
      return this.writeCurrentFile(doc, breaks, buffer);
    };
    if (!silent) this.setStatus(l => tr(l, 'saving'));
    const job = write().catch((e) => {
      this.showToast(tr(this.lang, 'toastSaveErr', { err: e.message || e }));
      return false;
    });
    this.saveInFlight = job;
    try {
      const ok = await job && docGen === this.docGeneration;
      if (!silent && this.saveInFlight === job && this.statusMsgEl.textContent === tr(this.lang, 'saving'))
        this.setStatus(l => tr(l, 'ready'));
      if (ok && !silent && this.saveInFlight === job && !this.editor.isDirty()) {
        this.setStatus((l) => tr(l, 'saved'));
        if (this.settings.autoCompileMode === 'onSave') this.requestAutoBuild(false);
      }
      return { ok, docGen, savedVersion, filePath: ok ? this.currentFilePath : path };
    } finally {
      if (this.saveInFlight === job) {
        this.saveInFlight = null;
        if (this.pendingExternalRecheck) void this.handleExternalChange();
      }
    }
  }
  async saveCurrentFile(silent = false): Promise<boolean> { return (await this.saveCurrentFileDetailed(silent)).ok; }
  async saveFileAs(): Promise<boolean> { return (await this.saveCurrentFileDetailed(false, true)).ok; }

  private async writeCurrentFile(doc: Text, breaks: SourceBreaks, buffer = this.getActiveBuffer()): Promise<boolean> {
    if (!buffer?.filePath) return false;
    const path = buffer.filePath;
    const active = () => buffer.id === this.activeBufferId && path === this.currentFilePath;
    const baseline = () => (active() ? this.lastKnownSha256 : buffer.lastKnownSha256) || '__ABSENT__';
    const expectedSha256 = baseline();
    const res = await bridge.invoke<{ ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }>('file.write', {
      path, content: sourceBytes(doc, breaks), expectedSha256, preserveBom: active() ? this.lastKnownHasBom : buffer.lastKnownHasBom,
    });
    if (res.conflict) {
      if (active()) this.pendingExternalRecheck = true;
      this.showToast(tr(this.lang, 'app.fileChangedOnDisk'));
      return false;
    }
    if (!res.ok || !res.sha256) throw new Error(tr(this.lang, 'app.writeNotConfirmed'));
    if (path !== buffer.filePath || baseline() !== expectedSha256) {
      if (active()) this.pendingExternalRecheck = true;
      return false;
    }
    this.recordHistory(path, doc, this.restoredDocs.has(doc) ? 'restore' : 'save', active() ? this.editor.getCurrentLineCol().line : 1);
    if (!active()) {
      if (!buffer.stateSnap) return false;
      buffer.stateSnap.savedDoc = doc;
      buffer.lastKnownSha256 = res.sha256;
      buffer.lastKnownMtime = res.stat?.mtimeMs || Date.now();
      buffer.dirtyExtState = null;
      const current = buffer.stateSnap.state.doc;
      this.recovery?.stage(buffer.draftKey, this.getBufferDisplayName(buffer).base, current.eq(doc) ? null : current);
      this.renderBufferTabs();
      return true;
    }
    this.lastKnownMtime = res.stat?.mtimeMs || Date.now(); this.lastKnownSha256 = res.sha256;
    this.editor.markSaved(doc);
    this.dirtyExtState = null; this.renderExternalBanner(); this.syncActiveBufferMeta(false);
    this.texlab?.didSave(path);
    return true;
  }

  private async writeFileAs(doc: Text, breaks: SourceBreaks): Promise<boolean> {
    const startGen = this.docGeneration, prevPath = this.currentFilePath;
    const picked = await bridge.invoke<{ path: string; exclusive?: boolean }>('file.saveDialog', { defaultName: this.currentFilePath ? this.currentFilePath.split(/[\\/]/).pop() || 'untitled.tex' : this.getActiveBuffer()?.recoveredName || 'untitled.tex' });
    if (!picked.path || startGen !== this.docGeneration) return false;
    if (prevPath && this.normDirKey(picked.path) === this.normDirKey(prevPath)) return this.writeCurrentFile(doc, breaks);
    const blocked = (path: string): boolean => {
      if (!this.openBuffers.some(b => b.id !== this.activeBufferId && b.filePath && this.normDirKey(b.filePath) === this.normDirKey(path))) return false;
      this.showToast(tr(this.lang, 'app.destinationIsOpenIn'));
      return true;
    };
    if (blocked(picked.path)) return false;
    try {
      const snapshot = sourceBytes(doc, breaks);
      const existingRd = picked.exclusive ? null : await bridge.invoke<PreloadedDoc>('file.read', { path: picked.path }).catch(() => null);
      if (startGen !== this.docGeneration) return false;
      if (blocked(existingRd?.path || picked.path)) return false;
      if (prevPath && existingRd?.path && this.normDirKey(existingRd.path) === this.normDirKey(prevPath)) return this.writeCurrentFile(doc, breaks);
      const wr = await bridge.invoke<{ ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }>('file.write', {
        path: picked.path, content: snapshot, expectedSha256: existingRd?.sha256 || '__ABSENT__', preserveBom: this.lastKnownHasBom,
      });
      if (startGen !== this.docGeneration || !wr?.ok || !wr.sha256 || wr.conflict) {
        if (wr?.conflict) this.showToast(tr(this.lang, 'app.destinationFileChangedDuring'));
        return false;
      }
      this.dismissPreview(true);
      this.dismissStage();
      if (prevPath) this.texlab?.didClose(prevPath);
      this.resetPaperMap?.();
      this.mapParent = undefined;
      this.currentFilePath = picked.path; this.currentPdfPath = ''; this.localBuiltPdfPath = ''; this.syncedPdfPath = '';
      this.resetReportedPdfState();
      this.dirtySinceCompile = true;
      this.pdfBtn.classList.remove('is-stale');
      this.lastCompileResult = null;
      this.diagnostics = [];
      this.applyCombinedDiagnostics();
      if (this.beamerCtrl?.isActive()) void this.beamerCtrl.loadVerifiedPdf('');
      this.activeProjectRootDir = ''; this.activeProjectRootPdf = ''; this.cachedBibEntries = []; this.projectEntries = [];
      this.editor.completion.resetForDocumentSwitch(true);
      this.embeddedPdf?.clear();
      this.pendingPublish = false; this.lastCompileRootPath = ''; this.fullCompileLog = ''; this.dirtyExtState = null;
      this.lastKnownMtime = wr.stat?.mtimeMs || Date.now(); this.lastKnownSha256 = wr.sha256;
      this.lastExternalSyncSnapshot = null; this.statusDiffBtn.style.display = 'none';
      this.recordHistory(picked.path, doc, this.restoredDocs.has(doc) ? 'restore' : 'save', this.editor.getCurrentLineCol().line);
      this.editor.markSaved(doc); this.activeConflictBanner = null; this.renderExternalBanner();

      this.syncActiveBufferMeta(false); this.renderBufferTabs(); this.updateTitleUi();
      this.localAgentBridge?.syncWorkspaceToNative(true);
      if (this.agentDrawer?.isVisible()) { void this.agentDrawer.refreshProjectAgentsMd(true); this.agentDrawer.render(); }
      const newDir = this.getDocDir();
      const dbx = await bridge.invoke<SyncFolderInfo>('file.isDropboxPath', { path: picked.path, customDirs: this.settings.syncCustomDirs || [] }).catch(() => ({ isDropbox: false, isSync: false, provider: '', rootDir: '' }));
      if (startGen !== this.docGeneration || this.currentFilePath !== picked.path) return true;
      this.isDropboxDoc = Boolean(dbx?.isSync ?? dbx?.isDropbox);
      this.syncProvider = dbx?.provider || '';
      const pol = this.loadSyncPolicyForDir(newDir);
      this.dropboxWriteBack = this.isDropboxDoc ? (pol.mode === 'auto-writeback') : false;
      this.syncIncludeSynctex = pol.includeSynctex ?? Boolean(this.settings.syncIncludeSynctexDefault);
      this.followSyncPdf = Boolean(pol.followSyncPdf);
      if (this.isExtEnabled('projectProfiles')) void this.ensureProjectProfileLoaded(newDir);
      if (this.isExtEnabled('snippetPacks')) void this.syncSnippetPacksForActiveDoc();
      this.setCompileUi(this.isCompiling); this.syncStatusChromeVisibility();
      this.syncActiveBufferMeta(false);
      this.scheduleLivePreview();
      void this.texlab?.didOpen(picked.path, snapshot);
      bridge.invoke('file.watch', { path: picked.path, isSync: this.isDropboxDoc }).catch(() => {});
      if (this.isDropboxDoc) void this.checkConflictCopiesForActiveDoc();
      if (!prevPath) await this.collabDrawer?.migrateUntitledToSaved(this.getDocDir(), this.getDocRelPath());
      else void this.collabDrawer?.loadForCurrentProject();
      return true;
    } catch (e: any) { this.showToast(tr(this.lang, 'toastSaveErr', { err: e.message || e })); return false; }
  }

  private async handleExternalChange(_notifiedMtime?: number): Promise<void> {
    if (!bridge.isNative || !this.currentFilePath) return;
    if (this.saveInFlight || this.externalSyncLock || this.editor.view.compositionStarted) { this.pendingExternalRecheck = true; return; }
    this.externalSyncLock = true;
    let attempts = 0;
    try {
      do {
        this.pendingExternalRecheck = false;
        const p = this.currentFilePath, snapBufId = this.activeBufferId, snapGen = this.docGeneration; if (!p) break;
        const baseline = this.lastKnownSha256;
        const staleRead = () => {
          if (this.activeBufferId !== snapBufId || this.docGeneration !== snapGen || p !== this.currentFilePath) return true;
          if (this.saveInFlight || this.lastKnownSha256 !== baseline || this.editor.view.compositionStarted) this.pendingExternalRecheck = true;
          return this.pendingExternalRecheck;
        };
        const rd = await bridge.invoke<PreloadedDoc>('file.read', { path: p });
        if (staleRead()) continue;
        this.externalRetryCount = 0;
        if (rd.sha256 && this.lastKnownSha256 && rd.sha256 === this.lastKnownSha256) {
          this.applyDiskMeta(rd);
          if (this.dirtyExtState) { this.dirtyExtState = null; this.renderExternalBanner(); }
          this.syncActiveBufferMeta(false);
          continue;
        }
        // CodeMirror represents all line endings as LF. Keep the native byte SHA
        // for write protection even when only the BOM or line endings changed.
        const diskText = rd.content;
        if (rd.content.includes('\r')) rd.content = rd.content.replace(/\r\n?/g, '\n');
        const curText = this.editor.getText(), snapVer = this.editor.getDocVersion();
        if (rd.content === curText) { this.resolveExternalChange({ ...rd, content: diskText }, this.editor.view.state.doc); continue; }
        const { computeLineDiffHunks } = await import('./features/collaboration/hunkDiff');
        if (staleRead()) continue;
        if (this.editor.getDocVersion() !== snapVer) {
          this.pendingExternalRecheck = true;
          continue;
        }
        this.dismissStage();
        const diff = computeLineDiffHunks(curText, rd.content);
        if (!this.editor.isDirty() && !this.beamerCtrl?.hasPendingNotes()) {
          this.lastKnownMtime = rd.stat?.mtimeMs || Date.now(); this.applyDiskMeta(rd);
          this.dismissPreview(true);
          this.recordHistory(p, rd.content, 'external');
          if (this.lastEdit) this.lastEdit = remapEdit(this.lastEdit, diff.hunks);
          this.editor.applyExternalSync(rd.content, true, diff, diskText);
          this.lastExternalSyncSnapshot = { filePath: p, syncVersion: this.editor.getDocVersion(), prevText: curText, nextText: rd.content, added: diff.addedLines, removed: diff.removedLines };
          this.dirtyExtState = null; this.renderExternalBanner(); this.dirtySinceCompile = true;
          this.syncActiveBufferMeta(false);
          if (this.currentPdfPath) {
            this.pdfBtn.classList.add('is-stale');
            bridge.invoke('window.notifyPdfStale', { stale: true }).catch(() => {});
            this.embeddedPdf?.setStale(true);
          }
          this.setStatus((l) => tr(l, 'extSyncedStatus', { add: diff.addedLines, del: diff.removedLines }));
          this.statusDiffBtn.textContent = tr(this.lang, 'extReviewDiff'); this.statusDiffBtn.style.display = 'inline-flex';
          void this.refreshArticleAndSymbols();
          if (this.beamerCtrl?.isActive()) this.beamerCtrl.refreshFrames();
          if (this.settings.autoCompileMode === 'onSave' || this.settings.autoCompileMode === 'onPause') this.requestAutoBuild(false);
        } else {
          this.dirtyExtState = { add: diff.addedLines, del: diff.removedLines, sha256: rd.sha256 || '' };
          this.syncActiveBufferMeta(false);
          this.renderExternalBanner();
        }
        // Finish one coalesced read before resolving a sync overtaken by
        // a save. Further bursts yield to the editor rather than spinning.
      } while (this.pendingExternalRecheck && ++attempts < 2 && !this.saveInFlight &&
               !this.editor.view.compositionStarted && this.currentFilePath);
    } catch {
      const retryPath = this.currentFilePath, retryGen = this.docGeneration;
      if (retryPath && this.externalRetryCount < 3) {
        const delay = 240 * (++this.externalRetryCount);
        if (this.externalRetryTimer) window.clearTimeout(this.externalRetryTimer);
        this.externalRetryTimer = window.setTimeout(() => {
          this.externalRetryTimer = null;
          if (this.currentFilePath === retryPath && this.docGeneration === retryGen) void this.handleExternalChange();
        }, delay);
      }
    } finally {
      this.externalSyncLock = false;
      if (this.pendingExternalRecheck && !this.saveInFlight && !this.editor.view.compositionStarted && this.currentFilePath) {
        const gen = this.docGeneration, path = this.currentFilePath;
        window.setTimeout(() => {
          if (this.pendingExternalRecheck && gen === this.docGeneration && path === this.currentFilePath)
            void this.handleExternalChange();
        }, 40);
      }
    }
  }

  public async openLastExternalSyncReview(): Promise<void> {
    const snap = this.lastExternalSyncSnapshot;
    const generation = this.docGeneration;
    if (!snap || snap.filePath !== this.currentFilePath || this.editor.getDocVersion() !== snap.syncVersion) {
      this.lastExternalSyncSnapshot = null; this.statusDiffBtn.style.display = 'none'; return;
    }
    const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
    const { computeLineDiffHunks } = await import('./features/collaboration/hunkDiff');
    const current = () => generation === this.docGeneration && this.lastExternalSyncSnapshot === snap &&
      snap.filePath === this.currentFilePath && this.editor.getDocVersion() === snap.syncVersion;
    if (!current()) return;
    openExternalMergeModal({
      fileName: snap.filePath.split(/[\\/]/).pop() || snap.filePath, currentText: snap.prevText, diskText: snap.nextText, mode: 'review-synced',
      onJumpToLine: (ln) => { if (current()) this.editor.jumpToLine(ln, true); },
      onApplyMerged: async (merged) => {
        if (!current() || !await this.validateReviewSource() || !current()) {
          this.showToast(tr(this.lang, 'app.documentChangedReopenMerge'));
          return;
        }
        const text = this.editor.getText();
        if (merged !== text) this.editor.applyExternalSync(merged, false, computeLineDiffHunks(text, merged));
        this.lastExternalSyncSnapshot = null;
        this.statusDiffBtn.style.display = 'none';
      },
    });
  }

  private previewLens?: PdfPreviewLens;
  private previewOff?: () => void;
  private previewTimer = 0;
  private fragmentTimer = 0;
  private previewRange?: { from: number; to: number };
  private previewRevision = 0;
  private previewVisible = false;
  private previewPrepared = false;
  private warmDocumentUntil = 0;
  private lastProofAt = -Infinity;
  private lastSlideEditAt = -Infinity;
  private slidePending?: { hash: string; frame: BeamerFrame; version: number };
  private previewPending: { hash: string; key: string; frame: boolean } | null = null;
  private readonly previewCache = new FragmentCache();
  public verifyLivePreview = false;

  private previewAllowed(): boolean {
    return bridge.isNative && this.settings.liveTexPreview && (!this.verifyMode || this.verifyLivePreview)
      && /\.tex$/i.test(this.currentFilePath) && !this.isCompiling && !this.focusMode
      && !this.editor.view.composing && !this.editor.isSuggestingMode()
      && !this.dirtyExtState && !this.activeConflictBanner && !this.externalBannerEl.classList.contains('visible');
  }

  private dismissPreview(release: boolean): void {
    ++this.previewRevision;
    window.clearTimeout(this.fragmentTimer);
    this.fragmentTimer = 0;
    this.previewRange = undefined;
    if (release) { this.warmDocumentUntil = 0; this.lastProofAt = this.lastSlideEditAt = -Infinity; }
    window.clearTimeout(this.previewTimer);
    this.previewTimer = 0;
    this.previewPending = null;
    this.slidePending = undefined;
    this.previewVisible = false;
    this.previewLens?.hide();
    if (release) { this.previewCache.clear(); this.previewLens?.clear(); }
    if (this.previewPrepared) void bridge.invoke(release ? previewRpc.release : previewRpc.cancel).catch(() => {});
    if (release) this.previewPrepared = false;
  }

  private paperBlockBounds(view: typeof this.editor.view, from: number, to: number) {
    // Retain offsets only, never a document snapshot or the entire TeX block.
    const generation = this.docGeneration;
    return () => {
      if (generation !== this.docGeneration || to > view.state.doc.length) return;
      const first = view.coordsAtPos(from), last = view.coordsAtPos(to);
      return first && last ? { top:first.top, bottom:last.bottom } : undefined;
    };
  }

  private typesetPreview(): void {
    if (!this.previewAllowed()) return;
    const pos = this.editor.view.state.selection.main.head;
    this.scheduleLivePreview({ from: pos, to: pos, manual: true });
  }

  private async paintPreview(path: string, frame: boolean): Promise<void> {
    const revision = this.previewRevision;
    this.previewLens ??= new PdfPreviewLens(() => this.dismissPreview(false), () => this.typesetPreview());
    this.editor.dismissObjectPeek?.();
    this.previewVisible = true;
    const shown = await this.previewLens.show(path, frame, this.lang, this.settings.pdfPaperColor);
    if (revision !== this.previewRevision) return;
    if (!shown) { this.previewCache.clear(); this.previewLens.failed(); }
    if (!this.previewAllowed()) this.dismissPreview(false);
    else this.previewVisible = shown || this.previewLens.visible;
  }

  private scheduleLivePreview(edit?: { from: number; to: number; manual?: boolean; navigation?: boolean }, afterSlideBuild = false): void {
    if (this.paperMap && this.paperMap.level !== 'source') return;
    window.clearTimeout(this.previewTimer);
    window.clearTimeout(this.fragmentTimer);
    this.fragmentTimer = 0;
    const revision = ++this.previewRevision;
    this.previewPending = null;
    this.slidePending = undefined;
    this.previewTimer = 0;
    this.previewLens?.invalidate();
    if (!this.previewAllowed() || !edit) {
      this.previewLens?.hide();
      this.previewVisible = false;
      this.previewRange = undefined;
      if (!this.previewAllowed()) return;
    }
    // Block validation checks the complete TeX nesting. Wait for a typing pause
    // on long papers, but keep explicit requests immediate.
    const delay = !edit ? 0 : !edit.manual && !this.beamerCtrl?.isActive() && this.editor.view.state.doc.lines > 1500 ? 220 : 16;
    this.previewTimer = window.setTimeout(() => {
      void this.runLivePreview(revision, edit, afterSlideBuild).finally(() => {
        if (revision === this.previewRevision) this.previewTimer = 0;
      });
    }, delay);
  }

  private async runLivePreview(revision: number, edit?: { from: number; to: number; manual?: boolean; navigation?: boolean }, afterSlideBuild = false): Promise<void> {
    if (revision !== this.previewRevision || !this.previewAllowed()) return;
    const doc = this.editor.view.state.doc;
    const text = doc.lines > 1500 ? doc : this.editor.getText();
    const header = typeof text === 'string' ? extractPreamble(text)
      : extractPreamble(text.sliceString(0, Math.min(32768, text.length))) ??
        extractPreamble(text.sliceString(0, Math.min(524288, text.length)));
    if (!header) { this.dismissPreview(true); return; }
    const preambleEdit = !edit || edit.from < header.bodyStart;
    const cursor = this.editor.view.state.selection.main.head;
    const block = preambleEdit ? null : extractPreviewBlock(text, cursor, header, edit?.manual);
    if (!block || !edit || edit.from < block.from || edit.to > block.to) {
      this.previewVisible = false;
      this.previewRange = undefined;
      this.previewLens?.hide();
      if (block || edit?.manual) return;
    } else {
      this.previewRange = { from: block.from, to: block.to };
      this.previewLens ??= new PdfPreviewLens(() => this.dismissPreview(false), () => this.typesetPreview());
      const view = this.editor.view;
      this.previewLens.context(view.state.doc.lineAt(block.from).number, view.state.doc.lineAt(block.to).number,
        () => view.coordsAtPos(view.state.selection.main.head), block.environment === 'equation',
        (IS_MACOS || IS_IPADOS) && this.paperMap?.level === 'source' ?
          this.paperBlockBounds(view, block.from, block.to) : undefined);
      const formula = draftFormula(block);
      if (formula) {
        const shown = await this.previewLens.draft(formula, block.environment !== '$' && block.environment !== '\\(', this.lang, this.settings.pdfPaperColor, edit.manual);
        if (revision !== this.previewRevision) return;
        this.previewVisible = shown;
        if (!shown) this.previewLens.hide();
      } else {
        this.previewVisible = false;
        this.previewLens.hide();
      }
      if (!this.previewAllowed()) { this.dismissPreview(false); return; }
    }
    // Moving between formulas can update the draft without starting or renewing TeX.
    if (edit?.navigation) return;
    const generation = this.docGeneration;
    // A draft never launches a second TeX job. Only an explicit request
    // (or a block KaTeX cannot render) needs the true fragment worker.
    const exact = !!block && (!!edit?.manual || !this.previewVisible);
    if (exact) {
      this.warmDocumentUntil = 0;
      if (edit?.manual) {
        this.previewLens?.waitForTex(this.lang, this.settings.pdfPaperColor);
        this.editor.dismissObjectPeek?.();
        this.previewVisible = true;
      }
      this.previewLens?.busy(true);
    }
    // The slide proof shares the preview worker with the formula lens. An
    // explicit formula request or a scheduled full build always has priority.
    // Only a completed local build may load the slide preamble speculatively.
    // Ordinary open, scroll, navigation and focus changes never start a worker.
    const liveSlide = !!((afterSlideBuild || (edit && !preambleEdit)) && !exact && header.slides &&
      this.beamerCtrl?.isActive() && !globalThis.document?.hidden
      && bridge.transport === 'webview2' && this.settings.autoCompileMode !== 'onPause');
    if (header.slides && this.beamerCtrl?.isActive() && !exact && !liveSlide) {
      if (preambleEdit && this.previewPrepared) this.dismissPreview(true);
      return;
    }
    const oneShot = this.trialAvailable && this.settings.trialXeTeX;
    const prepare = () => bridge.invoke<{ ok: boolean; preambleHash: string; warmDocument?: boolean; liveSlide?: boolean }>(previewRpc.prepare, {
      ...(oneShot ? { oneShot: true } : {}),
      generation, filePath: this.currentFilePath, engine: this.settings.preferredEngine, isolateCache: this.isDropboxDoc,
      preamble: header.preamble, slides: header.slides, liveSlide, warmSlide: liveSlide && afterSlideBuild,
      editing: !liveSlide && !!edit && !edit.manual && !exact && !preambleEdit,
      editLine: edit ? this.editor.view.state.doc.lineAt(edit.from).number : 0,
    }).catch(() => null);
    const stale = () => revision !== this.previewRevision || generation !== this.docGeneration || !this.previewAllowed();
    if (liveSlide && edit) {
      // Immediately after a proof the single-use XDV converter is being
      // replaced. Coalesce short bursts before consuming the next converter.
      const now = performance.now(), age = now - this.lastProofAt;
      // A settled, recently proven deck already has a primed converter.
      // Preserve the ordinary debounce during typing or after its lease.
      const settled = age >= 650 && age < 55000 && now - this.lastSlideEditAt > 450;
      const delay = age < 650 ? 180 : settled ? 12 : 80;
      this.lastSlideEditAt = now;
      this.fragmentTimer = window.setTimeout(async () => {
        this.fragmentTimer = 0;
        if (stale()) return;
        const input = this.beamerCtrl?.slideEdit(edit.from, edit.to);
        if (!input || stale()) return;
        this.previewPrepared = true;
        const prepared = await prepare();
        if (stale() || !prepared?.ok || !prepared.liveSlide) return;
        const hash = prepared.preambleHash;
        const { frame, version, first } = input;
        const prefix = doc.sliceString(0, frame.startOffset);
        const counters = estimateCounters(prefix, this.currentAuxLabels);
        counters.framenumber = frame.index - 1;
        counters.page = first;
        const section = frame.sectionTitle && !/[\\{}%#$&^~_]/.test(frame.sectionTitle)
          ? `\\def\\insertsectionhead{${frame.sectionTitle}}\n` : '';
        this.slidePending = { hash, frame, version };
        void bridge.invoke<{ ok: boolean }>(previewRpc.request, {
          generation, revision, preambleHash: hash, source: section + frame.rawSource, counters,
        }).catch(() => null).then(res => {
          if (!res?.ok && revision === this.previewRevision) this.slidePending = undefined;
        });
      }, delay);
      return;
    }
    this.previewPrepared = true;
    const pendingPause = this.pauseCompileTimer;
    const prepared = await prepare();
    if (stale()) return;
    if (!prepared?.ok) { if (exact) this.previewLens?.failed(); return; }
    this.warmDocumentUntil = prepared.warmDocument ? performance.now() + 11000 : 0;
    // Readiness can arrive after the pause timer was armed. Shorten only
    // this edit's pending timer, never issue a second save or build.
    if (prepared.warmDocument && pendingPause != null && pendingPause === this.pauseCompileTimer &&
        edit && !exact && !preambleEdit && this.pauseDue > this.pauseStart + 220) {
      this.schedulePauseAutoCompile(this.pauseStart);
    }
    if (!block || (!exact && !this.previewCache.size)) return;
    const hash = prepared.preambleHash;
    const counters = estimateCounters(text.slice(0, block.from).toString(), this.currentAuxLabels);
    const key = JSON.stringify([hash, counters, block.source]);
    const hit = this.previewCache.get(key);
    if (hit) { void this.paintPreview(hit, block.kind === 'frame'); return; }
    if (!exact) return;
    const submit = () => {
      this.fragmentTimer = 0;
      if (revision !== this.previewRevision || generation !== this.docGeneration || !this.previewAllowed()) return;
      this.previewPending = { hash, key, frame: block.kind === 'frame' };
      void bridge.invoke<{ ok: boolean }>(previewRpc.request, {
        generation, revision, preambleHash: hash, source: block.source, counters,
      }).catch(() => null).then(res => {
        if (!res?.ok && revision === this.previewRevision) {
          this.previewPending = null;
          this.previewLens?.failed();
        }
      });
    };
    // Don't consume a one-shot TeX worker for every intermediate keystroke.
    if (!edit?.manual) this.fragmentTimer = window.setTimeout(submit, 300);
    else submit();
  }

  private pendingAutoBuild?: { gen: number; path: string; version: number; mode: string; dirty: boolean };

  private requestAutoBuild(dirty: boolean): void {
    const mode = this.settings.autoCompileMode;
    if (mode === 'manual' || !this.currentFilePath || this.editor.view.composing ||
        this.externalBannerEl.classList.contains('visible') || this.editor.isDirty() !== dirty) return;
    const version = this.editor.getDocVersion();
    if (this.isCompiling) {
      this.pendingAutoBuild = { gen: this.docGeneration, path: this.currentFilePath, version, mode, dirty };
    } else void this.compileCurrentFile(false);
  }

  private drainAutoBuild(cancelled: boolean): void {
    const next = this.pendingAutoBuild;
    this.pendingAutoBuild = undefined;
    if (!next || cancelled) return;
    queueMicrotask(() => {
      if (!this.isCompiling && this.docGeneration === next.gen && this.currentFilePath === next.path &&
          this.editor.getDocVersion() === next.version && this.settings.autoCompileMode === next.mode) {
        this.requestAutoBuild(next.dirty);
      }
    });
  }

  private pauseStart = 0;
  private pauseDue = 0;
  private schedulePauseAutoCompile(start = performance.now()): void {
    if (this.pauseCompileTimer) { window.clearTimeout(this.pauseCompileTimer); this.pauseCompileTimer = null; }
    if (this.settings.autoCompileMode !== 'onPause' || !this.currentFilePath || this.verifyMode) return;
    const gen = this.docGeneration, path = this.currentFilePath, version = this.editor.getDocVersion();
    this.pauseStart = start;
    this.pauseDue = start + (performance.now() < this.warmDocumentUntil ? 220 : 650);
    this.pauseCompileTimer = window.setTimeout(() => {
      this.pauseCompileTimer = null;
      if (gen !== this.docGeneration || path !== this.currentFilePath || version !== this.editor.getDocVersion() || this.settings.autoCompileMode !== 'onPause') return;
      this.requestAutoBuild(true);
    }, Math.max(0, this.pauseDue - performance.now()));
  }
  private scheduleBoundsSnapshot(): void {
    this.boundsDirty = true;
    this.scheduleWorkspaceSnapshot();
  }
  private scheduleWorkspaceSnapshot(delay = 650): void {
    if (!this.currentFilePath || !this.settings.rememberWorkspaceLayout || this.verifyMode || !this.workspaceMemory) return;
    this.workspaceDue = performance.now() + delay;
    if (this.workspaceSaveTimer !== null) return;
    const save = () => {
      const remaining = this.workspaceDue - performance.now();
      if (remaining > 1) { this.workspaceSaveTimer = window.setTimeout(save, remaining); return; }
      this.workspaceSaveTimer = null;
      void this.captureWorkspaceStateNow(false);
    };
    this.workspaceSaveTimer = window.setTimeout(save, delay);
  }
  public async enableStageVerification(): Promise<void> {
    if (!this.verifyMode) throw new Error('Private verification only');
    if (!this.workspaceMemory) {
      const { WorkspaceMemoryManager } = await import('./features/collaboration/workspaceMemory');
      this.workspaceMemory = new WorkspaceMemoryManager(bridge);
      await this.workspaceMemory.load();
    }
    this.stageVerification = true;
    this.settings.rememberWorkspaceLayout = true;
    this.settings.localTimeline = true;
  }

  private dismissResume(): void {
    this.removeResume?.();
    this.removeResume = undefined;
    this.resumeState = null;
  }

  private dismissStage(): void {
    this.dismissResume();
    ++this.timelineTicket;
    this.closeTimeline?.();
    this.closeTimeline = undefined;
  }

  private resetResearchSession(): void {
    this.graphJobs.clear();
    this.mapCompanion?.invalidate(true);
    this.resetPaperMap?.();
    clearTimeout(this.paperChangeTimer);
    this.watchPaper();
    this.mapParent = undefined;
    this.dismissStage();
    this.lastEdit = null;
    this.resumeError = 0;
    this.lastReviewCounts = { comments: 0, changes: 0 };
    this.pinnedRef?.close();
  }

  private recordHistory(path: string, doc: Text | string, source: TimelineSource, line = 1): void {
    if (!bridge.isNative || IS_IPADOS || (this.verifyMode && !this.stageVerification) || !this.settings.localTimeline ||
        !/\.(?:tex|ltx|bib|cls|sty|dtx|ins|tikz|pgf|bst|clo|def|bbx|cbx|lbx|texi)$/i.test(path) || doc.length > 8 * 1024 * 1024) return;
    this.historyTail = this.historyTail.then(async () => {
      const { timelineStore } = await import('./features/collaboration/timelineStore');
      if (!this.settings.localTimeline) return;
      const text = typeof doc === 'string' ? doc.replace(/\r\n?/g, '\n') : doc.toString();
      await timelineStore.record(path, text, source, line);
      this.historyFailed = false;
    }).catch(() => {
      if (!this.historyFailed) this.showToast(tr(this.lang, 'memory.error'));
      this.historyFailed = true;
    });
  }

  public async openPaperTimeline(): Promise<void> {
    if (!this.currentFilePath || IS_IPADOS) return this.showToast(tr(this.lang, 'memory.file'));
    if (!this.settings.localTimeline) return this.showToast(tr(this.lang, 'memory.off'));
    const gen = this.docGeneration, file = this.currentFilePath;
    if (this.focusMode) this.setFocusMode(false);
    if (this.beamerCtrl?.isActive()) await this.setBeamerMode(false);
    if (gen !== this.docGeneration || file !== this.currentFilePath) return;
    this.dismissStage();
    const ticket = this.timelineTicket;
    const stale = () => ticket !== this.timelineTicket || gen !== this.docGeneration || file !== this.currentFilePath;
    try {
      const { openPaperTimeline } = await import('./features/collaboration/paperTimeline');
      await this.historyTail;
      if (stale() || this.focusMode || this.beamerCtrl?.isActive() || !this.settings.localTimeline) return;
      const originalHash = this.lastKnownSha256;
      this.closeTimeline = openPaperTimeline({
        lang: this.lang, editor: this.editor, engine: this.settings.preferredEngine,
        getPath: () => this.currentFilePath, getGeneration: () => this.docGeneration,
        getPdfPath: () => !this.followSyncPdf && mapKey(this.lastCompileRootPath || this.articleStruct?.rootPath || file) === mapKey(file)
          ? this.currentPdfPath : '',
        getPdfPage: () => (this.isSingleWindowSplitVisible()
          ? this.embeddedPdf?.getCurrentViewSummary().page : this.lastReportedPdfState.page) || 1,
        isBlocked: () => stale() || !!(this.dirtyExtState || this.activeConflictBanner || this.saveInFlight || this.isCompiling ||
          this.editor.view.compositionStarted || this.beamerCtrl?.isActive() || this.focusMode),
        verifyDisk: async () => {
          if (stale()) return false;
          if (!originalHash) return !desktopHost;
          if (this.lastKnownSha256 !== originalHash) return false;
          const disk = await bridge.invoke('file.read', { path: file }).catch(() => null);
          if (stale()) return false;
          if (disk?.sha256 === originalHash && this.lastKnownSha256 === originalHash) return true;
          void this.handleExternalChange();
          return false;
        },
        onRestored: () => {
          if (this.pauseCompileTimer !== null) window.clearTimeout(this.pauseCompileTimer);
          this.pauseCompileTimer = null;
          this.pendingAutoBuild = undefined;
          this.restoredDocs.add(this.editor.view.state.doc);
        },
        onClose: () => { if (ticket === this.timelineTicket) this.closeTimeline = undefined; },
      });
    } catch { if (!stale()) this.showToast(tr(this.lang, 'memory.error')); }
  }

  private async restorePinned(saved: WorkspaceProjectState, gen: number): Promise<void> {
    if (!saved.pinnedLabel || this.focusMode || this.beamerCtrl?.isActive()) return;
    const doc = this.editor.view.state.doc, article = this.articleStruct;
    const matches = this.articleStruct?.theorems.filter(item => item.label === saved.pinnedLabel &&
      (!saved.pinnedFile || (item.filePath || this.currentFilePath).toLowerCase() === saved.pinnedFile.toLowerCase()));
    if (matches?.length !== 1) return;
    const panel = await this.ensurePinnedRef();
    if (this.docGeneration === gen && this.editor.view.state.doc === doc && this.articleStruct === article &&
        !panel.isOpen() && !this.focusMode && !this.beamerCtrl?.isActive())
      panel.pin(matches[0], this.currentPdfPath, !this.dirtySinceCompile && Boolean(this.currentPdfPath));
  }

  private writingStructure(): WritingStructure {
    const filePath = this.currentFilePath, generation = this.docGeneration, index = this.lastAnalysis;
    const article = index && index.generation === generation && index.doc === this.editor.view.state.doc
      ? this.articleStruct : null;
    const side = this.sidebarObjects;
    const objects = side && side.generation === generation && side.filePath === filePath &&
      side.version === this.editor.getDocVersion() ? side.rows : undefined;
    return { filePath, sections: article?.sections, objects: objects ?? article?.theorems };
  }

  private restoreWritingPosition(saved: WorkspaceProjectState, gen: number): void {
    if (gen !== this.docGeneration || mapKey(saved.filePath) !== mapKey(this.currentFilePath)) return;
    const doc = this.editor.view.state.doc;
    // A dirty snapshot describes the discarded or recoverable buffer, not
    // the on-disk version whose hash we recorded when the file was opened.
    const external = !!saved.snapshotDirty || !saved.sourceSha || saved.sourceSha !== this.lastKnownSha256;
    const [cursor, edit] = external ? relocateWithStructure(doc, this.writingStructure(), saved.cursorAnchor, saved.editAnchor)
      : [saved.cursorLine, saved.editLine];
    const pos = Math.min(cursor || this.editor.getCurrentLineCol().line, doc.lines);
    this.lastEdit = edit && edit <= doc.lines ? { line: edit, col: saved.editCol || 0 } : null;
    if (cursor) {
      if (external) this.editor.jumpToLine(pos, false, false);
      this.editor.setCursorPosition(pos, saved.cursorCol || 0);
    }
    if (!external && saved.editorScrollTop) window.requestAnimationFrame(() => {
      if (gen === this.docGeneration && doc === this.editor.view.state.doc && this.editor.getCurrentLineCol().line === pos)
        this.editor.setScrollTop(saved.editorScrollTop!);
    });
    this.resumeError = external ? 0 : saved.lastErrorLine || 0;
    if ((!cursor && !edit) || this.focusMode || this.beamerCtrl?.isActive()) return;
    this.resumeState = { external, cursor: pos, error: this.resumeError };
    this.renderResume();
  }

  private renderResume(): void {
    const state = this.resumeState;
    if (!state || this.focusMode || this.beamerCtrl?.isActive()) return;
    this.removeResume?.();
    this.removeResume = undefined;
    const lang = this.lang, edit = this.lastEdit, line = edit?.line || state.cursor;
    const col = edit?.col ?? this.editor.getCurrentLineCol().col;
    const proof = edit && this.articleStruct?.theorems.some(t => t.env === 'proof' &&
      (!t.filePath || t.filePath.toLowerCase() === this.currentFilePath.toLowerCase()) &&
      line >= t.startLine && line <= t.endLine);
    const actions: ResumeAction[] = [{
      id: 'edit', text: tr(lang, proof ? 'memory.proof' : edit ? 'memory.edited' : 'memory.resume'),
      run: () => {
        this.editor.jumpToLine(line, true);
        this.editor.setCursorPosition(line, col);
        this.editor.focus();
      },
    }];
    const { comments, changes } = this.lastReviewCounts;
    if (state.external && this.settings.localTimeline && !IS_IPADOS) {
      actions.push({ id: 'changes', text: tr(lang, 'memory.changes'), run: () => void this.openPaperTimeline() });
    } else if (changes || comments) {
      actions.push({ id: 'review', text: tr(lang, changes ? 'memory.reviews' : 'memory.comments', {n: changes || comments}),
        run: () => void this.openCollabDrawer(changes ? 'changes' : 'comments') });
    } else if (state.error && state.error <= this.editor.getLineCount()) {
      actions.push({ id: 'error', text: tr(lang, 'memory.diagnostic'), run: () => this.editor.jumpToLine(state.error) });
    }
    if (actions.length === 1 && line === state.cursor) return;
    this.removeResume = showResume(document.getElementById('editor-pane')!, line, actions, tr(lang, 'diagClose'), () => this.dismissResume());
  }

  private watchingPaper = '';
  private paperChangeTimer?: number;

  private watchPaper(graph?: PaperGraph) {
    if (!desktopHost || !this.currentFilePath) return;
    const path = this.currentFilePath;
    const dependencyRoot = graph?.rootPath.replace(/[\\/][^\\/]+$/, '') ?? '';
    const files = new Set(graph?.coverage?.files ?? []);
    for (const node of graph?.nodes || []) {
      if (node.kind === 'reference' && node.filePath) files.add(node.filePath);
    }
    const dependencies = [...files].filter(p => mapKey(p) !== mapKey(path) &&
      /\.(?:tex|ltx|latex|bib)$/i.test(p) && this.isAncestorDir(dependencyRoot, p)).slice(0, 192);
    const key = dependencies.length ? JSON.stringify([path, dependencyRoot, dependencies]) : '';
    if (key === this.watchingPaper) return;
    this.watchingPaper = key;
    void bridge.invoke('file.watch', { path, dependencyRoot, dependencies }).catch(() => {
      if (key === this.watchingPaper) this.watchingPaper = '';
    });
  }

  private stopPaperWatch() {
    if (!this.paperMap && !this.mapCompanion) this.watchPaper();
  }

  private async liveGraph(signal: AbortSignal) {
    const graph = await this.getPaperGraph(undefined, signal);
    if (!signal.aborted && (this.paperMap || this.mapCompanion)) this.watchPaper(graph);
    return graph;
  }

  private paperDependencyChanged(owner?: string, file?: string) {
    if (!this.watchingPaper || !owner || mapKey(owner) !== mapKey(this.currentFilePath)) return;
    if (file && mapKey(file) === mapKey(owner)) return;
    for (const b of this.openBuffers) {
      if (b.id === this.activeBufferId || !b.filePath || !b.stateSnap ||
          (file && mapKey(file) !== mapKey(b.filePath))) continue;
      b.dirtySinceCompile = true;
      if (!this.isBufferDirty(b)) b.diskInvalidated = true;
    }
    this.clearExternalCaches();
    this.editor.dismissObjectPeek();
    this.dirtySinceCompile = true;
    if (this.currentPdfPath) {
      this.pdfBtn.classList.add('is-stale');
      this.embeddedPdf?.setStale(true);
      void bridge.invoke('window.notifyPdfStale', { stale: true }).catch(() => {});
    }
    this.applyAuxLabelsToEditor(null);
    this.paperMap?.invalidate();
    this.mapCompanion?.invalidate();
    clearTimeout(this.paperChangeTimer);
    this.paperChangeTimer = window.setTimeout(() => {
      this.paperChangeTimer = undefined;
      if (this.currentFilePath === owner) void this.refreshArticleAndSymbols();
    }, 165);
  }

  private readonly graphJobs = new PendingGraphs();

  private siblingRoots(path: string) {
    const target = mapKey(path);
    return this.openBuffers.filter(b => b.id !== this.activeBufferId && b.filePath &&
      b.indexedChildren?.has(target)).map(b => b.filePath);
  }

  private paperRoot(): string {
    const path = this.currentFilePath;
    if (!path) return '';
    if (this.mapParent?.path === path) return this.mapParent.root;
    const doc = this.editor.view.state.doc;
    const magic = magicRootPath(path, doc.sliceString(0, Math.min(doc.length, 8192)));
    const roots = this.siblingRoots(path);
    if (magic) {
      // A comment alone cannot expand the workspace.
      const known = roots.find(r => mapKey(r) === mapKey(magic));
      if (known) return known;
      const project = this.projectEntries.find(e => !e.isDir && mapKey(e.fullPath) === mapKey(magic));
      if (project && this.isAncestorDir(this.getDocDir(), project.fullPath)) return project.fullPath;
      return path;
    }
    if (roots.length === 1) return roots[0];
    if (roots.length === 0 && this.lastCompileRootPath &&
        this.isAncestorDir(this.lastCompileRootPath.replace(/[\\/][^\\/]+$/, ''), path)) return this.lastCompileRootPath;
    return path;
  }

  private openSource(path: string): Text | undefined {
    if (!path) return;
    const key = mapKey(path);
    if (mapKey(this.currentFilePath) === key) return this.editor.view.state.doc;
    return this.openBuffers.find(b => b.filePath && !b.diskInvalidated && mapKey(b.filePath) === key)?.stateSnap?.state.doc;
  }

  private async citationContext() {
    const root = this.paperRoot();
    if (!root || !/\.(?:tex|ltx|latex)$/i.test(root) || mapKey(root) === mapKey(this.currentFilePath)) return null;
    const snapshot = this.openSource(root), guard = this.visualGuard();
    const current = () => guard() && root === this.paperRoot() && this.openSource(root) === snapshot;
    const tex = snapshot?.toString() ?? (await bridge.invoke('file.read', { path: root }).catch(() => null))?.content;
    if (!current() || !tex) return null;
    return { tex, root, current };
  }

  public async getPaperGraph(workspace?: string, signal?: AbortSignal, scope?: 'project' | 'compile'): Promise<PaperGraph> {
    const root = this.paperRoot() || 'untitled.tex';
    const mode = scope ?? (workspace === undefined ? this.openBuffers.find(b => b.id === this.activeBufferId)?.mapScope : undefined) ?? 'project';
    const key = JSON.stringify([workspace ?? null, root, mode, this.activeBufferId, this.docGeneration,
      this.editor.getDocVersion(), this.lang, this.analysisEpoch, this.dirtySinceCompile]);
    return this.graphJobs.read(key, signal, shared => this.readPaperGraph(root, mode, workspace, shared));
  }

  private async readPaperGraph(rootPath: string, scope: 'project' | 'compile', workspace: string | undefined, signal: AbortSignal) {
    const doc = this.editor.view.state.doc, generation = this.docGeneration, lang = this.lang;
    const path = this.currentFilePath, active = path || 'untitled.tex';
    if (workspace !== undefined && !path) throw Error('Workspace file required');
    const { loadPaperGraph, paperSnapshotKey } = await import('./features/paperMap/load');
    const snapshotKey = paperSnapshotKey(workspace);
    const docs = new Map<string, Text>();
    const buffers = new Map<string, OpenBuffer>();
    for (const b of this.openBuffers) {
      if (b.filePath && b.stateSnap && !b.diskInvalidated && b.id !== this.activeBufferId) {
        docs.set(snapshotKey(b.filePath), b.stateSnap.state.doc);
        buffers.set(snapshotKey(b.filePath), b);
      }
    }
    docs.set(snapshotKey(active), doc);
    const current = () => !signal?.aborted && generation === this.docGeneration &&
      this.currentFilePath === path && this.editor.view.state.doc === doc && this.lang === lang;
    const index = this.lastAnalysis;
    const fresh = index?.complete && index.root === rootPath && index.doc === doc && generation === index.generation;
    const build = this.mapBuild();
    const graph = await loadPaperGraph({
      rootPath, active, lang, workspace, current, scope,
      compiledPdfPath: build?.pdfPath,
      aux: build?.pdfPath && path === rootPath && build.rootPath === rootPath && !this.dirtySinceCompile && !this.dirtyExtState &&
        !this.editor.isDirty() && ![...buffers.values()].some(b => this.isBufferDirty(b)) ? this.currentAuxLabels : null,
      indexed: !path ? [] : fresh && !buffers.size && this.articleStruct?.rootPath === rootPath && this.articleStruct.coverage?.complete
        ? this.articleStruct.files : undefined,
      readBuffer: file => docs.get(snapshotKey(file))?.toString(),
      cached: file => fresh && workspace === undefined ? this.externalReadCache.get(file.toLowerCase())?.content : undefined,
    });
    if (!current() || [...buffers].some(([key, b]) => !this.openBuffers.includes(b) ||
        docs.get(key) !== b.stateSnap?.state.doc)) throw new DOMException('Document changed', 'AbortError');
    return graph;
  }

  private mapBuild() {
    if (!this.currentFilePath || this.dirtySinceCompile || this.editor.isDirty() || this.dirtyExtState ||
        this.openBuffers.some(b => b.id !== this.activeBufferId && this.isBufferDirty(b))) return;
    if (this.paperRoot() !== this.currentFilePath) return;
    const pdfPath = this.localBuiltPdfPath || this.currentPdfPath;
    if (pdfPath && !this.followSyncPdf && (!this.lastCompileRootPath ||
      mapKey(this.lastCompileRootPath) === mapKey(this.currentFilePath))) return { rootPath: this.currentFilePath, pdfPath,
        sourceGeneration: `${this.docGeneration}:${this.editor.getDocVersion()}` };
  }

  public async separatePaperMap(id?: string, level?: PaperLevel) {
    if (!desktopHost || this.focusMode || this.shellEl.classList.contains('welcome-open')) return;
    const { Companion } = await import('./features/paperMap/companion');
    if (!this.mapCompanion) {
      const peer = this.mapCompanion = new Companion({
        cursor: () => ({ file: this.currentFilePath || 'untitled.tex', ...this.editor.getCurrentLineCol() }),
        graph: signal => this.liveGraph(signal),
        build: () => this.mapBuild(), lang: () => this.lang,
        closed: () => { if (this.mapCompanion === peer) this.mapCompanion = undefined; this.stopPaperWatch(); },
        fail: () => this.showToast(tr(this.lang, 'map.unavailable')),
        verify: this.verifyMode,
        dock: (id, depth) => {
          void bridge.invoke('window.focusEditor').catch(() => {});
          void this.openPaperMap(id, depth);
        },
        reveal: async (node, mode, root) => {
          if (mode === 'source') await bridge.invoke('window.focusEditor');
          const distance = mode === 'near' && mapKey(node.filePath) !== mapKey(this.currentFilePath || 'untitled.tex');
          await this.revealPaperNode(node, distance ? 'source' : mode, root);
        },
        tile: async () => {
          if (!this.currentPdfPath) return 'missing' as const;
          const prev = this.settings.windowLayoutMode, gen = this.docGeneration;
          if (prev === 'single') await this.setWindowLayoutMode('dual', false);
          if (prev !== 'single' || this.verifyMode) await this.openSeparatePdfWindow(false);
          if (gen !== this.docGeneration) return 'missing' as const;
          const result = await bridge.invoke('window.tilePaper');
          if (!result.ok) {
            if (prev === 'single') await this.setWindowLayoutMode('single', false);
            if (result.reason === 'display') return 'display' as const;
            return result.reason === 'space' ? 'space' as const : 'missing' as const;
          }
        },
      });
    }
    const current = this.paperMap;
    if (await this.mapCompanion.open(id, level) && this.paperMap === current) current?.dispose();
  }

  private resetPaperMap(): void {
    this.mapRequest?.abort();
    this.mapRequest = undefined;
    this.paperMap?.dispose();
  }

  public closePaperMap(): void {
    this.mapRequest?.abort();
    this.mapRequest = undefined;
    void this.paperMap?.close();
  }

  public async openPaperMap(nodeId?: string, level: PaperLevel = nodeId ? 'relations' : 'overview'): Promise<void> {
    if (IS_IPADOS) {
      if (this.padSidebar) this.toggleSidebar();
      this.shellEl.classList.remove('pad-immersive');
      (document.activeElement as HTMLElement | null)?.blur();
    }
    if (this.mapCompanion && !this.focusMode) {
      await this.separatePaperMap(nodeId, nodeId ? level : undefined);
      return;
    }
    this.resetPaperMap();
    if (this.focusMode) this.setFocusMode(false);
    if (this.beamerCtrl?.isActive()) await this.setBeamerMode(false);
    if (this.beamerCtrl?.isActive() || this.shellEl.classList.contains('welcome-open')) return;
    this.closePopovers();
    this.dismissStage();
    this.dismissPreview(true);
    this.editor.dismissObjectPeek();
    this.collabDrawer?.close();
    this.agentDrawer?.close();
    if (this.findBar?.isOpen()) this.findBar.close();
    const request = this.mapRequest = new AbortController();
    const cursor = () => ({ file: this.currentFilePath || 'untitled.tex', ...this.editor.getCurrentLineCol() });
    try {
      const [{ installCompiledFigures }, { PaperMapController }, graph] = await Promise.all([
        import('./features/paperMap/compiledFigure'),
        import('./features/paperMap/controller'),
        (async () => {
          if (this.currentFilePath && this.lastAnalysis?.paths.length) await this.refreshArticleAndSymbols();
          if (request.signal.aborted) throw new DOMException('Closed', 'AbortError');
          const graph = await this.getPaperGraph(undefined, request.signal);
          // Avoid parsing the math renderer in the middle of the first Line animation.
          // Only a selected mathematical object requires it before the scene mounts.
          if (nodeId && graph.nodes.find(n => n.id === nodeId)?.mathTex && !request.signal.aborted) {
            const doc = this.editor.view.state.doc;
            await import('./editor/mathPreview').then(m => m.loadKatex()).catch(() => null);
            if (doc !== this.editor.view.state.doc) throw new DOMException('Document changed', 'AbortError');
          }
          return graph;
        })()
      ]);
      if (request.signal.aborted) return;
      const release = installCompiledFigures(() => this.mapBuild());
      const map = this.paperMap = new PaperMapController(graph, {
        transfer: desktopHost ? (node, depth) => void this.separatePaperMap(node.id, depth) : undefined,
        lang: this.lang,
        cursor,
        measure: () => this.editor.view.requestMeasure(),
        refresh: signal => this.liveGraph(signal),
        onClose: () => { release(); if (this.paperMap === map) this.paperMap = null; this.stopPaperWatch(); },
        onFail: () => this.showToast(tr(this.lang, 'map.unavailable')),
        reveal: (node, mode, root) => this.revealPaperNode(node, mode, root),
        dismissPreview: () => this.dismissPreview(true),
        previewEquation: () => {
          const view = this.editor.view, pos = view.state.selection.main.head;
          // The restored selection can already be inside this equation while
          // its line is outside the newly narrowed CodeMirror viewport.
          const generation = this.docGeneration, revision = this.previewRevision;
          const ready = () => this.paperMap === map && map.level === 'source' && generation === this.docGeneration &&
            revision === this.previewRevision && view.state.selection.main.head === pos;
          const show = () => {
            if (ready()) this.scheduleLivePreview({ from: pos, to: pos, manual: true, navigation: true });
          };
          const caret = view.coordsAtPos(pos), pane = view.scrollDOM.getBoundingClientRect();
          if (!caret || caret.top < pane.top || caret.bottom > pane.bottom) {
            view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
            // Wait for CodeMirror to replace virtual lines before anchoring.
            view.requestMeasure({ read: () => null, write: () => { if (ready()) requestAnimationFrame(show); } });
          } else show();
        },
      });
      map.open(nodeId, level);
      this.watchPaper(graph);
    } catch (err) {
      if (!request.signal.aborted) {
        this.paperMap?.dispose();
        if (!(err instanceof DOMException && err.name === 'AbortError')) this.showToast(tr(this.lang, 'map.unavailable'));
      }
    } finally {
      if (this.mapRequest === request) this.mapRequest = undefined;
    }
  }

  private captureReading(): ReadingPoint {
    const path = this.currentPdfPath;
    const center = this.isSingleWindowSplitVisible() ? this.embeddedPdf?.getReadingCenter(path) :
      (this.readingPdf?.path === path ? this.readingPdf.center : undefined);
    return readingPoint(this.editor, this.activeBufferId, this.scopedHeading, this.pinnedRef?.getTarget() ?? null,
      this.mapParent?.root, path && center ? { path, center, pages: this.readingPages(path) } : undefined,
      this.currentFilePath);
  }

  private readingPages(path: string): number | undefined {
    if (this.isSingleWindowSplitVisible()) return this.embeddedPdf?.getCurrentViewSummary().totalPages || undefined;
    return this.lastReportedPdfState.pdfPath === path ? this.lastReportedPdfState.totalPages || undefined : undefined;
  }

  private rememberReading(depart = true): void {
    if (!this.activeBufferId || this.reading?.busy || this.beamerCtrl?.isActive() || this.focusMode) return;
    (this.reading ??= new ReadingHistory()).remember(this.captureReading());
    if (depart) this.editor.readingDeparture();
  }

  private readingTravel(direction: ReadingDirection): boolean {
    const history = this.reading;
    if (!history?.can(direction) || this.focusMode || this.beamerCtrl?.isActive() || this.welcomeView?.isVisible() ||
        this.editor.view.compositionStarted || this.paletteBackdrop.classList.contains('visible') ||
        document.querySelector('body > .modal-backdrop.visible')) return false;
    if (history.busy) return true;
    this.resetPaperMap();
    this.closePopovers();
    this.dismissPreview(true);
    this.cancelSync();
    void history.travel(direction, this.captureReading(), point => this.restoreReading(point, direction),
      point => point.buffer === this.activeBufferId ? this.editor.view.state.doc :
        this.openBuffers.find(buf => buf.id === point.buffer)?.stateSnap?.state.doc)
      .catch(() => this.showToast(tr(this.lang, 'reading.unavailable')));
    return true;
  }

  private async restoreReading(point: ReadingPoint, direction: ReadingDirection): Promise<boolean> {
    const same = this.activeBufferId === point.buffer;
    const target = this.openBuffers.find(buf => buf.id === point.buffer);
    if (!target || point.filePath && mapKey(point.filePath) !== mapKey(same ? this.currentFilePath : target.filePath))
      return false;
    const doc = same ? this.editor.view.state.doc : target.stateSnap?.state.doc;
    if (!doc || point.selection.ranges.some(r => r.to > doc.length)) return false;
    this.editor.readingDeparture(direction < 0);
    if (!same) await this.switchToBuffer(point.buffer);
    const view = this.editor.view, generation = this.docGeneration;
    const valid = () => this.activeBufferId === point.buffer && this.docGeneration === generation &&
      view.state.doc === doc && !this.beamerCtrl?.isActive() && !this.focusMode && !view.compositionStarted;
    if (!valid()) return false;
    if (point.pin && (point.pinEdited || point.pin.filePath !== this.currentFilePath)) await this.refreshArticleAndSymbols();
    const panel = point.pin ? await this.ensurePinnedRef() : this.pinnedRef;
    if (!valid()) return false;
    this.mapParent = point.root && (this.articleStruct?.rootPath === point.root ||
      this.openBuffers.some(buf => buf.filePath === point.root)) ? { path: this.currentFilePath, root: point.root } : undefined;
    const scope = point.scope && point.width === -1 ? this.editor.getHeadings().find(s =>
      s.line === point.scope!.line && s.title === point.scope!.title &&
      doc.lineAt(point.selection.main.head).number <= s.endLine) : point.scope;
    if (this.scopedHeading || scope) this.setSectionScope(scope ? { ...scope } : null, false);
    if (point.folded !== this.editor.isPreambleFolded()) this.editor.setPreambleFolded(point.folded);
    if (point.pin && panel) {
      const pin = point.pin;
      const hits = this.articleStruct?.theorems.filter(t => t.filePath === pin.filePath &&
        (pin.label ? t.label === pin.label : t.startLine === pin.startLine && t.title === pin.title));
      // A PDF-only pin may lack a theorem. Never revive an old excerpt from
      // an edited or detached file, or an ambiguous labelled target.
      const safeFallback = !hits?.length && !point.pinEdited && pin.filePath === this.currentFilePath &&
        pin.startLine >= 1 && pin.startLine <= doc.lines && pin.endLine >= pin.startLine && !!pin.sourceExcerpt &&
        doc.sliceString(doc.line(pin.startLine).from, doc.line(Math.min(doc.lines, pin.endLine)).to)
          .includes(pin.sourceExcerpt);
      const resolved = hits?.length === 1 ? hits[0] : safeFallback ? pin : null;
      if (resolved) void panel.pin(resolved, this.currentPdfPath, resolved !== pin && !this.dirtySinceCompile && !!this.currentPdfPath);
      else panel.close();
    } else panel?.close();
    const displaced = point.width === -1;
    const head = point.selection.main.head;
    view.dispatch({ selection: point.selection, scrollIntoView: displaced });
    this.editor.focus();
    view.requestMeasure({
      key: this.reading,
      read: v => point.width === v.scrollDOM.clientWidth ? point.top :
        v.lineBlockAt(Math.min(point.topPosition, v.state.doc.length)).top + v.documentPadding.top + point.offset,
      write: (top, v) => {
        if (!valid() || !v.state.selection.eq(point.selection)) return;
        if (!displaced) v.scrollDOM.scrollTo({ top, left: point.left, behavior: 'instant' });
        else window.requestAnimationFrame(() => {
          // The previous jump's pending scroll and virtual line heights can
          // settle after a measure callback. Correct once after that layout.
          if (!valid() || !v.state.selection.eq(point.selection)) return;
          const dom = v.scrollDOM, block = v.lineBlockAt(head), height = dom.clientHeight;
          const y = block.top + v.documentPadding.top;
          const desired = y < top || y + block.height > top + height ? y - height * .4 : top;
          dom.scrollTo({ top: Math.max(0, desired), left: point.left, behavior: 'instant' });
        });
        this.editor.readingArrival(direction < 0);
      },
    });
    const pdf = point.pdf;
    if (pdf && pdf.path === this.currentPdfPath && (!pdf.pages || pdf.pages === this.readingPages(pdf.path))) {
      if (this.isSingleWindowSplitVisible()) await this.embeddedPdf?.restoreReadingCenter(pdf.path, pdf.center);
      else if (this.settings.windowLayoutMode === 'dual' && bridge.isNative) {
        if (this.readingPdf?.path !== pdf.path) await this.openSeparatePdfWindow(false);
        if (!valid() || this.currentPdfPath !== pdf.path) return false;
        this.readingPdf = pdf;
        await bridge.invoke('window.pdfRestoreState', { pdfPath: pdf.path, pdfCenter: pdf.center });
      }
    }
    return valid();
  }

  private async followReadingSource(file: string, line: number): Promise<boolean> {
    this.rememberReading();
    if (file && mapKey(file) !== mapKey(this.currentFilePath) &&
        (!await this.openFileByPath(file) || mapKey(file) !== mapKey(this.currentFilePath))) return false;
    if (this.scopedHeading && (line < this.scopedHeading.line || line > this.scopedHeading.endLine))
      this.setSectionScope(null, false);
    this.editor.jumpToLine(line, true);
    return true;
  }

  private async revealPaperNode(node: Pick<PaperNode, 'id' | 'filePath' | 'startLine' | 'startColumn'>,
                                mode: 'source' | 'pdf' | 'near', root: string): Promise<void> {
    const path = node.filePath;
    const col = Math.max(0, (node.startColumn ?? 1) - 1);
    if (mode === 'pdf') {
      // A child chapter or .bib tab may have no PDF, or an unrelated standalone one.
      const fromChild = this.paperRoot() === root && mapKey(root) !== mapKey(this.currentFilePath);
      if (fromChild) {
        this.rememberReading?.(false);
        if (!await this.openFileByPath(root) || mapKey(this.currentFilePath) !== mapKey(root)) return;
      }
      await this.triggerForwardSync({ line: node.startLine, col, focusPdf: true, source: 'manual', texPath: path,
        ...(fromChild ? { remembered: true } : {}) });
      return;
    }
    this.rememberReading?.(mode !== 'near');
    const external = path && mapKey(path) !== mapKey(this.currentFilePath || 'untitled.tex');
    if (external) {
      if (!await this.openFileByPath(path) || mapKey(this.currentFilePath) !== mapKey(path)) {
        if (this.sidebarObjects && this.sidebarObjects.generation !== this.docGeneration) this.renderSidebar();
        return;
      }
      this.mapParent = mapKey(path) === mapKey(root) ? undefined : { path: this.currentFilePath, root };
      if (this.sidebarObjects) this.renderSidebar();
    }
    if (this.scopedHeading) this.setSectionScope(null);
    const source = mode === 'source';
    if (IS_IPADOS && this.padReading() && source) void this.setPadMode('source');
    this.editor.jumpToLine(node.startLine, source, source);
    if (col) this.editor.setCursorPosition(node.startLine, col);
    if (external && mode === 'near') await this.openPaperMap(node.id, 'source');
  }

  public async captureWorkspaceStateNow(flush = false): Promise<void> {
    if (!this.currentFilePath || !this.settings.rememberWorkspaceLayout || !bridge.isNative || (this.verifyMode && !this.stageVerification) || !this.workspaceMemory) return;
    const snapPath = this.currentFilePath, snapBufId = this.activeBufferId, snapGen = this.docGeneration;
    const pos = this.editor.getCurrentLineCol(), scrollTop = Math.round(this.editor.getScrollTop()), preambleFolded = this.editor.isPreambleFolded();
    // Commit editor-local state synchronously before awaiting bounds so rapid tab switches never drop cursor/scroll
    const doc = this.editor.view.state.doc, pin = this.pinnedRef?.getTarget(), structure = this.writingStructure();
    this.workspaceMemory.patch(snapPath, {
      sourceSha: this.lastKnownSha256 || '',
      snapshotDirty: Boolean(this.editor.isDirty?.() || this.dirtyExtState),
      cursorAnchor: lineAnchor(doc, pos.line, structure),
      editLine: this.lastEdit?.line ?? 0, editCol: this.lastEdit?.col ?? 0,
      editAnchor: this.lastEdit ? lineAnchor(doc, this.lastEdit.line, structure) : '',
      pinnedLabel: pin?.label || '', pinnedFile: pin?.filePath || '',
      lastErrorLine: this.resumeError,
      editorScrollTop: scrollTop, cursorLine: pos.line, cursorCol: pos.col, preambleFolded,
      lastSectionTitle: this.activeHeading?.isPreamble ? '' : this.activeHeading?.title ?? '',
      lastTotalLines: this.editor.getLineCount(),
      pdfPaperColor: this.settings.pdfPaperColor,
    });
    if (this.verifyMode) { if (flush) await this.workspaceMemory.flush(); return; }
    if (!flush && !this.boundsDirty) return;
    this.boundsDirty = false;
    const [edB, pdfB] = await Promise.all([
      bridge.invoke<WindowBounds & { open?: boolean }>('window.getBounds', { target: 'editor' }).catch(() => null),
      bridge.invoke<WindowBounds & { open?: boolean }>('window.getBounds', { target: 'pdf' }).catch(() => null),
    ]);
    if (this.currentFilePath === snapPath && this.activeBufferId === snapBufId && this.docGeneration === snapGen) {
      this.workspaceMemory.patch(snapPath, {
        editorBounds: edB?.open ? { x: edB.x, y: edB.y, width: edB.width, height: edB.height, maximized: edB.maximized } : undefined,
        pdfBounds: pdfB?.open ? { x: pdfB.x, y: pdfB.y, width: pdfB.width, height: pdfB.height, maximized: pdfB.maximized } : undefined,
        pdfOpen: this.settings.windowLayoutMode === 'single' ? this.padPdfVisible() : Boolean(pdfB?.open),
      });
    }
    if (flush) await this.workspaceMemory.flush();
  }

  private buildCurrentPdfSyncMeta(): { logicalDocId: string; isSyncDoc: boolean; localPdfPath: string; syncPdfPath: string; activeSource: 'local' | 'sync'; pendingPublish: boolean; synctexPdfPath: string; docDir: string } {
    const activeSource: 'local' | 'sync' = (this.syncedPdfPath && this.currentPdfPath && this.currentPdfPath.toLowerCase() === this.syncedPdfPath.toLowerCase()) ? 'sync' : 'local';
    return {
      logicalDocId: this.lastCompileRootPath || this.currentFilePath,
      isSyncDoc: this.isDropboxDoc,
      localPdfPath: this.localBuiltPdfPath,
      syncPdfPath: this.syncedPdfPath,
      activeSource,
      pendingPublish: this.pendingPublish,
      synctexPdfPath: this.localBuiltPdfPath || this.currentPdfPath,
      docDir: this.getDocDir(),
    };
  }

  // ---- Dual-Window vs Single-Window Split Layout ----
  // The tablet layout belongs to this scene. Never save it into the host's settings.
  private padChoice: 'source' | 'split' | 'read' | null = null;
  private padSidebar = false;
  private padCompiled = false;
  private padLandscape = window.innerWidth > window.innerHeight;
  private padWide = () => window.innerWidth >= 820;
  private padMode() {
    if (!IS_IPADOS || this.focusMode || this.beamerCtrl?.isActive() || this.welcomeView?.isVisible()) return 'source';
    if (this.padChoice === 'split' && !this.padWide()) return 'read';
    if (this.padChoice) return this.padChoice;
    if (!this.currentPdfPath) return 'source';
    return this.padWide() && this.padLandscape ? 'split' : this.padCompiled ? 'read' : 'source';
  }
  private padReading() { return IS_IPADOS && this.padMode() === 'read'; }
  private padPdfVisible() { return IS_IPADOS ? this.padMode() !== 'source' : this.settings.singleWindowPdfVisible !== false; }

  private watchFirstPadPdf(): void {
    if (!IS_IPADOS || !/\.tex$/i.test(this.currentFilePath) || this.currentPdfPath) return;
    const source = this.currentFilePath;
    const path = source.replace(/\.tex$/i, '.pdf');
    // Subscribe before stat so the first desktop build cannot slip through a reconnect.
    void bridge.invoke('pdf.watch', { path }).then(() => bridge.invoke<{exists?: boolean}>('file.stat', {path})).then(st => {
      if (st?.exists && !this.isCompiling && this.currentFilePath === source && !this.currentPdfPath && this.padPdfVisible()) {
        this.currentPdfPath = path;
        void this.syncEmbeddedPdfForCurrentDoc();
      }
    }).catch(() => {});
  }

  private bindPad(): void {
    let tap: { x: number; y: number; id: number; start: number } | undefined;
    this.shellEl.addEventListener('pointerdown', ev => {
      tap = undefined;
      if (!this.padReading() || !ev.isPrimary || ev.pointerType === 'pen' || ev.button !== 0 || this.padSidebar) return;
      const target = ev.target as Element;
      if (target.closest('button,input,a,.pdf-link-hot,.pdf-ann-badge,.marquee-active,.cite-pick-mode,.grab-mode') ||
          !target.closest('#emb-pdf-scroll .pdf-page-wrap') || window.getSelection()?.isCollapsed === false) return;
      tap = { x: ev.clientX, y: ev.clientY, id: ev.pointerId, start: ev.timeStamp };
    });
    this.shellEl.addEventListener('pointercancel', () => { tap = undefined; });
    this.shellEl.addEventListener('pointerup', ev => {
      const start = tap;
      tap = undefined;
      if (start && ev.pointerId === start.id && ev.timeStamp - start.start < 280 && this.padReading() &&
          Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 7 && window.getSelection()?.isCollapsed !== false)
        this.shellEl.classList.toggle('pad-immersive');
    });
    const strip = document.createElement('div');
    strip.id = 'pad-keys';
    strip.setAttribute('role', 'toolbar');
    strip.setAttribute('aria-label', 'LaTeX');
    for (const [left, right] of [['\\',''],['{','}'],['[',']'],['$','$'],['^',''],['_',''],['&',''],['%',''],['\\frac{','}{}'],['\\sqrt{','}']]) {
      const button = document.createElement('button');
      button.textContent = left + right;
      button.onpointerdown = e => e.preventDefault();
      button.onclick = () => {
        const v = this.editor.view;
        if (v.composing || v.state.readOnly) return;
        const { from, to } = v.state.selection.main;
        const selected = right ? v.state.sliceDoc(from, to) : '';
        v.dispatch({ changes: { from, to, insert: left + selected + right },
          selection: { anchor: from + left.length + selected.length }, userEvent: 'input.type', scrollIntoView: true });
        v.focus();
      };
      strip.appendChild(button);
    }
    document.getElementById('editor-pane')!.appendChild(strip);
    document.querySelectorAll<HTMLButtonElement>('[data-pad]').forEach(btn => {
      btn.onclick = () => void this.setPadMode(btn.dataset.pad as 'source' | 'split' | 'read');
    });
    window.addEventListener('pad-review-return', event => {
      const page = (event as CustomEvent<number>).detail;
      if (this.padPdfVisible()) this.embeddedPdf?.returnFromReview(page);
    });
    document.getElementById('pad-ink')!.onclick = () => void this.openPadInk();
    document.getElementById('pad-shade')!.onclick = () => this.toggleSidebar();
    this.sidebarEl.addEventListener('click', ev => {
      if (this.padSidebar && (ev.target as Element).closest('.sidebar-item')) {
        this.toggleSidebar();
        if (this.padReading()) void this.setPadMode('source');
      }
    }, true);
    window.addEventListener('resize', () => {
      if (!document.documentElement.classList.contains('pad-typing')) this.padLandscape = window.innerWidth > window.innerHeight;
      const shown = this.shellEl.classList.contains('single-pdf-open');
      this.syncLayoutClasses();
      if (!shown && this.isSingleWindowSplitVisible()) void this.syncEmbeddedPdfForCurrentDoc();
      if (shown && !this.padPdfVisible()) this.embeddedPdf?.pauseWatching();
    });
    window.addEventListener('keydown', ev => {
      if (ev.isComposing || ev.keyCode === 229 || this.editor.view.composing || ev.defaultPrevented ||
          document.querySelector('.modal-backdrop.visible') || this.focusMode || this.beamerCtrl?.isActive()) return;
      if (ev.key === 'Escape' && this.shellEl.classList.contains('pad-immersive')) {
        ev.preventDefault(); this.shellEl.classList.remove('pad-immersive'); return;
      }
      if (ev.key === 'Escape' && this.padSidebar) { ev.preventDefault(); this.toggleSidebar(); return; }
      if (!ev.metaKey || ev.ctrlKey) return;
      if (ev.altKey && !ev.shiftKey && /^Digit[123]$/.test(ev.code)) {
        ev.preventDefault();
        void this.setPadMode(ev.code === 'Digit1' ? 'source' : ev.code === 'Digit2' ? 'split' : 'read');
        if (ev.code === 'Digit1') this.editor.view.focus();
      } else if (ev.shiftKey && !ev.altKey && ev.code === 'KeyM') {
        ev.preventDefault();
        void this.openPadInk();
      }
    }, true);
  }

  private async setPadMode(mode: 'source' | 'split' | 'read'): Promise<void> {
    if (this.paperMap || this.mapRequest) this.resetPaperMap();
    if (this.padSidebar) this.toggleSidebar();
    if (mode === 'split' && !this.padWide()) mode = 'read';
    const shown = this.shellEl.classList.contains('single-pdf-open');
    this.shellEl.classList.remove('pad-immersive');
    this.padChoice = mode;
    if (mode === 'source' && this.currentPdfPath) {
      void bridge.invoke('display.present', {path:this.currentPdfPath}).catch(() => {});
    }
    const seq = ++this.layoutSwitchSeq;
    this.syncLayoutClasses();
    if (!this.padPdfVisible()) {
      this.embeddedPdf?.pauseWatching();
      this.embeddedPdf?.closeOverlaysForHide();
      this.editor.view.requestMeasure();
      return;
    }
    if (this.padReading()) (document.activeElement as HTMLElement)?.blur();
    if (!shown || !this.embeddedPdf?.reviewTarget()) await this.syncEmbeddedPdfForCurrentDoc();
    if (seq !== this.layoutSwitchSeq) return;
    if (this.padReading()) document.getElementById('emb-pdf-scroll')?.focus({ preventScroll: true });
    void this.embeddedPdf?.refit();
    this.editor.view.requestMeasure();
  }

  private async openPadInk(): Promise<void> {
    if (bridge.transport !== 'webkit') return;
    if (!this.padPdfVisible()) await this.setPadMode('read');
    const target = this.embeddedPdf?.reviewTarget();
    if (!target) { this.showToast(tr(this.lang, 'toastCompileFirst')); return; }
    try {
      await bridge.invoke('ipad.markup', target);
    } catch { this.showToast(tr(this.lang, 'app.unableToOpenThe')); }
  }

  private isSingleWindowSplitVisible(): boolean {
    return this.settings.windowLayoutMode === 'single'
      && this.padPdfVisible()
      && !this.focusMode
      && !this.beamerCtrl?.isActive()
      && !this.welcomeView?.isVisible();
  }

  public setSplitRatio(ratio: number, persist = true): void {
    const clamped = Math.round(Math.max(IS_IPADOS ? 0.36 : 0.28, Math.min(IS_IPADOS ? 0.64 : 0.74, ratio)) * 1000) / 1000;
    this.settings.singleWindowSplitRatio = clamped;
    this.splitStageEl?.style.setProperty('--split-left', (clamped * 100).toFixed(2));
    this.splitStageEl?.style.setProperty('--split-right', ((1 - clamped) * 100).toFixed(2));
    if (persist && !IS_IPADOS) this.saveSettings({ singleWindowSplitRatio: clamped });
  }

  private updatePdfButtonChrome(): void {
    if (!this.pdfBtn) return;
    const l = this.lang;
    const isSingle = this.settings.windowLayoutMode === 'single';
    const isOpen = isSingle && this.padPdfVisible();
    const tip = isSingle ? tr(l, isOpen ? 'pdfSplitHideTitle' : 'pdfSplitShowTitle') : tr(l, 'pdfBtnTitle');
    this.pdfBtn.title = tip;
    this.pdfBtn.setAttribute('aria-label', tip);
    if (isSingle) this.pdfBtn.setAttribute('aria-pressed', String(isOpen));
    else this.pdfBtn.removeAttribute('aria-pressed');
  }

  private setDiagnosticsPanel(visible: boolean): void {
    this.diagDrawerEl.classList.toggle('visible', visible);
    document.getElementById('editor-pane')?.classList.toggle('has-diagnostics-panel', visible);
  }

  private syncPanelHostParentage(): void {
    const ws = document.getElementById('workspace');
    const edPane = document.getElementById('editor-pane');
    const pinnedEl = document.getElementById('pinned-ref-drawer');
    if (!ws || !edPane || !this.externalBannerEl || !this.scopeBannerEl || !this.diagDrawerEl || !pinnedEl) return;
    if (this.settings.windowLayoutMode === 'single') {
      if (this.externalBannerEl.parentElement !== edPane) edPane.prepend(this.externalBannerEl, this.scopeBannerEl);
      if (this.diagDrawerEl.parentElement !== edPane) edPane.append(pinnedEl, this.diagDrawerEl);
    } else {
      if (this.externalBannerEl.parentElement !== this.shellEl) ws.before(this.externalBannerEl, this.scopeBannerEl);
      if (this.diagDrawerEl.parentElement !== this.shellEl) ws.after(pinnedEl, this.diagDrawerEl);
    }
  }

  private syncLayoutClasses(): void {
    if (!this.shellEl) return;
    const isSingle = this.settings.windowLayoutMode === 'single';
    const showSplit = isSingle && this.padPdfVisible();
    if (IS_IPADOS) {
      this.shellEl.classList.toggle('pad-reading', this.padReading());
      if (!this.padReading()) this.shellEl.classList.remove('pad-immersive');
      const ink = document.getElementById('pad-ink')!;
      ink.hidden = bridge.transport !== 'webkit';
      ink.setAttribute('aria-label', tr(this.lang, 'app.markup'));
      this.shellEl.querySelectorAll<HTMLButtonElement>('[data-pad]').forEach(btn => {
        btn.setAttribute('aria-pressed', String(btn.dataset.pad === this.padMode()));
        const padKey = btn.dataset.pad === 'source' ? 'app.padSource' : btn.dataset.pad === 'split' ? 'app.padSplit' : 'app.padRead';
        btn.textContent = tr(this.lang, padKey);
      });
    }
    this.shellEl.classList.toggle('single-window-mode', isSingle);
    this.shellEl.classList.toggle('single-pdf-open', showSplit);
    this.shellEl.classList.toggle('beamer-active', Boolean(this.beamerCtrl?.isActive()));
    this.shellEl.classList.toggle('welcome-open', Boolean(this.welcomeView?.isVisible()));
    this.syncPanelHostParentage();
    const r = Number.isFinite(this.settings.singleWindowSplitRatio) ? this.settings.singleWindowSplitRatio : 0.50;
    this.setSplitRatio(r, false);
    this.updatePdfButtonChrome();
  }

  private bindSplitResizer(): void {
    if (!this.splitResizerEl) return;
    let dragging = false;
    this.splitResizerEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !this.isSingleWindowSplitVisible()) return;
      ev.preventDefault();
      dragging = true;
      this.splitResizerEl.setPointerCapture(ev.pointerId);
      this.splitResizerEl.classList.add('dragging');
      this.shellEl.classList.add('is-resizing-split');
    });
    this.splitResizerEl.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const rect = this.splitStageEl.getBoundingClientRect();
      if (rect.width <= 120) return;
      this.setSplitRatio((ev.clientX - rect.left) / rect.width, false);
    });
    const finish = (ev: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try { this.splitResizerEl.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
      this.splitResizerEl.classList.remove('dragging');
      this.shellEl.classList.remove('is-resizing-split');
      if (!IS_IPADOS) this.saveSettings({ singleWindowSplitRatio: this.settings.singleWindowSplitRatio });
      void this.embeddedPdf?.refit();
    };
    this.splitResizerEl.addEventListener('pointerup', finish);
    this.splitResizerEl.addEventListener('pointercancel', finish);
    this.splitResizerEl.addEventListener('lostpointercapture', finish);
    this.splitResizerEl.addEventListener('dblclick', () => {
      this.setSplitRatio(0.50, true);
      void this.embeddedPdf?.refit();
    });
  }

  public async ensureEmbeddedPdfPane(): Promise<PdfPane> {
    if (this.embeddedPdf) return this.embeddedPdf;
    if (!this.embeddedPdfEnsurePromise) {
      this.embeddedPdfEnsurePromise = (bridge.nativePreview
        ? import('./ui/nativePdfDock').then(({ NativePdfDock }) => this.embeddedPdf = new NativePdfDock(this.embeddedPdfEl, () => this.lang, () => void this.openSettings('pdf'), () => void this.compileCurrentFile(false)))
        : import('./ui/embeddedPdfPane').then(({ EmbeddedPdfPaneController }) => {
        const embCallbacks = {
          getLang: () => this.lang,
          getSettings: () => this.settings,
          onPatchSettings: (patch: Partial<AppSettings>) => {
            Object.assign(this.settings, patch);
            if (isPdfPaperColorValue(patch.pdfPaperColor) && this.currentFilePath && this.settings.rememberWorkspaceLayout && this.workspaceMemory) {
              this.workspaceMemory.patch(this.currentFilePath, { pdfPaperColor: patch.pdfPaperColor });
            }
            this.saveSettings(patch);
          },
          onSyncCancel: () => {
            ++this.forwardJump;
            this.editor.highlightSyncLine(null);
          },
          onReadingJump: () => this.rememberReading(false),
          onInverseSync: async (file: string, line: number) => {
            if (line) this.rememberReading();
            if (this.padReading()) await this.setPadMode('source');
            if (file && file.toLowerCase() !== this.currentFilePath.toLowerCase()) {
              const opened = await this.openFileByPath(file);
              if (!opened) return;
            }
            if (line) this.inverseJump(line);
          },
          onPointToCite: (payload: PointToCitePayload) => this.handlePointToCite(payload),
          onPinLinkDest: (req: PdfLinkPinRequestLike) => void this.pinPdfLinkDestination(req),
          onRequestCompile: () => void this.compileCurrentFile(),
          onRequestPublishPdf: () => void this.publishCurrentPdf(),
          onRequestPdfSource: async (source: 'local' | 'sync') => {
            const target = source === 'sync' ? this.syncedPdfPath : this.localBuiltPdfPath;
            if (!target) {
              this.showToast(source === 'sync'
                ? (tr(this.lang, 'app.noSyncedPdfIn'))
                : (tr(this.lang, 'app.compileLocallyFirst')));
              return;
            }
            this.followSyncPdf = (source === 'sync');
            this.saveSyncPolicyForCurrentDir({ followSyncPdf: this.followSyncPdf });
            this.currentPdfPath = target;
            this.syncActiveBufferMeta(false);
            await this.openSeparatePdfWindow(false);
          },
          onSwitchToDualWindow: () => void this.setWindowLayoutMode('dual', true),
          onReturnToDocument: () => void this.syncEmbeddedPdfForCurrentDoc(),
          onOpenSettings: (tab: 'pdf') => void this.openSettings(tab),
          onReadingStateChanged: (pdfPath: string, st: EmbeddedPdfReadingState) => {
            if (!this.currentFilePath || !this.settings.rememberWorkspaceLayout || !this.workspaceMemory) return;
            if (!this.currentPdfPath || pdfPath.toLowerCase() !== this.currentPdfPath.toLowerCase()) return;
            this.workspaceMemory.patch(this.currentFilePath, {
              pdfOpen: true, pdfPage: st.pdfPage, pdfScrollTop: st.pdfScrollTop, pdfFitMode: st.pdfFitMode, pdfScale: st.pdfScale,
              pdfPaperColor: this.settings.pdfPaperColor,
            });
          },
          onToast: (m: string) => this.showToast(m),
        };
        const ctrl = new EmbeddedPdfPaneController(this.embeddedPdfEl, embCallbacks);
        this.embeddedPdf = ctrl;
        return ctrl;
      })).finally(() => { this.embeddedPdfEnsurePromise = null; });
    }
    return this.embeddedPdfEnsurePromise;
  }

  public async togglePointToCiteFromEditor(): Promise<void> {
    if (this.settings.windowLayoutMode === 'single') {
      if (!this.isSingleWindowSplitVisible()) await this.handlePdfButtonClick();
      const emb = await this.ensureEmbeddedPdfPane();
      if (!this.currentPdfPath) {
        this.showToast(tr(this.lang, 'app.compileAPdfFirst'));
        return;
      }
      emb.setPointToCiteArmed(!emb.isPointToCiteArmed());
      return;
    }
    if (!this.currentPdfPath) {
      this.showToast(tr(this.lang, 'app.compileAPdfFirst'));
      return;
    }
    await this.openSeparatePdfWindow(false);
    bridge.invoke('window.pdfForwardSync', { armCite: 'toggle' }).catch(() => {});
  }

  public async handlePointToCite(payload: PointToCitePayload): Promise<PointToCiteResult> {
    const reqId = payload.reqId || '';
    if (!this.editor) return { reqId, status: 'error' };
    // The merge offsets belong to the selection at click time. A lookup can
    // outlive its source tab or the PDF that supplied the destination.
    const view = this.editor.view, selection = view.state.selection, pdf = this.currentPdfPath;
    const sourceCurrent = this.visualGuard();
    const current = () => sourceCurrent() && this.editor.view === view && !view.compositionStarted &&
      selection.eq(view.state.selection) && this.currentPdfPath === pdf &&
      !this.externalSyncLock && !this.pendingExternalRecheck && !this.externalRetryTimer;
    const stale = (): PointToCiteResult => ({ reqId, status: 'error', message: tr(this.lang, 'source.staleTarget') });
    if (!pdf || !payload.pdfPath || mapKey(payload.pdfPath) !== mapKey(pdf) || !current()) return stale();
    const en = this.lang === 'en';
    const docText = this.editor.getText();
    let hasCleveref = detectDocumentUsesCleveref(docText);
    if (!hasCleveref && this.articleStruct?.rootPath && this.articleStruct.rootPath.toLowerCase() !== this.currentFilePath.toLowerCase() && bridge.isNative) {
      const rootRd = await bridge.invoke<{ content?: string }>('file.read', { path: this.articleStruct.rootPath }).catch(() => null);
      if (!current()) return stale();
      if (rootRd?.content) hasCleveref = detectDocumentUsesCleveref(rootRd.content);
    }
    const { before: textBeforeCursor, after: textAfterCursor } = this.editor.getCursorContext(120, 40);

    const commitKey = (key: string, kind: NonNullable<PointToCitePayload['pickedKind']>): PointToCiteResult => {
      if (!current()) return stale();
      const ins = buildCiteInsertion({ key, kind, hasCleveref, textBeforeCursor, textAfterCursor }) as ExtendedCiteInsertion;
      const shown = (ins.displayText || ins.insertText || key).trim();
      if (ins.duplicate) {
        this.setStatus((l) => tr(l, 'app.alreadyCited', { shown }));
        return {
          reqId,
          status: 'duplicate' as PointToCiteResult['status'],
          insertText: shown,
          key,
          message: tr(en ? 'en' : 'zh', 'app.alreadyCited2'),
        };
      }
      const repBefore = Math.max(0, ins.replaceBefore ?? 0);
      const repAfter = Math.max(0, ins.replaceAfter ?? 0);
      if (repBefore > 0 || repAfter > 0) {
        const sel = this.editor.view.state.selection.main;
        const docLen = this.editor.view.state.doc.length;
        const from = Math.max(0, sel.from - repBefore);
        const to = Math.min(docLen, sel.to + repAfter);
        const curPos = ins.cursorOffset !== undefined ? from + ins.cursorOffset : from + ins.insertText.length;
        this.editor.replaceRangeAtomic(from, to, ins.insertText, curPos);
      } else {
        this.editor.insertCiteAtCursor(ins.insertText);
      }
      this.setStatus((l) => tr(l, ins.merged ? 'app.citeMerged' : 'app.citeInserted', { shown }));
      const outRes: PointToCiteResult & { merged?: boolean } = {
        reqId,
        status: 'inserted',
        insertText: shown,
        key,
        ...(ins.merged ? { merged: true } : {}),
      };
      return outRes;
    };

    if (payload.pickedKey) {
      return commitKey(payload.pickedKey, payload.pickedKind || 'other');
    }

    const activeDocDir = payload.docDir || (this.currentFilePath ? this.currentFilePath.replace(/[\\/][^\\/]+$/, '') : '');
    const auxRes = bridge.isNative
      ? await bridge.invoke<{ ok?: boolean; auxTexts?: string[] }>('tex.readAuxLabels', {
          pdfPath: payload.synctexPdfPath || payload.pdfPath,
          docDir: activeDocDir,
        }).catch(() => ({ ok: false, auxTexts: [] as string[] }))
      : { ok: false, auxTexts: [] as string[] };
    if (!current()) return stale();
    const auxMap = parseAuxLabels(Array.isArray(auxRes?.auxTexts) ? auxRes.auxTexts : []);

    if (payload.destName) {
      const destHits = resolveLabelsByDestName(payload.destName, auxMap);
      if (destHits.length === 1) return commitKey(destHits[0].key, destHits[0].kind);
      if (destHits.length > 1) return { reqId, status: 'ambiguous', candidates: destHits };
    }

    if (!bridge.isNative) return { reqId, status: 'empty' };
    let syncRes = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', {
      pdfPath: payload.pdfPath, page: payload.page, x: payload.xPt, y: payload.yPt, fallbackDocDir: activeDocDir,
    }).catch(() => ({ ok: false } as { ok: boolean; file?: string; line?: number; col?: number }));

    if (!current()) return stale();
    if ((!syncRes?.ok || !syncRes.line) && payload.synctexPdfPath && payload.synctexPdfPath.toLowerCase() !== payload.pdfPath.toLowerCase()) {
      syncRes = await bridge.invoke<{ ok: boolean; file?: string; line?: number; col?: number }>('synctex.inverse', {
        pdfPath: payload.synctexPdfPath, page: payload.page, x: payload.xPt, y: payload.yPt, fallbackDocDir: activeDocDir,
      }).catch(() => ({ ok: false } as { ok: boolean; file?: string; line?: number; col?: number }));
      if (!current()) return stale();
    }

    if (!syncRes?.ok || !syncRes.line) {
      return { reqId, status: 'empty', message: tr(en ? 'en' : 'zh', 'app.noSynctexPositionHere') };
    }

    const targetFile = syncRes.file || this.currentFilePath;
    let sourceText = docText;
    if (targetFile && targetFile.toLowerCase() !== this.currentFilePath.toLowerCase()) {
      const rd = await bridge.invoke<{ content?: string }>('file.read', { path: targetFile }).catch(() => null);
      if (!current()) return stale();
      if (rd?.content) sourceText = rd.content;
    }

    const customTheoremEnvs = this.articleStruct?.customEnvLabels ? Object.keys(this.articleStruct.customEnvLabels) : [];
    const candidates = resolveLabelsAtSourceLine({
      sourceText,
      filePath: targetFile,
      lineNumber: syncRes.line,
      auxMap,
      customTheoremEnvs,
    });

    if (candidates.length === 0) {
      return { reqId, status: 'empty', message: tr(en ? 'en' : 'zh', 'app.noFoundHere') };
    }
    if (candidates.length > 1 && (candidates[0].score - candidates[1].score) < 10) {
      return { reqId, status: 'ambiguous', candidates };
    }
    return commitKey(candidates[0].key, candidates[0].kind);
  }

  private applyPerFilePdfPaperColor(paper?: AppSettings['pdfPaperColor']): void {
    if (!isPdfPaperColorValue(paper) || this.settings.pdfPaperColor === paper) return;
    this.settings.pdfPaperColor = paper;
    this.embeddedPdf?.applySettings(this.settings);
  }

  private getSavedPdfReadingStateForCurrentDoc(): EmbeddedPdfReadingState | null {
    if (this.verifyMode || !this.settings.rememberWorkspaceLayout || !this.currentFilePath) return null;
    const saved = this.workspaceMemory?.get(this.currentFilePath);
    if (!saved) return null;
    if (saved.pdfPaperColor) this.applyPerFilePdfPaperColor(saved.pdfPaperColor);
    if (saved.pdfPage || saved.pdfScrollTop || saved.pdfScale) {
      return { pdfPage: saved.pdfPage, pdfScrollTop: saved.pdfScrollTop, pdfFitMode: saved.pdfFitMode, pdfScale: saved.pdfScale };
    }
    return null;
  }

  private retireHiddenRaster(){
    const pane=this.embeddedPdf;
    if(!pane||!bridge.nativePreview)return;
    const path=this.currentPdfPath,center=pane.getReadingCenter(path);
    if(center)this.readingPdf={path,center};
    pane.clear();
  }

  private async syncEmbeddedPdfForCurrentDoc(): Promise<void> {
    if (!this.isSingleWindowSplitVisible()) return;
    const snapGen = this.docGeneration;
    const lSeq = this.layoutSwitchSeq;
    const emb = await this.ensureEmbeddedPdfPane();
    if (snapGen !== this.docGeneration || lSeq !== this.layoutSwitchSeq || !this.isSingleWindowSplitVisible()) return;
    emb.resumeWatching();
    emb.setStale(this.dirtySinceCompile && Boolean(this.currentPdfPath));
    emb.setCompiling(this.isCompiling);
    if (this.currentPdfPath) {
      const restore = this.getSavedPdfReadingStateForCurrentDoc();
      const path=this.currentPdfPath;
      const center=bridge.nativePreview&&this.readingPdf?.path===path?this.readingPdf.center:undefined;
      await emb.loadPdf(path, { syncMeta: this.buildCurrentPdfSyncMeta(), restore:center?null:restore });
      if(center&&snapGen===this.docGeneration&&lSeq===this.layoutSwitchSeq&&path===this.currentPdfPath){
        await emb.restoreReadingCenter(path,center);
        this.readingPdf=undefined;
      }
    } else {
      emb.setSyncMeta(this.buildCurrentPdfSyncMeta());
      emb.clear();
      this.watchFirstPadPdf();
    }
  }

  public async setWindowLayoutMode(mode: WindowLayoutMode, persist = true, prevOverride?: WindowLayoutMode): Promise<void> {
    if (IS_IPADOS) mode = 'single';
    const lSeq = ++this.layoutSwitchSeq;
    const prev = prevOverride ?? this.settings.windowLayoutMode;
    if (prev !== mode) this.cancelSync();
    this.settings.windowLayoutMode = mode;
    if (!IS_IPADOS && mode === 'single' && persist) this.settings.singleWindowPdfVisible = true;
    if (persist) {
      this.saveSettings({
        windowLayoutMode: mode,
        ...(mode === 'single' ? { singleWindowPdfVisible: true } : {}),
      });
    }
    this.syncLayoutClasses();
    if (mode === 'single') {
      if (bridge.isNative) {
        const center=bridge.nativePreview?this.readingPdf:undefined;
        this.resetReportedPdfState();
        if(center?.path===this.currentPdfPath)this.readingPdf=center;
        bridge.invoke('window.closePdf').catch(() => {});
        if (prev !== 'single' && !this.verifyMode) {
          const b = await bridge.invoke<WindowBounds>('window.getBounds', { target: 'editor' }).catch(() => null);
          if (lSeq !== this.layoutSwitchSeq || this.settings.windowLayoutMode !== 'single') return;
          const dpr = Math.max(1, window.devicePixelRatio || 1);
          const logicalW = b?.width ? b.width / dpr : 0;
          if (b?.open && !b.maximized && logicalW < 1140) {
            const ww = b.workWidth || Math.round(1600 * dpr), wl = b.workLeft || 0, wt = b.workTop || 0, wh = b.workHeight || Math.round(900 * dpr);
            const targetW = Math.min(Math.round(1380 * dpr), Math.max(Math.round(1140 * dpr), ww - Math.round(64 * dpr)));
            const targetH = Math.min(wh - Math.round(36 * dpr), Math.max(b.height, Math.min(Math.round(880 * dpr), wh - Math.round(48 * dpr))));
            const targetX = Math.max(wl, Math.min(wl + Math.round((ww - targetW) / 2), wl + ww - targetW));
            const targetY = Math.max(wt, Math.min(b.y, wt + wh - targetH));
            this.layoutActionSeq++;
            bridge.invoke('window.setBounds', {
              target: 'editor', x: targetX, y: targetY, width: targetW, height: targetH,
              maximized: false, animate: !this.settings.reduceMotion,
            }).catch(() => {});
          }
        }
      }
      if (lSeq !== this.layoutSwitchSeq || this.settings.windowLayoutMode !== 'single') return;
      if (!IS_IPADOS && window.innerWidth < 1100 && this.settings.showOutline && !this.beamerCtrl?.isActive()) {
        this.sidebarAutoHiddenBySingle = true;
        this.updateSidebarVisibility();
      }
      if (this.isSingleWindowSplitVisible()) {
        await this.syncEmbeddedPdfForCurrentDoc();
      }
    } else {
      if (this.sidebarAutoHiddenBySingle) {
        this.sidebarAutoHiddenBySingle = false;
        this.updateSidebarVisibility();
      }
      this.embeddedPdf?.pauseWatching();
      this.embeddedPdf?.closeOverlaysForHide();
      this.retireHiddenRaster();
      if (prev === 'single' && this.currentPdfPath && !this.welcomeView?.isVisible() && !this.focusMode && !this.verifyMode) {
        await this.openSeparatePdfWindow(false);
      }
    }
  }

  public async toggleSingleWindowPdf(forceVisible?: boolean): Promise<void> {
    if (IS_IPADOS) return this.setPadMode((forceVisible ?? !this.padPdfVisible()) ? (this.padWide() ? 'split' : 'read') : 'source');
    if (this.settings.windowLayoutMode !== 'single') {
      await this.openSeparatePdfWindow(true);
      return;
    }
    this.layoutSwitchSeq++;
    const next = forceVisible !== undefined ? forceVisible : !(this.settings.singleWindowPdfVisible !== false);
    if (!next) this.cancelSync();
    this.settings.singleWindowPdfVisible = next;
    this.saveSettings({ singleWindowPdfVisible: next });
    this.syncLayoutClasses();
    if (this.isSingleWindowSplitVisible()) {
      await this.syncEmbeddedPdfForCurrentDoc();
    } else {
      this.embeddedPdf?.pauseWatching();
      this.embeddedPdf?.closeOverlaysForHide();
      this.retireHiddenRaster();
    }
  }

  private async handlePdfButtonClick(): Promise<void> {
    if (this.settings.windowLayoutMode === 'single') {
      await this.toggleSingleWindowPdf();
      return;
    }
    await this.openSeparatePdfWindow(true);
  }

  private async openRevisionOrExternalPdf(pdfPath: string, title: string): Promise<void> {
    if (this.settings.windowLayoutMode === 'single') {
      if (IS_IPADOS && !this.padPdfVisible()) {
        this.padChoice = this.padWide() ? 'split' : 'read';
        this.syncLayoutClasses();
      } else if (!IS_IPADOS && this.settings.singleWindowPdfVisible === false) {
        this.settings.singleWindowPdfVisible = true;
        this.saveSettings({ singleWindowPdfVisible: true });
        this.syncLayoutClasses();
      }
      const lSeq = this.layoutSwitchSeq, snapGen = this.docGeneration;
      const emb = await this.ensureEmbeddedPdfPane();
      if (lSeq !== this.layoutSwitchSeq || snapGen !== this.docGeneration || !this.isSingleWindowSplitVisible()) return;
      emb.pauseWatching();
      await emb.loadPdf(pdfPath, {
        syncMeta: { isSyncDoc: false, localPdfPath: '', syncPdfPath: '', activeSource: 'local', pendingPublish: false },
        isRevisionDiff: true,
      });
      return;
    }
    if (!bridge.isNative) return;
    await bridge.invoke('window.openPdf', {
      pdfPath, title, focus: true,
      syncMeta: { isSyncDoc: false, localPdfPath: '', syncPdfPath: '', activeSource: 'local', pendingPublish: false },
    }).catch(() => {});
  }

  async openSeparatePdfWindow(focus = true): Promise<void> {
    // Background preview requests must leave an explicitly chosen iPad source screen intact.
    if (IS_IPADOS && !focus && this.padChoice === 'source') return;
    if (this.settings.windowLayoutMode === 'single') {
      if (!this.currentPdfPath) {
        if (focus) await this.toggleSingleWindowPdf(true);
        else this.embeddedPdf?.clear();
        return;
      }
      if (IS_IPADOS && !this.padPdfVisible()) {
        this.padChoice = this.padWide() ? 'split' : 'read';
        this.syncLayoutClasses();
      } else if (!IS_IPADOS && this.settings.singleWindowPdfVisible === false) {
        this.settings.singleWindowPdfVisible = true;
        this.saveSettings({ singleWindowPdfVisible: true });
        this.syncLayoutClasses();
      }
      if (!this.isSingleWindowSplitVisible()) return;
      const lSeq = this.layoutSwitchSeq, snapGen = this.docGeneration;
      const emb = await this.ensureEmbeddedPdfPane();
      if (lSeq !== this.layoutSwitchSeq || snapGen !== this.docGeneration || !this.isSingleWindowSplitVisible()) return;
      emb.resumeWatching();
      emb.setStale(this.dirtySinceCompile);
      const restore = this.getSavedPdfReadingStateForCurrentDoc();
      await emb.loadPdf(this.currentPdfPath, { syncMeta: this.buildCurrentPdfSyncMeta(), restore });
      return;
    }
    if (!bridge.isNative) return;
    if (!this.currentPdfPath) { this.showToast(tr(this.lang, 'toastCompileFirst')); return; }
    await bridge.invoke('window.openPdf', {
      pdfPath: this.currentPdfPath,
      title: this.currentPdfPath.split(/[\\/]/).pop() || 'PDF',
      focus,
      syncMeta: this.buildCurrentPdfSyncMeta(),
    });
    if(bridge.nativePreview&&this.readingPdf?.path===this.currentPdfPath){
      await bridge.invoke('window.pdfRestoreState',{pdfPath:this.currentPdfPath,onlyOnOpen:true,pdfCenter:this.readingPdf.center});
      return;
    }
    const savedDual = !this.verifyMode && this.settings.rememberWorkspaceLayout && this.currentFilePath
      ? this.workspaceMemory?.get(this.currentFilePath) ?? null
      : null;
    if (savedDual && (savedDual.pdfPage || savedDual.pdfScrollTop || savedDual.pdfScale || savedDual.pdfPaperColor)) {
      bridge.invoke('window.pdfRestoreState', {
        pdfPath: this.currentPdfPath,
        onlyOnOpen: true,
        pdfPage: savedDual.pdfPage,
        pdfScrollTop: savedDual.pdfScrollTop,
        pdfFitMode: savedDual.pdfFitMode,
        pdfScale: savedDual.pdfScale,
        pdfPaperColor: savedDual.pdfPaperColor,
      }).catch(() => {});
    }
  }

  private renderExternalBanner(): void {
    if (this.dirtyExtState || this.activeConflictBanner) this.dismissPreview(true);
    const l = this.lang;
    const textEl = document.getElementById('ext-banner-text');
    const mergeBtn = document.getElementById('btn-ext-merge');
    const keepBtn = document.getElementById('btn-ext-keep');
    const reloadBtn = document.getElementById('btn-ext-reload') as HTMLElement | null;
    if (!textEl || !mergeBtn || !keepBtn || !reloadBtn) return;
    if (this.dirtyExtState) {
      this.externalBannerMode = 'dirty-ext';
      textEl.textContent = tr(l, 'extBannerDirty', { add: this.dirtyExtState.add, del: this.dirtyExtState.del });
      mergeBtn.textContent = tr(l, 'extMerge');
      keepBtn.textContent = tr(l, 'extKeep');
      reloadBtn.style.display = '';
      this.externalBannerEl.classList.add('visible');
    } else if (this.activeConflictBanner) {
      this.externalBannerMode = 'conflict-copy';
      textEl.textContent = tr(l, 'app.syncConflictCopy', { name: this.activeConflictBanner.name });
      mergeBtn.textContent = tr(l, 'app.mergeConflict');
      keepBtn.textContent = tr(l, 'app.ignore');
      reloadBtn.style.display = 'none';
      this.externalBannerEl.classList.add('visible');
    } else {
      this.externalBannerMode = 'dirty-ext';
      this.externalBannerEl.classList.remove('visible');
    }
  }

  // ---- Cloud-Sync Workflow Helpers ----
  private normDirKey(dir: string): string {
    return dir.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }

  private loadSyncPolicyForDir(docDir: string): SyncProjectPolicy {
    const key = this.normDirKey(docDir);
    const saved = key ? this.settings.syncProjectPolicies?.[key] : undefined;
    return {
      mode: saved?.mode === 'auto-writeback' ? 'auto-writeback' : 'local-only',
      includeSynctex: saved?.includeSynctex ?? Boolean(this.settings.syncIncludeSynctexDefault),
      followSyncPdf: Boolean(saved?.followSyncPdf),
    };
  }

  private saveSyncPolicyForCurrentDir(patch: Partial<SyncProjectPolicy>): void {
    const docDir = this.getDocDir();
    if (!docDir) return;
    const key = this.normDirKey(docDir);
    const cur = this.loadSyncPolicyForDir(docDir);
    const nextMap = { ...(this.settings.syncProjectPolicies || {}), [key]: { ...cur, ...patch } };
    this.settings.syncProjectPolicies = nextMap;
    this.saveSettings({ syncProjectPolicies: nextMap });
  }

  public async toggleCustomSyncDir(): Promise<void> {
    const docDir = this.getDocDir();
    if (!docDir || !bridge.isNative) { this.showToast(tr(this.lang, 'toastSaveBeforePaste')); return; }
    const snapBufId = this.activeBufferId, snapGen = this.docGeneration, snapPath = this.currentFilePath;
    const key = this.normDirKey(docDir);
    const prevList = (this.settings.syncCustomDirs || []).slice();
    const idx = prevList.findIndex((d) => this.normDirKey(d) === key);
    if (idx >= 0) prevList.splice(idx, 1);
    else prevList.push(docDir);
    this.settings.syncCustomDirs = prevList;
    this.saveSettings({ syncCustomDirs: prevList });
    const info = await bridge.invoke<SyncFolderInfo>('file.isDropboxPath', { path: snapPath, customDirs: prevList }).catch(() => ({ isDropbox: false, isSync: false, provider: '', rootDir: '' }));
    if (this.activeBufferId !== snapBufId || this.docGeneration !== snapGen || this.currentFilePath !== snapPath) return;
    this.isDropboxDoc = Boolean(info?.isSync ?? info?.isDropbox);
    this.syncProvider = info?.provider || '';
    const policy = this.loadSyncPolicyForDir(docDir);
    this.dropboxWriteBack = this.isDropboxDoc ? (policy.mode === 'auto-writeback') : false;
    bridge.invoke('file.watch', { path: snapPath, isSync: this.isDropboxDoc }).catch(() => {});
    this.setCompileUi(this.isCompiling);
    this.syncStatusChromeVisibility();
    this.pushPdfSyncMeta();
    this.syncActiveBufferMeta(false);
    this.showToast(idx >= 0
      ? (tr(this.lang, 'app.removedCustomSyncFolder'))
      : (tr(this.lang, 'app.markedFolderForPrivate')));
  }

  public pushPdfSyncMeta(): void {
    const meta = this.buildCurrentPdfSyncMeta();
    this.embeddedPdf?.setSyncMeta(meta);
    if (!bridge.isNative) return;
    bridge.invoke('window.syncPdfMeta', meta).catch(() => {});
  }

  public async publishCurrentPdf(force = false): Promise<boolean> {
    if (!bridge.isNative || !this.currentFilePath) { this.showToast(tr(this.lang, 'toastSaveBeforePaste')); return false; }
    if (this.isCompiling) {
      this.showToast(tr(this.lang, 'app.compilationIsInProgress'));
      return false;
    }
    const snapBufId = this.activeBufferId, snapGen = this.docGeneration;
    const snapRootTex = this.lastCompileRootPath || this.lastCompileResult?.rootPath || this.currentFilePath;
    const snapIncludeSynctex = this.syncIncludeSynctex;
    const snapIsSync = this.isDropboxDoc;
    const srcPdf = this.localBuiltPdfPath || (this.currentPdfPath && this.currentPdfPath.toLowerCase() !== this.syncedPdfPath.toLowerCase() ? this.currentPdfPath : '');
    if (!srcPdf) { this.showToast(tr(this.lang, 'toastNoPdfToPublish')); return false; }

    if (!force) {
      const en = this.lang === 'en';
      const warnings: string[] = [];
      const errCount = this.diagnostics.filter((d) => d.severity === 'error').length;
      if (errCount > 0) warnings.push(tr(en ? 'en' : 'zh', 'app.unresolvedCompileErrorS', { errCount }));
      if (/There were undefined references|Citation .* undefined|LaTeX Warning: Reference .* undefined/i.test(this.fullCompileLog)) {
        warnings.push(tr(en ? 'en' : 'zh', 'app.unresolvedCitationsOrCross'));
      }
      if (this.dirtySinceCompile) warnings.push(tr(en ? 'en' : 'zh', 'app.sourceEditedAfterThe'));
      if (warnings.length > 0) {
        const decision = await new Promise<'cancel' | 'recompile' | 'publish'>((resolve) => {
          let done = false;
          const finish = (v: 'cancel' | 'recompile' | 'publish') => { if (done) return; done = true; close(); resolve(v); };
          const { footer, close } = createModalShell({
            title: tr(en ? 'en' : 'zh', 'app.prePublishCheck'),
            width: 440,
            onClose: () => { if (!done) { done = true; resolve('cancel'); } },
            bodyHtml: `<div style="display:flex;flex-direction:column;gap:6px;font-size:13px;color:var(--ink-primary)">${warnings.map((w) => `<div>· ${escHtml(w)}</div>`).join('')}</div>`,
            footerHtml: `
              <button type="button" class="btn-subtle" id="pub-cancel">${tr(en ? 'en' : 'zh', 'setCancel')}</button>
              <button type="button" class="btn-subtle" id="pub-recompile">${tr(en ? 'en' : 'zh', 'app.recompileFirst')}</button>
              <button type="button" class="btn-save" id="pub-force">${tr(en ? 'en' : 'zh', 'app.publishAnyway')}</button>
            `,
          });
          footer.querySelector('#pub-cancel')!.addEventListener('click', () => finish('cancel'));
          footer.querySelector('#pub-recompile')!.addEventListener('click', () => finish('recompile'));
          footer.querySelector('#pub-force')!.addEventListener('click', () => finish('publish'));
        });
        if (decision === 'cancel' || this.activeBufferId !== snapBufId || this.docGeneration !== snapGen || this.isCompiling) return false;
        if (decision === 'recompile') {
          const rebuilt = await this.compileCurrentFile(false);
          if (!rebuilt?.ok || this.activeBufferId !== snapBufId || this.docGeneration !== snapGen) return false;
          return this.publishCurrentPdf(false);
        }
      }
    }

    type PubRes = { ok?: boolean; syncPdfPath?: string; error?: string };
    const r: PubRes = await bridge.invoke<PubRes>('tex.publishPdf', {
      localPdfPath: srcPdf,
      rootTexPath: snapRootTex,
      includeSynctex: snapIncludeSynctex,
      isolateCache: snapIsSync,
    }).catch((e): PubRes => ({ ok: false, error: String(e) }));
    if (!r?.ok) {
      this.showToast((r?.error || (tr(this.lang, 'app.failedPublishingPdf'))).replace(/\u3002+$/u, ''));
      return false;
    }
    const origBuf = this.openBuffers.find((b) => b.id === snapBufId);
    if (origBuf) {
      origBuf.pendingPublish = false;
      if (r.syncPdfPath) origBuf.syncedPdfPath = r.syncPdfPath;
    }
    if (this.activeBufferId === snapBufId && this.docGeneration === snapGen) {
      this.pendingPublish = false;
      if (r.syncPdfPath) this.syncedPdfPath = r.syncPdfPath;
      this.syncStatusChromeVisibility();
      this.pushPdfSyncMeta();
      this.syncActiveBufferMeta(false);
    }
    this.showToast(tr(this.lang, 'toastPublishedSync'));
    return true;
  }

  public async checkConflictCopiesForActiveDoc(showEmptyToast = false): Promise<ConflictCopyEntry[]> {
    if (!bridge.isNative || !this.currentFilePath) return [];
    const targetPath = this.currentFilePath, gen = this.docGeneration;
    const r = await bridge.invoke<{ ok?: boolean; files?: ConflictCopyEntry[] }>('file.listConflictCopies', { path: targetPath }).catch(() => null);
    if (gen !== this.docGeneration || targetPath !== this.currentFilePath) return [];
    const list = (r?.files || []).filter((f) => !this.conflictDismissedPaths.has(f.path.toLowerCase()));
    this.conflictCopies = list;
    this.activeConflictBanner = list[0] || null;
    this.renderExternalBanner();
    if (!list.length && showEmptyToast) {
      this.showToast(tr(this.lang, 'app.noSyncConflictCopies'));
    }
    return list;
  }

  public async openConflictCopyMerge(entry: ConflictCopyEntry): Promise<void> {
    if (!bridge.isNative || !this.currentFilePath) return;
    const generation = this.docGeneration, buffer = this.activeBufferId, sha = this.lastKnownSha256;
    const targetPath = this.currentFilePath, targetDir = this.getDocDir(), openVer = this.editor.getDocVersion();
    const current = () => targetPath === this.currentFilePath && generation === this.docGeneration &&
      buffer === this.activeBufferId && openVer === this.editor.getDocVersion() && sha === this.lastKnownSha256 &&
      !this.saveInFlight && !this.dirtyExtState && !this.editor.view.compositionStarted;
    const rd = await bridge.invoke<PreloadedDoc>('file.read', { path: entry.path }).catch(() => null);
    if (!rd?.sha256 || !current()) return;
    const reviewedSha = rd.sha256;
    const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
    const { computeLineDiffHunks } = await import('./features/collaboration/hunkDiff');
    if (!current()) return;
    openExternalMergeModal({
      fileName: entry.name,
      currentText: this.editor.getText(),
      diskText: rd.content,
      mode: 'conflict',
      onJumpToLine: (ln) => { if (current()) this.editor.jumpToLine(ln, true); },
      onApplyMerged: async (merged) => {
        const copy = current() && await bridge.invoke<PreloadedDoc>('file.read', { path: entry.path }).catch(() => null);
        if (!copy || copy.sha256 !== reviewedSha || !current() || !await this.validateReviewSource() || !current()) {
          this.showToast(tr(this.lang, 'app.documentChangedWhileMerging'));
          return;
        }
        const before = this.editor.getText();
        if (merged !== before) this.editor.applyExternalSync(merged, false, computeLineDiffHunks(before, merged));
        if (this.editor.getText() !== merged) { this.showToast(tr(this.lang, 'app.documentChangedWhileMerging')); return; }
        this.activeConflictBanner = null;
        this.renderExternalBanner();
        const en = this.lang === 'en';
        const { footer, close } = createModalShell({
          title: tr(en ? 'en' : 'zh', 'app.archiveConflictCopy'),
          width: 420,
          bodyHtml: `<div style="font-size:13px;color:var(--ink-primary)">${escHtml(entry.name)}</div>`,
          footerHtml: `
            <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'app.keepFile')}</button>
            <button type="button" class="btn-save" id="conf-arch-btn">${tr(en ? 'en' : 'zh', 'app.archiveRemove')}</button>
          `,
        });
        footer.querySelector('#conf-arch-btn')!.addEventListener('click', async () => {
          const ar = await bridge.invoke<{ ok?: boolean; error?: string }>('file.archiveConflictCopy', {
            conflictPath: entry.path, workDir: targetDir, activeTexPath: targetPath, expectedSha256: reviewedSha,
          }).catch(() => ({ ok: false, error: 'RPC error' }));
          close();
          if (ar?.ok) {
            this.showToast(tr(en ? 'en' : 'zh', 'app.conflictCopyArchivedTo'));
            void this.checkConflictCopiesForActiveDoc();
          } else {
            this.showToast((ar?.error || (tr(en ? 'en' : 'zh', 'app.archiveFailed'))).replace(/\u3002+$/u, ''));
          }
        });
      },
    });
  }

  public async openRemoteCompileConfig(): Promise<void> {
    const { openRemoteCompileModal, DEFAULT_REMOTE_COMPILE } = await import('./features/extensions/remoteCompileModal');
    openRemoteCompileModal({
      lang: this.lang,
      config: this.settings.remoteCompileConfig || DEFAULT_REMOTE_COMPILE,
      onSave: (next) => {
        this.settings.remoteCompileConfig = next;
        this.saveSettings({ remoteCompileConfig: next });
        this.showToast(tr(this.lang, 'app.remoteSshSettingsSaved'));
      },
    });
  }

  public async compileViaRemoteSsh(openPdfAfter = true): Promise<CompileDoneEvent | null> {
    if (!this.isExtEnabled('remoteCompile')) {
      this.showToast(tr(this.lang, 'app.enableRemoteSshCompilation'));
      return null;
    }
    const cfg = this.settings.remoteCompileConfig;
    if (!cfg?.host || !cfg?.remoteRoot) {
      await this.openRemoteCompileConfig();
      return null;
    }
    if (this.isCompiling) return null;
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return null;
    this.isCompiling = true;
    const saveRes = (this.currentFilePath && !this.editor.isDirty() && this.lastKnownSha256)
      ? { ok: true, docGen: this.docGeneration, savedVersion: this.editor.getDocVersion(), filePath: this.currentFilePath }
      : await this.saveCurrentFileDetailed(true);
    if (!saveRes.ok || !saveRes.filePath || saveRes.docGen !== this.docGeneration || saveRes.filePath !== this.currentFilePath) { this.isCompiling = false; this.setCompileUi(false); return null; }
    this.activeCompileGen = saveRes.docGen; this.activeCompileBufId = this.activeBufferId; this.activeCompilePath = saveRes.filePath; this.activeCompileVersion = saveRes.savedVersion;
    this.beginCompileIndicator(); this.diagQuickFix?.hide(); this.fullCompileLog = ''; this.diagnostics = []; this.editor.setDiagnostics([]);
    this.problemBtn.style.display = 'none'; this.focusErrBtn.style.display = 'none';
    this.setStatus((l) => tr(l, 'app.remoteSsh', { host: cfg.host }));
    try {
      this.dismissPreview(true);
      const ev = await bridge.invoke<CompileDoneEvent>('tex.remoteCompile', {
        filePath: saveRes.filePath,
        host: cfg.host,
        port: cfg.port || 22,
        remoteRoot: cfg.remoteRoot,
        engine: cfg.engine || 'xelatex',
        syncMode: cfg.syncMode || 'shared-cloud',
      });
      this.handleCompileDone(ev);
      if (ev.ok && ev.pdfPath && openPdfAfter && this.docGeneration === saveRes.docGen && this.currentFilePath === saveRes.filePath) {
        await this.openSeparatePdfWindow(false);
      }
      return ev;
    } catch (e: any) {
      this.isCompiling = false; this.setCompileUi(false); this.editor.cancelLineMotion(); this.setCompilePhase('error', 1400);
      const errMsg = e?.message || e;
      this.setStatus((l) => tr(l, 'compileStartErr', { err: errMsg }), true);
      return null;
    }
  }

  // ---- Compile & SyncTeX ----
  private handleCompilePhaseEvent(ev: { compiling?: boolean; phase?: string; stage?: string; rawPhase?: string; pass?: number; tool?: string }): void {
    this.embeddedPdf?.setCompiling(Boolean(ev?.compiling), ev?.rawPhase || ev?.phase);
    if (!ev?.compiling || !this.isCompiling) return;
    const stage = (ev.stage || ev.phase || '').toLowerCase();
    const raw = (ev.rawPhase || ev.phase || '').toLowerCase();
    if (stage === 'bib' || raw === 'bibtex' || raw === 'biber') {
      this.setCompilePhase('bib');
      const toolLabel = (raw === 'biber' || (ev.tool || '').toLowerCase() === 'biber') ? 'Biber' : 'BibTeX';
      this.compileTip(true, tr(this.lang, 'app.bibliography', { toolLabel }));
    } else if (stage === 'pass1' || raw === 'tex1') {
      this.setCompilePhase('pass1');
    } else if (stage === 'sync' || raw === 'sync') {
      this.setCompilePhase('sync');
      this.compileTip(true, tr(this.lang, 'app.syncingPdfSynctex'));
    } else if (stage === 'pass2' || (raw.startsWith('tex') && raw !== 'tex1')) {
      this.setCompilePhase('pass2');
      const passNum = typeof ev.pass === 'number' && ev.pass > 1 ? String(ev.pass) : (raw.startsWith('tex') && raw.length > 3 ? raw.slice(3) : '2');
      this.compileTip(true, tr(this.lang, 'app.resolvingReferencesPass', { passNum }));
    }
  }

  private compileStarted = 0;
  private beginCompileIndicator(): void {
    this.setCompileUi(true);
    this.compileStarted = performance.now();
    this.setCompilePhase('pass1');
    this.editor.beginLineCompile();
  }

  private setCompilePhase(phase: CompilePhaseAttr, clearAfterMs?: number): void {
    if (this.compilePhaseTimer !== null) {
      window.clearTimeout(this.compilePhaseTimer);
      this.compilePhaseTimer = null;
    }
    // A reduced-motion hairline is static, so CSS animation-delay cannot suppress a short build.
    const active = phase === 'pass1' || phase === 'bib' || phase === 'pass2' || phase === 'sync';
    const remaining = 180 - (performance.now() - this.compileStarted);
    if (active && remaining > 0 && (this.settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      document.documentElement.dataset.compilePhase = '';
      this.compilePhaseTimer = window.setTimeout(() => this.setCompilePhase(phase), remaining);
      return;
    }
    document.documentElement.dataset.compilePhase = phase;
    if (clearAfterMs && clearAfterMs > 0) {
      this.compilePhaseTimer = window.setTimeout(() => {
        this.compilePhaseTimer = null;
        if (document.documentElement.dataset.compilePhase === phase) {
          document.documentElement.dataset.compilePhase = '';
        }
      }, clearAfterMs);
    }
  }

  private applyAuxLabelsToEditor(labels: ReadonlyMap<string, AuxLabelRecord> | null): void {
    this.currentAuxLabels = labels ? new Map(labels) : null;
    if (this.sidebarObjects?.generation === this.docGeneration) this.renderSidebar();
    this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
    (this.editor as (LatexEditorController & EditorV21AuxHooks) | undefined)?.setAuxLabels?.(labels);
  }

  private applyGhostLabelsVisible(visible: boolean): void {
    (this.editor as (LatexEditorController & EditorV21AuxHooks) | undefined)?.setGhostLabelsVisible?.(visible);
  }

  private async refreshAuxGhostLabels(expectedGen: number): Promise<void> {
    if (!bridge.isNative || !this.currentFilePath || expectedGen !== this.docGeneration) return;
    const docDir = this.getDocDir();
    const pdfHint = this.localBuiltPdfPath || this.currentPdfPath || this.currentFilePath.replace(/\.tex$/i, '.pdf');
    const rootHint = this.lastCompileRootPath || this.articleStruct?.rootPath || this.currentFilePath;
    if (!pdfHint && !rootHint) return;
    const auxRes = await bridge.invoke<{ ok?: boolean; auxTexts?: string[] }>('tex.readAuxLabels', {
      pdfPath: pdfHint,
      docDir,
      rootPath: rootHint,
    }).catch(() => ({ ok: false, auxTexts: [] as string[] }));
    if (expectedGen !== this.docGeneration) return;
    const auxMap = parseAuxLabels(Array.isArray(auxRes?.auxTexts) ? auxRes.auxTexts : []);
    this.applyAuxLabelsToEditor(auxMap.size > 0 ? auxMap : null);
  }

  private getDiagnosticFix(d: Diagnostic) {
    if (this.fixVersion !== this.editor.getDocVersion() || !d.message.includes('ended by')) return null;
    if (d.file) {
      const path = /^(?:[a-zA-Z]:|[\\/])/.test(d.file) ? d.file : joinPlatformPath(this.getDocDir(), d.file.replace(/^\.[\\/]/, ''));
      const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
      if (norm(path) !== norm(this.currentFilePath)) return null;
    }
    return computeDeterministicTexFix(this.editor.view.state.doc.toString(), d);
  }

  private async jumpToDiagnostic(d: Diagnostic): Promise<boolean> {
    if (d.line <= 0) return false;
    this.rememberReading();
    const norm = (p: string) => p.replace(/\//g, '\\').toLowerCase();
    if (d.file && this.currentFilePath && norm(d.file) !== norm(this.currentFilePath)) {
      const full = /^(?:[a-zA-Z]:|[\\/])/.test(d.file) ? d.file : joinPlatformPath(this.getDocDir(), d.file.replace(/^\.[\\/]/, ''));
      const ok = await this.openFileByPath(full);
      if (!ok) return false;
    }
    this.editor.jumpToLine(d.line, true);
    return true;
  }

  private async triggerAiQuickFix(d: Diagnostic, translated: TranslatedDiagnostic): Promise<void> {
    if (IS_IPADOS) return;
    if (d.line > 0 && !(await this.jumpToDiagnostic(d))) return;
    const snapGen = this.docGeneration;
    await this.openAgentDrawer('assist');
    if (snapGen !== this.docGeneration) return;
    if (this.agentDrawer) {
      await this.agentDrawer.refreshConnections();
      if (snapGen !== this.docGeneration) return;
    }
    const range = computeErrorContextRange(this.editor.getText(), d.line, 20);
    const prompt = buildDiagQuickFixPrompt(d, translated, this.lang, range);
    this.pendingAgentSelectionOverride = { from: range.from, to: range.to };
    try {
      this.agentDrawer?.open('assist');
      const ta = document.querySelector<HTMLTextAreaElement>('#agent-drawer #ag-prompt-in');
      const sendBtn = document.querySelector<HTMLButtonElement>('#agent-drawer #ag-send');
      if (ta) {
        ta.value = prompt;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (sendBtn && !sendBtn.disabled) {
        sendBtn.click();
      } else {
        this.showToast(tr(this.lang, 'app.fixPromptReadyIn'));
      }
    } finally {
      this.pendingAgentSelectionOverride = null;
    }
  }

  private compileTip(busy: boolean, phase = ''): void {
    const button = this.compileMainBtn;
    const title = tr(this.lang, busy ? 'stopTitle' : button.classList.contains('is-cloud-sync') ? 'compileSyncTitle' : 'compileTitle');
    const result = !busy && this.lastCompileResult;
    let detail = phase;
    button.classList.remove('tl-warn');
    if (result && result.ok && result.pdfPath && !result.cancelled) {
      const w = result.diagnostics?.filter(d => d.severity === 'warning').length ?? 0;
      const engine = formatEngineLabel(result.engine, this.lang), sec = (result.durationMs / 1000).toFixed(1);
      detail = w ? tr(this.lang,'compileDoneWarn',{engine,sec,w}) : tr(this.lang,'compileDone',{engine,sec});
      button.classList.toggle('tl-warn', !!w);
    }
    button.title = [title, detail, tr(this.lang,'compile.details')].filter(Boolean).join('\n');
    button.setAttribute('aria-label', title);
    button.setAttribute('aria-description', detail);
  }

  private setCompileUi(busy: boolean): void {
    this.compileMainBtn.classList.toggle('is-compiling', busy);
    this.compileMainBtn.setAttribute('aria-busy', String(busy));
    const cloudMode = !busy && this.isDropboxDoc && this.dropboxWriteBack;
    this.compileMainBtn.classList.toggle('is-cloud-sync', cloudMode);
    this.compileMainBtn.innerHTML = busy ? ICONS.stop : (cloudMode ? ICONS.playCloud : ICONS.play);
    this.compileTip(busy);
    const fc = document.getElementById('focus-compile-btn');
    if (fc) { fc.innerHTML = this.compileMainBtn.innerHTML; fc.title = tr(this.lang,busy ? 'stopTitle' : 'compileTitle'); }
  }

  async compileCurrentFile(
    openPdfAfter = true,
    engineOverride?: string,
    opts?: { agentSafe?: boolean; approvedWorkspaceDir?: string },
  ): Promise<CompileDoneEvent | null> {
    if (this.isCompiling) return null;
    if (this.externalBannerEl.classList.contains('visible')) { this.showToast(tr(this.lang, 'app.resolveExternalFileChanges')); return null; }
    if (opts?.agentSafe && this.beamerCtrl?.hasPendingNotes()) return null;
    if (opts?.agentSafe && (!this.currentFilePath || this.editor.isDirty() || !this.lastKnownSha256)) {
      return null;
    }
    this.pendingAutoBuild = undefined;
    if (this.beamerCtrl?.commitNotesDraftIfNeeded() === false) return null;
    this.isCompiling = true;
    const saveRes = (this.currentFilePath && !this.editor.isDirty() && this.lastKnownSha256)
      ? { ok: true, docGen: this.docGeneration, savedVersion: this.editor.getDocVersion(), filePath: this.currentFilePath }
      : await this.saveCurrentFileDetailed(true);
    if (!saveRes.ok || !saveRes.filePath || saveRes.docGen !== this.docGeneration || saveRes.filePath !== this.currentFilePath) { this.isCompiling = false; this.setCompileUi(false); return null; }
    this.activeCompileGen = saveRes.docGen; this.activeCompileBufId = this.activeBufferId; this.activeCompilePath = saveRes.filePath; this.activeCompileVersion = saveRes.savedVersion;
    this.beginCompileIndicator(); this.diagQuickFix?.hide(); this.fullCompileLog = ''; this.diagnostics = []; this.editor.setDiagnostics([]);
    this.problemBtn.style.display = 'none'; this.focusErrBtn.style.display = 'none'; this.setStatus((l) => tr(l, 'ready'));
    let resolverRef: ((ev: CompileDoneEvent) => void) | null = null;
    const donePromise = new Promise<CompileDoneEvent>((r) => { resolverRef = r; this.compileDoneResolvers.push(r); });
    try {
      const docDir = saveRes.filePath.replace(/[\\/][^\\/]+$/, '');
      const prof = this.isExtEnabled('projectProfiles') ? await this.ensureProjectProfileLoaded(docDir) : null;
      const compilePath = prof ? prof.rootPath : this.activeCompilePath;
      const compileEng = (engineOverride && ['auto', 'pdflatex', 'xelatex', 'lualatex', 'latexmk'].includes(engineOverride.toLowerCase()))
        ? engineOverride.toLowerCase()
        : (prof ? prof.engine : this.settings.preferredEngine);
      const startRes = await bridge.invoke<{ started?: boolean }>('tex.compile', {
        filePath: compilePath,
        projectDir: prof ? docDir : '',
        engine: compileEng,
        ...(this.trialAvailable && this.settings.trialXeTeX ? { trialXeTeX: true } : {}),
        writeBack: this.isDropboxDoc ? this.dropboxWriteBack : true,
        isolateCache: this.isDropboxDoc,
        includeSynctex: this.isDropboxDoc ? this.syncIncludeSynctex : true,
        ...(opts?.approvedWorkspaceDir ? { approvedWorkspaceDir: opts.approvedWorkspaceDir } : {}),
      });
      if (startRes?.started === false) {
        if (resolverRef) this.compileDoneResolvers.splice(this.compileDoneResolvers.indexOf(resolverRef), 1);
        this.isCompiling = false; this.setCompileUi(false); this.editor.cancelLineMotion(); this.setCompilePhase(''); this.setStatus((l) => tr(l, 'ready')); return null;
      }
    } catch (e: any) {
      if (resolverRef) this.compileDoneResolvers.splice(this.compileDoneResolvers.indexOf(resolverRef), 1);
      this.isCompiling = false; this.setCompileUi(false); this.editor.cancelLineMotion(); this.setCompilePhase('error', 1400);
      const errMsg = e.message || e;
      this.setStatus((l) => tr(l, 'compileStartErr', { err: errMsg }), true);
      return null;
    }
    const res = await donePromise;
    if (!IS_IPADOS && res.ok && res.pdfPath && this.docGeneration === saveRes.docGen && this.currentFilePath === saveRes.filePath) {
      if (openPdfAfter && !this.isSingleWindowSplitVisible()) await this.openSeparatePdfWindow(false);
      else if (!openPdfAfter && this.settings.windowLayoutMode !== 'single') {
        // A generation change can bypass the existing PDF's file watcher.
        void bridge.invoke('window.syncPdfMeta', { ...this.buildCurrentPdfSyncMeta(), reloadPath: this.currentPdfPath }).catch(() => {});
      }
    }
    return res;
  }
  stopCompile(): void { if (bridge.isNative) bridge.invoke('tex.stop').catch(() => {}); }

  public async cleanCacheAndRebuild(): Promise<void> {
    if (!bridge.isNative || !this.currentFilePath || this.isCompiling) return;
    const r = await bridge.invoke<{ ok: boolean; error?: string }>('tex.cleanCache', { docDir: this.getDocDir(), rootPath: this.lastCompileRootPath || this.currentFilePath }).catch(() => ({ ok: false, error: 'RPC error' } as { ok: boolean; error?: string }));
    if (!r.ok && r.error) { this.showToast(r.error); return; }
    this.setStatus((l) => tr(l, 'toastCacheCleaned'));
    await this.compileCurrentFile(true);
  }

  private handleCompileDone(ev: CompileDoneEvent): void {
    const { activeCompileGen: cGen, activeCompileBufId: cBufId, activeCompilePath: cPath, activeCompileVersion: cVer } = this;
    this.isCompiling = false; this.setCompileUi(false);
    this.drainAutoBuild(!!ev.cancelled);
    const sameDoc = (!cPath || this.currentFilePath === cPath) && (cGen < 0 || this.docGeneration === cGen || (Boolean(cBufId) && this.activeBufferId === cBufId));
    if (!sameDoc) {
      this.setCompilePhase('');
      const bg = cPath ? this.openBuffers.find(b =>
        (!cBufId || b.id === cBufId) && b.filePath.toLowerCase() === cPath.toLowerCase()) : null;
      if (bg) {
        const bgUnchanged = cVer < 0 || !bg.stateSnap || bg.stateSnap.currentVersion === cVer;
        if (bgUnchanged) bg.diagnostics = ev.diagnostics || [];
        bg.fullCompileLog = ev.log || bg.fullCompileLog;
        if (ev.rootPath) bg.lastCompileRootPath = ev.rootPath;
        if (ev.ok && ev.pdfPath) {
          if (ev.localPdfPath) bg.localBuiltPdfPath = ev.localPdfPath;
          if (ev.wroteBack && ev.syncPdfPath) bg.syncedPdfPath = ev.syncPdfPath;
          if (bg.isDropboxDoc) bg.pendingPublish = !ev.wroteBack;
          bg.currentPdfPath = (bg.followSyncPdf && !ev.wroteBack && bg.syncedPdfPath) ? bg.syncedPdfPath : ev.pdfPath;
          bg.dirtySinceCompile = !bgUnchanged;
        }
      }
      for (const r of this.compileDoneResolvers.splice(0)) r(ev);
      return;
    }
    this.dismissPreview(true);
    if (ev.cancelled) this.setCompilePhase('');
    else if (ev.ok && ev.pdfPath) {
      const phase = ev.diagnostics?.some(d => d.severity === 'warning') ? 'warn' : 'success';
      this.setCompilePhase(performance.now() - this.compileStarted < 180 ? '' : phase, 650);
    }
    else this.setCompilePhase('error', 1400);
    const warmSlide = cVer >= 0 && cVer === this.editor.getDocVersion() &&
      !ev.cancelled && ev.ok && !!ev.pdfPath && ev.engine === 'xelatex' && !!this.beamerCtrl?.isActive() &&
      ev.rootPath.toLowerCase() === this.currentFilePath.toLowerCase();
    this.scheduleLivePreview(undefined, warmSlide);
    const unchanged = cVer < 0 || this.editor.getDocVersion() === cVer;
    this.lastCompileResult = ev; this.fullCompileLog = ev.log || this.fullCompileLog;
    if (ev.trialBackend) {
      const backend = ev.trialBackend === 'experimental' ? 'TeXline Engine' : tr(this.lang, 'trialFallback');
      this.fullCompileLog = backend + '\n' + this.fullCompileLog;
    }
    if (ev.rootPath) this.lastCompileRootPath = ev.rootPath;
    if (unchanged) { this.diagnostics = ev.diagnostics || []; this.applyCombinedDiagnostics(); }
    const errors = (ev.diagnostics || []).filter((d) => d.severity === 'error');
    if (unchanged && !ev.cancelled) this.resumeError = ev.ok ? 0 : errorLine(ev, this.currentFilePath) || 0;
    this.dismissResume();
    this.editor.finishLineCompile(ev, unchanged, this.currentFilePath);
    this.compileTip(false);
    if (ev.cancelled) this.setStatus((l) => tr(l, 'compileStopped'));
    else if (ev.ok && ev.pdfPath) {
      if (ev.localPdfPath) this.localBuiltPdfPath = ev.localPdfPath;
      if (ev.wroteBack && ev.syncPdfPath) this.syncedPdfPath = ev.syncPdfPath;
      if (this.isDropboxDoc) this.pendingPublish = !ev.wroteBack;
      this.currentPdfPath = (this.followSyncPdf && !ev.wroteBack && this.syncedPdfPath) ? this.syncedPdfPath : ev.pdfPath;
      const wsDir = this.resolveApprovedWorkspaceDir();
      const builtPdf = this.localBuiltPdfPath || this.currentPdfPath;
      if (wsDir && builtPdf) this.activeProjectRootPdf = builtPdf;
      if (IS_IPADOS) {
        if (!this.padChoice && !this.focusMode && !this.beamerCtrl?.isActive()) {
          this.padCompiled = true;
          if (this.padReading()) (document.activeElement as HTMLElement)?.blur();
        }
        this.syncLayoutClasses();
      }
      this.dirtySinceCompile = !unchanged;
      this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
      this.pdfBtn.classList.toggle('is-stale', !unchanged);
      bridge.invoke('window.notifyPdfStale', { stale: !unchanged }).catch(() => {});
      this.embeddedPdf?.setStale(!unchanged);
      this.syncStatusChromeVisibility(); this.pushPdfSyncMeta();
      this.syncActiveBufferMeta(false); this.updateTitleUi();
      if (this.isSingleWindowSplitVisible() && !this.embeddedPdf?.isInRevisionDiff()) {
        void this.syncEmbeddedPdfForCurrentDoc();
      }
      if (this.isDropboxDoc && this.dropboxWriteBack && !ev.wroteBack) {
        this.showToast(tr(this.lang, 'app.typesetSucceededButWrite'));
      }
      if (this.beamerCtrl?.isActive()) this.beamerCtrl.loadVerifiedPdf(ev.pdfPath).catch(() => {});
      if (this.pinnedRef?.isOpen()) {
        const match = this.pinnedRef.matchTheorem(this.articleStruct?.theorems ?? []);
        void this.pinnedRef.refreshAfterCompile(ev.pdfPath, match).catch(() => {});
      }
      if (this.statusMsgEl.getAttribute('role') !== 'alert') this.setStatus(l => tr(l,'ready'));
      if (this.settings.autoHideOutput) this.setDiagnosticsPanel(false);
      this.diagQuickFix?.hide();
      void this.refreshAuxGhostLabels(this.docGeneration);
    } else {
      const n = Math.max(1, errors.length);
      const errCount = errors.length;
      this.setStatus((l) => errCount ? tr(l, 'compileFailedN', { n: errCount }) : tr(l, 'compileFailed'), true);
      this.problemBtn.textContent = tr(this.lang, 'errorPill', { n: n > 99 ? '99+' : n });
      this.problemBtn.title = tr(this.lang, 'errorPillTitle', { n });
      this.problemBtn.style.display = ''; this.focusErrBtn.style.display = '';
      if (!this.focusMode) {
        if (errors.length > 0 && this.diagQuickFix) {
          this.fixVersion = unchanged ? cVer : -1;
          this.diagQuickFix.showErrors(errors);
          if (this.diagDrawerEl.classList.contains('visible')) this.renderDiagBody();
        } else if (this.diagDrawerEl.classList.contains('visible')) {
          this.renderDiagBody();
        }
      }
    }
    for (const r of this.compileDoneResolvers.splice(0)) r(ev);
  }

  private renderDiagBody(): void {
    const l = this.lang; this.diagBodyEl.innerHTML = '';
    if (this.diagTabMode === 'log') {
      const pre = document.createElement('pre'); pre.className = 'diag-raw-log'; pre.textContent = this.fullCompileLog || tr(l, 'diagNoLog');
      this.diagBodyEl.appendChild(pre); this.diagBodyEl.scrollTop = this.diagBodyEl.scrollHeight; return;
    }
    if (!this.diagnostics.length) { this.diagBodyEl.innerHTML = `<div style="padding:10px;color:var(--ink-muted);">${tr(l, 'diagEmpty')}</div>`; return; }
    for (const d of this.diagnostics) {
      const row = document.createElement('button'), hint = explainTexDiagnostic(d.message, l);
      row.className = 'diag-item';
      row.innerHTML = `<span class="${d.severity === 'error' ? 'diag-badge-err' : 'diag-badge-warn'}">${tr(l, d.severity === 'error' ? 'diagErr' : 'diagWarn')}</span><span class="diag-line">${d.line > 0 ? tr(l, 'diagLine', { n: d.line }) : '—'}</span><span class="diag-msg-col"><span>${escHtml(d.message)}</span>${hint ? `<span class="diag-hint-sub">${hint}</span>` : ''}</span>`;
      row.addEventListener('click', () => void this.jumpToDiagnostic(d));
      this.diagBodyEl.appendChild(row);
    }
  }

  private lastInverseId = 0;
  private registerRemoteInverse(id: number): boolean {
    // Whichever queue wins (visual notification or native navigation) retires the
    // old pulse once. A late notification must never erase the new one.
    if (id >= this.lastInverseId) return this.remoteSyncId === id;
    this.lastInverseId = this.remoteSyncId = id;
    ++this.forwardJump;
    this.pendingForwardLine = null;
    this.editor.highlightSyncLine(null);
    return true;
  }

  private inverseJump(line: number): void {
    ++this.forwardJump;
    if (this.scopedHeading && (line < this.scopedHeading.line || line > this.scopedHeading.endLine)) this.setSectionScope(null, false);
    this.editor.jumpToLine(line);
    if (!this.focusMode) this.editor.highlightSyncLine(line, 'inverse');
  }

  private forwardJump = 0;
  private syncVisuals?: BroadcastChannel;
  private pendingForwardLine: number | null = null;
  private remoteSyncId: number | null = null;

  private cancelSync(): void {
    ++this.forwardJump;
    this.editor.highlightSyncLine(null);
    this.embeddedPdf?.clearSyncBox();
    this.pendingForwardLine = null;
    if (this.remoteSyncId !== null) this.syncVisuals?.postMessage({ type: 'cancel', id: this.remoteSyncId });
    this.remoteSyncId = null;
  }

  async triggerForwardSync(opts?: {
    remembered?: boolean;
    texPath?: string;
    line?: number;
    col?: number;
    silent?: boolean;
    focusPdf?: boolean;
    source?: 'manual' | 'agent';
    clientName?: string;
    stillCurrent?: () => boolean;
  }): Promise<boolean> {
    this.cancelSync();
    if (!bridge.isNative || !this.currentFilePath || !this.currentPdfPath) {
      if (!opts?.silent) this.showToast(tr(this.lang, 'toastCompileFirst'));
      return false;
    }
    const jump = this.forwardJump, snapGen = this.docGeneration, snapFile = this.currentFilePath, snapPdf = this.currentPdfPath;
    const cur = this.editor.getCurrentLineCol();
    const line = opts?.line ?? cur.line, col = opts?.col ?? cur.col;
    const localLine = !opts?.texPath || mapKey(opts.texPath) === mapKey(snapFile);
    const current=()=>jump===this.forwardJump&&snapGen===this.docGeneration&&snapFile===this.currentFilePath&&
      snapPdf===this.currentPdfPath&&(!opts?.stillCurrent||opts.stillCurrent());
    const viewingSync = Boolean(this.syncedPdfPath && snapPdf.toLowerCase() === this.syncedPdfPath.toLowerCase());
    const primary = viewingSync ? snapPdf : (this.localBuiltPdfPath || snapPdf);
    const fallback = viewingSync ? this.localBuiltPdfPath : snapPdf;
    let res = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', { texPath: opts?.texPath || snapFile, pdfPath: primary, line, col });
    if (!current()) return false;
    if ((!res?.ok || !res.page) && fallback && fallback.toLowerCase() !== primary.toLowerCase()) {
      res = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', { texPath: opts?.texPath || snapFile, pdfPath: fallback, line, col });
      if (!current()) return false;
    }
    if (res.ok && res.page && res.page > 0 && Number.isFinite(res.x) && Number.isFinite(res.y)) {
      const fx = res.x!, fy = res.y!, fw = res.w ?? 0, fh = res.h ?? 14;
      if (IS_IPADOS && this.padChoice === 'source') {
        const reply = await bridge.invoke<{delivered:number}>('display.forward', {path:snapPdf, page:res.page,
          x:fx, y:fy, w:fw, h:fh}).catch(() => null);
        if (reply?.delivered) {
          if (localLine && !this.focusMode && jump === this.forwardJump) this.editor.highlightSyncLine(line, 'forward');
          return true;
        }
        if (!opts?.silent) this.showToast(tr(this.lang, 'app.openPdfScreenOn'));
        return false;
      }
      if (!opts?.remembered && opts?.source !== 'agent') this.rememberReading(false);
      await this.openSeparatePdfWindow(opts?.focusPdf !== false);
      if (!current()) return false;
      if (this.settings.windowLayoutMode === 'single') {
        if (!this.isSingleWindowSplitVisible()) return false;
        const emb = await this.ensureEmbeddedPdfPane();
        if (!current() || !this.isSingleWindowSplitVisible()) return false;
        if (!await emb.highlightSyncBox(res.page, fx, fy, fw, fh)) return false;
        if (!current()) return false;
      } else {
        if (this.syncVisuals) {
          this.remoteSyncId = jump;
          this.pendingForwardLine = localLine ? line : null;
        }
        await bridge.invoke('window.pdfForwardSync', {
          page: res.page,
          x: fx,
          y: fy,
          w: fw,
          h: fh,
          syncId: jump,
          ...(opts?.focusPdf !== undefined ? { focus: opts.focusPdf } : {}),
          ...(opts?.source ? { source: opts.source } : {}),
          ...(opts?.clientName ? { clientName: opts.clientName } : {}),
        });
        if (this.syncVisuals && !bridge.nativePreview) return jump === this.forwardJump;
      }
      if (localLine && !this.focusMode && jump === this.forwardJump && snapGen === this.docGeneration) this.editor.highlightSyncLine(line, 'forward');
      return true;
    }
    if (!opts?.silent) this.showToast(tr(this.lang, 'toastNoSyncPage'));
    return false;
  }

  // ---- Menus, Submenu Portal & Command Palette ----
  private ensureSubmenuPortal(): HTMLElement {
    if (this.submenuPortal?.isConnected) return this.submenuPortal;
    const el = document.createElement('div'); el.id = 'submenu-portal'; el.className = 'submenu-panel';
    el.addEventListener('mouseenter', () => { if (this.submenuCloseTimer !== null) { window.clearTimeout(this.submenuCloseTimer); this.submenuCloseTimer = null; } });
    el.addEventListener('mouseleave', () => this.scheduleCloseSubmenu());
    document.body.appendChild(el); return (this.submenuPortal = el);
  }
  private closeSubmenu(): void {
    if (this.submenuCloseTimer !== null) { window.clearTimeout(this.submenuCloseTimer); this.submenuCloseTimer = null; }
    const portal = this.submenuPortal;
    if (portal?.classList.contains('visible')) {
      portal.classList.remove('visible');
      afterSurfaceExit(portal, () => portal.replaceChildren());
    }
    this.activeSubmenuTrigger?.classList.remove('submenu-active'); this.activeSubmenuTrigger = null; this.activeSubmenu = null;
  }
  private scheduleCloseSubmenu(): void {
    if (this.submenuCloseTimer !== null) window.clearTimeout(this.submenuCloseTimer);
    this.submenuCloseTimer = window.setTimeout(() => { this.submenuCloseTimer = null; this.closeSubmenu(); }, 150);
  }
  private openSubmenuPortal(trigger: HTMLElement, children: HTMLElement[], alignRight: boolean): void {
    if (this.submenuCloseTimer !== null) { window.clearTimeout(this.submenuCloseTimer); this.submenuCloseTimer = null; }
    const portal = this.ensureSubmenuPortal();
    if (this.activeSubmenuTrigger && this.activeSubmenuTrigger !== trigger) this.activeSubmenuTrigger.classList.remove('submenu-active');
    this.activeSubmenuTrigger = trigger; trigger.classList.add('submenu-active');
    portal.replaceChildren(...children);
    portal.scrollTop = 0;
    portal.style.maxHeight = ''; portal.style.overflowY = ''; portal.classList.add('visible');
    const trRect = trigger.getBoundingClientRect(), popRect = this.mainMenuPopover.getBoundingClientRect();
    const sw = portal.offsetWidth || 256, sh = portal.offsetHeight || 220;
    let left = alignRight ? popRect.left - sw - 6 : popRect.right + 6;
    if (alignRight && left < 8) left = Math.min(window.innerWidth - sw - 8, popRect.right + 6);
    if (!alignRight && left + sw > window.innerWidth - 8) left = Math.max(8, popRect.left - sw - 6);
    const availH = Math.max(140, window.innerHeight - 16), usedH = Math.min(sh, availH);
    portal.style.setProperty('--submenu-offset', left < trRect.left ? '4px' : '-4px');
    portal.style.transformOrigin = (left < trRect.left ? 'right ' : 'left ') +
      Math.min(usedH, Math.max(15, trRect.top + trRect.height / 2 - Math.max(8, Math.min(window.innerHeight - usedH - 8, trRect.top - 6)))) + 'px';
    portal.style.left = `${Math.round(left)}px`;
    portal.style.top = `${Math.round(Math.max(8, Math.min(window.innerHeight - usedH - 8, trRect.top - 6)))}px`;
    if (sh > availH) { portal.style.maxHeight = `${availH}px`; portal.style.overflowY = 'auto'; }
    this.activeSubmenu = portal;
  }
  private closePopovers(restoreFocus = false): void {
    const had = Boolean(this.activePopover); this.closeSubmenu();
    if(this.activePopover?.querySelector('.lw-revision')){
      this.activePopover.replaceChildren();
      this.lastPopoverAnchor=null;
    }
    [this.projectPopover, this.scopePopover, this.enginePopover, this.mainMenuPopover, this.contextMenuPopover].forEach((p) => p.classList.remove('visible'));
    this.activePopover = null;
    if (restoreFocus && had && this.lastPopoverAnchor) { this.lastPopoverAnchor.focus(); this.lastPopoverAnchor = null; }
  }
  private placePopover(pop: HTMLElement, anchor: HTMLElement, alignRight = false): void {
    this.closePopovers(); this.lastPopoverAnchor = anchor;
    const r = anchor.getBoundingClientRect(); pop.style.maxHeight = ''; pop.style.overflowY = ''; pop.classList.add('visible');
    const pw = pop.offsetWidth || 220, ph = pop.offsetHeight || 220;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, alignRight ? r.right - pw : r.left));
    const spaceBelow = window.innerHeight - r.bottom - 8, openUp = spaceBelow < ph + 8 && r.top - 8 > spaceBelow;
    const availH = Math.max(120, openUp ? r.top - 14 : window.innerHeight - r.bottom - 14), usedH = Math.min(ph, availH);
    pop.style.left = `${left}px`; pop.style.top = `${openUp ? Math.max(8, r.top - usedH - 5) : Math.min(window.innerHeight - usedH - 8, r.bottom + 5)}px`;
    pop.style.transformOrigin = Math.min(pw, Math.max(0, r.left + r.width / 2 - left)) + 'px ' + (openUp ? 'bottom' : 'top');
    pop.style.setProperty('--pop-offset', openUp ? '5px' : '-5px');
    if (pop.id !== 'popover-menu') { pop.style.maxHeight = `${availH}px`; if (ph > availH) pop.style.overflowY = 'auto'; }
    this.activePopover = pop;
  }
  private mkMenuBtn(label: string, shortcut: string, fn: () => void, checked = false): HTMLButtonElement {
    const b = document.createElement('button'); b.className = `menu-item${checked ? ' active-check' : ''}`;
    const lbl = document.createElement('span'); lbl.textContent = label; b.appendChild(lbl);
    if (shortcut) b.insertAdjacentHTML('beforeend', renderShortcutKeycaps(shortcut));
    b.addEventListener('click', () => { this.closePopovers(); fn(); }); return b;
  }
  private mkSep(): HTMLDivElement { const d = document.createElement('div'); d.className = 'popover-sep'; return d; }
  private mkLabel(text: string): HTMLDivElement { const d = document.createElement('div'); d.className = 'popover-section-label'; d.textContent = text; return d; }

  private async openProjectPopover(anchor: HTMLElement): Promise<void> {
    const l = this.lang; this.projectPopover.innerHTML = '';
    this.projectPopover.append(this.mkMenuBtn(tr(l, 'menuNewBlank'), 'Ctrl+N', () => void this.newDocument(false)),
      this.mkMenuBtn(tr(l, 'menuOpenFile'), 'Ctrl+O', () => void this.openFileDialog()),
      ...(bridge.transport==='webview2' ? [
        this.mkMenuBtn(tr(l,'reader.open'),'',()=>void this.openReader()),
        this.mkMenuBtn(tr(l,this.writing?'live.resume':'live.title'),'Codex',()=>void this.startWriting())
      ] : []),
      this.mkMenuBtn(tr(l, 'palette.searchFilesOrCommands'), 'Ctrl+P', () => this.openCommandPalette('files')));
    if (this.currentFilePath) this.projectPopover.append(this.mkMenuBtn(tr(l, 'menuReveal'), '', () => bridge.invoke('file.revealInExplorer', { path: this.currentFilePath }).catch(() => {})));
    if (this.projectEntries.length) {
      this.projectPopover.append(this.mkSep(), this.mkLabel(tr(l, 'menuSameDir')));
      for (const e of this.projectEntries) if (!e.isDir) {
        const it = document.createElement('button'); it.className = `project-file-item${e.fullPath.toLowerCase() === this.currentFilePath.toLowerCase() ? ' current' : ''}`;
        it.textContent = e.relPath; it.addEventListener('click', () => { this.closePopovers(); void this.openFileByPath(e.fullPath); });
        this.projectPopover.append(it);
      }
    }
    this.placePopover(this.projectPopover, anchor, false);
  }

  private openScopePopover(anchor: HTMLElement): void {
    const l = this.lang; this.scopePopover.innerHTML = '';
    this.scopePopover.append(this.mkMenuBtn(tr(l, 'map.open'), IS_MACOS ? '⌥⌘G' : 'Ctrl+Alt+G', () => void this.openPaperMap()));
    if (desktopHost) this.scopePopover.append(this.mkMenuBtn(tr(l, 'map.flow.separate'), '', () => void this.separatePaperMap()));
    this.scopePopover.append(this.mkSep());
    this.scopePopover.append(this.mkMenuBtn(tr(l, 'fullDoc'), '', () => this.setSectionScope(null), !this.scopedHeading));
    const secs = this.cachedHeadings.filter((h) => !h.isPreamble);
    if (secs.length) {
      this.scopePopover.append(this.mkSep(), this.mkLabel(tr(l, 'menuScopeSection')));
      for (const h of secs) this.scopePopover.append(this.mkMenuBtn(h.title, '', () => this.setSectionScope(h), this.scopedHeading?.line === h.line));
    }
    this.placePopover(this.scopePopover, anchor, false);
  }

  private getMenuUiPrimitives(): MenuUiPrimitives {
    return {
      mkMenuBtn: (label, shortcut, fn, checked) => this.mkMenuBtn(label, shortcut, fn, checked),
      mkSep: () => this.mkSep(),
      mkLabel: (text) => this.mkLabel(text),
      openSubmenuPortal: (trigger, children, alignRight) => this.openSubmenuPortal(trigger, children, alignRight),
      scheduleCloseSubmenu: () => this.scheduleCloseSubmenu(),
      placePopover: (pop, anchor, alignRight) => this.placePopover(pop, anchor, alignRight),
      closePopovers: (restoreFocus) => this.closePopovers(restoreFocus),
    };
  }

  private getCommandHost(): CommandAppHost {
    return {
      settings: this.settings,
      lang: this.lang,
      isMac: IS_MACOS,
      isIpados: IS_IPADOS,
      supportsIpadSharing,
      focusMode: this.focusMode,
      isBeamerActive: Boolean(this.beamerCtrl?.isActive()),
      isSidebarVisible: this.isSidebarEffectivelyVisible(),
      isDropboxDoc: this.isDropboxDoc,
      hasLastExternalSync: Boolean(this.lastExternalSyncSnapshot),
      hasPendingReviewHunks: () => this.hasPendingReviewHunks(),
      isExtEnabled: (id) => this.isExtEnabled(id),
      isModalVisible: () => Boolean(document.querySelector('body > .modal-backdrop.visible')),
      isPaletteVisible: () => this.paletteBackdrop.classList.contains('visible'),
      isEditorComposing: () => Boolean(this.editor?.view?.composing),
      dismissPreviewIfActive: () => {
        if (this.previewPending || this.previewTimer || this.fragmentTimer || this.previewVisible) this.dismissPreview(false);
      },
      handleEscape: () => {
        if (document.querySelector('body > .modal-backdrop.visible')) return;
        if (this.yieldActiveAiPilot(5000, 'editor-esc')) return;
        if (this.paletteBackdrop.classList.contains('visible')) return this.closeCommandPalette();
        if (this.settingsModal?.isOpen()) return this.settingsModal.close();
        if (this.reviewBar?.hide()) return;
        if (this.findBar?.isOpen()) return this.findBar.close();
        if (this.collabDrawer?.isVisible()) return this.collabDrawer.close();
        if (this.agentDrawer?.dismissMenu()) return;
        if (this.agentDrawer?.isVisible()) return this.agentDrawer.close();
        if (this.activePopover) return this.closePopovers();
        if (this.diagQuickFix?.isVisible()) return this.diagQuickFix.hide();
        if (this.focusMode && this.focusBarVisible) return this.setFocusBarVisible(false);
      },
      toggleFocusBarVisible: () => this.setFocusBarVisible(!this.focusBarVisible),
      newDocument: () => void this.newDocument(false),
      openTemplates: () => void this.openTemplates(),
      openFileDialog: () => void this.openFileDialog(),
      openCommandPalette: (mode) => this.openCommandPalette(mode),
      runSlideAction: action => this.beamerCtrl?.runSlideAction(action),
      runClipboardAction: action => void this.runClipboardAction(action),
      saveCurrentFile: () => void this.saveCurrentFile(),
      saveFileAs: () => void this.saveFileAs(),
      closeBuffer: () => void this.closeBuffer(),
      cycleBuffer: (delta) => this.cycleBuffer(delta),
      openProjectFiles: () => void this.openProjectFiles(),
      openPaperTimeline: () => void this.openPaperTimeline(),
      openCollabDrawer: (tab, focusComment) => void this.openCollabDrawer(tab, focusComment),
      toggleCollabDrawer: () => void this.toggleCollabDrawer(),
      openAgentDrawer: (view) => void this.openAgentDrawer(view),
      toggleAgentDrawer: () => void this.toggleAgentDrawer(),
      createProjectAgentsMd: () => void this.ensureAgentDrawer().then((d) => d.createProjectAgentsMd()),
      openGitModal: () => void this.openGitModal(),
      openLatexDiff: (preset) => void this.openLatexDiff(preset),
      openLastExternalSyncReview: () => void this.openLastExternalSyncReview(),
      undo: () => this.editor.undo(),
      redo: () => this.editor.redo(),
      openFindOrPdfFind: (replace) => {
        if (!replace && (this.padReading() || (this.isSingleWindowSplitVisible() && this.embeddedPdfEl.contains(document.activeElement)))) {
          this.embeddedPdf?.openFindBar();
        } else {
          void this.openFindBar(replace);
        }
      },
      toggleComment: () => this.editor.toggleComment(),
      moveLineUp: () => this.editor.moveLineUp(),
      moveLineDown: () => this.editor.moveLineDown(),
      duplicateDown: () => this.editor.duplicateDown(),
      deleteLine: () => this.editor.deleteLine(),
      formatCurrentDocument: () => void this.formatCurrentDocument(),
      gotoDefinitionAtCursor: () => void this.gotoDefinitionAtCursor(),
      readingTravel: delta => this.readingTravel(delta),
      toggleMathMode: (toastOnMiss) => {
        if (!this.editor.toggleMathMode() && toastOnMiss) this.showToast(tr(this.lang, 'toastNoMathToToggle'));
      },
      cycleDelimiterSize: (delta) => {
        if (!this.editor.cycleDelimiterSize(delta).cycled) this.showToast(tr(this.lang, 'toastNoDelim'));
      },
      togglePreambleFold: () => this.editor.togglePreambleFold(),
      editObjectAtCursor: () => void this.editObjectAtCursor(),
      openBeamerOverlayWorkbench: () => void this.openBeamerOverlayWorkbench(),
      openSnippetManager: () => void this.openSnippetManager(),
      selectAll: () => this.editor.selectAll(),
      openBibliography: () => void this.openBibliography(),
      insertResearchObject: (kind) => this.editor.completion.insertResearchObject(kind),
      openTableEditor: () => void this.openTableEditor(),
      openFormulaEditor: () => void this.openFormulaEditor(),
      openFigureEditor: () => void this.openFigureEditor(),
      openTikzEditor: () => void this.openTikzEditor(),
      setWindowLayoutMode: (mode) => void this.setWindowLayoutMode(mode, true),
      toggleWindowLayoutMode: () => void this.setWindowLayoutMode(this.settings.windowLayoutMode === 'single' ? 'dual' : 'single', true),
      tileSideBySide: () => { this.layoutActionSeq++; bridge.invoke('window.sideBySide').catch(() => {}); },
      openIpadRemote: (quick) => void this.openIpadRemote(quick),
      toggleFocusMode: () => this.setFocusMode(!this.focusMode),
      toggleBeamerMode: () => void this.toggleBeamerMode(),
      toggleSidebar: () => this.toggleSidebar(),
      paperMapOpen: !!this.paperMap,
      togglePaperMap: () => this.paperMap || this.mapRequest ? this.closePaperMap() : void this.openPaperMap(),
      pinAtCursor: () => void this.pinAtCursor(),
      toggleBooleanEditorSetting: (k) => {
        this.settings[k] = !this.settings[k];
        this.saveSettings({ [k]: this.settings[k] } as Partial<AppSettings>);
        this.syncEditorSettings();
      },
      compileCurrentFile: () => void this.compileCurrentFile(),
      publishCurrentPdf: () => void this.publishCurrentPdf(),
      toggleSyncFolderMode: () => {
        if (!this.isDropboxDoc) { this.showToast(tr(this.lang, 'app.currentFolderIsNot')); return; }
        this.dropboxWriteBack = !this.dropboxWriteBack;
        this.saveSyncPolicyForCurrentDir({ mode: this.dropboxWriteBack ? 'auto-writeback' : 'local-only' });
        this.setCompileUi(this.isCompiling);
        this.syncStatusChromeVisibility();
        this.syncActiveBufferMeta(false);
        this.showToast(tr(this.lang, this.dropboxWriteBack ? 'engDropboxWriteBack' : 'engDropboxCache'));
      },
      toggleCustomSyncDir: () => void this.toggleCustomSyncDir(),
      checkConflictCopies: () => void this.checkConflictCopiesForActiveDoc(true),
      compileViaRemoteSsh: () => void this.compileViaRemoteSsh(),
      openRemoteCompileConfig: () => void this.openRemoteCompileConfig(),
      cleanCacheAndRebuild: () => void this.cleanCacheAndRebuild(),
      triggerForwardSync: () => void this.triggerForwardSync(),
      togglePointToCite: () => void this.togglePointToCiteFromEditor(),
      openPreflightCheck: () => void this.openPreflightCheck(),
      showDiagnosticsLog: () => { this.setDiagnosticsPanel(true); this.renderDiagBody(); },
      openEnvDiagnostics: () => void this.openEnvDiagnostics(),
      handlePdfButtonClick: () => void this.handlePdfButtonClick(),
      navigateReviewHunk: (delta) => void this.navigateReviewHunk(delta),
      resolveActiveReviewHunk: (action) => void this.resolveActiveReviewHunk(action),
      openOnboardingGuide: () => void this.openOnboardingGuide(),
      openSettings: (tab) => void this.openSettings(tab || 'general'),
      openAppearanceThemes: () => void this.openAppearanceThemes(),
      openSnippetPacks: () => void this.openSnippetPacks(),
      openWordCountModal: () => void this.openWordCountModal(),
      openPatchImport: () => void this.openPatchImport(),
      openLabelRefactor: () => void this.openLabelRefactor(),
      openProjectProfiles: () => void this.openProjectProfiles(),
      openSubmissionBundle: () => void this.openSubmissionBundle(),
      openCustomCommands: () => void this.openCustomCommands(),
      runCustomCommand: (cmd) => void this.runCustomCommand(cmd),
    };
  }

  private openEnginePopover(anchor: HTMLElement): void {
    const l = this.lang;
    renderEnginePopover(this.enginePopover, anchor, {
      lang: l,
      preferredEngine: this.settings.preferredEngine,
      currentFilePath: this.currentFilePath,
      docDir: this.getDocDir(),
      isDropboxDoc: this.isDropboxDoc,
      dropboxWriteBack: this.dropboxWriteBack,
      remoteCompileEnabled: this.isExtEnabled('remoteCompile'),
      onSelectEngine: (eng) => {
        this.settings.preferredEngine = eng;
        this.statusEngineBtn.textContent = formatEngineLabel(eng, l);
        this.saveSettings({ preferredEngine: eng });
      },
      onSetSyncPolicy: (patch) => {
        if (patch.mode) this.dropboxWriteBack = patch.mode === 'auto-writeback';
        this.saveSyncPolicyForCurrentDir(patch);
        this.setCompileUi(this.isCompiling);
        this.syncStatusChromeVisibility();
        this.syncActiveBufferMeta(false);
      },
      onToggleCustomSyncDir: () => void this.toggleCustomSyncDir(),
      onRemoteCompile: () => void this.compileViaRemoteSsh(),
      onCleanRebuild: () => void this.cleanCacheAndRebuild(),
      onShowLog: () => { this.setDiagnosticsPanel(true); this.renderDiagBody(); },
      onEnvDiag: () => void this.openEnvDiagnostics(),
    }, this.getMenuUiPrimitives());
  }

  private openMagicEnginePopover(anchor: HTMLElement): void {
    this.enginePopover.innerHTML = '';
    for (const id of ['xelatex', 'pdflatex', 'lualatex', 'latexmk'] as const) {
      this.enginePopover.append(this.mkMenuBtn(`% !TEX program = ${id}`, '', () => {
        this.editor.updateMagicComment('program', id); this.settings.preferredEngine = id;
        this.statusEngineBtn.textContent = formatEngineLabel(id, this.lang); this.saveSettings({ preferredEngine: id });
        this.showToast(tr(this.lang, 'toastMagicUpdated', { key: 'program', val: id }));
      }));
    }
    this.placePopover(this.enginePopover, anchor, false);
  }

  private openMainMenu(anchor: HTMLElement, alignRight: boolean): void {
    renderMainMenuPopover(this.mainMenuPopover, anchor, alignRight, this.getCommandHost(), this.getMenuUiPrimitives());
  }

  private async runClipboardAction(action: 'copy' | 'cut' | 'paste'): Promise<void> {
    this.editor.focus();
    if (action !== 'paste') { document.execCommand(action); return; }
    const view = this.editor.view, { doc, selection } = view.state, generation = this.docGeneration;
    const current = () => generation === this.docGeneration && doc === view.state.doc && selection.eq(view.state.selection) && view.hasFocus;
    let text: string;
    try { text = await navigator.clipboard.readText(); }
    catch {
      if (current()) document.execCommand('paste');
      return;
    }
    if (!current()) return this.showToast(tr(this.lang, 'menus.clipboardChanged'));
    if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
  }

  public openContextMenu(x: number, y: number): void {
    const hasSel = !this.editor.view.state.selection.main.empty;
    const { line } = this.editor.getCurrentLineCol();
    const thmAtCur = this.articleStruct?.theorems.find((t) => (!t.filePath || t.filePath.toLowerCase() === this.currentFilePath.toLowerCase()) && line >= t.startLine && line <= t.endLine) || null;
    const menuTarget = this.visualGuard();
    const env = this.detectCursorVisualEnv();
    const mathAtCur = findMathAtCursorInDoc(this.editor.view.state.doc, this.editor.view.state.selection.main.head);
    renderContextMenuPopover(this.contextMenuPopover, {
      host: this.getCommandHost(),
      x, y,
      lang: this.lang,
      isIpados: IS_IPADOS,
      hasSelection: hasSel,
      hasPdf: Boolean(this.currentPdfPath),
      hasTheoremAtCursor: Boolean(thmAtCur),
      visualEnvKind: env?.kind ?? null,
      hasMathAtCursor: Boolean(mathAtCur),
      onForwardSync: () => void this.triggerForwardSync(),
      onPinTheorem: () => { if (thmAtCur) void this.pinTheoremObject(thmAtCur); },
      onEditVisualEnv: () => {
        if (!env || !menuTarget()) return;
        if (env.kind === 'tikz') void this.openTikzEditor(env.span);
        else if (env.kind === 'table') void this.openTableEditor(env.span);
        else if (env.kind === 'figure') void this.openFigureEditor(env.span);
        else void this.openFormulaEditor(env.span);
      },
      onToggleMathMode: () => { this.editor.toggleMathMode(); },
      onCopy: () => void this.runClipboardAction('copy'),
      onCut: () => void this.runClipboardAction('cut'),
      onPaste: () => void this.runClipboardAction('paste'),
      onAddComment: () => void this.openCollabDrawer('comments', true),
      onAskAi: () => void this.openAgentDrawer('assist'),
      onGotoDef: () => void this.gotoDefinitionAtCursor(),
      onFormatDoc: () => void this.formatCurrentDocument(),
      onToggleComment: () => this.editor.toggleComment(),
      onSelectAll: () => this.editor.selectAll(),
      onCommandPalette: () => this.openCommandPalette('commands'),
    }, this.getMenuUiPrimitives());
    this.activePopover = this.contextMenuPopover;
  }

  private handleContextChipAction(kind: ContextActionKind): void {
    if (kind === 'theorem') void this.pinAtCursor(); else if (kind === 'math-toggle') this.editor.toggleMathMode(); else void this.editObjectAtCursor();
  }

  private async openIpadRemote(quick = false): Promise<void> {
    const { openIpadRemote } = await import('./ui/ipadRemote');
    await openIpadRemote(this.lang === 'en', this.currentFilePath || '', this.isDropboxDoc && !this.dropboxWriteBack,
      file => this.openBuffers.some(buf => buf.filePath?.toLowerCase() === file.toLowerCase() && this.isBufferDirty(buf)), quick);
  }

  private writing?: import('./features/agent/liveWriting').WritingSession;
  private writingTools?: typeof import('./features/agent/liveWriting');
  private async revisitWriting(action:'withdraw'|'locate'|'pdf'|'proof', expected:object){
    const view=this.editor.view, tools=this.writingTools, entry=tools?.lastWriting(view);
    if(!tools||!entry||entry!==expected||this.writing||!this.canEditSource()||
       view.compositionStarted||this.externalSyncLock||this.pendingExternalRecheck||this.externalRetryTimer){
      this.showToast(tr(this.lang,'live.stale'));return;
    }
    if(action==='withdraw'){
      if(!tools.withdrawWriting(view))this.showToast(tr(this.lang,'live.stale'));
      else view.focus();
      return;
    }
    if(action==='locate'){
      view.dispatch({selection:{anchor:entry.from,head:entry.to},
        effects:EditorView.scrollIntoView(entry.from,{y:'center'})});
      view.focus();return;
    }
    const gen=this.docGeneration, path=this.currentFilePath, tab=this.activeBufferId;
    const stillCurrent=()=>gen===this.docGeneration&&tab===this.activeBufferId&&path===this.currentFilePath&&
      view===this.editor.view&&tools.lastWriting(view)===entry&&!this.dirtySinceCompile&&
      !this.isCompiling&&!!this.currentPdfPath&&!(this.pendingPublish&&this.followSyncPdf)&&
      !this.writing&&!this.externalSyncLock&&!this.dirtyExtState&&!this.activeConflictBanner;
    if(action==='proof'&&!this.isCompiling&&(this.dirtySinceCompile||!this.currentPdfPath)){
      const result=await this.compileCurrentFile(false);
      if(!result?.ok||result.cancelled)return;
    }
    if(!stillCurrent()){
      this.showToast(tr(this.lang,'toastCompileFirst'));return;
    }
    const line=view.state.doc.lineAt(entry.from);
    return this.triggerForwardSync({line:line.number,col:entry.from-line.from,source:'manual',focusPdf:true,stillCurrent});
  }
  private writingSeq = 0;
  private endWriting(): void {
    this.writingSeq++;
    this.writing?.();
    this.writing = undefined;
  }
  private openRevision(anchor:HTMLElement){
    const view=this.editor.view, tools=this.writingTools;
    const entry=tools?.lastWriting(view), part=tools?.writingPart(view,Number(anchor.dataset.lwPart));
    if(!entry||!part||!anchor.isConnected)return;
    this.closePopovers();
    const menu=this.scopePopover, body=document.createElement('div');
    body.className='lw-revision';
    for(const [key,fragment] of [['live.before',part.before],['live.after',part.after]] as const){
      if(!fragment.length)continue;
      const sample=document.createElement('pre');
      sample.textContent=fragment.sliceString(0,512)+(fragment.length>512?'…':'');
      body.append(this.mkLabel(tr(this.lang,key)),sample);
    }
    if(entry.usage){
      const {input,cached,output}=entry.usage, usage=document.createElement('details');
      const title=document.createElement('summary');
      title.textContent=tr(this.lang,'live.lastUsage')+' · Tokens';
      usage.append(title);
      for(const [label,value] of [['live.tokenIn',input],['live.tokenCache',cached],['live.tokenOut',output]] as const)
        usage.append(this.mkLabel(tr(this.lang,label)+' '+value.toLocaleString()));
      body.append(usage);
    }
    menu.replaceChildren(body);
    if(entry.block)menu.append(this.mkMenuBtn(tr(this.lang,'live.revise'),'',()=>this.refineWriting(entry)));
    menu.append(this.mkMenuBtn(tr(this.lang,'live.revert'),'',()=>void this.revisitWriting('withdraw',entry)));
    this.placePopover(menu,anchor);
  }
  private refineWriting(expected:object){
    const view=this.editor.view,entry=this.writingTools?.lastWriting(view);
    if(this.writing||!entry?.block||entry!==expected||view.compositionStarted||!this.canEditSource()||
       this.externalSyncLock||this.pendingExternalRecheck||this.externalRetryTimer){
      this.showToast(tr(this.lang,'live.stale'));return;
    }
    const {from,to}=entry.block;
    view.dispatch({selection:{anchor:from,head:to},effects:EditorView.scrollIntoView(from,{y:'nearest'})});
    if(view.state.selection.main.from===from&&view.state.selection.main.to===to)
      void this.startWriting({attach:true,previous:entry.request});
  }
  private async startWriting(intent:import('./features/agent/liveWriting').WritingIntent={}): Promise<void> {
    const view=this.editor.view;
    if(view.compositionStarted)return;
    if(this.writing){this.writing.resume();return;}
    this.endWriting();
    const seq=this.writingSeq, gen=this.docGeneration, tab=this.activeBufferId;
    const path=this.currentFilePath, initial=view.state;
    const valid=()=>seq===this.writingSeq && gen===this.docGeneration && tab===this.activeBufferId &&
      this.currentFilePath===path && this.editor.view===view && !view.state.readOnly &&
      !this.editor.isSuggestingMode() && !this.dirtyExtState && !this.activeConflictBanner;
    const {openWriting}=this.writingTools=await import('./features/agent/liveWriting');
    if(seq!==this.writingSeq||view.compositionStarted)return;
    if (!valid() || initial.doc!==view.state.doc || !initial.selection.eq(view.state.selection)) {
      this.showToast(tr(this.lang,'live.stale'));return;
    }
    this.writing=openWriting({...intent,view,lang:this.lang,valid,
      canCommit:()=>!this.externalSyncLock&&!this.pendingExternalRecheck&&!this.externalRetryTimer,
      released:()=>{if(seq===this.writingSeq)this.writing=undefined;},
      notify:s=>this.showToast(s)});
  }
  private async openReader(path=''):Promise<boolean>{
    const ok=await bridge.invoke<boolean>('reader.open',{path}).catch(()=>false);
    if(!ok)this.showToast(tr(this.lang,'reader.failure'));
    return ok;
  }
  private getCommands(): CommandItem[] {
    const items = buildPaletteCommands(this.getCommandHost());
    if (bridge.transport==='webview2') items.unshift(
      {id:'live-writing',label:tr(this.lang,this.writing?'live.resume':'live.title'),detail:'Codex',keywords:'live writing codex',run:()=>void this.startWriting()},
      {id:'reader-open',label:tr(this.lang,'reader.open'),detail:'PDF',keywords:'reader open pdf',run:()=>void this.openReader()});
    const entry=!this.writing&&this.writingTools?.lastWriting(this.editor.view);
    if(bridge.transport==='webview2'&&!this.writing&&this.canEditSource())
      items.push({id:'live-paste',label:tr(this.lang,'live.paste'),keywords:'local paste compare review LaTeX',
        run:()=>void this.startWriting({local:true})});
    if(entry&&entry.block)items.push({id:'live-refine',label:tr(this.lang,'live.refine'),detail:'Codex',
      keywords:'live writing revise continue',run:()=>this.refineWriting(entry)});
    if(entry)for(const action of ['locate',this.dirtySinceCompile||!this.currentPdfPath?'proof':'pdf','withdraw'] as const){
      if((action==='proof'||action==='pdf')&&(!this.currentFilePath||this.isCompiling))continue;
      items.push({id:'live-'+action,label:tr(this.lang,`live.${action}`),detail:'Codex',
        keywords:'live writing codex '+action,run:()=>void this.revisitWriting(action,entry)});
    }
    const tab = this.openBuffers.find(b => b.id === this.activeBufferId);
    if (!tab || !this.currentFilePath) return items;
    const doc = this.editor.view.state.doc;
    const active = this.currentFilePath;
    const roots = this.siblingRoots(active);
    const hint = magicRootPath(active, doc.sliceString(0, Math.min(doc.length, 8192)));
    const valid = () => this.activeBufferId === tab.id && this.currentFilePath === active && this.editor.view.state.doc === doc;
    if (hint && mapKey(hint) !== mapKey(this.paperRoot()) && !roots.some(r => mapKey(r) === mapKey(hint))) {
      items.unshift({ id: 'openMagicRoot', label: tr(this.lang, 'map.openMaster'), detail: hint, keywords: 'root',
        run: () => { if (valid()) void this.openFileByPath(hint); } });
    }
    if (roots.length > 1) for (const root of roots) {
      items.unshift({ id: 'root:' + root, label: tr(this.lang, 'map.chooseMaster'), detail: root, keywords: 'root',
        run: () => {
          if (!valid() || !this.siblingRoots(active).includes(root)) return;
          this.mapParent = { path: active, root };
          this.clearExternalCaches();
          this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
          void this.refreshArticleAndSymbols();
        } });
    }
    if (this.articleStruct?.coverage?.excludedFiles.length || tab.mapScope === 'compile' ||
        doc.sliceString(0, 32768).includes('\\includeonly')) {
      const scope = tab.mapScope === 'compile' ? 'project' : 'compile';
      items.unshift({ id: 'mapProjectScope', label: tr(this.lang, scope === 'compile' ? 'map.compiledScope' : 'map.projectScope'),
        detail: '', keywords: 'Paper Map includeonly',
        run: () => {
          if (!valid()) return;
          tab.mapScope = scope;
          if (this.paperMap || this.mapCompanion) { this.paperMap?.invalidate(); this.mapCompanion?.invalidate(); }
          else void this.openPaperMap();
        } });
    }
    return items;
  }

  private getFileSwitchItems(): CommandItem[] {
    const seen = new Set<string>(), items: CommandItem[] = [];
    const curL = tr(this.lang, 'app.current'), openL = tr(this.lang, 'tabOpenBadge');
    const dirs = bufferDirectories(this.openBuffers);
    for (const b of this.openBuffers) {
      const { base, dirPrefix } = this.getBufferDisplayName(b, dirs); seen.add(b.filePath ? b.filePath.toLowerCase() : `buf:${b.id}`);
      items.push({ id: `open:${b.id}`, label: `${dirPrefix}${base}${this.isBufferDirty(b) ? ' *' : ''}`, detail: b.id === this.activeBufferId ? curL : openL, keywords: `${base} ${b.filePath}`, run: () => void this.switchToBuffer(b.id) });
    }
    for (const e of this.projectEntries) if (!e.isDir && !seen.has(e.fullPath.toLowerCase())) {
      seen.add(e.fullPath.toLowerCase());
      items.push({ id: `proj:${e.fullPath.toLowerCase()}`, label: e.relPath, detail: '', keywords: `${e.name} ${e.relPath}`, run: () => void this.openFileByPath(e.fullPath) });
    }
    for (const rec of this.settings.recentFiles || []) {
      const k = rec.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
      const parts = rec.split(/[\\/]/), name = parts.pop() || rec;
      items.push({ id: `rec:${k}`, label: name, detail: parts.slice(-2).join(' / '), keywords: `${name} ${rec}`, run: () => void this.openFileByPath(rec) });
    }
    return items;
  }

  public openCommandPalette(mode: 'commands' | 'files' = 'commands'): void {
    this.closePopovers();
    const files = this.getFileSwitchItems(), commands = this.getCommands();
    this.paletteInput.placeholder = tr(this.lang, 'palette.searchFilesOrCommands');
    this.paletteInput.setAttribute('aria-label', this.paletteInput.placeholder);
    this.paletteResults.open(mode === 'files' ? [...files, ...commands] : [...commands, ...files], tr(this.lang, 'palette.empty'));
    this.paletteBackdrop.classList.add('visible'); this.paletteInput.focus();
  }
  private async showMenuChoices(row: HTMLElement, x?: number, y?: number): Promise<void> {
    const cmd = COMMAND_BY_ID.get(row.dataset.command!);
    if (!cmd) return;
    this.paletteMenu?.abort();
    const request = this.paletteMenu = new AbortController();
    request.signal.addEventListener('abort', () => { this.paletteMenu = undefined; }, { once: true });
    const { openMenuChoices } = await import('./ui/menuChoices');
    if (request.signal.aborted || !row.isConnected) return;
    openMenuChoices(request, row, x, y, cmd, this.lang, this.settings.menuVisibility, menuVisibility => {
      this.settings.menuVisibility = menuVisibility;
      this.saveSettings({ menuVisibility });
    }, this.paletteInput);
  }

  public closeCommandPalette(): void {
    this.paletteMenu?.abort();
    this.paletteBackdrop.classList.remove('visible');
    this.paletteResults.close();
    this.editor.focus();
  }

  private agentRunning = false;
  private aiBusy = false;
  private mcpBusy = false;
  private paintAgentState(): void {
    this.agentTopBtn.dataset.aiState = (this.aiBusy || this.mcpBusy) ? 'busy' : this.agentRunning ? 'connected' : 'idle';
  }

  public yieldActiveAiPilot(cooldownMs = 5000, reason = 'editor-esc'): boolean {
    if (!this.agentActivity?.getState().active) return false;
    this.agentOptics?.clearImmediate();
    this.embeddedPdf?.clearAiInspection();
    this.agentActivity.yieldNow({ cooldownMs, reason });
    return true;
  }

  public fireInverseDefectBeamForLine(line: number): void {
    if (this.focusMode || !this.editor) return;
    const coords = this.editor.getLineVisualCoords(line);
    if (!coords) return;
    const editorHost = document.getElementById('editor-host');
    if (!editorHost) return;
    fireInverseAgentBeam({
      editorHost,
      splitResizer: document.getElementById('split-resizer'),
      lineTop: (coords.top + coords.bottom) / 2,
    });
  }

  public driveVerifyAgentActivity(ev: AiPilotActivityEvent): void {
    this.localAgentBridge?.handleActivitySignal(ev);
    this.agentActivity?.onActivity(ev);
    this.embeddedPdf?.handleAgentActivity(ev);
    if (ev.pdf?.action === 'answer' && typeof ev.line === 'number') {
      this.fireInverseDefectBeamForLine(ev.line);
    }
  }

  private readonly connectionHost: ConnectionHost = {
    getLang: () => this.lang,
    showToast: msg => this.showToast(msg),
    onStatus: status => {
      this.agentRunning = !!(status.enabled && status.running);
      this.paintAgentState();
      this.settings.localAgentEnabled = !!status.enabled;
      this.settings.localAgentAllowAutoWrite = !!status.allowAutoWrite;
      this.localAgentBridge?.syncControlState({ paused: status.paused, controlEpoch: status.controlEpoch });
      if (status.paused === false && this.agentActivity?.getState().paused) {
        this.agentActivity.onActivity({
          controlEpoch: typeof status.controlEpoch === 'number' ? status.controlEpoch : 0,
          stage: 'resumed',
        });
      }
    },
    apply: async options => {
      if (!isLocalAgentDesktopTransport() || IS_IPADOS || window.__TEXLINE_STORE__) return null;
      try {
        const status = await bridge.invoke<LocalAgentStatusPayload>('localAgent.setEnabled', {
          enabled: options.localAgentEnabled,
          ...(options.localAgentAllowAutoWrite === undefined ? {} : { allowAutoWrite: options.localAgentAllowAutoWrite }),
        });
        if (!status || typeof status.enabled !== 'boolean') return null;
        this.connectionHost.onStatus(status);
        this.saveSettings({ localAgentEnabled: status.enabled, localAgentAllowAutoWrite: !!status.allowAutoWrite });
        this.localAgentBridge?.syncWorkspaceToNative(true);
        if (status.error) this.showToast(status.error);
        return status;
      } catch (error) {
        this.showToast(String(error));
        return null;
      }
    },
  };

  private getLivePaperSample(): string {
    const doc = this.editor.view.state.doc;
    const start = doc.line(Math.min(doc.lines, this.activeHeading?.line || 1)).from;
    let excerpt = doc.sliceString(start, Math.min(doc.length, start + 16384));
    const bodyIdx = excerpt.indexOf('\\begin{document}');
    if (bodyIdx >= 0) excerpt = excerpt.slice(bodyIdx + '\\begin{document}'.length);
    const lines = excerpt.split('\n').map(line => line.trim()).filter(line =>
      line && !line.startsWith('%') && !/^\\(?:documentclass|usepackage|begin\{document\}|end\{document\})\b/.test(line)
    );
    const heading = lines.find(line => /^\\(?:chapter|(?:sub)*section|title)\b/.test(line));
    const math = lines.find(line => line !== heading && /\$|\\(?:\[|\(|frac|sum|int|begin\{(?:align|equation))/.test(line));
    const prose = lines.find(line => line !== heading && line !== math && !/^\\(?:begin|end)\{/.test(line));
    return [heading, math, prose].filter(Boolean).slice(0, 3).join('\n') || lines.slice(0, 3).join('\n');
  }

  public async openSettings(tab: SettingsTabId = 'general'): Promise<void> {
    this.closePopovers();
    if (!this.settingsModal) {
      const { SettingsModalController } = await import('./ui/settingsModal');
      this.settingsModal = new SettingsModalController(
        document.getElementById('settings-backdrop')!,
        (_next, patch) => {
          const patchKeys = Object.keys(patch) as (keyof AppSettings)[];
          if (!patchKeys.length) return;
          const prevLang = this.settings.language;
          const prevAutoSlides = this.settings.autoDetectSlides;
          const prevLayout = this.settings.windowLayoutMode || 'dual';
          Object.assign(this.settings, patch);
          if (patch.localTimeline === false || patch.rememberWorkspaceLayout === false || prevLang !== this.settings.language) this.dismissStage();
          if ('liveTexPreview' in patch || 'preferredEngine' in patch || 'pdfPaperColor' in patch || 'trialXeTeX' in patch) {
            this.dismissPreview(true);
            this.scheduleLivePreview();
          }
          this.applySettingsToDom();
          this.syncEditorSettings();
          if ('autoFoldPreamble' in patch && !this.beamerCtrl?.isActive()) this.editor.setPreambleFolded(this.settings.autoFoldPreamble);
          if (this.settings.language !== prevLang) this.applyLanguageUi();
          if (patch.windowLayoutMode && patch.windowLayoutMode !== prevLayout) {
            if (patch.windowLayoutMode === 'single') patch.singleWindowPdfVisible = this.settings.singleWindowPdfVisible;
            void this.setWindowLayoutMode(patch.windowLayoutMode, false, prevLayout);
          }
          if (this.settings.autoDetectSlides !== prevAutoSlides && this.editor) {
            const isB = isBeamerText(this.editor.getText());
            if (this.settings.autoDetectSlides && isB && !this.focusMode && !this.beamerCtrl?.isActive()) {
              this.beamerAutoEntered = true;
              void this.setBeamerMode(true);
            } else if (!this.settings.autoDetectSlides && this.beamerAutoEntered && this.beamerCtrl?.isActive()) {
              this.beamerAutoEntered = false;
              void this.setBeamerMode(false);
            }
          }
          this.saveSettings(patch);
        },
        () => this.editor.focus(),
        () => void this.openSnippetManager(),
        (extId) => void this.openExtensionConfig(extId),
        this.connectionHost,
        () => this.getLivePaperSample(),
        async () => {
          this.dismissStage();
          const clear = this.historyTail.then(async () => {
            const { timelineStore } = await import('./features/collaboration/timelineStore');
            await timelineStore.deleteAll();
          });
          this.historyTail = clear.catch(() => {});
          return clear;
        },
        this.trialAvailable,
      );
    }
    this.settingsModal.open(this.settings, tab);
  }
  public closeSettings(): void { this.settingsModal?.close(); }

  private async openExtensionConfig(extId: string): Promise<void> {
    if (extId === 'appearanceThemes') await this.openAppearanceThemes();
    else if (extId === 'snippetPacks') await this.openSnippetPacks();
    else if (extId === 'customCommands') await this.openCustomCommands();
    else if (extId === 'remoteCompile') await this.openRemoteCompileConfig();
    else if (extId === 'projectProfiles') await this.openProjectProfiles();
    else if (extId === 'patchImport') await this.openPatchImport();
    else if (extId === 'submissionBundle') await this.openSubmissionBundle();
  }

  public async openAppearanceThemes(): Promise<void> {
    const { openAppearanceThemesModal } = await import('./features/extensions/appearanceThemes');
    openAppearanceThemesModal({
      lang: this.lang,
      settings: this.settings,
      shellEl: this.shellEl,
      onSave: (patch) => {
        Object.assign(this.settings, patch);
        if (patch.enabledExtensions) this.settings.enabledExtensions = { ...patch.enabledExtensions };
        this.applySettingsToDom();
        this.saveSettings(patch);
      },
      onToast: (m) => this.showToast(m),
    });
  }

  public async openSnippetPacks(): Promise<void> {
    const { openSnippetPacksModal } = await import('./features/extensions/snippetPacks');
    openSnippetPacksModal({
      lang: this.lang,
      docDir: this.getDocDir(),
      completionMode: this.settings.completionMode,
      onEnableManualCompletion: () => {
        this.settings.completionMode = 'manual';
        this.editor.setCompletionMode('manual');
        this.saveSettings({ completionMode: 'manual' });
        this.showToast(tr(this.lang, 'app.switchedCompletionToManual'));
      },
      onChanged: () => { void this.syncSnippetPacksForActiveDoc(); },
      onToast: (m) => this.showToast(m),
    });
  }

  public async openWordCountModal(): Promise<void> {
    const { openWordCountModal } = await import('./features/extensions/wordCount');
    openWordCountModal(this.editor.getText(), this.lang);
  }

  public async openPatchImport(): Promise<void> {
    const { openPatchImportModal } = await import('./features/extensions/patchImport');
    const origBufId = this.activeBufferId, origGen = this.docGeneration;
    openPatchImportModal({
      lang: this.lang,
      activeFileRelOrName: this.currentFilePath || this.getDocRelPath(),
      getDocVersion: () => this.editor.getDocVersion(),
      getDocText: () => this.editor.getText(),
      onPickPatchFile: async () => {
        if (!bridge.isNative) return null;
        const picked = await bridge.invoke<{ path?: string }>('file.openDialog').catch(() => null);
        if (!picked?.path) return null;
        const rd = await bridge.invoke<{ content?: string }>('file.read', { path: picked.path }).catch(() => null);
        return rd?.content ?? null;
      },
      onRoutePatches: async (patches, expectedVersion) => {
        const drawer = await this.ensureCollabDrawer();
        if (this.activeBufferId !== origBufId || this.docGeneration !== origGen || this.editor.getDocVersion() !== expectedVersion) {
          this.showToast(tr(this.lang, 'app.documentChangedDuringPatch'));
          return false;
        }
        const res = await drawer.addBatchSuggestions(patches, 'agent', { id: 'patch-import', display: tr(this.lang, 'app.patch') });
        if (!res.ok) { this.showToast(res.error || tr(this.lang, 'review.sourceTextChanged')); return false; }
        if (this.docGeneration !== origGen || this.activeBufferId !== origBufId) return false;
        this.showToast(tr(this.lang, 'app.importedPatchHunkS', { count: res.count }));
        if (res.count > 8) await this.openCollabDrawer('changes');
        return true;
      },
    });
  }

  private async renameOutlineSection(h: OutlineHeading) {
    const { doc } = this.editor.view.state;
    const stale = () => this.showToast(tr(this.lang, 'app.documentChangedWhileCommand'));
    if (!Number.isInteger(h.line) || h.line < 1 || h.line > doc.lines ||
        (this.articleStruct?.sections.length && this.lastAnalysis?.doc !== doc)) return stale();
    const guard = this.visualGuard(), path = this.currentFilePath, hash = this.lastKnownSha256;
    const current = () => guard() && hash === this.lastKnownSha256 && !this.saveInFlight;
    const version = this.editor.getDocVersion();
    const { editSectionTitle } = await import('./features/extensions/sectionTitle');
    const { diskMatches } = await import('./features/extensions/sourceRewrite');
    if (!current()) return stale();
    const opened = editSectionTitle(doc.toString(), doc.line(h.line).from, h.cmd, async (edits, live) =>
      await diskMatches(path, hash, current) && live() && current() && this.editor.applyBatchEditsAtomic(edits, version));
    if (!opened) this.showToast(tr(this.lang, 'sourceEdit.invalid'));
  }

  public async openLabelRefactor(): Promise<void> {
    if (!this.currentFilePath) { this.showToast(tr(this.lang, 'app.saveFileFirst')); return; }
    const host = this.refactorHost();
    const current = this.visualGuard();
    const { openLabelRefactorModal } = await import('./features/extensions/labelDialog');
    if (!current() || !host.current()) { this.showToast(tr(this.lang, 'app.activeDocumentChangedSince')); return; }
    openLabelRefactorModal(host);
  }

  public async openProjectProfiles(): Promise<void> {
    if (!this.currentFilePath) { this.showToast(tr(this.lang, 'app.saveFileFirst')); return; }
    const { openProjectProfilesModal, resolveProfileRootPath } = await import('./features/extensions/projectProfiles');
    const docDir = this.getDocDir();
    const curProf = this.projectProfilesByDir.get(docDir.toLowerCase()) ?? null;
    openProjectProfilesModal({
      lang: this.lang,
      docDir,
      activeRelFile: this.getDocRelPath(),
      currentEngine: this.settings.preferredEngine,
      activeProfileName: curProf?.name || '',
      onActivateProfile: (prof) => {
        this.projectProfilesByDir.set(docDir.toLowerCase(), { name: prof.name, rootPath: resolveProfileRootPath(docDir, prof.root), engine: prof.engine });
        this.showToast(tr(this.lang, 'app.activeProfile', { name: prof.name }));
      },
    });
  }

  public async openCustomCommands(): Promise<void> {
    const { openCustomCommandsModal } = await import('./features/extensions/customCommandsModal');
    openCustomCommandsModal({
      lang: this.lang,
      commands: this.settings.customCommands || [],
      onSave: (next) => {
        this.settings.customCommands = next;
        this.saveSettings({ customCommands: next });
        this.showToast(tr(this.lang, 'app.savedCustomCommands'));
      },
      onRunNow: (spec) => this.runCustomCommand(spec),
    });
  }

  public async runCustomCommand(spec: CustomCommandSpec): Promise<boolean> {
    if (!this.isExtEnabled('customCommands')) {
      this.showToast(tr(this.lang, 'app.customCommandsExtensionIs'));
      return false;
    }
    const guard = this.visualGuard(), path = this.currentFilePath, hash = this.lastKnownSha256;
    const version = this.editor.getDocVersion(), { selection, doc } = this.editor.view.state;
    const scope = spec.scope, sel = selection.main;
    const docDir = this.getDocDir();
    const { runCustomCommandSpec } = await import('./features/extensions/customCommandsModal');
    const { diskMatches, sourceRewrites } = await import('./features/extensions/sourceRewrite');
    const current = () => guard() && this.lastKnownSha256 === hash && !this.saveInFlight &&
      (scope !== 'selection' || this.editor.view.state.selection.eq(selection));
    const stale = () => { this.showToast(tr(this.lang, 'app.documentChangedWhileCommand')); return false; };
    if (!current()) return stale();
    const docText = scope === 'document' ? doc.toString() : '';
    const selectionText = scope === 'selection' ? doc.sliceString(sel.from, sel.to) : '';
    const apply = async (text: string) => {
      if (!await diskMatches(path, hash, current) || !current()) return stale();
      const edits = scope === 'selection'
        ? sourceRewrites(selectionText, text, sel.from) : sourceRewrites(docText, text);
      return !edits.length || this.editor.applyBatchEditsAtomic(edits, version) || stale();
    };
    return runCustomCommandSpec(spec, {
      filePath: path, docDir, selectionText, docText, current: () => current() || stale(),
      onReplaceSelection: apply, onReplaceDocument: apply,
      onToast: (m) => this.showToast(m), lang: this.lang,
    });
  }

  public async openSubmissionBundle(): Promise<void> {
    if (!this.currentFilePath) { this.showToast(tr(this.lang, 'app.saveFileFirst')); return; }
    const { openSubmissionBundleModal } = await import('./features/extensions/submissionBundle');
    const extraCacheDir = this.localBuiltPdfPath ? this.localBuiltPdfPath.replace(/[\\/][^\\/]+$/, '') : '';
    openSubmissionBundleModal({
      lang: this.lang,
      rootPath: this.lastCompileRootPath || this.currentFilePath,
      getRootText: () => this.editor.getText(),
      engine: this.settings.preferredEngine,
      extraCacheDir,
      onToast: (m) => this.showToast(m),
    });
  }

  // ---- Lazy Advanced Features ----
  private disposeAppObservers(): void {
    this.resetPaperMap?.();
    this.cancelScheduledArticleAnalysis();
    if (this.workspaceSaveTimer !== null) window.clearTimeout(this.workspaceSaveTimer);
    this.workspaceSaveTimer = null;
    this.dismissPreview(true);
    this.previewOff?.();
    window.clearTimeout(this.statusTimer);
    this.reviewBar?.hide();
    this.previewLens?.destroy();
    this.previewLens = undefined;
    this.focusNameObserver?.disconnect();
    this.focusNameObserver = null;
    if (this.focusNameFrame) cancelAnimationFrame(this.focusNameFrame);
    this.focusNameFrame = 0;
    this.sidebarResize?.disconnect();
  }

  private cancelScheduledArticleAnalysis(): void {
    if (this.structIdle !== null) {
      window.cancelIdleCallback(this.structIdle);
      this.structIdle = null;
    }
    if (this.structTimer !== null) {
      window.clearTimeout(this.structTimer);
      this.structTimer = null;
    }
  }

  private scheduleArticleAnalysis(): void {
    this.cancelScheduledArticleAnalysis();
    const lines = this.editor ? this.editor.getLineCount() : 0;
    const delay = lines > 10000 ? 1200 : lines > 2500 ? 700 : 420;
    this.structTimer = window.setTimeout(() => {
      this.structTimer = null;
      if (lines > 1500 && typeof window.requestIdleCallback === 'function') {
        this.structIdle = window.requestIdleCallback(() => {
          this.structIdle = null;
          void this.refreshArticleAndSymbols();
        }, { timeout: 500 });
      } else void this.refreshArticleAndSymbols();
    }, delay);
  }

  public clearExternalCaches(): void {
    this.graphJobs.clear();
    this.cancelScheduledArticleAnalysis();
    this.analysisEpoch++;
    this.inFlightAnalysis = null;
    this.lastAnalysis = undefined;
    this.externalReadCache.clear();
    this.bibEntriesCache.clear();
    this.lastBibTexts = [];
    this.clearArticleParseCacheFn?.();
  }

  public async refreshArticleAndSymbols(): Promise<void> {
    this.cancelScheduledArticleAnalysis();
    const snapBufId = this.activeBufferId, snapGen = this.docGeneration, snapVer = this.editor.getDocVersion();
    const snapPath = this.currentFilePath, doc = this.editor.view.state.doc, lang = this.lang;
    const rootPath = this.paperRoot();
    const bibFiles = this.projectEntries.filter((e) => e.fullPath.toLowerCase().endsWith('.bib'));
    const bibPaths = bibFiles.map(e => e.fullPath);
    const inFlightKey = `${snapBufId}\0${snapGen}\0${snapVer}\0${snapPath}\0${rootPath}\0${lang}\0${this.settings.completionMode}\0${bibPaths.join('\0')}`;
    if (this.inFlightAnalysis && this.inFlightAnalysis.key === inFlightKey && this.inFlightAnalysis.doc === doc && this.inFlightAnalysis.epoch === this.analysisEpoch) {
      return this.inFlightAnalysis.promise;
    }
    const epoch = ++this.analysisEpoch;
    const isStale = () => epoch !== this.analysisEpoch || this.activeBufferId !== snapBufId || this.docGeneration !== snapGen || this.editor.getDocVersion() !== snapVer || lang !== this.lang;
    const run = (async () => {
      type FileStat = { exists: boolean; mtimeMs?: number; size?: number };
      // Keep one full article index plus space for bibliography and macro files.
      const maxCachedPaths = 160;
      const statBatchSize = 96; // Native file.statMany request limit
      const warmStats = new Map<string, FileStat>();
      const prior = this.lastAnalysis;
      const samePriorMeta = Boolean(
        prior?.complete && this.lastAnalysis === prior && prior.root === rootPath && prior.doc === doc &&
        prior.generation === snapGen && prior.lang === lang && prior.completionMode === this.settings.completionMode &&
        prior.bibPaths.length === bibPaths.length && bibPaths.every((p, i) => p === prior.bibPaths[i]),
      );
      const paths = prior?.root === rootPath ? prior.paths : [];
      const pathKeys = prior?.root === rootPath ? prior.pathKeys : [];
      if (samePriorMeta && paths.length === 0) {
        if (this.sidebarDirty) this.renderSidebar();
        return;
      }
      if (bridge.isNative && paths.length >= 1) {
        for (let offset = 0; offset < paths.length; offset += statBatchSize) {
          const batch = paths.slice(offset, offset + statBatchSize);
          const stats = await bridge.invoke<FileStat[]>('file.statMany', { paths: batch }).catch(() => []);
          if (isStale()) return;
          if (stats.length !== batch.length) continue;
          stats.forEach((st, i) => warmStats.set(pathKeys[offset + i], st));
        }
        // Reuse the parsed tree only if every dependency was checked on this
        // pass, including the project's bibliography. No timed freshness window.
        if (samePriorMeta && this.lastAnalysis === prior &&
            pathKeys.every((k) => {
              const stat = warmStats.get(k), cached = this.externalReadCache.get(k);
              return stat?.exists && cached && stat.mtimeMs === cached.mtimeMs && stat.size === cached.size;
            })) {
          if (this.sidebarDirty) this.renderSidebar();
          return;
        }
      }
      const [articleMod, { extractProjectMacros }] = await Promise.all([import('./features/article/articleManager'), import('./editor/macroExtractor')]);
      this.clearArticleParseCacheFn = articleMod.clearArticleParseCache;
      if (isStale()) return;
      // An interrupted rescan may update only a subset of the cached files.
      if (prior) prior.complete = false;
      const inFlightRead = new Map<string, Promise<string | null>>();
      const inFlightPaths = new Map<string, string>();
      const text = doc.toString();
      const readCached = (p: string): Promise<string | null> => {
        if (isStale()) return Promise.resolve(null);
        const k = p.toLowerCase();
        const pending = inFlightRead.get(k);
        if (pending) return pending;
        if (k === snapPath.toLowerCase()) return Promise.resolve(text);
        const buffer = this.openSource(p);
        if (buffer) {
          const draft = Promise.resolve(buffer.toString());
          inFlightRead.set(k, draft);
          return draft;
        }
        inFlightPaths.set(k, p);
        const prev = this.externalReadCache.get(k);
        const job = (async () => {
          if (!bridge.isNative) return null;
          let st = warmStats.get(k) ?? null;
          let c: string | null = null;
          if (st || prev) {
            if (!st) st = await bridge.invoke<FileStat>('file.stat', { path: p }).catch(() => null);
            if (isStale()) return null;
            if (!st?.exists) { this.externalReadCache.delete(k); this.bibEntriesCache.delete(k); return null; }
            const mtimeMs = st.mtimeMs || 0, size = st.size || 0;
            if (prev && prev.mtimeMs === mtimeMs && prev.size === size) {
              this.externalReadCache.delete(k);
              this.externalReadCache.set(k, prev);
              return prev.content;
            }
            const rd = await bridge.invoke<{ content: string; stat?: FileStat }>('file.read', { path: p }).catch(() => null);
            if (isStale()) return null;
            c = rd?.content ?? null;
            if (rd?.stat?.exists) st = rd.stat;
          } else {
            // Cold cache miss: file.read returns both content and stat in a single native IPC call.
            const rd = await bridge.invoke<{ content: string; stat?: FileStat }>('file.read', { path: p }).catch(() => null);
            if (isStale()) return null;
            if (!rd || typeof rd.content !== 'string') { this.externalReadCache.delete(k); this.bibEntriesCache.delete(k); return null; }
            c = rd.content;
            st = rd.stat?.exists ? rd.stat : await bridge.invoke<FileStat>('file.stat', { path: p }).catch(() => null);
            if (isStale()) return null;
            if (!st?.exists) { this.externalReadCache.delete(k); this.bibEntriesCache.delete(k); return c; }
          }
          const mtimeMs = st.mtimeMs || 0, size = st.size || 0;
          this.externalReadCache.delete(k);
          this.bibEntriesCache.delete(k);
          if (c === null || c.length > 16_000_000) return c;
          let units = c.length;
          for (const item of this.externalReadCache.values()) units += item.content.length;
          for (const [old, item] of this.externalReadCache) {
            if (this.externalReadCache.size < maxCachedPaths && units <= 16_000_000) break;
            units -= item.content.length;
            this.externalReadCache.delete(old);
            this.bibEntriesCache.delete(old);
          }
          this.externalReadCache.set(k, { mtimeMs, size, content: c });
          return c;
        })();
        inFlightRead.set(k, job);
        return job;
      };
      const master = rootPath === snapPath ? text : await readCached(rootPath);
      if (isStale()) return;
      const analysisRoot = master === null ? snapPath : rootPath;
      const analysis = articleMod.analyzeArticleStructure(analysisRoot, master ?? text, readCached);
      const [nextStruct, bibContents, macros] = await Promise.all([
        analysis,
        Promise.all(bibFiles.map((e) => readCached(e.fullPath))),
        extractProjectMacros(master ?? text, analysisRoot, readCached, analysis),
      ]);
      if (isStale()) return;
      const bibTexts: string[] = [];
      const parsedBibAll: BibPeekEntry[] = [];
      for (let i = 0; i < bibFiles.length; i++) {
        const c = bibContents[i];
        if (!c) continue;
        bibTexts.push(c);
        const k = bibFiles[i].fullPath.toLowerCase();
        const meta = this.openSource(bibFiles[i].fullPath) ? undefined : this.externalReadCache.get(k);
        const cachedParsed = meta ? this.bibEntriesCache.get(k) : undefined;
        if (cachedParsed && meta && cachedParsed.mtimeMs === meta.mtimeMs && cachedParsed.size === meta.size) {
          for (const it of cachedParsed.entries) parsedBibAll.push(it);
        } else {
          const parsed = parseBibPeekEntries([c]);
          if (meta) this.bibEntriesCache.set(k, { mtimeMs: meta.mtimeMs, size: meta.size, entries: parsed });
          for (const it of parsed) parsedBibAll.push(it);
        }
      }
      const trackedEntries = [...inFlightPaths.entries()].slice(0, maxCachedPaths);
      this.lastAnalysis = {
        root: analysisRoot,
        paths: trackedEntries.map(([, origPath]) => origPath),
        pathKeys: trackedEntries.map(([k]) => k),
        generation: snapGen, doc, lang,
        bibPaths, complete: inFlightRead.size === trackedEntries.length && master !== null, completionMode: this.settings.completionMode,
      };
      this.articleStruct = nextStruct;
      const activeTab = this.openBuffers.find(b => b.id === snapBufId);
      if (activeTab) activeTab.indexedChildren = analysisRoot === snapPath && nextStruct.files.length > 1
        ? new Set(nextStruct.files.slice(0, maxCachedPaths).map(mapKey)) : undefined;
      this.cachedBibEntries = parsedBibAll;
      this.lastBibTexts = bibTexts;
      if (this.settings.completionMode === 'off') {
        this.completionSymbolsDirty = true;
      } else {
        this.completionSymbolsDirty = false;
        this.editor.refreshCompletionSymbols(bibTexts, undefined, text);
      }
      const mRes = setDynamicKatexMacros(macros);
      if (mRes.changed) this.editor.bumpMathMacros(mRes.version);
      if (this.pinnedRef?.isOpen()) {
        this.pinnedRef.updateOnSourceEdit(this.pinnedRef.matchTheorem(this.articleStruct.theorems));
      }
      this.renderSidebar();
    })();
    this.inFlightAnalysis = { key: inFlightKey, doc, epoch, promise: run };
    try {
      await run;
    } finally {
      if (this.inFlightAnalysis?.epoch === epoch) this.inFlightAnalysis = null;
    }
  }

  public async resolveLabelAcrossProject(label: string): Promise<ResolvedLabelTarget | null> {
    if (!label) return null;
    const curLower = this.currentFilePath.toLowerCase();
    const seen = new Set<string>([curLower]);
    for (const b of this.openBuffers) {
      if (!b.filePath || b.filePath.toLowerCase() === curLower) continue;
      const doc = b.stateSnap?.state?.doc;
      if (!doc) continue;
      seen.add(b.filePath.toLowerCase());
      const txt = doc.toString();
      if (txt) { const hit = resolveLabelInText(txt, label, b.filePath); if (hit) return hit; }
    }
    if (!bridge.isNative) return null;
    const candidates: string[] = [];
    const add = (path: string) => {
      const k = path.toLowerCase();
      if (path && !seen.has(k)) { seen.add(k); candidates.push(path); }
    };
    // Prioritize indexed hits anywhere in the book. Verify hints against disk,
    // keeping the same I/O bound for absent or stale labels.
    const theorem = this.articleStruct?.theorems.find(item => item.label === label);
    if (theorem) add(theorem.filePath);
    const files = this.articleStruct?.files ?? [];
    const needle = '\\label{' + label + '}';
    for (const f of files) {
      if (this.externalReadCache.get(f.toLowerCase())?.content.includes(needle)) add(f);
    }
    for (const f of files) add(f);
    for (const e of this.projectEntries) {
      if (e.isDir || !e.fullPath.toLowerCase().endsWith('.tex')) continue;
      add(e.fullPath);
    }
    for (const fp of candidates.slice(0, 24)) {
      const rd = await bridge.invoke<{ content?: string }>('file.read', { path: fp }).catch(() => null);
      if (rd?.content) {
        const hit = resolveLabelInText(rd.content, label, fp);
        if (hit) return hit;
      }
    }
    return null;
  }

  private insertFigureSnippet(relPath: string, atPos?: number | null): void {
    this.insertFiguresSnippet([relPath], atPos);
  }

  private insertFiguresSnippet(relPaths: string[], atPos?: number | null): void {
    const { snippet, cursorOffset } = buildDroppedFiguresSnippet(relPaths, {
      lang: this.lang,
      docText: this.editor.getText(),
    });
    if (!snippet) return;
    const state = this.editor.view.state;
    const docLen = state.doc.length;
    const useDrop = typeof atPos === 'number' && Number.isFinite(atPos);
    const from = useDrop ? Math.max(0, Math.min(docLen, atPos)) : state.selection.main.from;
    const to = useDrop ? from : state.selection.main.to;
    const needLeadNl = from > 0 && state.doc.sliceString(from - 1, from) !== '\n';
    const finalSnippet = needLeadNl ? `\n${snippet}` : snippet;
    this.editor.replaceRangeAtomic(from, to, finalSnippet, from + (needLeadNl ? 1 : 0) + cursorOffset);
  }

  private isDuplicateImageDrop(namesOrPaths: string[], windowMs = 350): boolean {
    const sig = buildDropDedupSignature(namesOrPaths);
    if (!sig) return false;
    const names = sig.split('|');
    const now = Date.now();
    if (now - this.lastImageDropAt < windowMs && (sig === this.lastImageDropSig || names.every((n) => this.lastImageDropNames.has(n)))) {
      return true;
    }
    this.lastImageDropSig = sig;
    this.lastImageDropNames = new Set(names);
    this.lastImageDropAt = now;
    return false;
  }

  public async handleDroppedFiles(droppedPaths: string[], atPos?: number | null): Promise<boolean> {
    const cleaned = droppedPaths.map((p) => (p || '').trim()).filter(Boolean);
    if (!cleaned.length) return false;
    const imagePaths = cleaned.filter(isDroppableImagePath);
    if (imagePaths.length > 0) {
      if (!this.currentFilePath) {
        this.showToast(tr(this.lang, 'toastSaveBeforePaste'));
        return false;
      }
      if (!bridge.isNative) return false;
      if (this.isDuplicateImageDrop(imagePaths)) return false;
      const snapGen = this.docGeneration;
      const docDir = this.getDocDir();
      const copied: string[] = [];
      for (const srcPath of imagePaths) {
        const res = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', {
          docDir,
          srcFile: srcPath,
        }).catch(() => ({ ok: false } as { ok: boolean; relPath?: string }));
        if (snapGen !== this.docGeneration) return false;
        if (res.ok && res.relPath) copied.push(res.relPath);
      }
      if (snapGen !== this.docGeneration) return false;
      if (!copied.length) {
        this.showToast(tr(this.lang, 'app.failedToCopyDropped'));
        return false;
      }
      this.insertFiguresSnippet(copied, atPos);
      this.showToast(
        copied.length === 1
          ? tr(this.lang, 'toastImgInserted', { path: copied[0] })
          : (tr(this.lang, 'app.insertedFiguresIntoFigures', { count: copied.length })),
      );
      return true;
    }
    await this.handleDroppedFile(cleaned[0]);
    return true;
  }

  private async handleDroppedDomImages(files: File[], atPos?: number | null): Promise<boolean> {
    if (!files.length) return false;
    if (!this.currentFilePath) {
      this.showToast(tr(this.lang, 'toastSaveBeforePaste'));
      return false;
    }
    if (!bridge.isNative) return false;
    if (this.isDuplicateImageDrop(files.map((f) => (f as File & { path?: string }).path || f.name))) return false;
    const snapGen = this.docGeneration;
    const docDir = this.getDocDir();
    const copied: string[] = [];

    for (const file of files) {
      const nativePath = (file as File & { path?: string }).path;
      if (nativePath) {
        const res = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', {
          docDir,
          srcFile: nativePath,
        }).catch(() => ({ ok: false } as { ok: boolean; relPath?: string }));
        if (snapGen !== this.docGeneration) return false;
        if (res.ok && res.relPath) { copied.push(res.relPath); continue; }
      }

      const b64 = await new Promise<string>((resolve) => {
        const r = new FileReader();
        r.onload = () => { const s = String(r.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
        r.onerror = () => resolve('');
        r.readAsDataURL(file);
      });
      if (snapGen !== this.docGeneration) return false;
      if (!b64) continue;

      const rawExt = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
      const ext = DROPPABLE_IMAGE_EXTS.has(rawExt)
        ? rawExt
        : (file.type.includes('jpeg') || file.type.includes('jpg') ? 'jpg'
          : file.type.includes('webp') ? 'webp'
            : file.type.includes('svg') ? 'svg'
              : file.type.includes('pdf') ? 'pdf' : 'png');
      const stem = sanitizeFigureLabelStem(file.name || `figure.${ext}`);

      let savedRel = '';
      for (let suffix = 0; suffix < 32; suffix++) {
        const relPath = `figures/${suffix === 0 ? stem : `${stem}_${suffix}`}.${ext}`;
        const fullPath = joinPlatformPath(docDir, relPath);
        const st = await bridge.invoke<{ exists?: boolean }>('file.stat', { path: fullPath }).catch(() => ({ exists: false }));
        if (snapGen !== this.docGeneration) return false;
        if (st?.exists) continue;
        const wr = await bridge.invoke<{ ok?: boolean }>('collab.writeFileBase64', {
          docDir,
          relPath,
          bytesBase64: b64,
          expectedSha256: '__ABSENT__',
          path: fullPath,
          base64: b64,
        }).catch(() => ({ ok: false }));
        if (snapGen !== this.docGeneration) return false;
        if (wr?.ok) { savedRel = relPath; break; }
      }
      if (!savedRel && (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp')) {
        const clipRes = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.saveClipboardImage', {
          docDir,
          base64Data: b64,
          ext: ext === 'jpeg' ? 'jpg' : ext,
        }).catch(() => ({ ok: false } as { ok: boolean; relPath?: string }));
        if (snapGen !== this.docGeneration) return false;
        if (clipRes.ok && clipRes.relPath) savedRel = clipRes.relPath;
      }
      if (savedRel) copied.push(savedRel);
    }

    if (snapGen !== this.docGeneration) return false;
    if (!copied.length) {
      this.showToast(tr(this.lang, 'app.failedToCopyDropped'));
      return false;
    }
    this.insertFiguresSnippet(copied, atPos);
    this.showToast(
      copied.length === 1
        ? tr(this.lang, 'toastImgInserted', { path: copied[0] })
        : (tr(this.lang, 'app.insertedFiguresIntoFigures', { count: copied.length })),
    );
    return true;
  }

  private async handleDroppedFile(droppedPath: string): Promise<void> {
    const ext = droppedPath.split('.').pop()?.toLowerCase() || '';
    if (isDroppableImagePath(droppedPath) && this.currentFilePath) {
      await this.handleDroppedFiles([droppedPath]);
      return;
    }
    if (ext === 'bib' && this.currentFilePath) return this.openBibliography();
    if (ext === 'tex' && this.currentFilePath && droppedPath.toLowerCase() !== this.currentFilePath.toLowerCase()) {
      const docDir = this.getDocDir().replace(/\//g, '\\').toLowerCase(), norm = droppedPath.replace(/\//g, '\\');
      if (docDir && norm.toLowerCase().startsWith(docDir + '\\')) {
        const rel = norm.slice(docDir.length + 1).replace(/\\/g, '/').replace(/\.tex$/i, '');
        this.contextMenuPopover.innerHTML = '';
        this.contextMenuPopover.append(
          this.mkMenuBtn(tr(this.lang, 'app.insert', { rel }), '', () => { const s = this.editor.view.state.selection.main; this.editor.replaceRangeAtomic(s.from, s.to, `\\input{${rel}}\n`); }),
          this.mkMenuBtn(tr(this.lang, 'app.openDocument'), '', () => void this.openFileByPath(droppedPath)),
        );
        this.placePopover(this.contextMenuPopover, document.getElementById('btn-file-tree')!, false); return;
      }
    }
    await this.openFileByPath(droppedPath);
  }

  public async openOnboardingGuide(): Promise<{ close: () => void; setStep: (i: number) => void }> {
    const { openOnboardingModal } = await import('./ui/onboardingModal');
    const hadAppearanceExt = Boolean(this.settings.enabledExtensions?.appearanceThemes);
    return openOnboardingModal({
      lang: this.lang,
      layoutMode: this.settings.windowLayoutMode === 'single' ? 'single' : 'dual',
      darkTheme: Boolean(this.settings.darkTheme),
      onChangeLang: (n) => { this.settings.language = n; this.applyLanguageUi(); this.saveSettings({ language: n }); },
      onSelectLayout: async (mode) => {
        if (mode !== this.settings.windowLayoutMode) await this.setWindowLayoutMode(mode, true);
      },
      onSelectDarkTheme: (dark) => {
        const nextExt = { ...(this.settings.enabledExtensions || {}) };
        if (dark) nextExt.appearanceThemes = true;
        else if (!hadAppearanceExt) nextExt.appearanceThemes = false;
        this.settings.enabledExtensions = nextExt;
        this.settings.darkTheme = dark;
        this.settings.themePalette = dark ? 'dark-obsidian' : 'light-classic';
        this.applySettingsToDom();
        this.saveSettings({ enabledExtensions: nextExt, darkTheme: dark, themePalette: this.settings.themePalette });
      },
      detectReadyTools: async () => {
        const found: string[] = [];
        try {
          const env = await bridge.invoke<{ binDir?: string; tools?: Array<{ name: string; found: boolean }> }>('tex.diagnoseEnv').catch(() => null);
          const avail = new Set((env?.tools || []).filter((t) => t.found).map((t) => t.name.toLowerCase()));
          if (avail.has('xelatex')) found.push('XeLaTeX');
          else if (avail.has('pdflatex')) found.push('pdfLaTeX');
          else if (avail.has('lualatex')) found.push('LuaLaTeX');
          if (avail.has('git')) found.push('Git');
        } catch { /* ignore */ }
        try {
          const cli = await bridge.invoke<{ clis?: Array<{ id: string; installed?: boolean; executable?: boolean }> }>('agent.discoverClis').catch(() => null);
          const names: Record<string, string> = { codex: 'Codex CLI', claude: 'Claude Code', gemini: 'Gemini CLI' };
          for (const c of cli?.clis || []) {
            if (c.installed && c.executable && names[c.id]) found.push(names[c.id]);
          }
        } catch { /* ignore */ }
        return found.slice(0, 4);
      },
      onComplete: () => { if (!this.settings.onboardingCompleted) { this.settings.onboardingCompleted = true; this.saveSettings({ onboardingCompleted: true }); } },
    });
  }

  public async openPreflightCheck(): Promise<void> {
    const { openPreflightModal } = await import('./features/article/preflightModal');
    openPreflightModal({
      lang: this.lang,
      fileName: this.currentFilePath ? this.currentFilePath.split(/[\\/]/).pop() || 'untitled.tex' : tr(this.lang, 'untitled'),
      getDocVersion: () => this.editor.getDocVersion(),
      getInput: async () => {
        const extraTexSources: string[] = []; let hasBibFile = false;
        for (const e of this.projectEntries) if (!e.isDir) {
          const low = e.fullPath.toLowerCase();
          if (low.endsWith('.bib')) hasBibFile = true;
          else if (low.endsWith('.tex') && low !== this.currentFilePath.toLowerCase() && extraTexSources.length < 16) {
            const rd = await bridge.invoke<{ content: string }>('file.read', { path: e.fullPath }).catch(() => null);
            if (rd?.content) extraTexSources.push(rd.content);
          }
        }
        const figR = this.currentFilePath && bridge.isNative ? await bridge.invoke<{ ok: boolean; files?: string[] }>('project.listFigures', { docDir: this.getDocDir() }).catch(() => null) : null;
        return { texSource: this.editor.getText(), extraTexSources, bibKeys: new Set(this.cachedBibEntries.map((e) => e.key)), hasBibFile, projectFigures: figR?.ok && Array.isArray(figR.files) ? figR.files : undefined };
      },
      onJumpToLine: (ln) => this.editor.jumpToLine(ln, true), onApplyFixes: (fixes, v) => this.editor.applyBatchEditsAtomic(fixes, v),
    });
  }

  public async openLatexDiff(initialMode?: 'git' | 'file' | 'published'): Promise<void> {
    if (!this.currentFilePath) { this.showToast(tr(this.lang, 'toastSaveBeforePaste')); return; }
    const targetTex = this.lastCompileRootPath || this.currentFilePath;
    const snap = bridge.isNative
      ? await bridge.invoke<{ exists?: boolean; snapshotPath?: string; publishedAt?: number }>('tex.getLastPublishedSnapshot', { rootTexPath: targetTex, isolateCache: this.isDropboxDoc }).catch(() => null)
      : null;
    if (initialMode === 'published' && (!snap?.exists || !snap.snapshotPath)) {
      this.showToast(tr(this.lang, 'app.noPublishedSnapshotYet'));
      return;
    }
    const { openLatexDiffModal } = await import('./features/collaboration/latexdiffModal');
    const docDir = this.getDocDir(), stem = (targetTex.split(/[\\/]/).pop() || 'document').replace(/\.tex$/i, '');
    openLatexDiffModal({
      currentFilePath: targetTex,
      preferredEngine: this.settings.preferredEngine,
      isSyncDoc: this.isDropboxDoc,
      initialMode,
      lastPublished: (snap?.exists && snap.snapshotPath) ? { snapshotPath: snap.snapshotPath, publishedAt: snap.publishedAt || 0 } : null,
      onPublishDiffPdf: async (diffPdfPath) => {
        const dst = `${docDir}\\${stem}_diff.pdf`;
        const cp = await bridge.invoke<{ ok?: boolean; error?: string }>('file.exportCopy', { srcPath: diffPdfPath, dstPath: dst, overwrite: true }).catch(() => ({ ok: false, error: 'RPC error' }));
        if (!cp?.ok) { this.showToast((cp?.error || (tr(this.lang, 'app.publishFailed'))).replace(/\u3002+$/u, '')); return false; }
        this.showToast(tr(this.lang, 'app.publishedDiffPdf', { stem }));
        return true;
      },
      onOpenRevisionPdf: (pdfPath, title) => {
        if (this.currentFilePath && targetTex && this.lastCompileRootPath && this.lastCompileRootPath !== targetTex && this.currentFilePath !== targetTex) return Promise.resolve();
        return this.openRevisionOrExternalPdf(pdfPath, title);
      },
    });
  }

  public async pinTheoremObject(obj: ArticleTheoremObj): Promise<void> {
    const gen = this.docGeneration, panel = await this.ensurePinnedRef();
    if (gen === this.docGeneration) {
      this.rememberReading(false);
      void panel.pin(obj, this.currentPdfPath, !this.dirtySinceCompile && Boolean(this.currentPdfPath));
    }
  }

  public async pinPdfLinkDestination(req: PdfLinkPinRequestLike): Promise<boolean> {
    if (!this.articleStruct) await this.refreshArticleAndSymbols();
    const destName = req.dest?.destName || '';
    if (destName && this.currentAuxLabels?.size) {
      const hits = resolveLabelsByDestName(destName, this.currentAuxLabels);
      for (const h of hits) {
        const thm = this.articleStruct?.theorems.find((t) => t.label === h.key);
        if (thm) { await this.pinTheoremObject(thm); return true; }
        const resolved = await this.resolveLabelAcrossProject(h.key);
        if (resolved) {
          const { findTheoremAtLine } = await import('./features/article/articleManager');
          const near = findTheoremAtLine(this.articleStruct, resolved.filePath, resolved.line);
          if (near) { await this.pinTheoremObject(near); return true; }
          await this.pinTheoremObject({
            id: `pin:${h.key}`,
            env: h.kind,
            displayKind: req.labelText || h.displayLabel || h.kind,
            title: resolved.title || h.key,
            label: h.key,
            filePath: resolved.filePath,
            startLine: resolved.line,
            endLine: resolved.line + 4,
            sectionTitle: this.activeHeading?.title || '',
            sourceExcerpt: resolved.mathTex || resolved.rawSnippet || `\\label{${h.key}}`,
          });
          return true;
        }
      }
    }
    const pageNum = req.dest?.pageNum ?? req.dest?.page ?? 0;
    if (bridge.isNative && this.currentPdfPath && pageNum > 0) {
      const sync = await bridge.invoke<{ ok: boolean; file?: string; line?: number }>('synctex.inverse', {
        pdfPath: this.localBuiltPdfPath || this.currentPdfPath,
        page: pageNum,
        x: req.dest?.xPt ?? 72,
        y: req.dest?.yPt ?? 72,
        fallbackDocDir: this.getDocDir(),
      }).catch(() => ({ ok: false } as { ok: boolean; file?: string; line?: number }));
      if (sync?.ok && sync.line) {
        const { findTheoremAtLine } = await import('./features/article/articleManager');
        const near = findTheoremAtLine(this.articleStruct, sync.file || this.currentFilePath, sync.line);
        if (near) { await this.pinTheoremObject(near); return true; }
      }
    }
    return false;
  }

  public hasPendingReviewHunks(): boolean {
    return this.lastReviewCounts.changes > 0 || Boolean(this.collabDrawer?.hasPendingHunks());
  }

  private async inspectReviewTarget(id: string): Promise<void> {
    const generation = this.docGeneration;
    const drawer = await this.ensureCollabDrawer();
    if (generation !== this.docGeneration || this.focusMode) return;
    const pending = drawer.getPendingHunksForCurrentDoc();
    const index = pending.findIndex(h => h.id === id);
    const hit = pending[index];
    if (!hit?.anchored) return this.openCollabDrawerInspect(id);
    drawer.selectHunk(id);
    // An incoming suggestion must not move the user's selection. Navigation
    // is explicit; off-screen edits remain in the pending review queue.
    const shown = { ...hit, item: { ...hit.item } };
    this.reviewBar ??= new ReviewMicroBar(document.getElementById('editor-pane')!, this.editor.view);
    this.reviewBar.show(this.lang, shown, index + 1, pending.length, {
      navigate: dir => void this.navigateReviewHunk(dir),
      details: () => { this.reviewBar?.hide(); void this.openCollabDrawerInspect(id); },
      resolve: decision => void this.resolveActiveReviewHunk(decision, shown),
    });
  }

  public async navigateReviewHunk(dir: 1 | -1): Promise<boolean> {
    if (!this.hasPendingReviewHunks()) return false;
    const drawer = await this.ensureCollabDrawer();
    const result = drawer.navigateHunk(dir);
    if (result.id) await this.inspectReviewTarget(result.id);
    return result.ok;
  }

  public async resolveActiveReviewHunk(decision: 'accept' | 'reject', shown?: ReviewTarget): Promise<boolean> {
    if (!this.hasPendingReviewHunks()) return false;
    const generation = this.docGeneration, version = this.editor.getDocVersion();
    const drawer = await this.ensureCollabDrawer();
    if (generation !== this.docGeneration || version !== this.editor.getDocVersion()) return false;
    if (shown) {
      const live = drawer.getPendingHunksForCurrentDoc().find(h => h.id === drawer.getActiveHunkId());
      if (this.focusMode || !isCurrentReviewRange(this.editor.getText(), shown, live)) {
        this.reviewBar?.hide();
        this.showToast(tr(this.lang, 'review.sourceTextChanged'));
        return false;
      }
    }
    this.reviewBar?.hide();
    const result = await drawer.resolveActiveHunk(decision);
    const next = drawer.getActiveHunkId();
    if (result.ok && next && result.remaining && generation === this.docGeneration) await this.inspectReviewTarget(next);
    return result.ok;
  }
  public async pinAtCursor(): Promise<void> {
    if (!this.articleStruct) await this.refreshArticleAndSymbols();
    const { findTheoremAtLine } = await import('./features/article/articleManager');
    const hit = findTheoremAtLine(this.articleStruct, this.currentFilePath, this.editor.getCurrentLineCol().line) || this.articleStruct?.theorems[0] || null;
    if (!hit) { this.showToast(tr(this.lang, 'toastNoThm')); return; }
    await this.pinTheoremObject(hit);
  }

  private resetBeamerForDocument(): void {
    ++this.beamerRequest;
    if (!this.beamerPausedByFocus && !this.beamerCtrl?.isActive()) return;
    this.beamerPausedByFocus = false;
    this.beamerCtrl?.exit(false);
    this.sidebarEl.innerHTML = this.buildNormalSidebarHtml();
    this.bindNormalSidebarRefs();
    this.syncLayoutClasses();
    this.updateSidebarVisibility();
  }

  public async setBeamerMode(enable: boolean): Promise<void> {
    if (enable) { this.dismissStage(); this.resetPaperMap?.(); this.editor.dismissObjectPeek?.(); }
    const request = ++this.beamerRequest;
    const generation = this.docGeneration;
    if (enable) {
      if (this.focusMode) return;
      if (!this.beamerCtrl) {
        const { BeamerModeController } = await import('./features/beamer/beamerMode');
        if (request !== this.beamerRequest || generation !== this.docGeneration || this.focusMode) return;
        this.beamerCtrl = new BeamerModeController(this.sidebarEl, document.getElementById('beamer-preview-pane')!, {
          slideMenu: () => {
            const ctx = this.getCommandHost();
            return {
              visibility: this.settings.menuVisibility,
              extras: menuExtras('slides', ctx).map(cmd => ({
                label: tr(ctx.lang, cmd.dynamicLabelKey?.(ctx) ?? cmd.labelKey), run: () => cmd.run!(ctx),
              })),
              customize: () => void this.openSettings('shortcuts'),
            };
          },
          getLang: () => this.lang, getText: () => this.editor.getText(), getFilePath: () => this.currentFilePath,
          getPdfPath: () => this.currentPdfPath, getEngine: () => this.settings.preferredEngine, isDirtySinceCompile: () => this.dirtySinceCompile,
          getVersion: () => this.editor.getDocVersion(),
          getGeneration: () => this.docGeneration, canEdit: () => this.canEditSource(),
          replaceRangeAtomic: (f, t, ins, cur) => this.editor.replaceRangeAtomic(f, t, ins, cur, true),
          setScopeLines: (r, reveal) => this.editor.setSectionScope(r, reveal), jumpToLine: (ln, focus) => this.editor.jumpToLine(ln, true, focus), showToast: (m) => this.showToast(m),
          onExitRequested: () => void this.setBeamerMode(false),
        });
      }
      this.editor.setPreambleFolded(false); this.beamerCtrl.enter(); this.syncLayoutClasses(); this.embeddedPdf?.pauseWatching(); this.updateSidebarVisibility();
    } else if (this.beamerCtrl?.isActive()) {
      if (!this.beamerCtrl.exit()) return;
      this.dismissPreview(true);
      this.sidebarEl.innerHTML = this.buildNormalSidebarHtml(); this.bindNormalSidebarRefs(); this.syncLayoutClasses(); this.updateSidebarVisibility(); this.renderSidebar();
      if (this.isSingleWindowSplitVisible()) void this.syncEmbeddedPdfForCurrentDoc();
    }
  }
  public async toggleBeamerMode(): Promise<void> { await this.setBeamerMode(!this.beamerCtrl?.isActive()); }
  public async openBeamerOverlayWorkbench(): Promise<void> {
    if (!this.beamerCtrl?.isActive()) { if (!isBeamerText(this.editor.getText())) { this.showToast(tr(this.lang, 'toastNotBeamer')); return; } await this.setBeamerMode(true); }
    this.beamerCtrl?.openOverlayForActiveFrame();
  }

  private canEditSource() {
    return !this.dirtyExtState && !this.activeConflictBanner && !this.editor.view.composing &&
      !this.editor.view.state.readOnly && !this.editor.isSuggestingMode();
  }

  private visualGuard() {
    const buffer = this.activeBufferId, generation = this.docGeneration, version = this.editor.getDocVersion();
    const path = this.currentFilePath, doc = this.editor.view.state.doc;
    return () => buffer === this.activeBufferId && path === this.currentFilePath && generation === this.docGeneration &&
      version === this.editor.getDocVersion() && this.editor.view.state.doc === doc && this.canEditSource();
  }

  private detectCursorVisualEnv() {
    const { doc, selection } = this.editor.view.state;
    return visualTarget(doc.toString(), selection.main.head);
  }

  public async editObjectAtCursor(): Promise<void> {
    const hit = this.detectCursorVisualEnv();
    if (hit?.kind === 'tikz') return this.openTikzEditor(hit.span);
    if (hit?.kind === 'table') return this.openTableEditor(hit.span);
    if (hit?.kind === 'figure') return this.openFigureEditor(hit.span);
    if (hit?.kind === 'formula') return this.openFormulaEditor(hit.span);
    if (this.beamerCtrl?.isActive()) { this.beamerCtrl.openOverlayForActiveFrame(); return; }
    this.showToast(tr(this.lang, 'toastNoObj'));
  }

  private figureTexHost(from = this.editor.view.state.selection.main.from): import('./features/visual/figureTex').FigureTexHost {
    const generation = this.docGeneration, version = this.editor.getDocVersion(), path = this.currentFilePath;
    const current = () => generation === this.docGeneration && version === this.editor.getDocVersion()
      && path === this.currentFilePath && !this.isCompiling && !this.dirtyExtState && !this.activeConflictBanner;
    return {
      path, from, current, engine: this.settings.preferredEngine, isolateCache: this.isDropboxDoc,
      rootHint: this.paperRoot(),
      profile: () => this.isExtEnabled('projectProfiles') ? this.ensureProjectProfileLoaded(this.getDocDir()) : Promise.resolve(null),
      buffer: file => {
        const key = file.replace(/\\/g, '/');
        const doc = key === path.replace(/\\/g, '/') ? this.editor.view.state.doc :
          this.openBuffers.find(b => b.id !== this.activeBufferId && b.filePath?.replace(/\\/g, '/') === key)?.stateSnap?.state.doc;
        if (!doc) return;
        const limit = file === path ? Math.max(524288, Math.min(from, 4194304)) : 524288;
        return doc.sliceString(0, Math.min(doc.length, limit));
      },
      claim: () => {
        this.dismissPreview(true);
        this.previewPrepared = true;
        const revision = this.previewRevision;
        return {
          generation, revision,
          current: () => current() && revision === this.previewRevision,
          release: () => { if (revision === this.previewRevision) this.dismissPreview(true); },
        };
      },
    };
  }

  private applyOrInsert(ex?: { from: number; to: number; raw?: string }): (latex: string) => void {
    const current = this.visualGuard();
    const { doc, selection } = this.editor.view.state;
    const { from, to } = ex ?? selection.main;
    const valid = from >= 0 && to >= from && to <= doc.length;
    const raw = valid ? doc.sliceString(from, to) : '';
    return (latex) => {
      if (!valid || !current() || (ex?.raw !== undefined && ex.raw !== raw)) {
        this.showToast(tr(this.lang, 'source.staleTarget'));
        return;
      }
      if (latex === raw) return;
      let start = 0, tail = 0;
      const bound = Math.min(raw.length, latex.length);
      while (start < bound && raw[start] === latex[start]) start++;
      while (tail < bound - start && raw[raw.length - 1 - tail] === latex[latex.length - 1 - tail]) tail++;
      this.editor.replaceRangeAtomic(from + start, to - tail, latex.slice(start, latex.length - tail));
    };
  }
  public async openTableEditor(ex?: { from: number; to: number; raw: string }): Promise<void> {
    const live = this.visualGuard();
    const { doc, selection } = this.editor.view.state;
    const { from, to } = ex ?? selection.main;
    if (from < 0 || to < from || to > doc.length) { this.showToast(tr(this.lang, 'table.stale')); return; }
    const raw = doc.sliceString(from, to);
    const existing = ex?.raw ?? (raw.length ? raw : undefined);
    const current = () => live() &&
      (existing === undefined ? this.editor.view.state.selection.eq(selection) : raw === existing);
    const insert = this.applyOrInsert();
    const { openTableWorkbench, applyTablePatch, tableIsActive } = await import('./features/visual/tableEditor');
    if (!current()) { this.showToast(tr(this.lang, 'table.stale')); return; }
    if (existing !== undefined && !tableIsActive(doc, from, raw)) {
      this.showToast(tr(this.lang, 'table.editSource'));
      return;
    }
    openTableWorkbench({
      anchor: this.editor.view.coordsAtPos(selection.main.head),
      offset: selection.main.head - from,
      existingSource: existing,
      onApply: (latex, plan) => {
        if (!current()) return false;
        if (existing !== undefined) return !!plan && applyTablePatch(this.editor.view, from, raw, plan);
        insert(latex);
      },
    });
  }
  public async openFormulaEditor(ex?: { from: number; to: number; raw: string }): Promise<void> {
    const buffer = this.activeBufferId, generation = this.docGeneration, version = this.editor.getDocVersion();
    const { doc, selection } = this.editor.view.state;
    const { from, to } = ex ?? selection.main;
    const raw = doc.sliceString(from, to);
    const existing = ex?.raw ?? (raw.length ? raw : undefined);
    const current = () => buffer === this.activeBufferId && generation === this.docGeneration &&
      version === this.editor.getDocVersion() && this.editor.view.state.doc === doc &&
      this.canEditSource() && (existing === undefined || existing === raw);
    const { openFormulaWorkbench, applyFormulaChanges, formulaIsActive } = await import('./features/visual/formulaEditor');
    if (!current()) { this.showToast(tr(this.lang, 'formula.stale')); return; }
    if (existing !== undefined && !formulaIsActive(doc, from, to)) {
      this.showToast(tr(this.lang, 'formula.editSource'));
      return;
    }
    const math = existing === undefined ? findMathAtCursorInDoc(doc, selection.main.head) : null;
    const opened = openFormulaWorkbench({
      existingSource: existing,
      insideMath: !!math && from > math.from && to < math.to,
      onApply: (latex, changes) => {
        if (!current()) { this.showToast(tr(this.lang, 'formula.stale')); return; }
        if (existing !== undefined) applyFormulaChanges(this.editor.view, from, changes);
        else this.editor.replaceRangeAtomic(from, to, latex);
      },
    });
    if (!opened) this.showToast(tr(this.lang, 'formula.editSource'));
  }
  public async openFigureEditor(ex?: { from: number; to: number; raw: string }): Promise<void> {
    const { doc, selection } = this.editor.view.state;
    const { from, to } = ex ?? selection.main;
    const guard = this.visualGuard();
    if (!ex && to > from) ex = { from, to, raw: doc.sliceString(from, to) };
    const valid = from >= 0 && to >= from && to <= doc.length && (!ex || doc.sliceString(from, to) === ex.raw);
    const current = () => valid && guard() && (!!ex || this.editor.view.state.selection.eq(selection));
    const { openMultiFigureWorkbench, isFigureSourceRange } = await import('./features/visual/figureLayout');
    if (!current()) { this.showToast(tr(this.lang, 'figure.stale')); return; }
    if (ex && !isFigureSourceRange(doc.sliceString(0, to), from)) {
      this.showToast(tr(this.lang, 'figure.readOnly'));
      return;
    }
    openMultiFigureWorkbench({
      docDir: this.getDocDir(), existingSource: ex?.raw, preview: this.figureTexHost(from), current,
      onApply: (latex) => {
        if (!current() || ex?.raw === latex) return;
        if (!ex) { this.editor.replaceRangeAtomic(from, to, latex); return; }
        const raw = ex.raw;
        let lo = 0, tail = 0;
        const bound = Math.min(raw.length, latex.length);
        while (lo < bound && raw[lo] === latex[lo]) lo++;
        while (tail < bound - lo && raw[raw.length - tail - 1] === latex[latex.length - tail - 1]) tail++;
        this.editor.replaceRangeAtomic(from + lo, to - tail, latex.slice(lo, latex.length - tail));
      },
    });
  }
  public async openTikzEditor(ex?: { from: number; to: number; raw: string }): Promise<void> {
    const { doc, selection } = this.editor.view.state;
    const { from, to } = selection.main;
    if (!ex && to > from) ex = { from, to, raw: doc.sliceString(from, to) };
    const current = this.visualGuard(), onApply = this.applyOrInsert(ex);
    const { openTikzWorkbench } = await import('./features/visual/tikzWorkbench');
    if (!current()) return;
    if (ex) {
      const target = visualTarget(doc.toString(), ex.from);
      if (target?.kind !== 'tikz' || target.span.from !== ex.from || target.span.to !== ex.to ||
          target.span.raw !== ex.raw) { this.showToast(tr(this.lang, 'source.staleTarget')); return; }
    }
    openTikzWorkbench({ existingSource: ex?.raw, workDir: this.getDocDir(), engine: this.settings.preferredEngine,
      current, onApply });
  }
  public async openSnippetManager(): Promise<void> { (await import('./features/completion/snippetModal')).openSnippetManagerModal(this.editor.completion, () => this.editor.focus()); }
  public async renameBibliographyKey(path: string, from: string, expectedBib: string): Promise<boolean> {
    const host = this.refactorHost();
    const { renameBibliographyKey } = await import('./features/collaboration/bibRename');
    return host.current() && renameBibliographyKey(host, path, from, expectedBib);
  }

  private refactorHost(): import('./features/collaboration/bibRename').RenameHost {
    const gen = this.docGeneration, active = this.activeBufferId, file = this.currentFilePath;
    const root = this.paperRoot();
    return {
      root, active, buffers: this.openBuffers, editor: this.editor,
      current: () => this.docGeneration === gen && this.activeBufferId === active && this.currentFilePath === file &&
        this.paperRoot() === root && this.canEditSource() && !this.saveInFlight && !this.isCompiling,
      currentSha: () => this.lastKnownSha256,
      create: () => this.createEmptyBufferEntry(),
      stage: (tabs, removed) => {
        // Automatic on-pause typesetting would save just the active source,
        // leaving changes to the other tabs in memory.
        if (this.pauseCompileTimer !== null) window.clearTimeout(this.pauseCompileTimer);
        this.pauseCompileTimer = null;
        for (const tab of removed) this.recovery?.stage(tab.draftKey, '', null);
        for (const { buffer: tab, tx } of tabs) {
          if (tab.id === active || !tab.stateSnap) continue;
          this.reading?.remap(tab.id, tx);
          const name = this.getBufferDisplayName(tab).base;
          this.recovery?.stage(tab.draftKey, name, this.isBufferDirty(tab) ? tab.stateSnap.state.doc : null);
        }
        this.renderBufferTabs();
        this.clearExternalCaches();
        this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
        void this.refreshArticleAndSymbols();
      },
    };
  }

  public async openBibliography(): Promise<void> {
    const { doc, selection } = this.editor.view.state;
    const generation = this.docGeneration, id = this.activeBufferId, path = this.currentFilePath;
    const current = () => generation === this.docGeneration && id === this.activeBufferId && path === this.currentFilePath;
    const { openBibliographyModal } = await import('./features/collaboration/bibModal');
    if (!current() || doc !== this.editor.view.state.doc) return;
    const context = await this.citationContext();
    const guard = this.visualGuard();
    if (!current() || doc !== this.editor.view.state.doc) return;
    const currentTex = context?.tex ?? doc.toString();
    const docDir = context ? context.root.replace(/[^\\/]+$/, '') : this.getDocDir();
    const dirty = (file: string) => this.openBuffers.some(b => b.filePath && mapKey(b.filePath) === mapKey(file) && this.isBufferDirty(b));
    openBibliographyModal({
      docDir, currentFilePath: path, currentTex,
      readOpenBib: file => this.openSource(file)?.toString(),
      onInsertCite: latex => {
        if (!current() || !guard() || (context && !context.current()) || doc !== this.editor.view.state.doc) return false;
        this.editor.replaceRangeAtomic(selection.main.from, selection.main.to, latex);
        return true;
      },
      onOpenBibInEditor: p => void this.openFileByPath(p),
      onRenameKey: (p, key, expected) => current() && !dirty(p) ? this.renameBibliographyKey(p, key, expected) : Promise.resolve(false),
      isBibDirty: p => !current() || dirty(p),
      onSaved: (p, sha, mtime) => {
        const b = this.openBuffers.find(b => b.filePath && mapKey(b.filePath) === mapKey(p));
        if (b && !this.isBufferDirty(b)) {
          if (b.id === this.activeBufferId) void this.handleExternalChange();
          else {
            b.stateSnap = null;
            b.lastKnownSha256 = sha;
            if (mtime) b.lastKnownMtime = mtime;
          }
        }
        this.clearExternalCaches();
        this.paperMap?.invalidate(); this.mapCompanion?.invalidate();
        void this.refreshArticleAndSymbols();
      },
    });
  }
  public async openProjectFiles(): Promise<void> {
    const guard = this.visualGuard(), insert = this.applyOrInsert();
    const { openProjectFilesModal } = await import('./features/collaboration/projectFilesModal');
    if (!guard()) return;
    openProjectFilesModal({
      docDir: this.getDocDir(), currentFilePath: this.currentFilePath, onOpenFile: (p) => void this.openFileByPath(p),
      onInsertInput: rel => {
        if (literalPath(rel) === rel) insert(`\\input{${rel}}\n`);
        else this.showToast(tr(this.lang, 'source.invalidPath'));
      },
      onSetRoot: rel => {
        if (!guard()) { this.showToast(tr(this.lang, 'source.staleTarget')); return; }
        const doc = this.editor.view.state.doc;
        const header = doc.sliceString(0, Math.min(doc.length, 8193));
        const change = rootDirective(header, rel);
        if (!change) { this.showToast(tr(this.lang, 'source.invalidPath')); return; }
        if (doc.sliceString(change.from, change.to) !== change.text) {
          this.editor.replaceRangeAtomic(change.from, change.to, change.text);
          this.mapParent = undefined;
          this.clearExternalCaches();
          void this.refreshArticleAndSymbols();
        }
      },
    });
  }
  public async openTemplates(): Promise<void> { (await import('./features/collaboration/templatesModal')).openTemplatesModal((p) => void this.openFileByPath(p)); }
  public async openGitModal(): Promise<void> {
    if (IS_IPADOS) return this.showToast(tr(this.lang, 'app.gitIsUnavailableRemotely'));
    const generation = this.docGeneration, workDir = this.getDocDir();
    const { openGitCollaborationModal } = await import('./features/collaboration/gitModal');
    if (generation !== this.docGeneration || workDir !== this.getDocDir()) return;
    openGitCollaborationModal({
      workDir,
      hasUnsavedEdits: (repoRoot = workDir) => {
        if (generation !== this.docGeneration || this.editor.isDirty() || this.dirtyExtState ||
            this.saveInFlight || this.beamerCtrl?.hasPendingNotes()) return true;
        const prefix = repoRoot.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/';
        return this.openBuffers.some(b => !!b.filePath && b.filePath.replace(/\\/g, '/').toLowerCase().startsWith(prefix) &&
          (this.isBufferDirty(b) || !!b.dirtyExtState));
      },
      onAfterCheckoutOrMerge: () => {
        if (generation === this.docGeneration && this.currentFilePath) void this.handleExternalChange();
      },
    });
  }
  public async openEnvDiagnostics(): Promise<void> { (await import('./features/collaboration/envDiagModal')).openEnvDiagnosticsModal(); }

  private updateReviewStatusBadge(comments: number, changes: number): void {
    this.lastReviewCounts = { comments, changes };
    if (this.resumeState) this.renderResume();
    if (changes === 0) this.reviewBar?.hide();
    if (!this.statusReviewBtn) return;
    const count = comments + changes;
    this.statusReviewBtn.textContent = tr(this.lang, 'agent.review') + (count ? ' (' + count + ')' : '');
    this.statusReviewBtn.classList.toggle('has-pending', count > 0);
    this.syncStatusChromeVisibility();
  }
  public async openCollabDrawer(tab?: CollabTab, focusComment = false): Promise<void> { this.resetPaperMap?.(); if (this.focusMode) this.setFocusMode(false); this.agentDrawer?.close(); (await this.ensureCollabDrawer()).open(tab, focusComment); }
  public async toggleCollabDrawer(tab?: CollabTab): Promise<void> { if (this.collabDrawer?.isVisible() && !tab) this.collabDrawer.close(); else await this.openCollabDrawer(tab); }
  public async openCollabDrawerInspect(id: string): Promise<void> { if (this.focusMode) this.setFocusMode(false); this.agentDrawer?.close(); (await this.ensureCollabDrawer()).inspectItem(id); }
  public async openAgentDrawer(view?: 'assist' | 'connect' | 'accounts'): Promise<void> { this.resetPaperMap?.(); if (IS_IPADOS) return; if (this.focusMode) this.setFocusMode(false); this.collabDrawer?.close(); (await this.ensureAgentDrawer()).open(view); }
  public async toggleAgentDrawer(view?: 'assist' | 'connect' | 'accounts'): Promise<void> { if (this.agentDrawer?.isVisible() && !view) this.agentDrawer.close(); else await this.openAgentDrawer(view); }

  public async formatCurrentDocument(): Promise<{ ok: boolean; usedExternal: boolean; changed: boolean }> {
    const guard = this.visualGuard(), path = this.currentFilePath, hash = this.lastKnownSha256;
    const current = () => guard() && this.lastKnownSha256 === hash && !this.saveInFlight;
    const startVer = this.editor.getDocVersion(), orig = this.editor.getText();
    const { diskMatches, sourceRewrites } = await import('./features/extensions/sourceRewrite');
    const { formatLatexSource } = await import('./features/lsp/latexFormatter');
    if (!current()) return { ok: false, usedExternal: false, changed: false };
    const res = await formatLatexSource(this.getDocDir(), orig, this.settings.indentWidth, this.isDropboxDoc);
    const refused = { ok: false, usedExternal: res.usedExternal, changed: false };
    if (!current()) return refused;
    if (res.blocked) { this.showToast(tr(this.lang, 'sourceEdit.formatUnsafe')); return refused; }
    if (!res.changed) { this.setStatus((l) => tr(l, 'statusFormatUnchanged')); return { ok: true, usedExternal: res.usedExternal, changed: false }; }
    if (!await diskMatches(path, hash, current) || !current() ||
        !this.editor.applyBatchEditsAtomic(sourceRewrites(orig, res.formatted), startVer)) {
      this.showToast(tr(this.lang, 'app.documentChangedWhileCommand'));
      return refused;
    }
    const usedExt = res.usedExternal;
    this.setStatus((l) => tr(l, usedExt ? 'statusFormattedExt' : 'statusFormattedBuiltin'));
    return { ok: true, usedExternal: res.usedExternal, changed: true };
  }

  public async gotoDefinitionAtCursor(pos?: number): Promise<boolean> {
    const snapGen = this.docGeneration;
    const state = this.editor.view.state;
    const offset = Math.max(0, Math.min(state.doc.length, pos ?? state.selection.main.head));
    const lineObj = state.doc.lineAt(offset), col0 = offset - lineObj.from;
    const { resolveBuiltinLatexDefinition } = await import('./features/lsp/texlabClient');
    const target = (this.texlab?.isRunning() && this.currentFilePath ? await this.texlab.requestDefinition(this.currentFilePath, lineObj.number - 1, col0) : null)
      || await resolveBuiltinLatexDefinition({ text: this.editor.getText(), lineText: lineObj.text, col: col0, currentFilePath: this.currentFilePath, articleStruct: this.articleStruct, projectEntries: this.projectEntries });
    if (snapGen !== this.docGeneration) return false;
    if (!target) {
      if (this.currentPdfPath && bridge.isNative) {
        const synced = await this.triggerForwardSync({ line: lineObj.number, col: col0, silent: true });
        if (synced) return true;
        if (snapGen !== this.docGeneration) return false;
      }
      this.showToast(tr(this.lang, 'toastNoDefFound'));
      return false;
    }
    return this.followReadingSource(target.filePath || '', target.line);
  }

  private isAncestorDir(dirPath: string, filePath: string): boolean {
    if (!dirPath || !filePath) return false;
    const normD = dirPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const normF = filePath.replace(/\\/g, '/').replace(/\/+$/, '');
    const isWin = /^[a-zA-Z]:\//.test(normD) || /^[a-zA-Z]:\//.test(normF);
    const a = isWin ? normD.toLowerCase() : normD;
    const b = isWin ? normF.toLowerCase() : normF;
    return b === a || b.startsWith(`${a}/`);
  }

  private resolveApprovedWorkspaceDir(): string {
    if (!this.currentFilePath) {
      this.activeProjectRootDir = '';
      this.activeProjectRootPdf = '';
      return '';
    }
    const parentOf = (p: string) => p.replace(/[\\/][^\\/]+$/, '');
    const candidates = [
      this.activeProjectRootDir,
      this.lastCompileRootPath ? parentOf(this.lastCompileRootPath) : '',
      this.articleStruct?.rootPath ? parentOf(this.articleStruct.rootPath) : '',
      this.getDocDir(),
    ];
    let best = '';
    for (const c of candidates) {
      if (!c || !this.isAncestorDir(c, this.currentFilePath)) continue;
      if (!best || (this.isAncestorDir(c, best) && c.length < best.length)) {
        best = c;
      }
    }
    if (best) {
      if (!this.isAncestorDir(best, this.activeProjectRootDir) && best !== this.activeProjectRootDir) {
        this.activeProjectRootPdf = '';
      }
      this.activeProjectRootDir = best;
      return best;
    }
    const fallback = this.getDocDir();
    this.activeProjectRootDir = fallback;
    this.activeProjectRootPdf = '';
    return fallback;
  }

  private resolveApprovedActivePdfPath(): string {
    const direct = this.localBuiltPdfPath || this.currentPdfPath;
    if (direct) return direct;
    const ws = this.resolveApprovedWorkspaceDir();
    if (ws && this.activeProjectRootPdf && this.isAncestorDir(ws, this.activeProjectRootPdf)) {
      return this.activeProjectRootPdf;
    }
    return '';
  }

  private async initLocalAgentBridge(): Promise<void> {
    if (this.localAgentBridge || !isLocalAgentDesktopTransport() || IS_IPADOS || (window as any).__TEXLINE_STORE__) return;
    const self = this;
    void bridge.invoke<LocalAgentStatusPayload>('localAgent.status').then(st => {
      if (st?.enabled !== undefined) this.connectionHost.onStatus(st);
    }).catch(() => {});
    this.localAgentBridge = await mountLocalAgentBridge({
      get settings() { return self.settings; },
      get lang() { return self.lang; },
      get currentFilePath() { return self.currentFilePath; },
      get activeBufferId() { return self.activeBufferId; },
      get docGeneration() { return self.docGeneration; },
      get isCompiling() { return self.isCompiling; },
      get lastKnownSha256() { return self.lastKnownSha256; },
      get lastKnownHasBom() { return self.lastKnownHasBom; },
      encodeAgentSource: edits => agentSourceBytes(this.editor.view.state, edits),
      get fullCompileLog() { return self.fullCompileLog; },
      get diagnostics() { return self.diagnostics; },
      get cachedHeadings() { return self.cachedHeadings; },
      get cachedLabels() { return self.cachedLabels; },
      get currentAuxLabels() { return self.currentAuxLabels; },
      getPaperGraph: (workspaceDir, signal, scope) => this.getPaperGraph(workspaceDir, signal, scope),
      get cachedBibEntries() { return self.cachedBibEntries; },
      get rootTexPath() { return self.lastCompileRootPath || self.articleStruct?.rootPath || self.currentFilePath; },
      resolveApprovedWorkspaceDir: () => this.resolveApprovedWorkspaceDir(),
      resolveApprovedActivePdfPath: () => this.resolveApprovedActivePdfPath(),
      getOpenTabs: () => this.openBuffers.map((b) => ({
        path: b.filePath,
        name: this.getBufferDisplayName(b).base,
        dirty: this.isBufferDirty(b),
        active: b.id === this.activeBufferId,
      })),
      getCursorPosition: () => this.editor.getCurrentLineCol(),
      getSelection: () => {
        const view = this.editor.view;
        const sel = view.state.selection.main;
        const fromLine = view.state.doc.lineAt(sel.from);
        const toLine = view.state.doc.lineAt(sel.to);
        const raw = sel.empty ? '' : view.state.doc.sliceString(sel.from, Math.min(sel.to, sel.from + 4001));
        const truncated = raw.length > 4000;
        return {
          fromLine: fromLine.number,
          fromCol: sel.from - fromLine.from,
          toLine: toLine.number,
          toCol: sel.to - toLine.from,
          text: truncated ? raw.slice(0, 4000) : raw,
          truncated,
        };
      },
      getViewportLines: () => {
        const view = this.editor.view;
        const vp = view.viewport;
        const topLine = view.state.doc.lineAt(Math.max(0, Math.min(vp.from, view.state.doc.length))).number;
        const bottomLine = view.state.doc.lineAt(Math.max(0, Math.min(vp.to, view.state.doc.length))).number;
        return { topLine, bottomLine };
      },
      getPdfState: () => {
        if (this.isSingleWindowSplitVisible() && this.embeddedPdf) {
          const st = this.embeddedPdf.getCurrentViewSummary();
          return { open: true, page: st.page, totalPages: st.totalPages, zoom: st.zoom, stale: st.stale };
        }
        const activePdf = this.resolveApprovedActivePdfPath() || this.currentPdfPath;
        if (
          !this.lastReportedPdfState.open ||
          (this.lastReportedPdfState.pdfPath && activePdf && this.lastReportedPdfState.pdfPath.toLowerCase() !== activePdf.toLowerCase()) ||
          !activePdf
        ) {
          return { open: false, page: 0, totalPages: 0, zoom: 100, stale: this.dirtySinceCompile };
        }
        return {
          open: this.lastReportedPdfState.open,
          page: this.lastReportedPdfState.page,
          totalPages: this.lastReportedPdfState.totalPages,
          zoom: this.lastReportedPdfState.zoom,
          stale: this.dirtySinceCompile,
        };
      },
      getPendingReviewCount: () => (this.collabDrawer ? this.collabDrawer.getPendingHunksForCurrentDoc().length : 0),
      getOpticalImpactSummary: (targetPages): OpticalImpactSummary => {
        if (this.embeddedPdf) {
          return this.embeddedPdf.getOpticalImpactSummary(targetPages);
        }
        return { examinedPages: [], coverage: 'none', changedPages: [] };
      },
      isEditorDirty: () => this.editor.isDirty(),
      getEditorText: () => this.editor.getText(),
      getDocVersion: () => this.editor.getDocVersion(),
      jumpEditorToLine: (line) => this.editor.jumpToLine(line, true),
      applyBatchEditsAtomic: (edits, ver, preserveFocus) => this.editor.applyBatchEditsAtomic(edits, ver, preserveFocus),
      restoreFileAtomic: (content, preserveFocus) => this.editor.restoreFileAtomic(content, preserveFocus),
      rejectSuggestions: (ids) => {
        const res = this.editor.rejectAllSuggestions(ids);
        this.reviewBar?.hide();
        return res;
      },
      onAtomicWriteCommitted: (path, sha256, mtimeMs) => {
        this.dismissStage();
        this.recordHistory(this.currentFilePath, this.editor.view.state.doc, 'agent', this.editor.getCurrentLineCol().line);
        this.lastKnownSha256 = sha256;
        this.lastKnownMtime = mtimeMs;
        this.editor.markSaved();
        this.dirtyExtState = null;
        this.renderExternalBanner();
        this.syncActiveBufferMeta(false);
        this.texlab?.didSave(path);
      },
      markExternalRecheckPending: () => { this.pendingExternalRecheck = true; },
      compileAgentSafe: (engineOverride, approvedWorkspaceDir) =>
        this.compileCurrentFile(false, engineOverride, { agentSafe: true, approvedWorkspaceDir }),
      stopCompile: () => this.stopCompile(),
      openFileByPath: (p) => this.openFileByPath(p),
      triggerForwardSyncSilent: (line, opts) =>
        this.triggerForwardSync({
          line,
          col: 0,
          silent: true,
          focusPdf: opts?.focusPdf ?? false,
          source: opts?.source ?? 'agent',
          clientName: opts?.clientName,
        }),
      ensureCollabDrawer: () => this.ensureCollabDrawer(),
      onAgentActivity: (ev) => {
        this.agentActivity?.onActivity(ev);
        this.embeddedPdf?.handleAgentActivity(ev);
      },
      onInverseDefectSignal: (sig) => {
        this.fireInverseDefectBeamForLine(sig.line);
      },
      showToast: (msg) => this.showToast(msg),
    });
  }
}

export type TeXlineAppInstance = TeXEditorApp;

export async function bootEditorApp(init: AppInitPayload | null): Promise<void> {
  await new TeXEditorApp().boot(init);
}
