/**
 * Local Agent Bridge Host Factory & Atomic Auto-Apply Helper.
 * Extracted from `src/main.ts` to keep local-agent bridge wiring modular.
 */
import { bridge, type CompileDoneEvent, type Diagnostic } from '../bridge/nativeBridge';
import type { VerifiedAgentPatch } from '../features/agent/agentProtocol';
import {
  isLocalAgentDesktopTransport,
  isSamePlatformPath,
  type LocalAgentBridgeController,
  type LocalAgentDocIdentity,
  type LocalAgentPdfStateSummary,
  type LocalAgentSelectionSummary,
} from '../features/agent/localAgentBridge';
import type { AiPilotActivityEvent } from '../features/agent/agentActivity';
import type { PaperGraph } from '../features/paperMap/types';
import type { CollabDrawerController } from '../features/collaboration/collabDrawer';
import type { OutlineHeading, LabelAnchor } from '../editor/latexEditor';
import type { CiteCompletionEntry } from '../features/completion/completionEngine';
import type { AuxLabelRecord } from '../pdf/pointToCite';
import type { OpticalImpactSummary } from '../pdf/opticalDiffModel';
import { tr, type Lang } from '../ui/i18n';
import type { AppSettings } from './settingsSchema';

export { isLocalAgentDesktopTransport };

export type LocalAgentControlOp = 'yield' | 'pause' | 'resume' | 'telemetry';

export interface LocalAgentControlResult {
  ok: boolean;
  controlEpoch?: number;
  paused?: boolean;
  cancelledCount?: number;
  error?: string;
}

export async function controlLocalAgent(
  op: LocalAgentControlOp,
  payload: {
    cooldownMs?: number;
    reason?: string;
    activity?: Partial<AiPilotActivityEvent>;
  } = {},
): Promise<LocalAgentControlResult | null> {
  if (!isLocalAgentDesktopTransport()) return null;
  return bridge
    .invoke<LocalAgentControlResult>('localAgent.control', {
      op,
      ...(payload.cooldownMs !== undefined ? { cooldownMs: payload.cooldownMs } : {}),
      ...(payload.reason ? { reason: payload.reason } : {}),
      ...(payload.activity ? { activity: payload.activity } : {}),
    })
    .catch(() => null);
}

function normalizeRelPath(workspaceDir: string, filePath: string): string {
  const ws = workspaceDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const fp = filePath.replace(/\\/g, '/');
  if (ws && fp.toLowerCase().startsWith(`${ws.toLowerCase()}/`)) {
    return fp.slice(ws.length + 1);
  }
  const parts = fp.split('/');
  return parts[parts.length - 1] || fp;
}

export interface LocalAgentAppAdapter {
  readonly settings: AppSettings;
  readonly lang: Lang;
  readonly currentFilePath: string;
  readonly activeBufferId: string;
  readonly docGeneration: number;
  readonly isCompiling: boolean;
  readonly lastKnownSha256: string;
  readonly lastKnownHasBom: boolean;
  encodeAgentSource?: (edits: readonly VerifiedAgentPatch[]) => { before: string; after: string };
  readonly fullCompileLog: string;
  readonly diagnostics: Diagnostic[];
  readonly cachedHeadings: OutlineHeading[];
  readonly cachedLabels: LabelAnchor[];
  readonly currentAuxLabels: Map<string, AuxLabelRecord> | null;
  readonly cachedBibEntries: CiteCompletionEntry[];
  readonly rootTexPath: string;
  resolveApprovedWorkspaceDir: () => string;
  getPaperGraph: (workspaceDir: string, signal?: AbortSignal, scope?: 'project' | 'compile') => Promise<PaperGraph>;
  resolveApprovedActivePdfPath: () => string;
  getOpenTabs: () => { path: string; name: string; dirty: boolean; active: boolean }[];
  getCursorPosition: () => { line: number; col: number };
  getSelection: () => LocalAgentSelectionSummary;
  getViewportLines: () => { topLine: number; bottomLine: number };
  getPdfState: () => LocalAgentPdfStateSummary;
  getPendingReviewCount: () => number;
  getOpticalImpactSummary: (targetPages?: number[]) => OpticalImpactSummary;
  isEditorDirty: () => boolean;
  getEditorText: () => string;
  getDocVersion: () => number;
  jumpEditorToLine: (line: number) => void;
  applyBatchEditsAtomic: (
    edits: { from: number; to: number; replacement: string; expectedOriginal: string }[],
    expectedVersion: number,
    preserveFocus?: boolean,
  ) => boolean;
  restoreFileAtomic: (content: string, preserveFocus?: boolean) => void;
  rejectSuggestions: (ids: string[]) => { ok: boolean; count: number; ids: string[] };
  onAtomicWriteCommitted: (path: string, sha256: string, mtimeMs: number) => void;
  markExternalRecheckPending: () => void;
  compileAgentSafe: (engineOverride: string | undefined, approvedWorkspaceDir: string) => Promise<CompileDoneEvent | null>;
  stopCompile: () => void;
  openFileByPath: (path: string) => Promise<boolean>;
  triggerForwardSyncSilent: (
    line: number,
    opts?: { focusPdf?: boolean; source?: 'manual' | 'agent'; clientName?: string },
  ) => Promise<boolean>;
  ensureCollabDrawer: () => Promise<CollabDrawerController>;
  onAgentActivity: (ev: AiPilotActivityEvent) => void;
  onInverseDefectSignal: (signal: { line: number; page: number; x: number; y: number; w: number; h: number }) => void;
  showToast: (msg: string) => void;
}

export async function mountLocalAgentBridge(app: LocalAgentAppAdapter): Promise<LocalAgentBridgeController> {
  const { LocalAgentBridgeController } = await import('../features/agent/localAgentBridge');
  const ctrl = new LocalAgentBridgeController({
    getWorkspaceDir: () => app.resolveApprovedWorkspaceDir(),
    getPaperGraph: (workspaceDir, signal, scope) => app.getPaperGraph(workspaceDir, signal, scope),
    getActiveFilePath: () => app.currentFilePath,
    getRootTexPath: () => app.rootTexPath,
    getActivePdfPath: () => app.resolveApprovedActivePdfPath(),
    getOpenTabs: () => app.getOpenTabs(),
    getCursorPosition: () => app.getCursorPosition(),
    getSelection: () => app.getSelection(),
    getViewportLines: () => app.getViewportLines(),
    getPdfState: () => app.getPdfState(),
    getPendingReviewCount: () => app.getPendingReviewCount(),
    getOpticalImpactSummary: (targetPages) => app.getOpticalImpactSummary(targetPages),
    getBaselineSha256: () => app.lastKnownSha256,
    getPreferredEngine: () => app.settings.preferredEngine,
    isDirty: () => app.isEditorDirty(),
    isCompiling: () => app.isCompiling,
    hasValidBaseline: () => Boolean(app.currentFilePath && app.lastKnownSha256),
    getActiveDocIdentity: (): LocalAgentDocIdentity => ({
      bufferId: app.activeBufferId,
      filePath: app.currentFilePath,
      docGen: app.docGeneration,
      docVersion: app.getDocVersion(),
    }),
    isAutoWriteAllowed: () => Boolean(app.settings.localAgentAllowAutoWrite),
    getEditorText: () => app.getEditorText(),
    getCompileLog: () => app.fullCompileLog,
    getDiagnostics: () => app.diagnostics,
    getOutlineHeadings: () => app.cachedHeadings,
    getLabels: () => app.cachedLabels,
    getAuxLabels: () => {
      const out = new Map<string, { num: string; kind?: string }>();
      if (app.currentAuxLabels) {
        for (const [k, rec] of app.currentAuxLabels) {
          out.set(k, { num: rec.numberText, kind: rec.kind });
        }
      }
      return out;
    },
    getBibEntries: async () => app.cachedBibEntries,
    getProjectFigures: async () => {
      const ws = app.resolveApprovedWorkspaceDir();
      if (!ws || !isLocalAgentDesktopTransport()) return [];
      const r = await bridge.invoke<{ ok: boolean; files?: string[] }>('project.listFigures', { docDir: ws }).catch(() => null);
      return r?.ok && Array.isArray(r.files) ? r.files : [];
    },
    compileCurrent: (engineOverride, approvedWorkspaceDir) =>
      app.compileAgentSafe(engineOverride, approvedWorkspaceDir || app.resolveApprovedWorkspaceDir()),
    stopCompile: () => app.stopCompile(),
    openFileInWorkspace: (p) => app.openFileByPath(p),
    jumpToLine: async (line, syncPdf, opts) => {
      app.jumpEditorToLine(line);
      if (syncPdf) return app.triggerForwardSyncSilent(line, opts);
      return true;
    },
    routePatchesToReview: async (patches, agentName, expectedIdentity, opts) => {
      const drawer = await app.ensureCollabDrawer();
      if (opts?.isAuthorized && !opts.isAuthorized()) {
        return { ok: false, count: 0, code: 409, error: 'Interrupted by user in TeXline' };
      }
      if (expectedIdentity) {
        if (
          app.currentFilePath !== expectedIdentity.filePath ||
          app.activeBufferId !== expectedIdentity.bufferId ||
          app.docGeneration !== expectedIdentity.docGen ||
          app.getDocVersion() !== expectedIdentity.docVersion
        ) {
          return { ok: false, count: 0, code: 409, error: 'Document changed before patches could enter review queue' };
        }
      }
      const display = agentName && agentName !== 'Local Agent' ? agentName : tr(app.lang, 'localAgent.agentName');
      const res = await drawer.addBatchSuggestions(patches, 'agent', { id: 'agent', display }, {
        presentation: opts?.presentation,
      });
      const createdIds = Array.isArray(res.ids) ? res.ids : [];
      if (res.ok && res.count > 0 && opts?.presentation !== 'quiet') {
        app.showToast(tr(app.lang, 'agent.sentToReview'));
      }
      return { ok: res.ok, count: res.count, error: res.error, suggestionIds: createdIds };
    },
    applyPatchesAndDiff: async (patches, expectedIdentity, approvedWorkspaceDir, opts) => {
      if (!app.settings.localAgentAllowAutoWrite) {
        return { ok: false, code: 403, error: 'Auto-write is disabled' };
      }
      if (opts?.isAuthorized && !opts.isAuthorized()) {
        return { ok: false, code: 409, error: 'Interrupted by user in TeXline' };
      }
      if (expectedIdentity) {
        if (
          app.currentFilePath !== expectedIdentity.filePath ||
          app.activeBufferId !== expectedIdentity.bufferId ||
          app.docGeneration !== expectedIdentity.docGen ||
          app.getDocVersion() !== expectedIdentity.docVersion
        ) {
          return { ok: false, code: 409, error: 'Document changed before auto-apply could commit' };
        }
      }
      if (!app.currentFilePath || app.isEditorDirty() || !app.lastKnownSha256) {
        return { ok: false, code: 409, error: 'Target document must be clean with a valid baseline before auto-apply' };
      }
      const targetPath = app.currentFilePath;
      const targetBufId = app.activeBufferId;
      const targetDocGen = app.docGeneration;
      const targetDocVer = app.getDocVersion();
      const baselineSha = app.lastKnownSha256;
      const preserveBom = app.lastKnownHasBom;

      const origText = app.getEditorText();
      const sortedDesc = [...patches].sort((a, b) => b.from - a.from);
      let limit = origText.length;
      for (const p of sortedDesc) {
        if (p.from < 0 || p.to < p.from || p.to > limit || origText.slice(p.from, p.to) !== p.oldText) {
          return { ok: false, code: 409, error: 'Document text no longer matches verified hunk range' };
        }
        limit = p.from;
      }
      const encoded = app.encodeAgentSource?.([...sortedDesc].reverse());
      const nextText = encoded?.after ?? sortedDesc.reduce((text, p) =>
        text.slice(0, p.from) + p.replacement + text.slice(p.to), origText);

      if (opts?.isAuthorized && !opts.isAuthorized()) {
        return { ok: false, code: 409, error: 'Interrupted by user in TeXline' };
      }

      const wr = await bridge.invoke<{ ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }>('file.write', {
        path: targetPath,
        content: nextText,
        expectedSha256: baselineSha,
        preserveBom,
      }).catch(() => ({ ok: false, conflict: false } as { ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }));

      if (wr.conflict) {
        app.markExternalRecheckPending();
        return { ok: false, code: 409, error: 'File changed on disk; auto-apply aborted without modifying editor' };
      }
      if (!wr.ok || !wr.sha256) {
        return { ok: false, code: 500, error: 'Failed to commit file atomically' };
      }
      const committedSha = wr.sha256;

      let sameDocCommitted = false;
      if (
        app.currentFilePath === targetPath &&
        app.activeBufferId === targetBufId &&
        app.docGeneration === targetDocGen &&
        app.getDocVersion() === targetDocVer
      ) {
        const sortedAsc = [...patches]
          .sort((a, b) => a.from - b.from)
          .map((p) => ({ from: p.from, to: p.to, replacement: p.replacement, expectedOriginal: p.oldText }));
        const applied = app.applyBatchEditsAtomic(sortedAsc, targetDocVer, true);
        if (applied) {
          app.onAtomicWriteCommitted(targetPath, committedSha, wr.stat?.mtimeMs || Date.now());
          sameDocCommitted = true;
        } else {
          app.markExternalRecheckPending();
        }
      } else {
        app.markExternalRecheckPending();
      }

      let compiledOk = false;
      const stillAuthorized = !opts?.isAuthorized || opts.isAuthorized();
      if (
        sameDocCommitted &&
        stillAuthorized &&
        !app.isCompiling &&
        app.activeBufferId === targetBufId &&
        app.docGeneration === targetDocGen
      ) {
        opts?.onCompileStart?.();
        // Disk commit has already succeeded. A compiler or transport error
        // must not swallow its receipt (the bridge needs it for rollback).
        const compiled = await app.compileAgentSafe(undefined, approvedWorkspaceDir || app.resolveApprovedWorkspaceDir())
          .catch(() => null);
        compiledOk = Boolean(compiled?.ok && !compiled.cancelled && app.currentFilePath === targetPath &&
          app.activeBufferId === targetBufId && app.docGeneration === targetDocGen && !app.isEditorDirty() &&
          app.lastKnownSha256 === committedSha);
      }
      return { ok: true, compiled: compiledOk, sha256: committedSha, preContent: encoded?.before,
        bufferSynchronized: sameDocCommitted };
    },
    revertReviewSuggestions: async (filePath, suggestionIds, opts) => {
      if (!suggestionIds.length) return { ok: true, revertedCount: 0 };
      const workspaceDir = opts?.workspaceDir || '';
      const isAuthorized = opts?.isAuthorized;
      const liveWs = app.resolveApprovedWorkspaceDir();
      if (workspaceDir && (!liveWs || !isSamePlatformPath(workspaceDir, liveWs))) {
        return { ok: false, revertedCount: 0, code: 409, error: 'Active workspace changed before review rollback' };
      }
      const drawer = await app.ensureCollabDrawer();
      if (isAuthorized && !isAuthorized()) {
        return { ok: false, revertedCount: 0, code: 409, error: 'Interrupted by user in TeXline' };
      }
      const liveWsAfter = app.resolveApprovedWorkspaceDir();
      if (workspaceDir && (!liveWsAfter || !isSamePlatformPath(workspaceDir, liveWsAfter))) {
        return { ok: false, revertedCount: 0, code: 409, error: 'Active workspace changed before review rollback' };
      }
      const expectedRel = normalizeRelPath(workspaceDir || liveWsAfter, filePath).toLowerCase();
      const idSet = new Set(suggestionIds);
      const pendingIds = drawer.store.suggestions
        .filter((s) => {
          if (!idSet.has(s.id) || s.status !== 'pending') return false;
          const rel = (s.anchor?.docRelPath || '').replace(/\\/g, '/').toLowerCase();
          return !expectedRel || !rel || rel === expectedRel;
        })
        .map((s) => s.id);
      if (!pendingIds.length) return { ok: true, revertedCount: 0 };
      if (app.currentFilePath && isSamePlatformPath(app.currentFilePath, filePath)) {
        app.rejectSuggestions(pendingIds);
      }
      const persisted = await drawer.persistStatusTransitions(pendingIds.map((id) => ({ id, status: 'rejected' as const })));
      if (!persisted.ok) {
        return { ok: false, revertedCount: 0, code: 500, error: persisted.error || 'Failed to persist reverted suggestions' };
      }
      return { ok: true, revertedCount: pendingIds.length };
    },
    revertAppliedTurn: async (filePath, preContent, expectedPostSha256, approvedWorkspaceDir, opts) => {
      if (!app.settings.localAgentAllowAutoWrite) {
        return { ok: false, code: 403, error: 'Auto-write is disabled' };
      }
      if (opts?.isAuthorized && !opts.isAuthorized()) {
        return { ok: false, code: 409, error: 'Interrupted by user in TeXline' };
      }
      if (!app.currentFilePath || app.currentFilePath !== filePath || app.isEditorDirty() || app.lastKnownSha256 !== expectedPostSha256) {
        return { ok: false, code: 409, error: 'Document changed since agent turn; rollback aborted safely' };
      }
      const preserveBom = app.lastKnownHasBom;
      const targetBufId = app.activeBufferId;
      const targetDocGen = app.docGeneration;
      const targetDocVer = app.getDocVersion();

      const wr = await bridge.invoke<{ ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }>('file.write', {
        path: filePath,
        content: preContent,
        expectedSha256: expectedPostSha256,
        preserveBom,
      }).catch(() => ({ ok: false, conflict: false } as { ok: boolean; conflict?: boolean; sha256?: string; stat?: { mtimeMs?: number } }));

      if (wr.conflict) {
        app.markExternalRecheckPending();
        return { ok: false, code: 409, error: 'File changed on disk; rollback aborted safely' };
      }
      if (!wr.ok || !wr.sha256) {
        return { ok: false, code: 500, error: 'Failed to commit rollback atomically' };
      }
      const revertedSha = wr.sha256;
      let sameDocRestored = false;
      if (
        app.currentFilePath === filePath &&
        app.activeBufferId === targetBufId &&
        app.docGeneration === targetDocGen &&
        app.getDocVersion() === targetDocVer
      ) {
        app.restoreFileAtomic(preContent, true);
        app.onAtomicWriteCommitted(filePath, revertedSha, wr.stat?.mtimeMs || Date.now());
        sameDocRestored = true;
      } else {
        app.markExternalRecheckPending();
      }
      const stillAuthorized = !opts?.isAuthorized || opts.isAuthorized();
      if (
        sameDocRestored &&
        stillAuthorized &&
        !app.isCompiling &&
        app.activeBufferId === targetBufId &&
        app.docGeneration === targetDocGen
      ) {
        opts?.onCompileStart?.();
        await app.compileAgentSafe(undefined, approvedWorkspaceDir || app.resolveApprovedWorkspaceDir()).catch(() => null);
      }
      return { ok: true, sha256: revertedSha, bufferSynchronized: sameDocRestored };
    },
    emitTelemetry: (activity) => {
      void controlLocalAgent('telemetry', { activity });
    },
    onInverseDefectSignal: (signal) => app.onInverseDefectSignal(signal),
    showToast: (msg) => app.showToast(msg),
  });

  if (isLocalAgentDesktopTransport()) {
    const unsubActivity = bridge.on('localAgent.activity', (ev: AiPilotActivityEvent) => {
      ctrl.handleActivitySignal(ev);
      app.onAgentActivity(ev);
    });
    ctrl.addCleanup(unsubActivity);
  }

  ctrl.syncWorkspaceToNative(true);
  if (isLocalAgentDesktopTransport() && app.settings.localAgentEnabled === true) {
    void bridge.invoke('localAgent.setEnabled', {
      enabled: true,
      allowAutoWrite: Boolean(app.settings.localAgentAllowAutoWrite),
    }).catch(() => {});
  }
  return ctrl;
}
