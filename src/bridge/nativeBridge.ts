import { applyPlatformDomClasses, getRemoteCompanionConfig } from './platform';

export const previewRpc = {
  prepare: 'tex.preview.prepare', request: 'tex.preview.request',
  cancel: 'tex.preview.cancel', release: 'tex.preview.release',
  ready: 'tex.preview.ready', done: 'tex.preview.done',
} as const;
export interface PreviewDone {
  revision: number; generation: number; preambleHash: string; outcome: 'ok' | 'miss';
  pdfPath: string; previewPage: 2; readyHit: boolean;
  workerReadyMs: number; executionMs: number; finalTailMs: number; fallbackReason?: string;
}

export interface TexTools { pdflatex: boolean; xelatex: boolean; lualatex: boolean; latexmk: boolean; synctex: boolean; }
export interface FileStat { exists: boolean; mtimeMs?: number; size?: number; }
export interface ProjectEntry { name: string; relPath: string; fullPath: string; isDir: boolean; depth: number; }
export interface Diagnostic { file: string; line: number; severity: 'error' | 'warning'; message: string; }
export interface CompileDoneEvent {
  ok: boolean; cancelled: boolean; exitCode: number; durationMs: number;
  engine: string; rootPath: string; pdfPath: string; log: string; diagnostics: Diagnostic[];
  passes?: number; bibTool?: string;
  localPdfPath?: string; syncPdfPath?: string; cacheDir?: string; wroteBack?: boolean;
}
export interface SyncFolderInfo {
  isDropbox: boolean;
  isSync: boolean;
  provider: string;
  rootDir: string;
}
export interface SyncProjectPolicy {
  mode: 'local-only' | 'auto-writeback';
  includeSynctex?: boolean;
  followSyncPdf?: boolean;
}
export interface RemoteCompileConfig {
  host: string;
  port: number;
  remoteRoot: string;
  engine: 'xelatex' | 'pdflatex' | 'lualatex' | 'latexmk';
  syncMode: 'shared-cloud' | 'scp-upload';
}
export interface ConflictCopyEntry { name: string; path: string; mtimeMs: number; size: number; }
export interface PdfSyncMetaPayload {
  logicalDocId?: string;
  reloadPath?: string;
  isSyncDoc: boolean;
  localPdfPath: string;
  syncPdfPath: string;
  activeSource: 'local' | 'sync';
  pendingPublish: boolean;
  synctexPdfPath?: string;
  docDir?: string;
}
export interface SynctexForwardResult { ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number; error?: string; }
export interface SynctexInverseResult { ok: boolean; file?: string; line?: number; col?: number; error?: string; }
export interface WindowBounds {
  x: number; y: number; width: number; height: number; maximized: boolean; open?: boolean;
  workLeft?: number; workTop?: number; workWidth?: number; workHeight?: number;
}
export interface CollabFileEntry { relPath: string; size: number; sha256: string; }
export interface CliModelOption {
  id: string; name: string; defaultEffort?: string;
  efforts: string[]; serviceTiers: { id: string; name: string }[];
}
export interface CliCapabilities {
  fromPlanCache: boolean; defaultModel: string; defaultEffort: string; defaultServiceTier: string;
  models: CliModelOption[];
}
export interface CliAgentInfo {
  id: 'codex' | 'claude' | 'gemini'; installed: boolean; executable: boolean;
  executablePath: string; version: string; authState: 'ready' | 'signed_out' | 'unknown' | 'missing'; detail: string;
  capabilities?: CliCapabilities;
}
export interface AgentStreamEvent { jobId: string; kind: 'started' | 'delta' | 'done' | 'error' | 'cancelled'; text?: string; error?: string; }
export interface PreloadedDoc { path: string; content: string; sha256?: string; hasBom?: boolean; stat?: FileStat; existingPdf?: string; }

export type PdfPaperColor = 'white' | 'warm' | 'cool' | 'sage' | 'night';
export type PdfFitMode = 'fitContent' | 'fitWidth' | 'fitPage' | 'actual';
export type WindowLayoutMode = 'dual' | 'single';
export type AutoCompileMode = 'manual' | 'onSave' | 'onPause';
export type EditorFontStyle = 'editorial-sans' | 'editorial-serif' | 'geist-mono' | 'jetbrains-mono' | 'consolas';

export type ThemePaletteId = 'light-classic' | 'dark-obsidian' | 'nord-frost' | 'slate-ink' | 'forest-night' | 'paper-sepia';

export interface CustomCommandSpec {
  id: string;
  name: string;
  executable: string;
  args: string[];
  scope: 'file' | 'selection' | 'document';
  replaceOutput?: boolean;
}

export interface AppSettings {
  settingsSchemaVersion?: number;
  onboardingCompleted?: boolean;
  authorName?: string;
  agentBackend?: 'codex' | 'claude' | 'gemini' | 'openai' | 'anthropic' | 'gemini_api' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama';
  agentModel?: string;
  agentEffort?: string;
  agentServiceTier?: 'standard' | 'fast' | 'flex';
  agentCompatUrl?: string;
  agentOllamaUrl?: string;
  language: 'zh' | 'en';
  reduceMotion: boolean;
  darkTheme: boolean;
  themePalette: ThemePaletteId;
  customCss: string;
  autoDetectSlides: boolean;
  startupAction: 'blank' | 'template' | 'open';
  openPdfOnStart: boolean;
  showRecentOnBlank: boolean;
  recentFiles: string[];
  editorFontFamily: EditorFontStyle;
  editorFontSize: number;
  editorLineHeight: number;
  showLineNumbers: boolean;
  wordWrap: boolean;
  autoIndent: boolean;
  indentWidth: number;
  highlightCurrentLine: boolean;
  focusShowLineNumbers: boolean;
  focusPaperWarm: boolean;
  focusMaxWidth: number;
  spotlightEnabled: boolean;
  typewriterMode: boolean;
  autoWrapBrackets: boolean;
  mathPreviewEnabled: boolean;
  contextChipsEnabled: boolean;
  editorHoverPeekEnabled: boolean;
  pdfHoverPreviewEnabled: boolean;
  texlabEnabled: boolean;
  showStatusReview: boolean;
  showStatusAi: boolean;
  liveMathMode: boolean;
  autoFoldPreamble: boolean;
  completionMode: 'off' | 'manual' | 'auto';
  pdfPaperColor: PdfPaperColor;
  pdfFitMode: PdfFitMode;
  windowLayoutMode: WindowLayoutMode;
  singleWindowSplitRatio: number;
  singleWindowPdfVisible: boolean;
  showOutline: boolean;
  sidebarTab: 'sections' | 'theorems' | 'files' | 'labels';
  preferredEngine: 'auto' | 'xelatex' | 'pdflatex' | 'lualatex' | 'latexmk';
  autoCompileMode: AutoCompileMode;
  liveTexPreview: boolean;
  rememberWorkspaceLayout: boolean;
  autoHideOutput: boolean;
  enabledExtensions: Record<string, boolean>;
  customCommands: CustomCommandSpec[];
  syncCustomDirs?: string[];
  syncProjectPolicies?: Record<string, SyncProjectPolicy>;
  syncIncludeSynctexDefault?: boolean;
  remoteCompileConfig?: RemoteCompileConfig;
  localAgentEnabled?: boolean;
  localAgentAllowAutoWrite?: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  settingsSchemaVersion: 4, onboardingCompleted: false, language: 'zh', reduceMotion: false,
  darkTheme: false, themePalette: 'light-classic', customCss: '',
  autoDetectSlides: true, startupAction: 'blank', openPdfOnStart: false, showRecentOnBlank: true, recentFiles: [],
  editorFontFamily: 'geist-mono', editorFontSize: 14, editorLineHeight: 1.65,
  showLineNumbers: true, wordWrap: true, autoIndent: true, indentWidth: 2, highlightCurrentLine: true,
  focusShowLineNumbers: false, focusPaperWarm: true, focusMaxWidth: 760, spotlightEnabled: false,
  typewriterMode: false, autoWrapBrackets: true, mathPreviewEnabled: false, contextChipsEnabled: false,
  editorHoverPeekEnabled: true, pdfHoverPreviewEnabled: true, texlabEnabled: false,
  showStatusReview: false, showStatusAi: true, liveMathMode: false,
  autoFoldPreamble: false, completionMode: 'off',
  pdfPaperColor: 'white', pdfFitMode: 'fitWidth',
  windowLayoutMode: 'dual', singleWindowSplitRatio: 0.50, singleWindowPdfVisible: true,
  showOutline: true, sidebarTab: 'sections', preferredEngine: 'auto', autoCompileMode: 'manual', liveTexPreview: true,
  rememberWorkspaceLayout: true, autoHideOutput: true,
  enabledExtensions: {}, customCommands: [],
  syncCustomDirs: [], syncProjectPolicies: {}, syncIncludeSynctexDefault: false,
  remoteCompileConfig: { host: '', port: 22, remoteRoot: '', engine: 'xelatex', syncMode: 'shared-cloud' },
  localAgentEnabled: false,
  localAgentAllowAutoWrite: false,
};

export interface AppInitPayload {
  version: string;
  role: 'editor' | 'pdf';
  initialFile: string;
  initialDoc?: PreloadedDoc;
  pendingPdfRestore?: Record<string, unknown>;
  pendingForwardSync?: { page: number; x: number; y: number; w: number; h: number };
  pendingPdfSyncMeta?: PdfSyncMetaPayload;
  bootElapsedMs?: number;
  activePdfPath: string;
  activePdfTitle: string;
  maximized: boolean;
  fullscreen: boolean;
  dpiScale: number;
  allowCapture: boolean;
  verifyDir: string;
  texTools: TexTools;
  settings: Partial<AppSettings>;
}

declare global {
  interface Window {
    chrome?: {
      webview?: {
        postMessage(msg: unknown): void;
        addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
      };
    };
  }
}

type EventHandler = (data: any) => void;
const BUFFERED_STARTUP_EVENTS = new Set(['app.openFile', 'pdf.load', 'pdf.restoreState', 'pdf.highlightSync', 'pdf.syncMeta', 'pdf.externalChanged', 'settings.updated']);

export type BridgeTransportKind = 'webview2' | 'webkit' | 'remote-ws' | 'none';

export class NativeBridge {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Map<string, Set<EventHandler>>();
  private earlyEventQueue = new Map<string, any[]>();
  private remoteSocket: WebSocket | null = null;
  private remoteInit: string | null = null;
  private workspaceRoot = '';
  private remoteReconnectTimer: number | null = null;
  public readonly transport: BridgeTransportKind;
  public readonly isNative: boolean;

  constructor() {
    applyPlatformDomClasses();
    const hasWebView2 = Boolean(typeof window !== 'undefined' && window.chrome?.webview);
    const hasWebKit = Boolean(typeof window !== 'undefined' && window.webkit?.messageHandlers?.texline);
    const remoteCfg = getRemoteCompanionConfig();

    if (hasWebView2) {
      this.transport = 'webview2';
      this.isNative = true;
      window.chrome!.webview!.addEventListener('message', (ev) => {
        const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        this.handleIncomingMessage(msg);
      });
    } else if (hasWebKit) {
      this.transport = 'webkit';
      this.isNative = true;
      window.__texlineNativeReceive = (raw: unknown) => {
        try {
          const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
          this.handleIncomingMessage(msg);
        } catch { /* ignore malformed payload */ }
      };
    } else if (remoteCfg) {
      this.transport = 'remote-ws';
      this.isNative = true;
      this.connectRemoteSocket(remoteCfg.wsUrl, remoteCfg.token);
    } else {
      this.transport = 'none';
      this.isNative = false;
    }
  }

  private connectRemoteSocket(wsUrl: string, token: string): void {
    const sep = wsUrl.includes('?') ? '&' : '?';
    const fullUrl = token ? `${wsUrl}${sep}token=${encodeURIComponent(token)}` : wsUrl;
    const ws = new WebSocket(fullUrl);
    this.remoteSocket = ws;
    ws.addEventListener('open', () => {
      if (this.remoteSocket !== ws) return;
      if (this.remoteInit) {
        ws.send(this.remoteInit);
        this.remoteInit = null;
      }
      this.emitLocalEvent('remote.connectionState', { connected: true });
    });
    ws.addEventListener('message', (ev) => {
      if (this.remoteSocket !== ws) return;
      try {
        const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        this.handleIncomingMessage(msg);
      } catch { /* ignore */ }
    });
    ws.addEventListener('close', () => {
      if (this.remoteSocket !== ws) return;
      this.remoteSocket = null;
      this.remoteInit = null;
      this.emitLocalEvent('remote.connectionState', { connected: false });
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        entry.reject(new Error('Remote companion disconnected'));
      }
      if (this.remoteReconnectTimer !== null) window.clearTimeout(this.remoteReconnectTimer);
      this.remoteReconnectTimer = window.setTimeout(() => {
        this.remoteReconnectTimer = null;
        this.connectRemoteSocket(wsUrl, token);
      }, 1600);
    });
  }

  private emitLocalEvent(event: string, data: unknown): void {
    const set = this.listeners.get(event);
    if (set) set.forEach((fn) => fn(data));
  }

  private handleIncomingMessage(msg: any): void {
    if (!msg || typeof msg !== 'object') return;
    if ('event' in msg) {
      const set = this.listeners.get(msg.event);
      if (set && set.size > 0) {
        set.forEach((fn) => fn(msg.data));
      } else if (BUFFERED_STARTUP_EVENTS.has(msg.event)) {
        const q = this.earlyEventQueue.get(msg.event) || [];
        if (q.length < 16) q.push(msg.data);
        this.earlyEventQueue.set(msg.event, q);
      }
      return;
    }
    if ('id' in msg) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(String(msg.error)));
      else entry.resolve(msg.result);
    }
  }

  invoke<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.transport === 'none') {
      return Promise.reject(new Error(`Native host unavailable (${method})`));
    }
    if (this.workspaceRoot && (method === 'file.openDialog' || method === 'file.saveDialog')) {
      return import('./remoteFiles').then(({ pickRemoteFile }) =>
        pickRemoteFile(this, this.workspaceRoot, method === 'file.saveDialog', String(params.defaultName || 'untitled.tex'))
      ) as Promise<T>;
    }
    const id = this.nextId++;
    const payload = { id, method, params };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: value => {
        if (method === 'app.init' && this.transport !== 'webview2' && typeof value?.workspaceRoot === 'string') {
          this.workspaceRoot = value.workspaceRoot;
        }
        resolve(value);
      }, reject });
      if (this.transport === 'webview2') {
        window.chrome!.webview!.postMessage(payload);
      } else if (this.transport === 'webkit') {
        window.webkit!.messageHandlers!.texline!.postMessage(payload);
      } else if (this.transport === 'remote-ws') {
        const encoded = JSON.stringify(payload);
        if (this.remoteSocket && this.remoteSocket.readyState === WebSocket.OPEN) {
          this.remoteSocket.send(encoded);
        } else {
          // Only the initial handshake can wait for a socket. Never replay a save on reconnect.
          if (method === 'app.init' && this.remoteSocket?.readyState === WebSocket.CONNECTING && !this.remoteInit) {
            this.remoteInit = encoded;
          } else {
            this.pending.delete(id);
            reject(new Error('Remote companion disconnected'));
          }
        }
      }
    });
  }

  on(event: string, handler: EventHandler): () => void {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(handler);
    const queued = this.earlyEventQueue.get(event);
    if (queued?.length) {
      this.earlyEventQueue.delete(event);
      queueMicrotask(() => {
        for (const payload of queued) {
          if (set!.has(handler)) handler(payload);
        }
      });
    }
    return () => set!.delete(handler);
  }
}

export const bridge = new NativeBridge();
