import { applyPlatformDomClasses, getRemoteCompanionConfig } from './platform';
import { getCurrentLang, tr } from '../ui/i18n';
import type {
  RpcEventMap,
  RpcEventName,
  RpcMethodName,
  RpcRequestMap,
  RpcResponseMap,
} from './rpcTypes.generated';
export type {
  LocalOnlyRpcMethod,
  RpcEventMap,
  RpcEventName,
  RpcMethodName,
  RpcRequestMap,
  RpcResponseMap,
  SharedRpcMethod,
} from './rpcTypes.generated';
import {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  type AppSettings,
  type AutoCompileMode,
  type CustomCommandSpec,
  type EditorFontStyle,
  type PdfFitMode,
  type PdfPaperColor,
  type RemoteCompileConfig,
  type SyncProjectPolicy,
  type ThemePaletteId,
  type WindowLayoutMode,
} from '../core/settingsSchema';

export {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  type AppSettings,
  type AutoCompileMode,
  type CustomCommandSpec,
  type EditorFontStyle,
  type PdfFitMode,
  type PdfPaperColor,
  type RemoteCompileConfig,
  type SyncProjectPolicy,
  type ThemePaletteId,
  type WindowLayoutMode,
};

export const previewRpc = {
  prepare: 'tex.preview.prepare', request: 'tex.preview.request',
  cancel: 'tex.preview.cancel', release: 'tex.preview.release',
  ready: 'tex.preview.ready', done: 'tex.preview.done',
} as const;
export interface PreviewDone {
  revision: number; generation: number; preambleHash: string; outcome: 'ok' | 'miss';
  pdfPath: string; previewPage: number; slidePages?: number; resumedSlide?: boolean; readyHit: boolean;
  workerReadyMs: number; executionMs: number; finalTailMs: number; fallbackReason?: string;
}

export interface TexTools { pdflatex: boolean; xelatex: boolean; lualatex: boolean; latexmk: boolean; synctex: boolean; }
export interface FileStat { exists: boolean; mtimeMs?: number; size?: number; }
export interface ProjectEntry { name: string; relPath: string; fullPath: string; isDir: boolean; depth: number; }
export interface Diagnostic { file: string; line: number; severity: 'error' | 'warning'; message: string; }
export interface CompileDoneEvent {
  trialBackend?: 'experimental' | 'fallback';
  trialBibBackend?: 'experimental' | 'fallback';
  trialCheckMs?: number; texProcessMs?: number;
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

export interface AppInitPayload {
  wakeEditor?: string;
  trialAvailable?: boolean;
  version: string;
  role: 'editor' | 'pdf' | 'map';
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
const BUFFERED_STARTUP_EVENTS = new Set(['localAgent.request','app.openFile', 'pdf.load', 'pdf.restoreState', 'pdf.highlightSync', 'pdf.syncMeta', 'pdf.externalChanged', 'settings.updated']);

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
      if (msg.error === 'TEXLINE_SOURCE_ENCODING') entry.reject(new Error(tr(getCurrentLang(), 'source.encoding')));
      else if (msg.error === 'TEXLINE_SOURCE_INCOMPLETE') entry.reject(new Error(tr(getCurrentLang(), 'source.incomplete')));
      else if (typeof msg.error === 'string' && msg.error.startsWith('TEXLINE_SOURCE_RECOVERY:'))
        entry.reject(new Error(tr(getCurrentLang(), 'source.recovery', { path: msg.error.slice('TEXLINE_SOURCE_RECOVERY:'.length) })));
      else if (msg.error) entry.reject(new Error(String(msg.error)));
      else entry.resolve(msg.result);
    }
  }

  nativePreview = false;
  invoke<M extends RpcMethodName>(
    method: M,
    params?: Partial<RpcRequestMap[M]> & Record<string, unknown>,
  ): Promise<RpcResponseMap[M]>;
  invoke<T = any>(
    method: RpcMethodName,
    params?: Record<string, unknown>,
  ): Promise<T>;
  invoke<T = any>(method: RpcMethodName, params: Record<string, unknown> = {}): Promise<T> {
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
        if (method === 'app.init') this.nativePreview = this.transport === 'webview2' && value?.nativePreview === true;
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

  on<E extends RpcEventName>(event: E, handler: (data: RpcEventMap[E]) => void): () => void;
  on(event: RpcEventName, handler: EventHandler): () => void;
  on(event: RpcEventName, handler: EventHandler): () => void {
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
