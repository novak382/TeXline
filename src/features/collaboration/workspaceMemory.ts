import { NativeBridge, WindowBounds, PdfFitMode } from '../../bridge/nativeBridge';

export interface WorkspaceProjectState {
  filePath: string;
  updatedAt: number;
  editorBounds?: WindowBounds;
  pdfBounds?: WindowBounds;
  pdfOpen?: boolean;
  editorScrollTop?: number;
  cursorLine?: number;
  cursorCol?: number;
  preambleFolded?: boolean;
  pdfPage?: number;
  pdfScrollTop?: number;
  pdfFitMode?: PdfFitMode;
  pdfScale?: number;
  pdfSplitOpen?: boolean;
  pdfSplitPage?: number;
}

const STORE_REL_PATH = 'workspace-state.json';
const MAX_PROJECTS = 60;

export const normalizeProjectKey = (filePath: string): string => filePath.trim().replace(/\//g, '\\').toLowerCase();

export class WorkspaceMemoryManager {
  private projects: Record<string, WorkspaceProjectState> = {};
  private loaded = false;
  private saveTimer: number | null = null;
  private dirty = false;

  constructor(private bridge: NativeBridge) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const res = await this.bridge.invoke<{ exists: boolean; data?: { projects?: Record<string, WorkspaceProjectState> } }>('store.readJson', { relPath: STORE_REL_PATH });
      if (res.exists && res.data?.projects && typeof res.data.projects === 'object') this.projects = res.data.projects;
    } catch { this.projects = {}; }
    this.loaded = true;
  }

  get(filePath: string): WorkspaceProjectState | null {
    return filePath ? this.projects[normalizeProjectKey(filePath)] || null : null;
  }

  patch(filePath: string, partial: Partial<Omit<WorkspaceProjectState, 'filePath' | 'updatedAt'>>): void {
    if (!filePath) return;
    const key = normalizeProjectKey(filePath);
    this.projects[key] = { ...(this.projects[key] || { filePath, updatedAt: Date.now() }), ...partial, filePath, updatedAt: Date.now() };
    const entries = Object.entries(this.projects);
    if (entries.length > MAX_PROJECTS) {
      entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
      this.projects = Object.fromEntries(entries.slice(0, MAX_PROJECTS));
    }
    this.dirty = true;
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => { this.saveTimer = null; void this.flush(); }, 400);
  }

  async flush(): Promise<void> {
    if (this.saveTimer) { window.clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (!this.dirty) return;
    this.dirty = false;
    await this.bridge.invoke('store.writeJson', { relPath: STORE_REL_PATH, data: { version: 1, projects: this.projects } }).catch(() => {});
  }
}
