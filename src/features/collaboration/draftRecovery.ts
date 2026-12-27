import type { Text } from '@codemirror/state';

export interface DraftSnapshot {
  text: string;
  time: number;
  hash: string;
}

export interface DraftCopy {
  key: string;
  name: string;
  text: string;
  time: number;
  hash?: string;
  history?: DraftSnapshot[];
}

export type DraftBatchOp =
  | { kind: 'put'; record: DraftCopy }
  | { kind: 'delete'; key: string };

export interface DraftStorageAdapter {
  getAll(): Promise<unknown[]>;
  applyBatch(ops: DraftBatchOp[], pruneKeys?: string[]): Promise<void>;
}

export interface DraftRecoveryOptions {
  maxDrafts?: number;
  maxHistoryPerKey?: number;
  maxDraftBytes?: number;
  maxHistoryBytes?: number;
  maxAgeMs?: number;
  debounceMs?: number;
  maxWaitMs?: number;
  storage?: DraftStorageAdapter;
  now?: () => number;
}

export interface DraftRecoveryStats {
  writes: number;
  skippedDedup: number;
  evicted: number;
  corruptedRecovered: number;
  corruptedDropped: number;
}

type DocLike = Pick<Text, 'toString'>;
type PendingDraft = { name: string; doc: DocLike; time: number } | null;

interface CommittedEntry {
  hash: string;
  name: string;
  time: number;
  docRef?: DocLike;
  textLen: number;
  history: DraftSnapshot[];
}

const DEFAULT_MAX_DRAFTS = 32;
const DEFAULT_MAX_HISTORY_PER_KEY = 5;
const DEFAULT_MAX_DRAFT_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_HISTORY_BYTES = 512 * 1024;
const DEFAULT_MAX_SINGLE_HISTORY_ENTRY = 256 * 1024;
const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_DEBOUNCE_MS = 750;
const DEFAULT_MAX_WAIT_MS = 3000;

/**
 * Deterministic, synchronous dual-32-bit FNV-1a + DJB2 content hash with length tag.
 * Used for zero-write content deduplication and corruption detection.
 */
export function computeDraftHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x00001505;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2, 33) ^ ch;
  }
  return `v1:${text.length}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Enforces the non-destructive restore invariant: a draft name is purely a display
 * basename and can never smuggle directory paths, drive letters, or traversal segments.
 */
export function sanitizeDraftName(rawName: string): string {
  const cleaned = String(rawName || '')
    .replace(/[\0-\x1f\x7f]/g, '')
    .replace(/^[a-zA-Z]:/, '');
  const parts = cleaned.split(/[\\/]+/).filter((seg) => seg && seg !== '.' && seg !== '..');
  const base = (parts[parts.length - 1] || '').trim().slice(0, 128);
  return base || 'Untitled.tex';
}

function parseHistoryRing(raw: unknown, maxLen: number): DraftSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const valid: DraftSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const snap = item as Record<string, unknown>;
    if (typeof snap.text !== 'string' || typeof snap.time !== 'number' || !Number.isFinite(snap.time)) continue;
    if (typeof snap.hash !== 'string' || !snap.hash) continue;
    if (computeDraftHash(snap.text) !== snap.hash) continue;
    valid.push({ text: snap.text, time: snap.time, hash: snap.hash });
  }
  valid.sort((a, b) => a.time - b.time);
  return valid.length > maxLen ? valid.slice(valid.length - maxLen) : valid;
}

export function parseDraftRecord(
  raw: unknown,
  maxHistoryPerKey = DEFAULT_MAX_HISTORY_PER_KEY,
): { draft: DraftCopy | null; recoveredFromHistory: boolean; corrupted: boolean } {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return { draft: null, recoveredFromHistory: false, corrupted: true };
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { draft: null, recoveredFromHistory: false, corrupted: true };
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.key !== 'string' || !rec.key.trim()) {
    return { draft: null, recoveredFromHistory: false, corrupted: true };
  }
  if (typeof rec.name !== 'string' || typeof rec.time !== 'number' || !Number.isFinite(rec.time)) {
    return { draft: null, recoveredFromHistory: false, corrupted: true };
  }

  const key = rec.key;
  const name = sanitizeDraftName(rec.name);
  const history = parseHistoryRing(rec.history, maxHistoryPerKey);

  // Validate primary text and optional integrity hash (v2.0.1 records omit hash -> still accepted)
  const hasStringText = typeof rec.text === 'string';
  const expectedHash = typeof rec.hash === 'string' && rec.hash.length > 0 ? rec.hash : null;
  const primaryIntact = hasStringText && (!Object.hasOwn(rec, 'hash') ||
    (expectedHash !== null && computeDraftHash(rec.text as string) === expectedHash));

  if (primaryIntact) {
    const text = rec.text as string;
    const hash = expectedHash ?? computeDraftHash(text);
    const draft: DraftCopy = { key, name, text, time: rec.time, hash };
    if (history.length > 0) draft.history = history;
    return { draft, recoveredFromHistory: false, corrupted: false };
  }

  // Primary text was missing or failed integrity check: salvage latest verified snapshot from ring buffer
  if (history.length > 0) {
    const fallback = history[history.length - 1];
    return {
      draft: { key, name, text: fallback.text, time: fallback.time, hash: fallback.hash, history },
      recoveredFromHistory: true,
      corrupted: true,
    };
  }

  return { draft: null, recoveredFromHistory: false, corrupted: true };
}

/**
 * Safely parses a JSON snapshot bundle (array, envelope `{ version, drafts }`, or NDJSON).
 * Never throws on truncated/corrupted JSON; salvages all intact records and counts corrupted ones.
 */
export function parseDraftSnapshotJson(
  rawJson: string,
  maxHistoryPerKey = DEFAULT_MAX_HISTORY_PER_KEY,
): { drafts: DraftCopy[]; corruptedCount: number; recoveredCount: number } {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { drafts: [], corruptedCount: 0, recoveredCount: 0 };
  }
  const drafts: DraftCopy[] = [];
  let corruptedCount = 0;
  let recoveredCount = 0;

  const ingest = (entry: unknown) => {
    const res = parseDraftRecord(entry, maxHistoryPerKey);
    if (res.corrupted) corruptedCount++;
    if (res.recoveredFromHistory) recoveredCount++;
    if (res.draft) drafts.push(res.draft);
  };

  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      for (const item of parsed) ingest(item);
    } else if (parsed && typeof parsed === 'object') {
      const env = parsed as Record<string, unknown>;
      if (Array.isArray(env.drafts)) {
        for (const item of env.drafts) ingest(item);
      } else if ('key' in env) {
        ingest(env);
      } else {
        corruptedCount++;
      }
    } else {
      corruptedCount++;
    }
  } catch {
    // Fallback: attempt line-by-line NDJSON salvage before giving up
    const lines = rawJson.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let anyParsed = false;
    for (const line of lines) {
      try {
        ingest(JSON.parse(line));
        anyParsed = true;
      } catch {
        corruptedCount++;
      }
    }
    if (!anyParsed && corruptedCount === 0) corruptedCount = 1;
  }

  drafts.sort((a, b) => a.time - b.time);
  return { drafts, corruptedCount, recoveredCount };
}

export function serializeDraftSnapshotJson(drafts: DraftCopy[]): string {
  const safeDrafts = drafts.map((d) => ({
    key: d.key,
    name: sanitizeDraftName(d.name),
    text: d.text,
    time: d.time,
    hash: d.hash ?? computeDraftHash(d.text),
    ...(d.history && d.history.length > 0 ? { history: d.history } : {}),
  }));
  return JSON.stringify({ version: 2, drafts: safeDrafts });
}

function createIndexedDbStorage(): DraftStorageAdapter {
  let dbPromise: Promise<IDBDatabase> | undefined;
  // Two editor windows may have offered the same recovery copy. Only delete
  // the revision this window saw. Diverging edits fork to a fresh journal
  // key, never to a source path. Keep only small opaque identifiers here.
  const seen = new Map<string, string>();
  const forks = new Map<string, string>();
  const nonce = () => crypto.randomUUID?.() ??
    Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const identity = (row: DraftCopy & { revision?: string }) => typeof row.revision === 'string' ?
    row.revision : JSON.stringify([row.time, row.hash ?? computeDraftHash(String(row.text ?? '')), row.name]);

  const open = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('indexedDB unavailable'));
          return;
        }
        const req = indexedDB.open('texline-recovery', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('drafts')) {
            req.result.createObjectStore('drafts', { keyPath: 'key' });
          }
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { db.close(); dbPromise = undefined; };
          db.onclose = () => { dbPromise = undefined; };
          resolve(db);
        };
      }).catch((e) => { dbPromise = undefined; throw e; });
    }
    return dbPromise;
  };

  return {
    async getAll(): Promise<unknown[]> {
      const db = await open();
      return new Promise<unknown[]>((resolve, reject) => {
        const req = db.transaction('drafts').objectStore('drafts').getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          for (const row of rows) {
            if (typeof row?.key === 'string' && !seen.has(row.key)) seen.set(row.key, identity(row));
          }
          resolve(rows);
        };
        req.onerror = () => reject(req.error);
      });
    },
    async applyBatch(ops: DraftBatchOp[], pruneKeys: string[] = []): Promise<void> {
      if (ops.length === 0 && pruneKeys.length === 0) return;
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
        const committed: Array<() => void> = [];
        tx.oncomplete = () => { for (const apply of committed) apply(); resolve(); };
        tx.onabort = () => reject(tx.error);
        const store = tx.objectStore('drafts');
        function apply(key: string, value?: DraftCopy) {
          const id = forks.get(key) ?? key;
          const read = store.get(id);
          read.onsuccess = () => {
            const current = read.result;
            const same = (current ? identity(current) : undefined) === seen.get(id);
            if (!value) {
              if (same) store.delete(id);
              committed.push(() => { seen.delete(id); forks.delete(key); });
              return;
            }
            const target = !same && current ? nonce() : id;
            const revision = nonce();
            const row = { ...value, key: target, revision };
            if (target === id) store.put(row);
            else store.add(row);
            committed.push(() => {
              if (target !== id) { seen.delete(id); forks.set(key, target); }
              seen.set(target, revision);
            });
          };
        }
        try {
          for (const key of pruneKeys) apply(key);
          for (const op of ops) {
            if (op.kind === 'delete') apply(op.key);
            else apply(op.record.key, op.record);
          }
        } catch (e) {
          tx.abort();
          reject(e);
        }
      });
    },
  };
}

// One record per unsaved tab, private to this WebView profile. Recovery never
// opens a path from the journal or writes to the user's source directory.
export class DraftRecovery {
  private readonly storage: DraftStorageAdapter;
  private readonly maxDrafts: number;
  private readonly maxHistoryPerKey: number;
  private readonly maxDraftBytes: number;
  private readonly maxHistoryBytes: number;
  private readonly maxAgeMs: number;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;

  private pending = new Map<string, PendingDraft>();
  private tracked = new Set<string>();
  private lastCommitted = new Map<string, CommittedEntry>();
  private writing: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private firstEdit = 0;
  private warned = false;
  private stats: DraftRecoveryStats = {
    writes: 0,
    skippedDedup: 0,
    evicted: 0,
    corruptedRecovered: 0,
    corruptedDropped: 0,
  };

  constructor(private warn: () => void, options?: DraftRecoveryOptions) {
    const finiteOr = (v: number | undefined, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
    this.storage = options?.storage ?? createIndexedDbStorage();
    this.maxDrafts = Math.max(1, Math.floor(finiteOr(options?.maxDrafts, DEFAULT_MAX_DRAFTS)));
    this.maxHistoryPerKey = Math.max(1, Math.floor(finiteOr(options?.maxHistoryPerKey, DEFAULT_MAX_HISTORY_PER_KEY)));
    this.maxDraftBytes = Math.max(1024, Math.floor(finiteOr(options?.maxDraftBytes, DEFAULT_MAX_DRAFT_BYTES)));
    this.maxHistoryBytes = Math.max(4096, Math.floor(finiteOr(options?.maxHistoryBytes, DEFAULT_MAX_HISTORY_BYTES)));
    this.maxAgeMs = Math.max(60_000, Math.floor(finiteOr(options?.maxAgeMs, DEFAULT_MAX_AGE_MS)));
    this.debounceMs = Math.max(0, Math.floor(finiteOr(options?.debounceMs, DEFAULT_DEBOUNCE_MS)));
    this.maxWaitMs = Math.max(this.debounceMs, Math.floor(finiteOr(options?.maxWaitMs, DEFAULT_MAX_WAIT_MS)));
    this.now = options?.now ?? (() => Date.now());
  }

  public getStats(): DraftRecoveryStats {
    return { ...this.stats };
  }

  private error(): void {
    if (!this.warned) this.warn();
    this.warned = true;
  }

  async list(): Promise<DraftCopy[]> {
    try {
      const rawCopies = await this.storage.getAll();
      const cutoff = this.now() - this.maxAgeMs;
      const valid: DraftCopy[] = [];
      for (const raw of rawCopies) {
        const res = parseDraftRecord(raw, this.maxHistoryPerKey);
        if (res.corrupted) {
          if (res.recoveredFromHistory) this.stats.corruptedRecovered++;
          else this.stats.corruptedDropped++;
        }
        if (!res.draft) continue;
        if (res.draft.time < cutoff) continue;
        valid.push(res.draft);
      }
      valid.sort((a, b) => a.time - b.time);

      // Hydrate dedup cache & tracked set so saved recovered copies delete cleanly
      // and unchanged copies do not rewrite disk unnecessarily.
      for (const d of valid) {
        this.tracked.add(d.key);
        if (!this.lastCommitted.has(d.key)) {
          this.lastCommitted.set(d.key, {
            hash: d.hash ?? computeDraftHash(d.text),
            name: d.name,
            time: d.time,
            textLen: d.text.length,
            history: d.history ? [...d.history] : [],
          });
        }
      }
      return valid;
    } catch {
      this.error();
      return [];
    }
  }

  stage(key: string, name: string, doc: DocLike | null): void {
    if (!doc && !this.tracked.has(key)) return;
    const safeName = sanitizeDraftName(name);
    if (doc) {
      // Fast reference dedup for immutable CodeMirror Text when no pending delete/edit exists
      const committed = this.lastCommitted.get(key);
      if (!this.writing && committed && committed.docRef === doc && committed.name === safeName && !this.pending.has(key)) {
        this.stats.skippedDedup++;
        return;
      }
      this.tracked.add(key);
    }
    this.pending.set(key, doc ? { doc, name: safeName, time: this.now() } : null);
    // Retain immutable CodeMirror text, not a new full string on each keypress.
    // Even continuous typing gets a checkpoint. No timer runs while idle.
    const monoNow = typeof performance !== 'undefined' ? performance.now() : this.now();
    if (this.timer === null) this.firstEdit = monoNow;
    else globalThis.clearTimeout(this.timer);
    const delay = doc ? Math.max(0, Math.min(this.debounceMs, this.maxWaitMs - (monoNow - this.firstEdit))) : 0;
    this.timer = globalThis.setTimeout(() => void this.flush(), delay);
  }

  async forget(keys: string[]): Promise<void> {
    for (const key of keys) this.pending.set(key, null);
    await this.flush();
  }

  dispose(): void {
    if (this.timer !== null) {
      globalThis.clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
    this.tracked.clear();
    this.lastCommitted.clear();
  }

  async flush(): Promise<void> {
    if (this.timer !== null) {
      globalThis.clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.writing) await this.writing;
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    this.writing = this.commit(batch).then(() => {
      for (const [key, item] of batch) {
        if (!item && !this.pending.has(key)) this.tracked.delete(key);
      }
    }).catch(() => {
      // Reuse the last good checkpoint. A later edit or blur can retry.
      for (const [key, item] of batch) {
        if (!this.pending.has(key)) this.pending.set(key, item);
      }
      this.error();
    }).finally(() => {
      this.writing = null;
    });
    await this.writing;
  }

  private buildBoundedHistory(prev: CommittedEntry | undefined, nextSnap: DraftSnapshot): DraftSnapshot[] {
    const ring: DraftSnapshot[] = prev ? prev.history.filter((s) => s.hash !== nextSnap.hash) : [];
    if (nextSnap.text.length <= DEFAULT_MAX_SINGLE_HISTORY_ENTRY) {
      ring.push(nextSnap);
    }
    while (ring.length > this.maxHistoryPerKey) ring.shift();
    let totalChars = ring.reduce((sum, s) => sum + s.text.length, 0);
    while (ring.length > 1 && totalChars > this.maxHistoryBytes) {
      const removed = ring.shift()!;
      totalChars -= removed.text.length;
    }
    return ring;
  }

  private async commit(batch: Map<string, PendingDraft>): Promise<void> {
    const ops: DraftBatchOp[] = [];
    const nextCommitted = new Map<string, CommittedEntry | null>();
    const activeBatchPutKeys = new Set<string>();

    for (const [key, item] of batch) {
      if (!item) {
        ops.push({ kind: 'delete', key });
        nextCommitted.set(key, null);
        continue;
      }

      const text = item.doc.toString();
      if (text.length > this.maxDraftBytes) {
        this.error();
        continue;
      }

      const hash = computeDraftHash(text);
      const prev = this.lastCommitted.get(key);
      if (prev && prev.hash === hash && prev.name === item.name) {
        // Content and name unchanged since last committed snapshot — avoid duplicate disk write
        prev.docRef = item.doc;
        this.stats.skippedDedup++;
        continue;
      }

      const snap: DraftSnapshot = { text, time: item.time, hash };
      const history = this.buildBoundedHistory(prev, snap);
      const record: DraftCopy = {
        key,
        name: item.name,
        time: item.time,
        text,
        hash,
        ...(history.length > 0 ? { history } : {}),
      };
      ops.push({ kind: 'put', record });
      activeBatchPutKeys.add(key);
      nextCommitted.set(key, {
        hash,
        name: item.name,
        time: item.time,
        docRef: item.doc,
        textLen: text.length,
        history,
      });
    }

    if (ops.length === 0) return;

    // Bounded ring-buffer eviction across keys + TTL pruning
    const simulated = new Map<string, number>();
    for (const [k, entry] of this.lastCommitted) simulated.set(k, entry.time);
    for (const [k, entry] of nextCommitted) {
      if (entry === null) simulated.delete(k);
      else simulated.set(k, entry.time);
    }

    const cutoff = this.now() - this.maxAgeMs;
    const pruneSet = new Set<string>();
    for (const [k, t] of simulated) {
      if (!activeBatchPutKeys.has(k) && t < cutoff) {
        pruneSet.add(k);
        simulated.delete(k);
      }
    }

    if (simulated.size > this.maxDrafts) {
      const sorted = Array.from(simulated.entries()).sort((a, b) => a[1] - b[1]);
      const excess = sorted.length - this.maxDrafts;
      for (let i = 0; i < excess; i++) {
        const victimKey = sorted[i][0];
        pruneSet.add(victimKey);
        simulated.delete(victimKey);
      }
    }

    // If a newly staged put itself was evicted (only possible if batch > maxDrafts), drop its put op
    const finalOps = pruneSet.size > 0
      ? ops.filter((op) => !(op.kind === 'put' && pruneSet.has(op.record.key)))
      : ops;
    const pruneKeys = Array.from(pruneSet);

    await this.storage.applyBatch(finalOps, pruneKeys);

    this.warned = false;
    this.stats.writes++;
    this.stats.evicted += pruneKeys.length;
    for (const key of pruneKeys) {
      this.lastCommitted.delete(key);
      if (!this.pending.has(key)) this.tracked.delete(key);
    }
    for (const [key, entry] of nextCommitted) {
      if (pruneSet.has(key)) continue;
      if (entry === null) this.lastCommitted.delete(key);
      else this.lastCommitted.set(key, entry);
    }
  }
}
