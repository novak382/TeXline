import type { Text } from '@codemirror/state';

export interface DraftCopy { key: string; name: string; text: string; time: number }
type PendingDraft = { name: string; doc: Text; time: number } | null;

// One record per unsaved tab, private to this WebView profile. Recovery never
// opens a path from the journal or writes to the user's source directory.
export class DraftRecovery {
  private db?: Promise<IDBDatabase>;
  private pending = new Map<string, PendingDraft>();
  private tracked = new Set<string>();
  private writing: Promise<void> | null = null;
  private timer = 0;
  private firstEdit = 0;
  private warned = false;

  constructor(private warn: () => void) {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('texline-recovery', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('drafts', { keyPath: 'key' });
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => { db.close(); this.db = undefined; };
          db.onclose = () => { this.db = undefined; };
          resolve(db);
        };
      }).catch(e => { this.db = undefined; throw e; });
    }
    return this.db;
  }

  private error(): void {
    if (!this.warned) this.warn();
    this.warned = true;
  }

  async list(): Promise<DraftCopy[]> {
    try {
      const db = await this.open();
      const copies = await new Promise<DraftCopy[]>((resolve, reject) => {
        const req = db.transaction('drafts').objectStore('drafts').getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return copies.filter(d => typeof d?.text === 'string' && typeof d.name === 'string' &&
        typeof d.key === 'string' && Number.isFinite(d.time)).sort((a, b) => a.time - b.time);
    } catch { this.error(); return []; }
  }

  stage(key: string, name: string, doc: Text | null): void {
    if (!doc && !this.tracked.has(key)) return;
    if (doc) this.tracked.add(key);
    this.pending.set(key, doc ? { doc, name, time: Date.now() } : null);
    // Retain immutable CodeMirror text, not a new full string on each keypress.
    // Even continuous typing gets a checkpoint. No timer runs while idle.
    if (!this.timer) this.firstEdit = performance.now();
    else window.clearTimeout(this.timer);
    const delay = doc ? Math.max(0, Math.min(750, 3000 - (performance.now() - this.firstEdit))) : 0;
    this.timer = window.setTimeout(() => void this.flush(), delay);
  }

  async forget(keys: string[]): Promise<void> {
    for (const key of keys) this.pending.set(key, null);
    await this.flush();
  }

  async flush(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = 0;
    while (this.writing) await this.writing;
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    this.writing = this.commit(batch).then(() => {
      this.warned = false;
      for (const [key, item] of batch) if (!item && !this.pending.has(key)) this.tracked.delete(key);
    }).catch(() => {
      // Reuse the last good checkpoint. A later edit or blur can retry.
      for (const [key, item] of batch) if (!this.pending.has(key)) this.pending.set(key, item);
      this.error();
    }).finally(() => { this.writing = null; });
    await this.writing;
  }

  private async commit(batch: Map<string, PendingDraft>): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore('drafts');
      try {
        for (const [key, item] of batch) {
          if (!item) store.delete(key);
          else store.put({ key, name: item.name, time: item.time, text: item.doc.toString() });
        }
      } catch (e) { tx.abort(); reject(e); }
    });
  }
}
