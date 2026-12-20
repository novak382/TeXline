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
  if (typeof r.filePath !== 'string' || !r.filePath.trim()) return null;
  const out: WorkspaceProjectState = {
    filePath: r.filePath,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
  };
  if (r.editorBounds && typeof r.editorBounds === 'object') out.editorBounds = r.editorBounds as WindowBounds;
  if (r.pdfBounds && typeof r.pdfBounds === 'object') out.pdfBounds = r.pdfBounds as WindowBounds;
  if (typeof r.pdfOpen === 'boolean') out.pdfOpen = r.pdfOpen;
  if (typeof r.editorScrollTop === 'number' && Number.isFinite(r.editorScrollTop) && r.editorScrollTop >= 0) out.editorScrollTop = r.editorScrollTop;
  if (typeof r.lastSectionTitle === 'string') {
    const title = r.lastSectionTitle.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);
    if (title) out.lastSectionTitle = title;
  }
  if (typeof r.lastTotalLines === 'number' && Number.isFinite(r.lastTotalLines) && r.lastTotalLines >= 1)
    out.lastTotalLines = Math.floor(r.lastTotalLines);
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
  private dirty = false;
  private readonly maxEntries: number;
  private readonly debounceMs: number;

  constructor(private bridge: WorkspaceMemoryBridge, opts?: { maxEntries?: number; debounceMs?: number }) {
    this.maxEntries = Math.max(1, opts?.maxEntries ?? MAX_WORKSPACE_FILES);
    this.debounceMs = Math.max(0, opts?.debounceMs ?? 400);
  }

  public size(): number {
    return this.projects.size;
  }

  public keys(): string[] {
    return Array.from(this.projects.keys());
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const res = await this.bridge.invoke<{ exists: boolean; data?: { projects?: Record<string, WorkspaceProjectState> } }>('store.readJson', { relPath: STORE_REL_PATH });
      if (res?.exists && res.data?.projects && typeof res.data.projects === 'object') {
        const cleaned: [string, WorkspaceProjectState][] = [];
        for (const [rawKey, rawVal] of Object.entries(res.data.projects)) {
          const item = sanitizeProjectEntry(rawVal);
          if (!item) continue;
          cleaned.push([normalizeProjectKey(item.filePath || rawKey), item]);
        }
        // Keep oldest -> newest insertion order so Map acts as an O(1) LRU cache
        cleaned.sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
        const kept = cleaned.length > this.maxEntries ? cleaned.slice(cleaned.length - this.maxEntries) : cleaned;
        this.projects.clear();
        for (const [k, v] of kept) this.projects.set(k, v);
      }
    } catch {
      this.projects.clear();
    }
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
    this.projects.delete(key);
    this.projects.set(key, sanitizeProjectEntry(next)!);
    while (this.projects.size > this.maxEntries) {
      const oldestKey = this.projects.keys().next().value;
      if (oldestKey === undefined) break;
      this.projects.delete(oldestKey);
    }
    this.dirty = true;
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
    if (this.flushInFlight) {
      await this.flushInFlight;
      if (!this.dirty) return;
    }
    if (!this.dirty) return;
    const run = (async () => {
      while (this.dirty) {
        this.dirty = false;
        const snapshot: Record<string, WorkspaceProjectState> = Object.fromEntries(this.projects.entries());
        await this.bridge.invoke('store.writeJson', {
          relPath: STORE_REL_PATH,
          data: { version: 2, projects: snapshot },
        }).catch(() => {});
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
