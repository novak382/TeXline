import { bridge, type CompileDoneEvent, type Diagnostic, type SynctexForwardResult } from '../../bridge/nativeBridge';
import type { OutlineHeading, LabelAnchor } from '../../editor/latexEditor';
import type { VerifiedAgentPatch } from './agentProtocol';
import { analyzeManuscriptPreflight } from '../article/preflightAnalyzer';
import {
  sanitizeClientDisplayName,
  type AiPilotActivityEvent,
  type AiPilotClientInfo,
} from './agentActivity';
import { classifyOpticalDiff, type OpticalImpactSummary } from '../../pdf/opticalDiffModel';

export function isLocalAgentDesktopTransport(): boolean {
  if (!bridge.isNative) return false;
  return bridge.transport === 'webview2' || bridge.transport === 'webkit' || bridge.transport === undefined;
}

export interface LocalAgentRequestEvent {
  reqId: string;
  operationId?: string;
  controlEpoch?: number;
  tool: string;
  args?: Record<string, unknown>;
  client?: AiPilotClientInfo;
  workspaceDir?: string;
  targetFile?: string;
  workspaceGen?: number;
  silent?: boolean;
}

export interface LocalAgentTabSummary {
  path: string;
  name: string;
  dirty: boolean;
  active: boolean;
}

export interface LocalAgentDocIdentity {
  bufferId: string;
  filePath: string;
  docGen: number;
  docVersion: number;
}

export interface LocalAgentSelectionSummary {
  fromLine: number;
  fromCol: number;
  toLine: number;
  toCol: number;
  text: string;
  truncated: boolean;
}

export interface LocalAgentPdfStateSummary {
  open: boolean;
  page: number;
  totalPages: number;
  zoom: number;
  stale: boolean;
}

export interface LocalAgentHost {
  getWorkspaceDir: () => string;
  getActiveFilePath: () => string;
  getRootTexPath: () => string;
  getActivePdfPath: () => string;
  getOpenTabs: () => LocalAgentTabSummary[];
  getCursorPosition: () => { line: number; col: number };
  getSelection?: () => LocalAgentSelectionSummary;
  getViewportLines?: () => { topLine: number; bottomLine: number };
  getPdfState?: () => LocalAgentPdfStateSummary;
  getPendingReviewCount?: () => number;
  getOpticalImpactSummary?: (targetPages?: number[]) => OpticalImpactSummary;
  getBaselineSha256?: () => string;
  getPreferredEngine: () => string;
  isDirty: () => boolean;
  isCompiling?: () => boolean;
  hasValidBaseline?: () => boolean;
  getActiveDocIdentity?: () => LocalAgentDocIdentity;
  isAutoWriteAllowed: () => boolean;
  getEditorText: () => string;
  getCompileLog: () => string;
  getDiagnostics: () => Diagnostic[];
  getOutlineHeadings: () => OutlineHeading[];
  getLabels: () => LabelAnchor[];
  getAuxLabels: () => Map<string, { num: string; kind?: string }>;
  getBibEntries: () => Promise<{ key: string; author?: string; year?: string; title?: string; venue?: string }[]>;
  getProjectFigures: () => Promise<string[]>;
  compileCurrent: (engineOverride?: string, approvedWorkspaceDir?: string, operationId?: string) => Promise<CompileDoneEvent | null>;
  stopCompile?: () => void;
  openFileInWorkspace: (absOrRelPath: string) => Promise<boolean>;
  jumpToLine: (
    line: number,
    syncPdf: boolean,
    opts?: { focusPdf?: boolean; source?: 'manual' | 'agent'; clientName?: string },
  ) => Promise<boolean>;
  routePatchesToReview: (
    patches: VerifiedAgentPatch[],
    agentName: string,
    expectedIdentity?: LocalAgentDocIdentity,
    opts?: { presentation?: 'auto' | 'quiet'; isAuthorized?: () => boolean },
  ) => Promise<{ ok: boolean; count: number; suggestionIds?: string[]; error?: string; code?: number }>;
  applyPatchesAndDiff: (
    patches: VerifiedAgentPatch[],
    expectedIdentity?: LocalAgentDocIdentity,
    approvedWorkspaceDir?: string,
    opts?: { operationId?: string; isAuthorized?: () => boolean; onCompileStart?: () => void },
  ) => Promise<{ ok: boolean; compiled?: boolean; sha256?: string; error?: string; code?: number }>;
  revertReviewSuggestions?: (
    filePath: string,
    suggestionIds: string[],
    opts?: { workspaceDir?: string; isAuthorized?: () => boolean },
  ) => Promise<{ ok: boolean; revertedCount: number; error?: string; code?: number }>;
  revertAppliedTurn?: (
    filePath: string,
    preContent: string,
    expectedPostSha256: string,
    approvedWorkspaceDir?: string,
    opts?: { operationId?: string; isAuthorized?: () => boolean; onCompileStart?: () => void },
  ) => Promise<{ ok: boolean; sha256?: string; error?: string; code?: number }>;
  emitTelemetry?: (activity: Partial<AiPilotActivityEvent>) => void;
  onInverseDefectSignal?: (signal: { line: number; page: number; x: number; y: number; w: number; h: number }) => void;
  showToast: (msg: string) => void;
}

interface IncomingHunk {
  old_text?: unknown;
  new_text?: unknown;
  line_hint?: unknown;
  note?: unknown;
}

interface AgentTurnRecord {
  turnId: string;
  mode: 'queued_for_review' | 'applied_and_diffed';
  workspaceDir: string;
  file: string;
  suggestionIds: string[];
  preContent?: string;
  postSha256?: string;
  lineRanges: Array<{ startLine: number; endLine: number }>;
  createdAt: number;
  reverting?: boolean;
}

export interface OverfullBoxRecord {
  file: string;
  line: number;
  pt: number;
  message: string;
}

const MAX_AGENT_TURNS = 20;
const MAX_ABORTED_OPS = 128;
const MAX_SELECTION_CHARS = 4000;
const MAX_TRACE_LINES = 32;
const MAX_TURN_ID_LEN = 128;

function makeHttpError(message: string, code: number): Error & { code: number } {
  const err = new Error(message) as Error & { code: number };
  err.code = code;
  return err;
}

function normalizePathSlashes(p: string): string {
  const clean = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return clean || (p.startsWith('/') ? '/' : '');
}

function isWindowsPath(p: string): boolean {
  return /^[a-zA-Z]:\//.test(p) || p.startsWith('//');
}

export function isSamePlatformPath(a: string, b: string): boolean {
  const na = normalizePathSlashes(a);
  const nb = normalizePathSlashes(b);
  if (!na || !nb) return na === nb;
  if (isWindowsPath(na) || isWindowsPath(nb)) {
    return na.toLowerCase() === nb.toLowerCase();
  }
  return na === nb;
}

function isInsideWorkspace(workspaceDir: string, candidatePath: string): boolean {
  const ws = normalizePathSlashes(workspaceDir);
  const cand = normalizePathSlashes(candidatePath);
  if (!ws || !cand) return false;
  const isWin = isWindowsPath(ws) || isWindowsPath(cand);
  const a = isWin ? ws.toLowerCase() : ws;
  const b = isWin ? cand.toLowerCase() : cand;
  if (a === '/') return b.startsWith('/');
  return b === a || b.startsWith(`${a}/`);
}

function resolveWorkspaceFile(workspaceDir: string, activeFile: string, requested?: string): { ok: boolean; path?: string; error?: string } {
  if (!requested || !requested.trim()) {
    if (!activeFile) return { ok: false, error: 'No active .tex document is open in TeXline' };
    return { ok: true, path: activeFile };
  }
  const raw = requested.trim();
  if (/^[a-zA-Z]:(?![\\/])/.test(raw)) {
    return { ok: false, error: 'Drive-relative paths are not allowed' };
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    return { ok: false, error: 'Network and extended paths are not allowed' };
  }
  const isAbs = /^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/');
  if (!workspaceDir) {
    if (isAbs && activeFile && isSamePlatformPath(raw, activeFile)) {
      return { ok: true, path: activeFile };
    }
    return { ok: false, error: 'No open workspace directory' };
  }

  const sep = workspaceDir.includes('\\') ? '\\' : '/';
  const combined = isAbs ? raw : `${workspaceDir.replace(/[\\/]+$/, '')}${sep}${raw.replace(/^[\\/]+/, '')}`;
  const parts = normalizePathSlashes(combined).split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      if (resolved.length === 0 && combined.startsWith('/')) resolved.push('');
      continue;
    }
    if (part === '..') {
      return { ok: false, error: 'Path traversal (..) is not allowed' };
    }
    resolved.push(part);
  }
  const norm = resolved.join(sep);
  if (!isInsideWorkspace(workspaceDir, norm)) {
    return { ok: false, error: 'Path is outside the open workspace directory' };
  }
  return { ok: true, path: norm };
}

function extractBoxLineNumber(lineText: string): number {
  const m = /\bat\s+lines?\s+(\d+)/i.exec(lineText);
  return m ? Number(m[1]) : 0;
}

export function parseOverfullBoxes(log: string, activeFile: string): OverfullBoxRecord[] {
  const out: OverfullBoxRecord[] = [];
  const seen = new Set<string>();
  for (const ln of (log || '').split(/\r?\n/)) {
    const m = /\bOverfull\s+\\[hv]box\s+\(([^)]+)\)/i.exec(ln);
    if (!m) continue;
    const lineNum = extractBoxLineNumber(ln);
    const ptMatch = /([\d.]+)\s*pt/i.exec(m[1] || '');
    const pt = ptMatch ? Number(ptMatch[1]) : 0;
    const msg = ln.trim().slice(0, 180);
    const key = `${lineNum}:${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: activeFile, line: lineNum, pt: Number.isFinite(pt) ? pt : 0, message: msg });
  }
  return out;
}

function parseAllBoxWarnings(log: string, activeFile: string): Array<{ file: string; line: number; message: string }> {
  const out: Array<{ file: string; line: number; message: string }> = [];
  const seen = new Set<string>();
  for (const ln of (log || '').split(/\r?\n/)) {
    if (!/\b(?:Overfull|Underfull)\s+\\[hv]box\s+\([^)]+\)/i.test(ln)) continue;
    const lineNum = extractBoxLineNumber(ln);
    const msg = ln.trim().slice(0, 180);
    const key = `${lineNum}:${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: activeFile, line: lineNum, message: msg });
  }
  return out;
}

function mapSynctexBoxToViewport(
  vp: { width: number; height: number; viewBox?: number[]; convertToViewportPoint?: (x: number, y: number) => number[] },
  synctexPt: { x: number; y: number; w: number; h: number },
  fallbackScale: number,
): { x: number; topY: number; bottomY: number } {
  const hPt = Math.max(12, synctexPt.h > 0 ? synctexPt.h : 14);
  const topPt = Math.max(0, synctexPt.y - hPt);
  const basePt = synctexPt.y;
  if (typeof vp.convertToViewportPoint === 'function' && Array.isArray(vp.viewBox) && vp.viewBox.length >= 4) {
    const vx0 = vp.viewBox[0];
    const vy1 = vp.viewBox[3];
    const pTop = vp.convertToViewportPoint(vx0 + synctexPt.x, vy1 - topPt);
    const pBase = vp.convertToViewportPoint(vx0 + synctexPt.x, vy1 - basePt);
    if (
      Array.isArray(pTop) && Array.isArray(pBase) &&
      Number.isFinite(pTop[0]) && Number.isFinite(pTop[1]) &&
      Number.isFinite(pBase[0]) && Number.isFinite(pBase[1])
    ) {
      return {
        x: Math.max(0, Math.min(vp.width, Math.min(pTop[0], pBase[0]))),
        topY: Math.max(0, Math.min(vp.height, Math.min(pTop[1], pBase[1]))),
        bottomY: Math.max(0, Math.min(vp.height, Math.max(pTop[1], pBase[1]))),
      };
    }
  }
  return {
    x: Math.max(0, synctexPt.x * fallbackScale),
    topY: Math.max(0, topPt * fallbackScale),
    bottomY: Math.max(0, basePt * fallbackScale),
  };
}

function computePatchLineRanges(
  docText: string,
  patches: readonly VerifiedAgentPatch[],
): Array<{ startLine: number; endLine: number }> {
  const ranges: Array<{ startLine: number; endLine: number }> = [];
  let cursorPos = 0;
  let cursorLine = 1;
  const advanceTo = (target: number): number => {
    const clamped = Math.max(0, Math.min(target, docText.length));
    if (clamped < cursorPos) {
      cursorPos = 0;
      cursorLine = 1;
    }
    for (let i = cursorPos; i < clamped; i++) {
      if (docText.charCodeAt(i) === 10) cursorLine++;
    }
    cursorPos = clamped;
    return cursorLine;
  };
  for (const p of patches) {
    const startLine = advanceTo(p.from);
    const endLine = advanceTo(Math.max(p.from, p.to));
    ranges.push({ startLine, endLine });
  }
  return ranges;
}

export function resolveHunksAgainstDocument(
  docText: string,
  rawHunks: readonly IncomingHunk[],
  summary?: string,
): { ok: boolean; patches: VerifiedAgentPatch[]; error?: string } {
  if (!Array.isArray(rawHunks) || rawHunks.length === 0) {
    return { ok: false, patches: [], error: 'hunks must be a non-empty array' };
  }
  const patches: VerifiedAgentPatch[] = [];

  for (let idx = 0; idx < rawHunks.length; idx++) {
    const h = rawHunks[idx];
    const oldText = typeof h?.old_text === 'string' ? h.old_text : '';
    if (!oldText) {
      return { ok: false, patches: [], error: `Hunk #${idx + 1} is missing non-empty string old_text` };
    }
    if (typeof h?.new_text !== 'string') {
      return { ok: false, patches: [], error: `Hunk #${idx + 1} must provide string new_text (use "" for explicit deletion)` };
    }
    const newText = h.new_text;

    const matches: Array<{ pos: number; line: number }> = [];
    let scanPos = 0;
    let countedPos = 0;
    let curLine = 1;
    while (scanPos <= docText.length - oldText.length) {
      const hit = docText.indexOf(oldText, scanPos);
      if (hit < 0) break;
      for (let i = countedPos; i < hit; i++) {
        if (docText.charCodeAt(i) === 10) curLine++;
      }
      countedPos = hit;
      matches.push({ pos: hit, line: curLine });
      scanPos = hit + 1;
    }

    if (matches.length === 0) {
      return { ok: false, patches: [], error: `Hunk #${idx + 1} old_text was not found in document` };
    }

    let chosen = matches[0].pos;
    if (matches.length > 1) {
      const hint = typeof h.line_hint === 'number' && Number.isFinite(h.line_hint) ? Math.round(h.line_hint) : 0;
      if (hint <= 0) {
        return {
          ok: false,
          patches: [],
          error: `Hunk #${idx + 1} matched ${matches.length} locations; provide more context or line_hint`,
        };
      }
      let bestDist = Infinity;
      let tie = false;
      for (const m of matches) {
        const dist = Math.abs(m.line - hint);
        if (dist < bestDist) {
          bestDist = dist;
          chosen = m.pos;
          tie = false;
        } else if (dist === bestDist) {
          tie = true;
        }
      }
      if (tie) {
        return { ok: false, patches: [], error: `Hunk #${idx + 1} line_hint=${hint} is ambiguous` };
      }
    }

    patches.push({
      from: chosen,
      to: chosen + oldText.length,
      oldText,
      replacement: newText,
      note: (typeof h.note === 'string' && h.note.trim()) ? h.note.trim() : (summary || ''),
    });
  }

  const sorted = [...patches].sort((a, b) => a.from - b.from);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].from < sorted[i - 1].to) {
      return { ok: false, patches: [], error: 'Proposed hunks overlap each other' };
    }
  }
  return { ok: true, patches: sorted };
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  const url = canvas.toDataURL('image/png');
  const idx = url.indexOf(',');
  return idx >= 0 ? url.slice(idx + 1) : '';
}

export interface RequestContext {
  workspaceDir: string;
  targetFile?: string;
  workspaceGen?: number;
  reqId?: string;
  operationId?: string;
  controlEpoch?: number;
  client?: AiPilotClientInfo;
  silent?: boolean;
  replyTelemetry?: Record<string, unknown>;
}

export class LocalAgentBridgeController {
  private unsub: (() => void) | null = null;
  private cleanups: Array<() => void> = [];
  private lastAckedSig = '';
  private pendingSig: string | null = null;
  private ackedWorkspaceGen = 0;
  private syncSeq = 0;

  private liveControlEpoch = 0;
  private paused = false;
  private readonly abortedOps = new Set<string>();
  private readonly turnHistory: AgentTurnRecord[] = [];
  private turnSeq = 0;
  private activeAgentCompileOpId: string | null = null;
  private lastAuxSnapshotFile = '';
  private lastAuxSnapshot = new Map<string, { num: string; kind?: string }>();
  private lastTracedDiagCounts: { file: string; errors: number; overfull: number } | null = null;

  constructor(private host: LocalAgentHost) {
    if (isLocalAgentDesktopTransport()) {
      this.unsub = bridge.on('localAgent.request', (ev: LocalAgentRequestEvent) => {
        void this.handleRequest(ev);
      });
    }
  }

  public addCleanup(fn: () => void): void {
    this.cleanups.push(fn);
  }

  public destroy(): void {
    this.unsub?.();
    this.unsub = null;
    for (const fn of this.cleanups.splice(0)) {
      try { fn(); } catch { /* ignore */ }
    }
    this.abortedOps.clear();
    this.lastAuxSnapshot.clear();
    this.turnHistory.length = 0;
    this.activeAgentCompileOpId = null;
    this.pendingSig = null;
  }

  public getLiveControlEpoch(): number {
    return this.liveControlEpoch;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public syncControlState(st: { paused?: boolean; controlEpoch?: number }): void {
    if (typeof st.controlEpoch === 'number' && Number.isFinite(st.controlEpoch) && st.controlEpoch > this.liveControlEpoch) {
      this.liveControlEpoch = st.controlEpoch;
    }
    if (typeof st.paused === 'boolean') {
      this.paused = st.paused;
      if (this.paused) this.stopAgentOwnedCompile();
    }
  }

  public getActiveAgentCompileOpId(): string | null {
    return this.activeAgentCompileOpId;
  }

  public stopAgentOwnedCompile(): boolean {
    if (!this.activeAgentCompileOpId) return false;
    this.host.stopCompile?.();
    return true;
  }

  public noteLocalYield(nextEpoch?: number): void {
    this.liveControlEpoch = typeof nextEpoch === 'number' && nextEpoch > this.liveControlEpoch
      ? nextEpoch
      : this.liveControlEpoch + 1;
    this.stopAgentOwnedCompile();
  }

  public handleActivitySignal(ev: AiPilotActivityEvent): void {
    if (!ev) return;
    if (typeof ev.controlEpoch === 'number' && Number.isFinite(ev.controlEpoch) && ev.controlEpoch > this.liveControlEpoch) {
      this.liveControlEpoch = ev.controlEpoch;
    }
    if (ev.stage === 'paused') {
      this.paused = true;
      this.stopAgentOwnedCompile();
    } else if (ev.stage === 'resumed') {
      this.paused = false;
    } else if (ev.stage === 'cancelled' || ev.timedOut === true) {
      if (ev.operationId) this.recordAbortedOp(ev.operationId);
      if (ev.reqId) this.recordAbortedOp(ev.reqId);
      const isGlobalYield = !ev.operationId && !ev.reqId;
      const ownsActiveCompile =
        this.activeAgentCompileOpId !== null &&
        (isGlobalYield ||
          ev.operationId === this.activeAgentCompileOpId ||
          ev.reqId === this.activeAgentCompileOpId);
      if (ownsActiveCompile) {
        this.stopAgentOwnedCompile();
      }
    }
  }

  private recordAbortedOp(opId: string): void {
    if (!opId) return;
    this.abortedOps.delete(opId);
    this.abortedOps.add(opId);
    while (this.abortedOps.size > MAX_ABORTED_OPS) {
      const oldest = this.abortedOps.values().next().value;
      if (oldest === undefined) break;
      this.abortedOps.delete(oldest);
    }
  }

  private recordTurn(turn: AgentTurnRecord): void {
    this.turnHistory.push(turn);
    while (this.turnHistory.length > MAX_AGENT_TURNS) {
      this.turnHistory.shift();
    }
  }

  public syncWorkspaceToNative(force = false): void {
    if (!isLocalAgentDesktopTransport()) return;
    const workspaceDir = this.host.getWorkspaceDir();
    const activeFile = this.host.getActiveFilePath();
    const sig = `${workspaceDir}\0${activeFile}`;
    if (!force && sig === this.lastAckedSig && this.pendingSig === null) return;
    const seq = ++this.syncSeq;
    this.pendingSig = sig;
    void bridge
      .invoke<{ ok?: boolean; workspaceGen?: number }>('localAgent.setWorkspace', { workspaceDir, activeFile })
      .then((res) => {
        if (seq !== this.syncSeq) return;
        this.pendingSig = null;
        if (res && res.ok !== false) {
          this.lastAckedSig = sig;
          if (typeof res.workspaceGen === 'number' && Number.isFinite(res.workspaceGen)) {
            this.ackedWorkspaceGen = res.workspaceGen;
          }
        }
      })
      .catch(() => {
        if (seq === this.syncSeq) this.pendingSig = null;
      });
  }

  private isContextAuthorized(ctx?: RequestContext, opts?: { allowWhenPaused?: boolean }): boolean {
    if (!ctx) return true;
    if (this.paused && !opts?.allowWhenPaused) return false;
    if (
      typeof ctx.controlEpoch === 'number' &&
      Number.isFinite(ctx.controlEpoch) &&
      this.liveControlEpoch > 0 &&
      ctx.controlEpoch < this.liveControlEpoch
    ) {
      return false;
    }
    if ((ctx.operationId && this.abortedOps.has(ctx.operationId)) || (ctx.reqId && this.abortedOps.has(ctx.reqId))) {
      return false;
    }
    return true;
  }

  private assertRequestAuthorized(ctx?: RequestContext, opts?: { allowWhenPaused?: boolean }): void {
    if (!ctx) return;
    if (this.paused && !opts?.allowWhenPaused) {
      throw makeHttpError('Paused by user in TeXline', 409);
    }
    if (
      typeof ctx.controlEpoch === 'number' &&
      Number.isFinite(ctx.controlEpoch) &&
      this.liveControlEpoch > 0 &&
      ctx.controlEpoch < this.liveControlEpoch
    ) {
      throw makeHttpError('Interrupted by user in TeXline', 409);
    }
    if ((ctx.operationId && this.abortedOps.has(ctx.operationId)) || (ctx.reqId && this.abortedOps.has(ctx.reqId))) {
      throw makeHttpError('Operation cancelled by user in TeXline', 409);
    }
  }

  private assertRequestWorkspaceDirUnchanged(ctx?: RequestContext): void {
    if (!ctx) return;
    const liveWs = this.host.getWorkspaceDir();
    if (ctx.workspaceDir && (!liveWs || !isSamePlatformPath(ctx.workspaceDir, liveWs))) {
      throw makeHttpError('Active workspace no longer matches validated request workspace', 409);
    }
  }

  private assertRequestWorkspaceFresh(ctx?: RequestContext, opts?: { allowWhenPaused?: boolean }): void {
    this.assertRequestAuthorized(ctx, opts);
    if (!ctx) return;
    if (typeof ctx.workspaceGen === 'number' && this.ackedWorkspaceGen > 0 && ctx.workspaceGen !== this.ackedWorkspaceGen) {
      throw makeHttpError('Workspace changed while request was pending; retry against current workspace', 409);
    }
    this.assertRequestWorkspaceDirUnchanged(ctx);
  }

  private captureDocIdentity(): LocalAgentDocIdentity | undefined {
    return this.host.getActiveDocIdentity ? this.host.getActiveDocIdentity() : undefined;
  }

  private assertSameDocIdentity(expected: LocalAgentDocIdentity | undefined, expectedPath: string): void {
    const livePath = this.host.getActiveFilePath();
    if (!livePath || !isSamePlatformPath(livePath, expectedPath)) {
      throw makeHttpError('Active tab changed while request was in flight; operation aborted safely', 409);
    }
    if (expected && this.host.getActiveDocIdentity) {
      const live = this.host.getActiveDocIdentity();
      if (live.bufferId !== expected.bufferId || live.docGen !== expected.docGen || live.docVersion !== expected.docVersion) {
        throw makeHttpError('Document changed while request was in flight; operation aborted safely', 409);
      }
    }
  }

  private emitProgress(ctx: RequestContext | undefined, patch: Partial<AiPilotActivityEvent>): void {
    if (ctx?.silent) return;
    this.host.emitTelemetry?.({
      reqId: ctx?.reqId,
      operationId: ctx?.operationId,
      controlEpoch: this.liveControlEpoch,
      stage: 'progress',
      client: ctx?.client,
      ...patch,
    });
  }

  private async activateVerifiedTarget(
    requestedFile: string | undefined,
    ctx?: RequestContext,
  ): Promise<{ path: string; identity?: LocalAgentDocIdentity }> {
    this.assertRequestWorkspaceFresh(ctx);
    const workspaceDir = this.host.getWorkspaceDir();
    const activeFile = this.host.getActiveFilePath();
    const resolved = resolveWorkspaceFile(workspaceDir, activeFile, requestedFile);
    if (!resolved.ok || !resolved.path) {
      throw makeHttpError(resolved.error || 'Invalid file path', 403);
    }
    const targetPath = resolved.path;
    if (ctx?.targetFile && !isSamePlatformPath(ctx.targetFile, targetPath)) {
      throw makeHttpError('Resolved target no longer matches native-validated target', 409);
    }

    if (!activeFile || !isSamePlatformPath(activeFile, targetPath)) {
      const opened = await this.host.openFileInWorkspace(targetPath);
      this.assertRequestAuthorized(ctx);
      this.assertRequestWorkspaceDirUnchanged(ctx);
      const afterPath = this.host.getActiveFilePath();
      if (!opened || !afterPath || !isSamePlatformPath(afterPath, targetPath)) {
        throw makeHttpError(`Target file could not be activated safely: ${targetPath}`, 409);
      }
    }

    const livePath = this.host.getActiveFilePath();
    if (!livePath || !isSamePlatformPath(livePath, targetPath)) {
      throw makeHttpError('Active document does not match requested target', 409);
    }
    if (workspaceDir && !isInsideWorkspace(workspaceDir, livePath)) {
      throw makeHttpError('Activated file is outside the open workspace directory', 403);
    }
    return { path: livePath, identity: this.captureDocIdentity() };
  }

  private async handleRequest(ev: LocalAgentRequestEvent): Promise<void> {
    if (!ev?.reqId || !ev?.tool) return;
    if (typeof ev.controlEpoch === 'number' && Number.isFinite(ev.controlEpoch) && ev.controlEpoch > this.liveControlEpoch) {
      this.liveControlEpoch = ev.controlEpoch;
    }
    const args = ev.args && typeof ev.args === 'object' ? ev.args : {};
    const ctx: RequestContext = {
      workspaceDir: typeof ev.workspaceDir === 'string' ? ev.workspaceDir : '',
      targetFile: typeof ev.targetFile === 'string' && ev.targetFile ? ev.targetFile : undefined,
      workspaceGen: typeof ev.workspaceGen === 'number' ? ev.workspaceGen : undefined,
      reqId: ev.reqId,
      operationId: typeof ev.operationId === 'string' && ev.operationId ? ev.operationId : ev.reqId,
      controlEpoch: typeof ev.controlEpoch === 'number' ? ev.controlEpoch : this.liveControlEpoch,
      client: ev.client && typeof ev.client === 'object' ? ev.client : undefined,
      silent: ev.silent === true,
    };
    try {
      const result = await this.dispatchTool(ev.tool, args, ctx);
      await bridge.invoke('localAgent.reply', {
        reqId: ev.reqId,
        ok: true,
        result,
        ...(ctx.replyTelemetry ? { telemetry: ctx.replyTelemetry } : {}),
      }).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = (err as { code?: number })?.code;
      await bridge.invoke('localAgent.reply', {
        reqId: ev.reqId,
        ok: false,
        error: msg,
        ...(typeof code === 'number' ? { code } : {}),
      }).catch(() => {});
    }
  }

  public async dispatchTool(
    tool: string,
    args: Record<string, unknown>,
    ctx?: RequestContext,
  ): Promise<Record<string, unknown>> {
    const allowWhenPaused = tool === 'get_workspace_state' && ctx?.silent === true;
    this.assertRequestWorkspaceFresh(ctx, { allowWhenPaused });
    switch (tool) {
      case 'get_workspace_state':
        return this.toolGetWorkspaceState();
      case 'get_structure':
        return this.toolGetStructure();
      case 'compile':
        return this.toolCompile(args, ctx);
      case 'run_preflight':
        return this.toolRunPreflight();
      case 'inspect_pdf_region':
        return this.toolInspectPdfRegion(args, ctx);
      case 'render_pdf_page':
        return this.toolRenderPdfPage(args, ctx);
      case 'propose_edit':
        return this.toolProposeEdit(args, ctx);
      case 'navigate':
        return this.toolNavigate(args, ctx);
      case 'trace_impact':
        return this.toolTraceImpact(args, ctx);
      case 'revert_agent_turn':
        return this.toolRevertAgentTurn(args, ctx);
      default:
        throw makeHttpError(`Unsupported local agent tool: ${tool}`, 400);
    }
  }

  private toolGetWorkspaceState(): Record<string, unknown> {
    const cursor = this.host.getCursorPosition();
    const activeFile = this.host.getActiveFilePath();
    const rawSel = this.host.getSelection
      ? this.host.getSelection()
      : { fromLine: cursor.line, fromCol: cursor.col, toLine: cursor.line, toCol: cursor.col, text: '', truncated: false };
    const selTruncated = rawSel.truncated || rawSel.text.length > MAX_SELECTION_CHARS;
    const selection: LocalAgentSelectionSummary = {
      fromLine: rawSel.fromLine,
      fromCol: rawSel.fromCol,
      toLine: rawSel.toLine,
      toCol: rawSel.toCol,
      text: rawSel.text.length > MAX_SELECTION_CHARS ? rawSel.text.slice(0, MAX_SELECTION_CHARS) : rawSel.text,
      truncated: selTruncated,
    };
    const viewport = this.host.getViewportLines ? this.host.getViewportLines() : { topLine: 1, bottomLine: 1 };
    const pdfState = this.host.getPdfState
      ? this.host.getPdfState()
      : { open: Boolean(this.host.getActivePdfPath()), page: 0, totalPages: 0, zoom: 100, stale: false };
    const diags = this.host.getDiagnostics();
    const errorCount = diags.filter((d) => d.severity === 'error').length;
    const warningCount = diags.filter((d) => d.severity !== 'error').length;
    const overfullCount = parseOverfullBoxes(this.host.getCompileLog(), activeFile).length;

    return {
      workspaceDir: this.host.getWorkspaceDir(),
      rootTexPath: this.host.getRootTexPath(),
      activeFile,
      pdfPath: this.host.getActivePdfPath(),
      cursorLine: cursor.line,
      cursorCol: cursor.col,
      engine: this.host.getPreferredEngine(),
      dirty: this.host.isDirty(),
      allowAutoWrite: this.host.isAutoWriteAllowed(),
      openTabs: this.host.getOpenTabs(),
      selection,
      viewport,
      pdfState,
      diagnosticsSummary: { errorCount, warningCount, overfullCount },
      pendingReviewCount: this.host.getPendingReviewCount ? this.host.getPendingReviewCount() : 0,
      lastAgentTurnId: this.turnHistory.length ? this.turnHistory[this.turnHistory.length - 1].turnId : null,
      paused: this.paused,
    };
  }

  private async toolGetStructure(): Promise<Record<string, unknown>> {
    const auxMap = this.host.getAuxLabels();
    const outline = this.host.getOutlineHeadings().map((h) => ({
      level: h.level,
      title: h.title,
      line: h.line,
      endLine: h.endLine,
      cmd: h.cmd || '',
    }));
    const labels = this.host.getLabels().map((l) => {
      const aux = auxMap.get(l.name);
      return {
        name: l.name,
        line: l.line,
        kind: aux?.kind || '',
        number: aux?.num || '',
      };
    });
    const citations = await this.host.getBibEntries();
    return {
      file: this.host.getActiveFilePath(),
      outline,
      labels,
      citations,
    };
  }

  private async toolCompile(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const activeFile = this.host.getActiveFilePath();
    if (!activeFile) {
      throw makeHttpError('No saved .tex document is open; save the document in TeXline first', 400);
    }
    if (this.host.isCompiling?.()) {
      throw makeHttpError('A TeX compilation is already in progress', 409);
    }
    const baselineOk = this.host.hasValidBaseline ? this.host.hasValidBaseline() : true;
    if (this.host.isDirty() || !baselineOk) {
      throw makeHttpError('Active document has unsaved edits or missing baseline; save in TeXline before agent compilation', 409);
    }
    const engine = typeof args.engine === 'string' && args.engine.trim() ? args.engine.trim() : undefined;
    const approvedWs = ctx?.workspaceDir || this.host.getWorkspaceDir();
    const opId = ctx?.operationId || `compile:${Date.now()}`;
    this.activeAgentCompileOpId = opId;
    let res: CompileDoneEvent | null = null;
    try {
      res = await this.host.compileCurrent(engine, approvedWs, opId);
    } finally {
      if (this.activeAgentCompileOpId === opId) this.activeAgentCompileOpId = null;
    }
    if (!res) {
      throw makeHttpError('Compilation could not start (busy or blocked by external changes)', 409);
    }
    const errors = (res.diagnostics || [])
      .filter((d) => d.severity === 'error')
      .map((d) => ({ file: d.file || activeFile, line: d.line || 1, message: d.message }));
    const warnings = (res.diagnostics || [])
      .filter((d) => d.severity !== 'error')
      .map((d) => ({ file: d.file || activeFile, line: d.line || 1, message: d.message }));

    const seenWarn = new Set(warnings.map((w) => `${w.line}:${w.message}`));
    for (const box of parseAllBoxWarnings(res.log || '', activeFile)) {
      const key = `${box.line}:${box.message}`;
      if (!seenWarn.has(key)) {
        seenWarn.add(key);
        warnings.push({ file: box.file, line: box.line, message: box.message });
      }
    }

    return {
      ok: Boolean(res.ok),
      cancelled: Boolean(res.cancelled),
      elapsed_ms: Math.round(res.durationMs || 0),
      engine: res.engine || engine || this.host.getPreferredEngine(),
      pdfPath: res.pdfPath || this.host.getActivePdfPath(),
      errors,
      warnings,
    };
  }

  private async toolRunPreflight(): Promise<Record<string, unknown>> {
    const [bibEntries, figures] = await Promise.all([
      this.host.getBibEntries(),
      this.host.getProjectFigures(),
    ]);
    const report = analyzeManuscriptPreflight({
      texSource: this.host.getEditorText(),
      bibKeys: new Set(bibEntries.map((b) => b.key)),
      hasBibFile: bibEntries.length > 0,
      projectFigures: figures,
      auxLabels: this.host.getAuxLabels(),
      compileLog: this.host.getCompileLog(),
    });
    return {
      file: this.host.getActiveFilePath(),
      elapsed_ms: Math.round(report.elapsedMs),
      stats: report.stats,
      issues: report.issues.map((it) => ({
        severity: it.severity,
        category: it.category,
        line: it.line,
        title: it.title,
        detail: it.detail,
      })),
      todos: report.todos,
    };
  }

  private async toolInspectPdfRegion(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const line = clampInt(args.line, this.host.getCursorPosition().line || 1, 1, 500000);
    const contextPx = clampInt(args.context_px, 220, 60, 900);
    const dpi = clampInt(args.dpi, 168, 72, 288);
    const revealPdf = args.reveal_pdf === true;
    const pdfPath = this.host.getActivePdfPath();
    if (!pdfPath) throw makeHttpError('No compiled PDF is available yet; run compile first', 400);

    const resolved = resolveWorkspaceFile(
      this.host.getWorkspaceDir(),
      this.host.getActiveFilePath(),
      typeof args.file === 'string' ? args.file : undefined,
    );
    if (!resolved.ok || !resolved.path) {
      throw makeHttpError(resolved.error || 'Invalid file path', 403);
    }
    if (ctx?.targetFile && !isSamePlatformPath(ctx.targetFile, resolved.path)) {
      throw makeHttpError('Resolved target does not match native-validated target', 409);
    }

    const sync = await bridge.invoke<SynctexForwardResult>('synctex.forward', {
      pdfPath,
      texPath: resolved.path,
      line,
      col: 0,
    });
    this.assertRequestAuthorized(ctx);
    if (!sync?.ok || !sync.page) {
      throw makeHttpError(sync?.error || `SyncTeX could not locate line ${line} in compiled PDF`, 404);
    }

    const synctexPt = {
      x: sync.x ?? 0,
      y: sync.y ?? 0,
      w: sync.w ?? 0,
      h: sync.h ?? 0,
    };

    const scale = dpi / 72;
    const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
    const task = openAuthenticPdfTask(pdfPath, false);
    let doc: Awaited<typeof task.promise> | null = null;
    try {
      doc = await task.promise;
      this.assertRequestAuthorized(ctx);
      const pageNum = Math.max(1, Math.min(doc.numPages, Math.round(sync.page)));
      const page = await doc.getPage(pageNum);
      const vp = page.getViewport({ scale });
      const mappedVp = mapSynctexBoxToViewport(vp, synctexPt, scale);
      const vpHeight = Math.max(1, vp.height);
      const approxCropTop = Math.max(0, (mappedVp.topY - contextPx) / vpHeight);
      const approxCropBottom = Math.min(1, (mappedVp.bottomY + contextPx) / vpHeight);

      this.emitProgress(ctx, {
        phase: 'inspecting_pdf',
        tool: 'inspect_pdf_region',
        file: resolved.path,
        line,
        pdf: {
          action: 'inspect',
          page: pageNum,
          x: synctexPt.x,
          y: synctexPt.y,
          w: synctexPt.w,
          h: synctexPt.h,
          cropYFrac: approxCropTop,
          cropHFrac: Math.max(0.02, approxCropBottom - approxCropTop),
          scroll: revealPdf,
        },
      });

      const fullCanvas = await renderPdfPageToCanvas(page, scale);
      this.assertRequestAuthorized(ctx);
      const pxPerVpX = fullCanvas.width / Math.max(1, vp.width);
      const pxPerVpY = fullCanvas.height / Math.max(1, vp.height);

      const hitX = Math.max(0, Math.min(fullCanvas.width, mappedVp.x * pxPerVpX));
      const boxTopY = Math.max(0, Math.min(fullCanvas.height, mappedVp.topY * pxPerVpY));
      const boxBottomY = Math.max(boxTopY + Math.max(16 * (dpi / 96), 1), Math.min(fullCanvas.height, mappedVp.bottomY * pxPerVpY));
      const padY = Math.round(contextPx * pxPerVpY);

      const cropY = Math.max(0, Math.floor(boxTopY - padY));
      const cropBottom = Math.min(fullCanvas.height, Math.ceil(boxBottomY + padY));
      const cropH = Math.max(1, cropBottom - cropY);
      const cropX = 0;
      const cropW = fullCanvas.width;

      const cropYFrac = fullCanvas.height > 0 ? cropY / fullCanvas.height : 0;
      const cropHFrac = fullCanvas.height > 0 ? cropH / fullCanvas.height : 1;

      const out = document.createElement('canvas');
      out.width = cropW;
      out.height = cropH;
      const ctx2d = out.getContext('2d', { alpha: false })!;
      ctx2d.fillStyle = '#ffffff';
      ctx2d.fillRect(0, 0, cropW, cropH);
      ctx2d.drawImage(fullCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

      const pngBase64 = canvasToPngBase64(out);
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      out.width = 0;
      out.height = 0;

      if (ctx) {
        ctx.replyTelemetry = {
          phase: 'inspecting_pdf',
          tool: 'inspect_pdf_region',
          file: resolved.path,
          line,
          pdf: {
            action: 'capture',
            page: pageNum,
            x: synctexPt.x,
            y: synctexPt.y,
            w: synctexPt.w,
            h: synctexPt.h,
            cropYFrac,
            cropHFrac,
            scroll: false,
          },
        };
      }

      const pdfState = this.host.getPdfState?.();
      const viewportVisible = Boolean(pdfState?.open && pdfState.page === pageNum);

      return {
        file: resolved.path,
        line,
        page: pageNum,
        totalPages: doc.numPages,
        dpi,
        synctex: synctexPt,
        synctex_pt: synctexPt,
        viewport_visible: viewportVisible,
        crop: { x: cropX, y: cropY, width: cropW, height: cropH, hitX: Math.round(hitX), hitY: Math.round(boxTopY - cropY) },
        pngBase64,
      };
    } finally {
      try { await doc?.destroy(); } catch {}
      try { await task.destroy(); } catch {}
    }
  }

  private async toolRenderPdfPage(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const pdfPath = this.host.getActivePdfPath();
    if (!pdfPath) throw makeHttpError('No compiled PDF is available yet; run compile first', 400);
    const dpi = clampInt(args.dpi, 144, 72, 240);
    const revealPdf = args.reveal_pdf === true;
    const scale = dpi / 72;

    const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
    const task = openAuthenticPdfTask(pdfPath, false);
    let doc: Awaited<typeof task.promise> | null = null;
    try {
      doc = await task.promise;
      this.assertRequestAuthorized(ctx);
      const pageNum = clampInt(args.page, 1, 1, Math.max(1, doc.numPages));
      this.emitProgress(ctx, {
        phase: 'inspecting_pdf',
        tool: 'render_pdf_page',
        pdf: { action: 'inspect', page: pageNum, scroll: revealPdf },
      });
      const page = await doc.getPage(pageNum);
      const cv = await renderPdfPageToCanvas(page, scale);
      this.assertRequestAuthorized(ctx);
      const width = cv.width;
      const height = cv.height;
      const pngBase64 = canvasToPngBase64(cv);
      cv.width = 0;
      cv.height = 0;

      if (ctx) {
        ctx.replyTelemetry = {
          phase: 'inspecting_pdf',
          tool: 'render_pdf_page',
          pdf: { action: 'capture', page: pageNum, scroll: false },
        };
      }

      return {
        pdfPath,
        page: pageNum,
        totalPages: doc.numPages,
        dpi,
        width,
        height,
        pngBase64,
      };
    } finally {
      try { await doc?.destroy(); } catch {}
      try { await task.destroy(); } catch {}
    }
  }

  private async toolProposeEdit(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const applyAndDiff = args.apply_and_diff === true;
    if (applyAndDiff && !this.host.isAutoWriteAllowed()) {
      throw makeHttpError('Auto-write (apply_and_diff) is disabled in TeXline settings', 403);
    }

    const rawTurnId = typeof args.turn_id === 'string' ? args.turn_id.trim() : '';
    if (rawTurnId.length > MAX_TURN_ID_LEN) {
      throw makeHttpError(`turn_id exceeds maximum length (${MAX_TURN_ID_LEN})`, 400);
    }
    if (rawTurnId && this.turnHistory.some((t) => t.turnId === rawTurnId)) {
      throw makeHttpError(`Duplicate active turn_id: ${rawTurnId}`, 409);
    }

    const { path: targetPath, identity } = await this.activateVerifiedTarget(
      typeof args.file === 'string' ? args.file : undefined,
      ctx,
    );

    if (applyAndDiff) {
      const baselineOk = this.host.hasValidBaseline ? this.host.hasValidBaseline() : true;
      if (this.host.isDirty() || !baselineOk) {
        throw makeHttpError('Target document has unsaved user edits; use Track Changes review mode or save first', 409);
      }
    }

    const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
    const presentation: 'auto' | 'quiet' = args.presentation === 'quiet' ? 'quiet' : 'auto';
    const turnId = rawTurnId || `turn_${Date.now().toString(36)}_${++this.turnSeq}`;
    const rawHunks = Array.isArray(args.hunks) ? (args.hunks as IncomingHunk[]) : [];
    const docText = this.host.getEditorText();
    const verified = resolveHunksAgainstDocument(docText, rawHunks, summary);
    if (!verified.ok) {
      throw makeHttpError(verified.error || 'Could not match proposed hunks', 400);
    }

    const lineRanges = computePatchLineRanges(docText, verified.patches);
    const firstLine = lineRanges[0]?.startLine;
    const lastLine = lineRanges[lineRanges.length - 1]?.endLine;
    const authorName = ctx?.client?.name ? sanitizeClientDisplayName(ctx.client.name) : 'Local Agent';
    const turnWorkspaceDir = ctx?.workspaceDir || this.host.getWorkspaceDir();
    const isAuthorized = () => this.isContextAuthorized(ctx);

    this.emitProgress(ctx, {
      phase: 'editing',
      tool: 'propose_edit',
      file: targetPath,
      line: firstLine,
      endLine: lastLine,
      hunkCount: verified.patches.length,
      summary,
      mode: applyAndDiff ? 'applied_and_diffed' : 'queued_for_review',
    });

    this.assertRequestAuthorized(ctx);
    this.assertSameDocIdentity(identity, targetPath);

    if (applyAndDiff) {
      const opId = ctx?.operationId || `apply:${turnId}`;
      let applied: { ok: boolean; compiled?: boolean; sha256?: string; error?: string; code?: number };
      try {
        applied = await this.host.applyPatchesAndDiff(verified.patches, identity, turnWorkspaceDir, {
          operationId: opId,
          isAuthorized,
          onCompileStart: () => { this.activeAgentCompileOpId = opId; },
        });
      } finally {
        if (this.activeAgentCompileOpId === opId) this.activeAgentCompileOpId = null;
      }
      if (!applied.ok) {
        throw makeHttpError(applied.error || 'Failed to apply patches atomically', applied.code || 409);
      }
      this.recordTurn({
        turnId,
        mode: 'applied_and_diffed',
        workspaceDir: turnWorkspaceDir,
        file: targetPath,
        suggestionIds: [],
        preContent: docText,
        postSha256: applied.sha256 || '',
        lineRanges,
        createdAt: Date.now(),
      });
      if (ctx) {
        ctx.replyTelemetry = {
          phase: 'editing',
          tool: 'propose_edit',
          file: targetPath,
          line: firstLine,
          endLine: lastLine,
          hunkCount: verified.patches.length,
          mode: 'applied_and_diffed',
        };
      }
      return {
        ok: true,
        mode: 'applied_and_diffed',
        file: targetPath,
        hunkCount: verified.patches.length,
        compiled: Boolean(applied.compiled),
        sha256: applied.sha256 || '',
        summary,
        turnId,
        lineRanges,
        diskModified: true,
        receipt: { controlEpoch: this.liveControlEpoch, preCommit: false },
      };
    }

    const routed = await this.host.routePatchesToReview(verified.patches, authorName, identity, {
      presentation,
      isAuthorized,
    });
    if (!routed.ok) {
      throw makeHttpError(routed.error || 'Failed to add hunks to Track Changes queue', routed.code || 409);
    }
    const suggestionIds = Array.isArray(routed.suggestionIds) ? routed.suggestionIds : [];
    this.recordTurn({
      turnId,
      mode: 'queued_for_review',
      workspaceDir: turnWorkspaceDir,
      file: targetPath,
      suggestionIds,
      lineRanges,
      createdAt: Date.now(),
    });
    if (ctx) {
      ctx.replyTelemetry = {
        phase: 'editing',
        tool: 'propose_edit',
        file: targetPath,
        line: firstLine,
        endLine: lastLine,
        hunkCount: routed.count,
        mode: 'queued_for_review',
      };
    }
    return {
      ok: true,
      mode: 'queued_for_review',
      file: targetPath,
      hunkCount: routed.count,
      diskModified: false,
      summary,
      turnId,
      suggestionIds,
      lineRanges,
      receipt: { controlEpoch: this.liveControlEpoch, preCommit: false },
    };
  }

  private async toolNavigate(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const { path: targetPath, identity } = await this.activateVerifiedTarget(
      typeof args.file === 'string' ? args.file : undefined,
      ctx,
    );
    const line = clampInt(args.line, 1, 1, 500000);
    const syncPdf = args.sync_pdf !== false;
    const focusPdf = args.focus_pdf === true;
    const clientName = ctx?.client?.name ? sanitizeClientDisplayName(ctx.client.name) : undefined;
    this.assertRequestAuthorized(ctx);
    this.assertSameDocIdentity(identity, targetPath);
    const jumped = await this.host.jumpToLine(line, syncPdf, { focusPdf, source: 'agent', clientName });
    if (ctx) {
      ctx.replyTelemetry = {
        phase: 'navigating',
        tool: 'navigate',
        file: targetPath,
        line,
      };
    }
    return {
      ok: jumped,
      file: targetPath,
      line,
      syncedPdf: syncPdf,
      focusedPdf: focusPdf,
    };
  }

  private async toolTraceImpact(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const includeDiagnostics = args.include_diagnostics !== false;
    const includeAux = args.include_aux !== false;
    const signalSourceIfDefect = args.signal_source_if_defect !== false;

    const resolved = resolveWorkspaceFile(
      this.host.getWorkspaceDir(),
      this.host.getActiveFilePath(),
      typeof args.file === 'string' ? args.file : undefined,
    );
    if (!resolved.ok || !resolved.path) {
      throw makeHttpError(resolved.error || 'Invalid file path', 403);
    }
    if (ctx?.targetFile && !isSamePlatformPath(ctx.targetFile, resolved.path)) {
      throw makeHttpError('Resolved target does not match native-validated target', 409);
    }
    const targetFile = resolved.path;
    const pdfPath = this.host.getActivePdfPath();

    const requestedLines: number[] = [];
    if (typeof args.line === 'number' && Number.isFinite(args.line)) {
      requestedLines.push(clampInt(args.line, 1, 1, 500000));
    }
    if (Array.isArray(args.lines)) {
      for (const raw of args.lines) {
        if (requestedLines.length >= MAX_TRACE_LINES) break;
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          const n = clampInt(raw, 1, 1, 500000);
          if (!requestedLines.includes(n)) requestedLines.push(n);
        }
      }
    }

    const rawDiags = this.host.getDiagnostics();
    const errors = rawDiags
      .filter((d) => d.severity === 'error')
      .map((d) => ({ file: d.file || targetFile, line: d.line || 1, message: d.message }));
    const warnings = rawDiags
      .filter((d) => d.severity !== 'error')
      .map((d) => ({ file: d.file || targetFile, line: d.line || 1, message: d.message }));
    const overfullHbox = parseOverfullBoxes(this.host.getCompileLog(), targetFile);

    const prevDiag = this.lastTracedDiagCounts && isSamePlatformPath(this.lastTracedDiagCounts.file, targetFile)
      ? this.lastTracedDiagCounts
      : null;
    const errorDelta = prevDiag ? errors.length - prevDiag.errors : 0;
    const overfullDelta = prevDiag ? overfullHbox.length - prevDiag.overfull : 0;
    this.lastTracedDiagCounts = { file: targetFile, errors: errors.length, overfull: overfullHbox.length };

    const auxMap = this.host.getAuxLabels();
    const changedLabels: Array<{ name: string; prevNumber: string; nextNumber: string; kind: string }> = [];
    if (includeAux) {
      if (this.lastAuxSnapshotFile && isSamePlatformPath(this.lastAuxSnapshotFile, targetFile)) {
        for (const [name, cur] of auxMap) {
          const prev = this.lastAuxSnapshot.get(name);
          if (prev && prev.num !== cur.num) {
            changedLabels.push({ name, prevNumber: prev.num, nextNumber: cur.num, kind: cur.kind || prev.kind || '' });
          }
        }
      }
      this.lastAuxSnapshotFile = targetFile;
      this.lastAuxSnapshot = new Map(auxMap);
    }

    const probeLines = requestedLines.length
      ? requestedLines
      : [
          ...(errors[0]?.line ? [errors[0].line] : []),
          ...(overfullHbox[0]?.line ? [overfullHbox[0].line] : []),
        ].slice(0, 4);

    const anchors: Array<{ line: number; page: number; x: number; y: number; w: number; h: number; pageKind: 'local' | 'reflow' | 'unchanged' | 'unknown' }> = [];
    const targetPages: number[] = [];

    if (pdfPath && probeLines.length > 0 && isLocalAgentDesktopTransport()) {
      for (const ln of probeLines) {
        this.assertRequestAuthorized(ctx);
        const sync = await bridge.invoke<SynctexForwardResult>('synctex.forward', {
          pdfPath,
          texPath: targetFile,
          line: ln,
          col: 0,
        }).catch(() => null);
        if (sync?.ok && sync.page && sync.page > 0) {
          const page = Math.round(sync.page);
          if (!targetPages.includes(page)) targetPages.push(page);
          anchors.push({
            line: ln,
            page,
            x: sync.x ?? 0,
            y: sync.y ?? 0,
            w: sync.w ?? 0,
            h: sync.h ?? 0,
            pageKind: 'unknown',
          });
        }
      }
    }

    const optical: OpticalImpactSummary = this.host.getOpticalImpactSummary
      ? this.host.getOpticalImpactSummary(targetPages.length ? targetPages : undefined)
      : { examinedPages: [], coverage: 'none', changedPages: [] };

    const examinedSet = new Set(optical.examinedPages);
    const kindByPage = new Map<number, 'local' | 'reflow' | 'unchanged'>();
    for (const p of optical.changedPages) {
      kindByPage.set(p.page, p.kind || classifyOpticalDiff(p.changedRatio, p.firstChangeYFrac));
    }
    for (const a of anchors) {
      a.pageKind = kindByPage.get(a.page) ?? (examinedSet.has(a.page) ? 'unchanged' : 'unknown');
    }

    const defectAnchor = anchors.find((a) =>
      a.pageKind === 'reflow' ||
      errors.some((e) => e.line === a.line) ||
      overfullHbox.some((o) => o.line === a.line)
    );

    if (signalSourceIfDefect && defectAnchor) {
      this.host.onInverseDefectSignal?.({
        line: defectAnchor.line,
        page: defectAnchor.page,
        x: defectAnchor.x,
        y: defectAnchor.y,
        w: defectAnchor.w,
        h: defectAnchor.h,
      });
      const answerPdf = {
        action: 'answer' as const,
        page: defectAnchor.page,
        x: defectAnchor.x,
        y: defectAnchor.y,
        w: defectAnchor.w,
        h: defectAnchor.h,
        scroll: false,
      };
      this.emitProgress(ctx, {
        phase: 'verifying',
        tool: 'trace_impact',
        file: targetFile,
        line: defectAnchor.line,
        pdf: answerPdf,
      });
      if (ctx) {
        ctx.replyTelemetry = {
          phase: 'verifying',
          tool: 'trace_impact',
          file: targetFile,
          line: defectAnchor.line,
          pdf: answerPdf,
        };
      }
    }

    return {
      file: targetFile,
      pdfPath,
      examined_pages: optical.examinedPages,
      coverage: optical.coverage,
      optical: {
        changedPages: optical.changedPages,
      },
      ...(includeDiagnostics
        ? {
            diagnostics: {
              errorCount: errors.length,
              warningCount: warnings.length,
              overfullCount: overfullHbox.length,
              errorDelta,
              overfullDelta,
              errors,
              warnings,
              overfullHbox,
            },
          }
        : {}),
      ...(includeAux
        ? {
            aux: {
              totalLabels: auxMap.size,
              changedLabels,
            },
          }
        : {}),
      anchors,
    };
  }

  private async toolRevertAgentTurn(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    this.assertRequestAuthorized(ctx);
    const requestedId = typeof args.turn_id === 'string' ? args.turn_id.trim() : '';
    if (requestedId.length > MAX_TURN_ID_LEN) {
      throw makeHttpError(`turn_id exceeds maximum length (${MAX_TURN_ID_LEN})`, 400);
    }

    let turn: AgentTurnRecord | undefined;
    if (requestedId) {
      for (let i = this.turnHistory.length - 1; i >= 0; i--) {
        if (this.turnHistory[i].turnId === requestedId) {
          turn = this.turnHistory[i];
          break;
        }
      }
    } else if (this.turnHistory.length > 0) {
      turn = this.turnHistory[this.turnHistory.length - 1];
    }
    if (!turn) {
      throw makeHttpError(requestedId ? `Agent turn not found: ${requestedId}` : 'No agent turn available to revert', 404);
    }
    if (turn.reverting) {
      throw makeHttpError(`Agent turn is already being reverted: ${turn.turnId}`, 409);
    }

    const liveWs = this.host.getWorkspaceDir();
    if (turn.workspaceDir && (!liveWs || !isSamePlatformPath(turn.workspaceDir, liveWs))) {
      throw makeHttpError('Active workspace no longer matches turn workspace; rollback aborted safely', 409);
    }

    const isAuthorized = () => this.isContextAuthorized(ctx);
    turn.reverting = true;
    try {
      this.emitProgress(ctx, {
        phase: 'editing',
        tool: 'revert_agent_turn',
        file: turn.file,
        line: turn.lineRanges[0]?.startLine,
        endLine: turn.lineRanges[turn.lineRanges.length - 1]?.endLine,
      });

      const removeTurnByRef = () => {
        const curIdx = this.turnHistory.findIndex((t) => t === turn);
        if (curIdx >= 0) this.turnHistory.splice(curIdx, 1);
      };

      if (turn.mode === 'queued_for_review') {
        if (!this.host.revertReviewSuggestions) {
          throw makeHttpError('Review turn rollback is unavailable in this host', 501);
        }
        this.assertRequestAuthorized(ctx);
        const res = await this.host.revertReviewSuggestions(turn.file, turn.suggestionIds, {
          workspaceDir: turn.workspaceDir,
          isAuthorized,
        });
        if (!res.ok) {
          throw makeHttpError(res.error || 'Failed to revert queued suggestions', res.code || 409);
        }
        removeTurnByRef();
        return {
          ok: true,
          turnId: turn.turnId,
          mode: turn.mode,
          file: turn.file,
          revertedCount: res.revertedCount,
          diskModified: false,
        };
      }

      if (!this.host.isAutoWriteAllowed()) {
        throw makeHttpError('Auto-write is disabled in TeXline settings; cannot revert disk commit', 403);
      }
      if (typeof turn.preContent !== 'string' || !turn.postSha256 || !this.host.revertAppliedTurn) {
        throw makeHttpError('Turn snapshot is unavailable for disk rollback', 409);
      }

      const { path: targetPath, identity } = await this.activateVerifiedTarget(turn.file, ctx);
      const baselineOk = this.host.hasValidBaseline ? this.host.hasValidBaseline() : true;
      const liveSha = this.host.getBaselineSha256 ? this.host.getBaselineSha256() : '';
      if (this.host.isDirty() || !baselineOk || (liveSha && liveSha !== turn.postSha256)) {
        throw makeHttpError('Document changed since agent turn; rollback aborted safely', 409);
      }
      this.assertRequestAuthorized(ctx);
      this.assertSameDocIdentity(identity, targetPath);

      const approvedWs = ctx?.workspaceDir || this.host.getWorkspaceDir();
      const opId = ctx?.operationId || `revert:${turn.turnId}`;
      let res: { ok: boolean; sha256?: string; error?: string; code?: number };
      try {
        res = await this.host.revertAppliedTurn(targetPath, turn.preContent, turn.postSha256, approvedWs, {
          operationId: opId,
          isAuthorized,
          onCompileStart: () => { this.activeAgentCompileOpId = opId; },
        });
      } finally {
        if (this.activeAgentCompileOpId === opId) this.activeAgentCompileOpId = null;
      }
      if (!res.ok) {
        throw makeHttpError(res.error || 'Failed to revert applied turn atomically', res.code || 409);
      }
      removeTurnByRef();
      return {
        ok: true,
        turnId: turn.turnId,
        mode: turn.mode,
        file: targetPath,
        revertedCount: turn.lineRanges.length,
        diskModified: true,
        sha256: res.sha256 || '',
      };
    } finally {
      turn.reverting = false;
    }
  }
}
