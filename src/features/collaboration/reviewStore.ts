import { bridge, CollabFileEntry } from '../../bridge/nativeBridge';
import { t } from '../../ui/i18n';
import {
  CommentThread,
  MilestoneFileRef,
  MilestoneSnapshot,
  ReviewActor,
  ReviewBundle,
  SuggestedEdit,
  makeReviewId,
  sanitizeCommentThread,
  sanitizeMilestoneSnapshot,
  sanitizeSuggestedEdit,
} from './reviewModel';

const ABSENT_SENTINEL = '__ABSENT__';

type LedgerKey = 'comments' | 'suggestions' | 'snapshots';
interface LedgerSpec<T> {
  file: string;
  field: string;
  sanitize: (raw: unknown) => T | null;
  merge: (local: T[], remote: T[]) => T[];
}

function sanitizeList<T>(raw: unknown, fn: (item: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) throw new Error();
  const out: T[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const clean = fn(item);
    const id = (clean as { id?: string } | null)?.id;
    // A partially readable ledger must never be rewritten as a shorter one.
    if (!clean || !id || item.id !== id || ids.has(id)) throw new Error();
    ids.add(id);
    out.push(clean);
  }
  return out;
}

function mergeThreads(localList: CommentThread[], remoteList: CommentThread[]): CommentThread[] {
  const map = new Map<string, CommentThread>();
  for (const t of remoteList) map.set(t.id, { ...t, replies: [...(t.replies || [])] });
  for (const t of localList) {
    const ex = map.get(t.id);
    if (!ex) { map.set(t.id, { ...t, replies: [...(t.replies || [])] }); continue; }
    const repMap = new Map(ex.replies.map((r) => [r.id, r]));
    for (const r of t.replies || []) repMap.set(r.id, r);
    const replies = Array.from(repMap.values()).sort((a, b) => a.at.localeCompare(b.at));
    map.set(t.id, { ...(t.updatedAt >= ex.updatedAt ? t : ex), replies });
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function mergeSuggestions(localList: SuggestedEdit[], remoteList: SuggestedEdit[]): SuggestedEdit[] {
  const map = new Map<string, SuggestedEdit>(remoteList.map((s) => [s.id, s]));
  for (const s of localList) {
    const ex = map.get(s.id);
    if (ex && (ex.anchor.docRelPath !== s.anchor.docRelPath || ex.oldText !== s.oldText ||
        (ex.replacement !== s.replacement && (ex.source !== 'author' || s.source !== 'author')))) throw new Error();
    if (!ex || s.updatedAt >= ex.updatedAt) map.set(s.id, s);
  }
  return Array.from(map.values()).sort((a, b) => b.at.localeCompare(a.at));
}

function mergeMilestones(localList: MilestoneSnapshot[], remoteList: MilestoneSnapshot[]): MilestoneSnapshot[] {
  const map = new Map<string, MilestoneSnapshot>(remoteList.map((m) => [m.id, m]));
  for (const m of localList) map.set(m.id, m);
  return Array.from(map.values()).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 80);
}

const SPECS = {
  comments: { file: 'comments.json', field: 'threads', sanitize: sanitizeCommentThread, merge: mergeThreads } as LedgerSpec<CommentThread>,
  suggestions: { file: 'suggestions.json', field: 'suggestions', sanitize: sanitizeSuggestedEdit, merge: mergeSuggestions } as LedgerSpec<SuggestedEdit>,
  snapshots: { file: 'snapshots.json', field: 'milestones', sanitize: sanitizeMilestoneSnapshot, merge: mergeMilestones } as LedgerSpec<MilestoneSnapshot>,
};

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const arr = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class ReviewStore {
  private docDir = '';
  private generation = 0;
  private sha: Record<LedgerKey, string> = { comments: ABSENT_SENTINEL, suggestions: ABSENT_SENTINEL, snapshots: ABSENT_SENTINEL };
  private corrupt: Record<LedgerKey, boolean> = { comments: false, suggestions: false, snapshots: false };
  private writes = new Map<LedgerKey, Promise<{ ok: boolean; error?: string }>>();

  public threads: CommentThread[] = [];
  public suggestions: SuggestedEdit[] = [];
  public milestones: MilestoneSnapshot[] = [];

  public setDocDir(dir: string): void {
    this.generation++;
    this.writes.clear();
    this.docDir = dir;
    this.sha = { comments: ABSENT_SENTINEL, suggestions: ABSENT_SENTINEL, snapshots: ABSENT_SENTINEL };
    this.corrupt = { comments: false, suggestions: false, snapshots: false };
    this.threads = [];
    this.suggestions = [];
    this.milestones = [];
  }

  public getDocDir(): string { return this.docDir; }

  private getList<T>(key: LedgerKey): T[] {
    return (key === 'comments' ? this.threads : key === 'suggestions' ? this.suggestions : this.milestones) as unknown as T[];
  }

  private setList<T>(key: LedgerKey, items: T[]): void {
    if (key === 'comments') this.threads = items as unknown as CommentThread[];
    else if (key === 'suggestions') this.suggestions = items as unknown as SuggestedEdit[];
    else this.milestones = items as unknown as MilestoneSnapshot[];
  }

  public async loadAll(): Promise<boolean> {
    const dir = this.docDir;
    const gen = this.generation;
    if (!bridge.isNative || !dir) return false;
    const keys: LedgerKey[] = ['comments', 'suggestions', 'snapshots'];
    const results = await Promise.all(
      keys.map((k) => bridge.invoke<{ exists: boolean; content: string; sha256: string }>('collab.readJson', { docDir: dir, relPath: SPECS[k].file }).catch(() => null))
    );
    if (gen !== this.generation) return false;

    keys.forEach((k, i) => {
      const res = results[i];
      const spec = SPECS[k] as LedgerSpec<unknown>;
      if (res?.exists === false) { this.setList(k, []); this.sha[k] = ABSENT_SENTINEL; this.corrupt[k] = false; return; }
      if (!res?.exists || !/^[a-f0-9]{64}$/i.test(res.sha256)) { this.corrupt[k] = true; return; }
      try {
        const parsed = JSON.parse(res.content) as Record<string, unknown>;
        if (parsed?.v === 1 && Array.isArray(parsed[spec.field])) {
          this.setList(k, sanitizeList(parsed[spec.field], spec.sanitize));
          this.sha[k] = res.sha256;
          this.corrupt[k] = false;
        } else {
          this.corrupt[k] = true;
        }
      } catch {
        this.corrupt[k] = true;
      }
    });
    return true;
  }

  private async saveLedger<T>(key: LedgerKey): Promise<{ ok: boolean; error?: string }> {
    // Serialize accept/undo/redo for the same ledger. Do not race our own
    // compare-and-swap token or apply a queued write to a different project.
    const gen = this.generation;
    const previous = this.writes.get(key);
    const task = previous ? previous.then(() => gen === this.generation
      ? this.commitLedger<T>(key)
      : { ok: false, error: t('review.sourceTextChanged') }) : this.commitLedger<T>(key);
    this.writes.set(key, task);
    try { return await task; }
    finally { if (this.writes.get(key) === task) this.writes.delete(key); }
  }

  private async commitLedger<T>(key: LedgerKey): Promise<{ ok: boolean; error?: string }> {
    const dir = this.docDir;
    const gen = this.generation;
    const spec = SPECS[key] as unknown as LedgerSpec<T>;
    if (!bridge.isNative || !dir) return { ok: false, error: 'Project not saved to disk' };
    if (this.corrupt[key]) return { ok: false, error: t('review.ledgerUnavailable', { file: spec.file }) };

    const writeOnce = () =>
      bridge.invoke<{ ok: boolean; conflict?: boolean; sha256?: string; error?: string }>('collab.writeJson', {
        docDir: dir,
        relPath: spec.file,
        content: JSON.stringify({ v: 1, [spec.field]: this.getList<T>(key) }, null, 2),
        expectedSha256: this.sha[key],
      }).catch((e) => ({ ok: false, error: String(e) } as { ok: boolean; conflict?: boolean; sha256?: string; error?: string }));

    const r = await writeOnce();
    if (gen !== this.generation) return { ok: false, error: 'Project switched' };

    if (r?.conflict) {
      const latest = await bridge.invoke<{ exists: boolean; content: string; sha256: string }>('collab.readJson', { docDir: dir, relPath: spec.file }).catch(() => null);
      if (gen !== this.generation) return { ok: false, error: 'Project switched' };
      if (latest?.exists && latest.content && /^[a-f0-9]{64}$/i.test(latest.sha256)) {
        try {
          const remote = JSON.parse(latest.content) as Record<string, unknown>;
          if (remote?.v !== 1 || !Array.isArray(remote[spec.field])) {
            this.corrupt[key] = true;
            return { ok: false, error: `Remote ${spec.file} has unsupported format` };
          }
          this.setList(key, spec.merge(this.getList<T>(key), sanitizeList(remote[spec.field], spec.sanitize)));
          this.sha[key] = latest.sha256;
        } catch {
          this.corrupt[key] = true;
          return { ok: false, error: `Remote ${spec.file} is corrupt` };
        }
      } else {
        return { ok: false, error: t('review.ledgerUnavailable', { file: spec.file }) };
      }
      const r2 = await writeOnce();
      if (gen !== this.generation) return { ok: false, error: 'Project switched' };
      if (r2?.ok && r2.sha256) { this.sha[key] = r2.sha256; return { ok: true }; }
      return { ok: false, error: r2?.error || `Failed saving ${key} after conflict merge` };
    }
    if (r?.ok && r.sha256) { this.sha[key] = r.sha256; return { ok: true }; }
    return { ok: false, error: r?.error || `Failed saving ${spec.file}` };
  }

  public saveComments(): Promise<{ ok: boolean; error?: string }> { return this.saveLedger<CommentThread>('comments'); }
  public saveSuggestions(): Promise<{ ok: boolean; error?: string }> { return this.saveLedger<SuggestedEdit>('suggestions'); }
  public saveSnapshots(): Promise<{ ok: boolean; error?: string }> { return this.saveLedger<MilestoneSnapshot>('snapshots'); }

  public async createMilestone(
    rootRelPath: string,
    name: string,
    actor: ReviewActor
  ): Promise<{ ok: boolean; milestone?: MilestoneSnapshot; skippedCount?: number; error?: string }> {
    const dir = this.docDir;
    const gen = this.generation;
    if (!bridge.isNative || !dir) return { ok: false, error: 'Save project to disk first' };
    const listRes = await bridge.invoke<{ files: CollabFileEntry[]; skippedCount?: number }>('collab.listProjectFiles', { docDir: dir }).catch(() => null);
    if (gen !== this.generation) return { ok: false, error: 'Project switched' };
    const listed = listRes?.files || [];
    if (!listed.length) return { ok: false, error: 'No project files found' };

    const verifiedRefs: MilestoneFileRef[] = [];
    const normRoot = rootRelPath.replace(/\\/g, '/');
    for (const f of listed) {
      const raw = await bridge.invoke<{ ok: boolean; bytesBase64?: string; sha256?: string; size?: number; error?: string }>('collab.readFileBase64', { docDir: dir, relPath: f.relPath }).catch(() => null);
      if (gen !== this.generation) return { ok: false, error: 'Project switched' };
      if (!raw?.ok || typeof raw.bytesBase64 !== 'string' || !raw.sha256) {
        return { ok: false, error: `Failed reading ${f.relPath}: ${raw?.error || 'IO error'}` };
      }
      const exactSha = raw.sha256.toLowerCase();
      const objRel = `objects/${exactSha.slice(0, 2)}/${exactSha}.b64`;
      const probe = await bridge.invoke<{ exists: boolean; content?: string }>('collab.readJson', { docDir: dir, relPath: objRel }).catch(() => ({ exists: false, content: '' }));
      if (gen !== this.generation) return { ok: false, error: 'Project switched' };

      let reuseValid = false;
      if (probe?.exists && typeof probe.content === 'string') {
        try {
          reuseValid = (await sha256HexBytes(Uint8Array.from(atob(probe.content), (c) => c.charCodeAt(0)))) === exactSha;
        } catch { reuseValid = false; }
      }
      if (gen !== this.generation) return { ok: false, error: 'Project switched' };

      if (!reuseValid) {
        const wr = await bridge.invoke<{ ok: boolean; error?: string }>('collab.writeJson', { docDir: dir, relPath: objRel, content: raw.bytesBase64 })
          .catch((e) => ({ ok: false, error: String(e) }));
        if (gen !== this.generation) return { ok: false, error: 'Project switched' };
        if (!wr?.ok) return { ok: false, error: `Failed writing snapshot object for ${f.relPath}: ${wr?.error || 'write failed'}` };
      }
      verifiedRefs.push({ relPath: f.relPath, size: typeof raw.size === 'number' ? raw.size : f.size, sha256: exactSha });
    }

    if (normRoot && !verifiedRefs.some((r) => r.relPath === normRoot)) {
      return { ok: false, error: `Active root file (${normRoot}) could not be included in milestone` };
    }
    const ms: MilestoneSnapshot = {
      id: makeReviewId('ms'),
      name: name.trim() || new Date().toLocaleString(),
      actor,
      at: new Date().toISOString(),
      rootRelPath: normRoot,
      files: verifiedRefs,
    };
    const prev = this.milestones.slice();
    this.milestones = [ms, ...this.milestones].slice(0, 80);
    const saved = await this.saveSnapshots();
    if (!saved.ok) {
      if (gen === this.generation) this.milestones = prev;
      return { ok: false, error: saved.error || 'Failed saving snapshots.json' };
    }
    return { ok: true, milestone: ms, skippedCount: listRes?.skippedCount || 0 };
  }

  public async loadMilestoneFiles(ms: MilestoneSnapshot): Promise<{ ok: boolean; files: { relPath: string; bytesBase64: string; sha256: string }[]; error?: string }> {
    const dir = this.docDir;
    const gen = this.generation;
    if (!bridge.isNative || !dir) return { ok: false, files: [], error: 'Project not saved' };
    const out: { relPath: string; bytesBase64: string; sha256: string }[] = [];
    for (const f of ms.files) {
      const r = await bridge.invoke<{ exists: boolean; content: string }>('collab.readJson', { docDir: dir, relPath: `objects/${f.sha256.slice(0, 2)}/${f.sha256}.b64` }).catch(() => null);
      if (gen !== this.generation) return { ok: false, files: [], error: 'Project switched' };
      if (!r?.exists) return { ok: false, files: [], error: `Snapshot object missing for ${f.relPath}` };
      out.push({ relPath: f.relPath, bytesBase64: r.content, sha256: f.sha256 });
    }
    return { ok: true, files: out };
  }

  public async loadCurrentProjectFiles(): Promise<{ ok: boolean; files: { relPath: string; bytesBase64: string; sha256: string }[]; error?: string }> {
    const dir = this.docDir;
    const gen = this.generation;
    if (!bridge.isNative || !dir) return { ok: false, files: [], error: 'Project not saved' };
    const listRes = await bridge.invoke<{ files: CollabFileEntry[] }>('collab.listProjectFiles', { docDir: dir }).catch(() => null);
    if (gen !== this.generation) return { ok: false, files: [], error: 'Project switched' };
    if (!listRes?.files?.length) return { ok: false, files: [], error: 'No project files readable' };
    const out: { relPath: string; bytesBase64: string; sha256: string }[] = [];
    for (const f of listRes.files) {
      const raw = await bridge.invoke<{ ok: boolean; bytesBase64?: string; sha256?: string; error?: string }>('collab.readFileBase64', { docDir: dir, relPath: f.relPath }).catch(() => null);
      if (gen !== this.generation) return { ok: false, files: [], error: 'Project switched' };
      if (!raw?.ok || typeof raw.bytesBase64 !== 'string' || !raw.sha256) {
        return { ok: false, files: [], error: `Failed reading ${f.relPath}: ${raw?.error || 'IO error'}` };
      }
      out.push({ relPath: f.relPath, bytesBase64: raw.bytesBase64, sha256: raw.sha256.toLowerCase() });
    }
    return { ok: true, files: out };
  }

  public buildPortableBundle(actor: ReviewActor, rootRelPath: string): ReviewBundle {
    return {
      v: 1,
      exportedAt: new Date().toISOString(),
      actor,
      rootRelPath: rootRelPath.replace(/\\/g, '/'),
      comments: this.threads,
      suggestions: this.suggestions.filter((s) => s.status === 'pending'),
    };
  }

  public async importPortableBundle(rawJson: string): Promise<{ ok: boolean; addedComments: number; addedSuggestions: number; error?: string }> {
    try {
      const b = JSON.parse(rawJson) as ReviewBundle;
      if (!b || b.v !== 1 || !Array.isArray(b.comments) || !Array.isArray(b.suggestions)) {
        return { ok: false, addedComments: 0, addedSuggestions: 0, error: 'Unsupported review bundle format' };
      }
      const prevC = this.threads.length;
      const prevS = this.suggestions.length;
      const threads = mergeThreads(this.threads, sanitizeList(b.comments, sanitizeCommentThread));
      const suggestions = mergeSuggestions(this.suggestions, sanitizeList(b.suggestions, sanitizeSuggestedEdit));
      this.threads = threads;
      this.suggestions = suggestions;
      const [sc, ss] = await Promise.all([this.saveComments(), this.saveSuggestions()]);
      if (!sc.ok || !ss.ok) {
        return { ok: false, addedComments: 0, addedSuggestions: 0, error: sc.error || ss.error || 'Failed persisting imported review bundle' };
      }
      return { ok: true, addedComments: Math.max(0, this.threads.length - prevC), addedSuggestions: Math.max(0, this.suggestions.length - prevS) };
    } catch {
      return { ok: false, addedComments: 0, addedSuggestions: 0, error: 'Invalid JSON in review bundle' };
    }
  }
}
