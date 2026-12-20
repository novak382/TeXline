import { bridge, CompileDoneEvent, Diagnostic, SynctexForwardResult } from '../../bridge/nativeBridge';
import type { OutlineHeading, LabelAnchor } from '../../editor/latexEditor';
import type { VerifiedAgentPatch } from './agentProtocol';
import { analyzeManuscriptPreflight } from '../article/preflightAnalyzer';

export interface LocalAgentRequestEvent {
  reqId: string;
  tool: string;
  args?: Record<string, unknown>;
  workspaceDir?: string;
  targetFile?: string;
  workspaceGen?: number;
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

export interface LocalAgentHost {
  getWorkspaceDir: () => string;
  getActiveFilePath: () => string;
  getRootTexPath: () => string;
  getActivePdfPath: () => string;
  getOpenTabs: () => LocalAgentTabSummary[];
  getCursorPosition: () => { line: number; col: number };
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
  compileCurrent: (engineOverride?: string, approvedWorkspaceDir?: string) => Promise<CompileDoneEvent | null>;
  openFileInWorkspace: (absOrRelPath: string) => Promise<boolean>;
  jumpToLine: (line: number, syncPdf: boolean) => Promise<boolean>;
  routePatchesToReview: (
    patches: VerifiedAgentPatch[],
    agentName: string,
    expectedIdentity?: LocalAgentDocIdentity,
  ) => Promise<{ ok: boolean; count: number; error?: string; code?: number }>;
  applyPatchesAndDiff: (
    patches: VerifiedAgentPatch[],
    expectedIdentity?: LocalAgentDocIdentity,
    approvedWorkspaceDir?: string,
  ) => Promise<{ ok: boolean; compiled?: boolean; sha256?: string; error?: string; code?: number }>;
  showToast: (msg: string) => void;
}

interface IncomingHunk {
  old_text?: unknown;
  new_text?: unknown;
  line_hint?: unknown;
  note?: unknown;
}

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

    // Single-pass incremental match & line-number scan (handles overlapping occurrences and arbitrary match counts).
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
      // Advance by 1 so overlapping matches (e.g. "aa" in "aaa") are detected as ambiguous.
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

interface RequestContext {
  workspaceDir: string;
  targetFile?: string;
  workspaceGen?: number;
}

export class LocalAgentBridgeController {
  private unsub: (() => void) | null = null;
  private lastAckedSig = '';
  private ackedWorkspaceGen = 0;
  private syncSeq = 0;

  constructor(private host: LocalAgentHost) {
    this.unsub = bridge.on('localAgent.request', (ev: LocalAgentRequestEvent) => {
      void this.handleRequest(ev);
    });
  }

  public destroy(): void {
    this.unsub?.();
    this.unsub = null;
  }

  public syncWorkspaceToNative(force = false): void {
    if (!bridge.isNative) return;
    const workspaceDir = this.host.getWorkspaceDir();
    const activeFile = this.host.getActiveFilePath();
    const sig = `${workspaceDir}\0${activeFile}`;
    if (!force && sig === this.lastAckedSig) return;
    const seq = ++this.syncSeq;
    void bridge
      .invoke<{ ok?: boolean; workspaceGen?: number }>('localAgent.setWorkspace', { workspaceDir, activeFile })
      .then((res) => {
        if (seq !== this.syncSeq) return;
        if (res && res.ok !== false) {
          this.lastAckedSig = sig;
          if (typeof res.workspaceGen === 'number' && Number.isFinite(res.workspaceGen)) {
            this.ackedWorkspaceGen = res.workspaceGen;
          }
        }
      })
      .catch(() => {
        // Leave lastAckedSig unchanged so the next transition retries cleanly.
      });
  }

  private assertRequestWorkspaceDirUnchanged(ctx?: RequestContext): void {
    if (!ctx) return;
    const liveWs = this.host.getWorkspaceDir();
    if (ctx.workspaceDir && (!liveWs || !isSamePlatformPath(ctx.workspaceDir, liveWs))) {
      throw makeHttpError('Active workspace no longer matches validated request workspace', 409);
    }
  }

  private assertRequestWorkspaceFresh(ctx?: RequestContext): void {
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
      // Opening targetPath legitimately advances activeFile/workspaceGen inside the same workspace.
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
    const args = ev.args && typeof ev.args === 'object' ? ev.args : {};
    const ctx: RequestContext = {
      workspaceDir: typeof ev.workspaceDir === 'string' ? ev.workspaceDir : '',
      targetFile: typeof ev.targetFile === 'string' && ev.targetFile ? ev.targetFile : undefined,
      workspaceGen: typeof ev.workspaceGen === 'number' ? ev.workspaceGen : undefined,
    };
    try {
      const result = await this.dispatchTool(ev.tool, args, ctx);
      await bridge.invoke('localAgent.reply', { reqId: ev.reqId, ok: true, result }).catch(() => {});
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
    this.assertRequestWorkspaceFresh(ctx);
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
        return this.toolRenderPdfPage(args);
      case 'propose_edit':
        return this.toolProposeEdit(args, ctx);
      case 'navigate':
        return this.toolNavigate(args, ctx);
      default:
        throw makeHttpError(`Unsupported local agent tool: ${tool}`, 400);
    }
  }

  private toolGetWorkspaceState(): Record<string, unknown> {
    const cursor = this.host.getCursorPosition();
    return {
      workspaceDir: this.host.getWorkspaceDir(),
      rootTexPath: this.host.getRootTexPath(),
      activeFile: this.host.getActiveFilePath(),
      pdfPath: this.host.getActivePdfPath(),
      cursorLine: cursor.line,
      cursorCol: cursor.col,
      engine: this.host.getPreferredEngine(),
      dirty: this.host.isDirty(),
      allowAutoWrite: this.host.isAutoWriteAllowed(),
      openTabs: this.host.getOpenTabs(),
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
    const res = await this.host.compileCurrent(engine, approvedWs);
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
    for (const ln of (res.log || '').split(/\r?\n/)) {
      const m = /(Overfull|Underfull)\s+\\[hv]box\s+\([^)]+\)[^\n]*?(?:at lines?\s+(\d+))?/i.exec(ln);
      if (m) {
        const lineNum = m[2] ? Number(m[2]) : 0;
        const msg = ln.trim().slice(0, 180);
        const key = `${lineNum}:${msg}`;
        if (!seenWarn.has(key)) {
          seenWarn.add(key);
          warnings.push({ file: activeFile, line: lineNum, message: msg });
        }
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
    const line = clampInt(args.line, this.host.getCursorPosition().line || 1, 1, 500000);
    const contextPx = clampInt(args.context_px, 220, 60, 900);
    const dpi = clampInt(args.dpi, 168, 72, 288);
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
    if (!sync?.ok || !sync.page) {
      throw makeHttpError(sync?.error || `SyncTeX could not locate line ${line} in compiled PDF`, 404);
    }

    const scale = dpi / 72;
    const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
    const task = openAuthenticPdfTask(pdfPath, false);
    let doc: Awaited<typeof task.promise> | null = null;
    try {
      doc = await task.promise;
      const pageNum = Math.max(1, Math.min(doc.numPages, Math.round(sync.page)));
      const page = await doc.getPage(pageNum);
      const baseVp = page.getViewport({ scale: 1 });
      const fullCanvas = await renderPdfPageToCanvas(page, scale);
      const pxPerPtX = fullCanvas.width / Math.max(1, baseVp.width);
      const pxPerPtY = fullCanvas.height / Math.max(1, baseVp.height);

      const hitX = Math.max(0, (sync.x ?? 0) * pxPerPtX);
      const hitY = Math.max(0, (sync.y ?? 0) * pxPerPtY);
      const hitH = Math.max(16 * (dpi / 96), (sync.h ?? 18) * pxPerPtY);
      const dprScale = fullCanvas.width / Math.max(1, baseVp.width * scale);
      const padY = Math.round(contextPx * dprScale);

      const cropY = Math.max(0, Math.floor(hitY - padY));
      const cropBottom = Math.min(fullCanvas.height, Math.ceil(hitY + hitH + padY));
      const cropH = Math.max(1, cropBottom - cropY);
      const cropX = 0;
      const cropW = fullCanvas.width;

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

      return {
        file: resolved.path,
        line,
        page: pageNum,
        totalPages: doc.numPages,
        dpi,
        synctex: { x: sync.x ?? 0, y: sync.y ?? 0, w: sync.w ?? 0, h: sync.h ?? 0 },
        crop: { x: cropX, y: cropY, width: cropW, height: cropH, hitX: Math.round(hitX), hitY: Math.round(hitY - cropY) },
        pngBase64,
      };
    } finally {
      try { await doc?.destroy(); } catch {}
      try { await task.destroy(); } catch {}
    }
  }

  private async toolRenderPdfPage(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const pdfPath = this.host.getActivePdfPath();
    if (!pdfPath) throw makeHttpError('No compiled PDF is available yet; run compile first', 400);
    const dpi = clampInt(args.dpi, 144, 72, 240);
    const scale = dpi / 72;

    const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
    const task = openAuthenticPdfTask(pdfPath, false);
    let doc: Awaited<typeof task.promise> | null = null;
    try {
      doc = await task.promise;
      const pageNum = clampInt(args.page, 1, 1, Math.max(1, doc.numPages));
      const page = await doc.getPage(pageNum);
      const cv = await renderPdfPageToCanvas(page, scale);
      const width = cv.width;
      const height = cv.height;
      const pngBase64 = canvasToPngBase64(cv);
      cv.width = 0;
      cv.height = 0;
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
    const applyAndDiff = args.apply_and_diff === true;
    if (applyAndDiff && !this.host.isAutoWriteAllowed()) {
      throw makeHttpError('Auto-write (apply_and_diff) is disabled in TeXline settings', 403);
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
    const rawHunks = Array.isArray(args.hunks) ? (args.hunks as IncomingHunk[]) : [];
    const verified = resolveHunksAgainstDocument(this.host.getEditorText(), rawHunks, summary);
    if (!verified.ok) {
      throw makeHttpError(verified.error || 'Could not match proposed hunks', 400);
    }

    this.assertSameDocIdentity(identity, targetPath);

    if (applyAndDiff) {
      const approvedWs = ctx?.workspaceDir || this.host.getWorkspaceDir();
      const applied = await this.host.applyPatchesAndDiff(verified.patches, identity, approvedWs);
      if (!applied.ok) {
        throw makeHttpError(applied.error || 'Failed to apply patches atomically', applied.code || 409);
      }
      return {
        ok: true,
        mode: 'applied_and_diffed',
        file: targetPath,
        hunkCount: verified.patches.length,
        compiled: Boolean(applied.compiled),
        sha256: applied.sha256 || '',
        summary,
      };
    }

    const routed = await this.host.routePatchesToReview(verified.patches, 'Local Agent', identity);
    if (!routed.ok) {
      throw makeHttpError(routed.error || 'Failed to add hunks to Track Changes queue', routed.code || 409);
    }
    return {
      ok: true,
      mode: 'queued_for_review',
      file: targetPath,
      hunkCount: routed.count,
      diskModified: false,
      summary,
    };
  }

  private async toolNavigate(args: Record<string, unknown>, ctx?: RequestContext): Promise<Record<string, unknown>> {
    const { path: targetPath, identity } = await this.activateVerifiedTarget(
      typeof args.file === 'string' ? args.file : undefined,
      ctx,
    );
    const line = clampInt(args.line, 1, 1, 500000);
    const syncPdf = args.sync_pdf !== false;
    this.assertSameDocIdentity(identity, targetPath);
    const jumped = await this.host.jumpToLine(line, syncPdf);
    return {
      ok: jumped,
      file: targetPath,
      line,
      syncedPdf: syncPdf,
    };
  }
}
