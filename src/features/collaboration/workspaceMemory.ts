import { NativeBridge, WindowBounds, PdfFitMode, PdfPaperColor } from '../../bridge/nativeBridge';

export interface WorkspaceProjectState {
  filePath: string;
  updatedAt: number;
  editorBounds?: WindowBounds;
  pdfBounds?: WindowBounds;
  pdfOpen?: boolean;
  editorScrollTop?: number;
  lastSectionTitle?: string;
  lastTotalLines?: number;
  cursorLine?: number;
  cursorAnchor?: string;
  editLine?: number;
  editCol?: number;
  editAnchor?: string;
  sourceSha?: string;
  snapshotDirty?: boolean;
  lastErrorLine?: number;
  pinnedLabel?: string;
  pinnedFile?: string;
  cursorCol?: number;
  preambleFolded?: boolean;
  pdfPage?: number;
  pdfScrollTop?: number;
  pdfFitMode?: PdfFitMode;
  pdfScale?: number;
  pdfPaperColor?: PdfPaperColor;
  pdfSplitOpen?: boolean;
  pdfSplitPage?: number;
}

export type WorkspaceMemoryBridge = Pick<NativeBridge, 'invoke'>;

const STORE_REL_PATH = 'workspace-state.json';
export const MAX_WORKSPACE_FILES = 64;

const VALID_PAPER_COLORS = new Set<PdfPaperColor>(['white', 'warm', 'cool', 'sage', 'night']);
const VALID_FIT_MODES = new Set<PdfFitMode>(['fitContent', 'fitWidth', 'fitPage', 'actual']);

export const normalizeProjectKey = (filePath: string): string => filePath.trim().replace(/\//g, '\\').toLowerCase();

export function isValidPdfPaperColor(val: unknown): val is PdfPaperColor {
  return typeof val === 'string' && VALID_PAPER_COLORS.has(val as PdfPaperColor);
}

function sanitizeProjectEntry(raw: unknown): WorkspaceProjectState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.filePath !== 'string' || !r.filePath.trim() || /[\u0000-\u001f\u007f]/.test(r.filePath)) return null;
  const out: WorkspaceProjectState = {
    filePath: r.filePath,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
  if (r.editorBounds && typeof r.editorBounds === 'object') out.editorBounds = r.editorBounds as WindowBounds;
  if (r.pdfBounds && typeof r.pdfBounds === 'object') out.pdfBounds = r.pdfBounds as WindowBounds;
  if (typeof r.pdfOpen === 'boolean') out.pdfOpen = r.pdfOpen;
  if (typeof r.snapshotDirty === 'boolean') out.snapshotDirty = r.snapshotDirty;
  if (typeof r.editorScrollTop === 'number' && Number.isFinite(r.editorScrollTop) && r.editorScrollTop >= 0) out.editorScrollTop = r.editorScrollTop;
  if (typeof r.lastSectionTitle === 'string') {
    const title = r.lastSectionTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
    if (title) out.lastSectionTitle = title;
  }
  if (typeof r.lastTotalLines === 'number' && Number.isFinite(r.lastTotalLines) && r.lastTotalLines >= 1)
    out.lastTotalLines = Math.floor(r.lastTotalLines);
  for (const key of ['editLine', 'editCol', 'lastErrorLine'] as const) {
    const n = r[key];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= (key === 'editCol' ? 0 : 1)) out[key] = n;
  }
  for (const key of ['editAnchor', 'cursorAnchor', 'sourceSha', 'pinnedLabel', 'pinnedFile'] as const) {
    const v = r[key];
    if (typeof v === 'string' && v && !/[\u0000-\u001f\u007f]/.test(v) && v.length <= (key === 'pinnedFile' ? 4096 : 512)) out[key] = v;
  }
  if (typeof r.cursorLine === 'number' && Number.isFinite(r.cursorLine) && r.cursorLine >= 1) out.cursorLine = Math.floor(r.cursorLine);
  if (typeof r.cursorCol === 'number' && Number.isFinite(r.cursorCol) && r.cursorCol >= 0) out.cursorCol = Math.floor(r.cursorCol);
  if (typeof r.preambleFolded === 'boolean') out.preambleFolded = r.preambleFolded;
  if (typeof r.pdfPage === 'number' && Number.isFinite(r.pdfPage) && r.pdfPage >= 1) out.pdfPage = Math.floor(r.pdfPage);
  if (typeof r.pdfScrollTop === 'number' && Number.isFinite(r.pdfScrollTop) && r.pdfScrollTop >= 0) out.pdfScrollTop = r.pdfScrollTop;
  if (typeof r.pdfFitMode === 'string' && VALID_FIT_MODES.has(r.pdfFitMode as PdfFitMode)) out.pdfFitMode = r.pdfFitMode as PdfFitMode;
  if (typeof r.pdfScale === 'number' && Number.isFinite(r.pdfScale) && r.pdfScale > 0) out.pdfScale = r.pdfScale;
  if (isValidPdfPaperColor(r.pdfPaperColor)) out.pdfPaperColor = r.pdfPaperColor;
  if (typeof r.pdfSplitOpen === 'boolean') out.pdfSplitOpen = r.pdfSplitOpen;
  if (typeof r.pdfSplitPage === 'number' && Number.isFinite(r.pdfSplitPage) && r.pdfSplitPage >= 1) out.pdfSplitPage = Math.floor(r.pdfSplitPage);
  return out;
}

export class WorkspaceMemoryManager {
  private projects = new Map<string, WorkspaceProjectState>();
  private loaded = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInFlight: Promise<void> | null = null;
  private changed = new Map<string, Set<string>>();
  private readonly maxEntries: number;
  private readonly debounceMs: number;

  constructor(private bridge: WorkspaceMemoryBridge, opts?: { maxEntries?: number; debounceMs?: number }) {
    this.maxEntries = Math.min(MAX_WORKSPACE_FILES, Math.max(1, Math.floor(opts?.maxEntries || MAX_WORKSPACE_FILES)));
    this.debounceMs = Math.max(0, opts?.debounceMs ?? 400);
  }

  public size(): number {
    return this.projects.size;
  }

  public keys(): string[] {
    return Array.from(this.projects.keys());
  }

  private async readStore() {
    const res = await this.bridge.invoke<{ exists: boolean; status?: string; sha256?: string;
      data?: { projects?: Record<string, WorkspaceProjectState> } }>('store.readJson', { relPath: STORE_REL_PATH });
    if (!res || res.status && res.status !== 'missing' && (res.status !== 'ok' || !res.sha256 || !res.data?.projects)) {
      throw Error('Workspace state unavailable');
    }
    const entries: [string, WorkspaceProjectState][] = [];
    for (const raw of Object.values(res?.data?.projects ?? {})) {
      const item = sanitizeProjectEntry(raw);
      if (item) entries.push([normalizeProjectKey(item.filePath), item]);
    }
    entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    return { projects: new Map(entries.slice(-this.maxEntries)), sha: res?.exists === false ? '__ABSENT__' : res?.sha256 };
  }

  private mergeUpdates(projects: Map<string, WorkspaceProjectState>) {
    for (const [k, local] of this.projects) {
      const fields = this.changed.get(k);
      if (!fields) continue;
      const prior = projects.get(k);
      const entry = prior ? { ...prior, filePath: local.filePath, updatedAt: local.updatedAt } : local;
      if (prior) for (const field of fields) {
        if (Object.hasOwn(local, field)) Object.assign(entry, { [field]: local[field as keyof WorkspaceProjectState] });
        else Reflect.deleteProperty(entry, field);
      }
      projects.delete(k);
      projects.set(k, entry);
      if (projects.size > this.maxEntries) projects.delete(projects.keys().next().value!);
    }
    return projects;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const { projects } = await this.readStore();
      if (!this.loaded) this.projects = this.mergeUpdates(projects);
    } catch { /* Keep in-memory changes during a transient store lock. */ }
    this.loaded = true;
  }

  get(filePath: string): WorkspaceProjectState | null {
    if (!filePath) return null;
    const key = normalizeProjectKey(filePath);
    const existing = this.projects.get(key);
    if (!existing) return null;
    // Touch recency in LRU order without triggering disk write
    this.projects.delete(key);
    this.projects.set(key, existing);
    return existing;
  }

  patch(filePath: string, partial: Partial<Omit<WorkspaceProjectState, 'filePath' | 'updatedAt'>>): void {
    if (!filePath) return;
    const key = normalizeProjectKey(filePath);
    const prev = this.projects.get(key);
    const definedPatch: Partial<WorkspaceProjectState> = {};
    for (const [k, v] of Object.entries(partial)) {
      if (v !== undefined) (definedPatch as Record<string, unknown>)[k] = v;
    }
    const now = Date.now();
    const next: WorkspaceProjectState = {
      ...(prev || { filePath, updatedAt: now }),
      ...definedPatch,
      filePath,
      updatedAt: now,
    };
    const entry = sanitizeProjectEntry(next);
    if (!entry) return;
    this.projects.delete(key);
    this.projects.set(key, entry);
    const fields = this.changed.get(key) ?? new Set<string>();
    for (const field of Object.keys(definedPatch)) fields.add(field);
    this.changed.set(key, fields);
    while (this.projects.size > this.maxEntries) {
      const oldestKey = this.projects.keys().next().value;
      if (oldestKey === undefined) break;
      this.projects.delete(oldestKey);
      this.changed.delete(oldestKey);
    }
    if (this.saveTimer !== null) globalThis.clearTimeout(this.saveTimer);
    this.saveTimer = globalThis.setTimeout(() => {
      this.saveTimer = null;
      void this.flush();
    }, this.debounceMs);
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      globalThis.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.flushInFlight) return this.flushInFlight;
    if (!this.changed.size) return;
    const run = (async () => {
      // Merge one concurrent native compare-and-swap conflict. Other failures
      // stay dirty until the next edit/close; no retry timer or polling.
      let collided = false;
      while (this.changed.size) {
        try {
          const { projects, sha } = await this.readStore();
          const snapshot = this.mergeUpdates(projects);
          const sent = Array.from(this.changed.keys(), key => [key, this.projects.get(key)] as const);
          const result = await this.bridge.invoke<{ ok?: boolean }>('store.writeJson', {
            relPath: STORE_REL_PATH, expectedSha256: sha,
            data: { version: 2, projects: Object.fromEntries(snapshot) },
          });
          if (result?.ok === false) return;
          this.loaded = true;
          for (const [key, entry] of sent) if (entry === this.projects.get(key)) this.changed.delete(key);
        } catch (error) {
          if (collided || !String(error).includes('Store file changed concurrently')) return;
          collided = true;
        }
      }
    })();
    this.flushInFlight = run;
    try {
      await run;
    } finally {
      if (this.flushInFlight === run) this.flushInFlight = null;
    }
  }
}
