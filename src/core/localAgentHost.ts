/**
 * Local Agent Bridge Host Factory & Atomic Auto-Apply Helper.
 * Extracted from `src/main.ts` to keep local-agent bridge wiring modular.
 */
import { bridge, type CompileDoneEvent, type Diagnostic } from '../bridge/nativeBridge';
import type { LocalAgentBridgeController, LocalAgentDocIdentity } from '../features/agent/localAgentBridge';
import type { CollabDrawerController } from '../features/collaboration/collabDrawer';
import type { OutlineHeading, LabelAnchor } from '../editor/latexEditor';
import type { CiteCompletionEntry } from '../features/completion/completionEngine';
import type { AuxLabelRecord } from '../pdf/pointToCite';
import { tr, type Lang } from '../ui/i18n';
import type { AppSettings } from './settingsSchema';

export interface LocalAgentAppAdapter {
  readonly settings: AppSettings;
  readonly lang: Lang;
  readonly currentFilePath: string;
  readonly activeBufferId: string;
  readonly docGeneration: number;
  readonly isCompiling: boolean;
  readonly lastKnownSha256: string;
  readonly lastKnownHasBom: boolean;
  readonly fullCompileLog: string;
  readonly diagnostics: Diagnostic[];
  readonly cachedHeadings: OutlineHeading[];
  readonly cachedLabels: LabelAnchor[];
  readonly currentAuxLabels: Map<string, AuxLabelRecord> | null;
  readonly cachedBibEntries: CiteCompletionEntry[];
  readonly rootTexPath: string;
  resolveApprovedWorkspaceDir: () => string;
  resolveApprovedActivePdfPath: () => string;
  getOpenTabs: () => { path: string; name: string; dirty: boolean; active: boolean }[];
  getCursorPosition: () => { line: number; col: number };
  isEditorDirty: () => boolean;
  getEditorText: () => string;
  getDocVersion: () => number;
  jumpEditorToLine: (line: number) => void;
  applyBatchEditsAtomic: (
    edits: { from: number; to: number; replacement: string; expectedOriginal: string }[],
    expectedVersion: number,
  ) => boolean;
  onAtomicWriteCommitted: (path: string, sha256: string, mtimeMs: number) => void;
  markExternalRecheckPending: () => void;
  compileAgentSafe: (engineOverride: string | undefined, approvedWorkspaceDir: string) => Promise<CompileDoneEvent | null>;
  openFileByPath: (path: string) => Promise<boolean>;
  triggerForwardSyncSilent: (line: number) => Promise<boolean>;
  ensureCollabDrawer: () => Promise<CollabDrawerController>;
  showToast: (msg: string) => void;
}

export async function mountLocalAgentBridge(app: LocalAgentAppAdapter): Promise<LocalAgentBridgeController> {
  const { LocalAgentBridgeController } = await import('../features/agent/localAgentBridge');
  const ctrl = new LocalAgentBridgeController({
    getWorkspaceDir: () => app.resolveApprovedWorkspaceDir(),
    getActiveFilePath: () => app.currentFilePath,
    getRootTexPath: () => app.rootTexPath,
    getActivePdfPath: () => app.resolveApprovedActivePdfPath(),
    getOpenTabs: () => app.getOpenTabs(),
    getCursorPosition: () => app.getCursorPosition(),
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
      if (!ws || !bridge.isNative) return [];
      const r = await bridge.invoke<{ ok: boolean; files?: string[] }>('project.listFigures', { docDir: ws }).catch(() => null);
      return r?.ok && Array.isArray(r.files) ? r.files : [];
    },
    compileCurrent: (engineOverride, approvedWorkspaceDir) =>
      app.compileAgentSafe(engineOverride, approvedWorkspaceDir || app.resolveApprovedWorkspaceDir()),
    openFileInWorkspace: (p) => app.openFileByPath(p),
    jumpToLine: async (line, syncPdf) => {
      app.jumpEditorToLine(line);
      if (syncPdf) return app.triggerForwardSyncSilent(line);
      return true;
    },
    routePatchesToReview: async (patches, _agentName, expectedIdentity) => {
      const drawer = await app.ensureCollabDrawer();
      if (expectedIdentity) {
        if (
          app.activeBufferId !== expectedIdentity.bufferId ||
          app.docGeneration !== expectedIdentity.docGen ||
          app.getDocVersion() !== expectedIdentity.docVersion
        ) {
          return { ok: false, count: 0, code: 409, error: 'Document changed before patches could enter review queue' };
        }
      }
      const res = await drawer.addBatchSuggestions(patches, 'agent', { id: 'agent', display: tr(app.lang, 'localAgent.agentName') });
      if (res.ok && res.count > 0) {
        drawer.open('changes');
        app.showToast(tr(app.lang, 'agent.sentToReview'));
      }
      return res;
    },
    applyPatchesAndDiff: async (patches, expectedIdentity, approvedWorkspaceDir) => {
      if (!app.settings.localAgentAllowAutoWrite) {
        return { ok: false, code: 403, error: 'Auto-write is disabled' };
      }
      if (expectedIdentity) {
        if (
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
      let nextText = origText;
      for (const p of sortedDesc) {
        if (nextText.slice(p.from, p.to) !== p.oldText) {
          return { ok: false, code: 409, error: 'Document text no longer matches verified hunk range' };
        }
        nextText = nextText.slice(0, p.from) + p.replacement + nextText.slice(p.to);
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

      if (
        app.activeBufferId === targetBufId &&
        app.docGeneration === targetDocGen &&
        app.getDocVersion() === targetDocVer
      ) {
        const sortedAsc = [...patches]
          .sort((a, b) => a.from - b.from)
          .map((p) => ({ from: p.from, to: p.to, replacement: p.replacement, expectedOriginal: p.oldText }));
        const applied = app.applyBatchEditsAtomic(sortedAsc, targetDocVer);
        if (applied) {
          app.onAtomicWriteCommitted(targetPath, committedSha, wr.stat?.mtimeMs || Date.now());
        } else {
          app.markExternalRecheckPending();
        }
      } else {
        app.markExternalRecheckPending();
      }

      const compiled = await app.compileAgentSafe(undefined, approvedWorkspaceDir || app.resolveApprovedWorkspaceDir());
      return { ok: true, compiled: Boolean(compiled?.ok), sha256: committedSha };
    },
    showToast: (msg) => app.showToast(msg),
  });

  ctrl.syncWorkspaceToNative(true);
  if (app.settings.localAgentEnabled === true) {
    void bridge.invoke('localAgent.setEnabled', {
      enabled: true,
      allowAutoWrite: Boolean(app.settings.localAgentAllowAutoWrite),
    }).catch(() => {});
  }
  return ctrl;
}
