// Saved source only. No PDF render, authentication settings or file handles.
// The database belongs to the private WebView profile, outside the project.
export type TimelineSource = 'open' | 'save' | 'agent' | 'external' | 'restore';

export interface TimelineEntry {
  id: string;
  at: number;
  source: TimelineSource;
  line: number;
  lines: number;
  chars: number;
  sha256: string;
}

export const TIMELINE_LIMITS = {
  versions: 512, perFile: 64, bytes: 64 * 1024 * 1024, fileBytes: 8 * 1024 * 1024,
};

// Every delta refers directly to a full checkpoint. Reconstructing any
// revision takes at most two body reads, even after older rows were pruned.
// A repeated save can repair a damaged payload without overwriting the
// originals or invalidating other deltas that still refer to the old key.
interface Part { sha256: string; size: number; raw: number; storageId?: string }
interface Row extends TimelineEntry, Part { doc: string; seq: number; base?: Part }
interface Body { gzip: boolean; data: Uint8Array<ArrayBuffer>; prefix: number; suffix: number }
interface Change { remove: string[]; discard: string[]; add?: Row; body?: Body; reset?: boolean }
interface Backend {
  entries(doc: string): Promise<Row[]>;
  body(key: string): Promise<Body | undefined>;
  update(plan: (rows: Row[]) => Change): Promise<void>;
}

const key = (doc: string, part: Part) => doc + '/' + (part.storageId ?? part.sha256);
const newest = (a: Row, b: Row) => b.seq - a.seq;
const encoder = new TextEncoder();
const hashPattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sources = new Set<TimelineSource>(['open', 'save', 'agent', 'external', 'restore']);
function validPart(part: Part) {
  return !!part && typeof part.sha256 === 'string' && hashPattern.test(part.sha256) &&
    (part.storageId === undefined || (typeof part.storageId === 'string' && uuidPattern.test(part.storageId))) &&
    Number.isSafeInteger(part.raw) && part.raw >= 0 && part.raw <= TIMELINE_LIMITS.fileBytes &&
    Number.isSafeInteger(part.size) && part.size >= 0 && part.size <= part.raw;
}
function validRow(row: Row) {
  return validPart(row) && typeof row.doc === 'string' && hashPattern.test(row.doc) &&
    typeof row.id === 'string' && uuidPattern.test(row.id) &&
    Number.isSafeInteger(row.seq) && row.seq > 0 && Number.isSafeInteger(row.at) && Math.abs(row.at) <= 8.64e15 &&
    sources.has(row.source) && Number.isSafeInteger(row.chars) && row.chars >= 0 && row.chars <= row.raw &&
    Number.isSafeInteger(row.lines) && row.lines >= 1 && row.lines <= row.chars + 1 &&
    Number.isSafeInteger(row.line) && row.line >= 1 && row.line <= row.lines &&
    (row.base === undefined || (validPart(row.base) && key(row.doc, row.base) !== key(row.doc, row)));
}

function lineCount(text: string) {
  let lines = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++;
  return lines;
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export const timelineDigest = (text: string) => digest(encoder.encode(text));

function documentKey(path: string): Promise<string> {
  const normalized = path.replace(/\\/g, '/');
  return timelineDigest(/^(?:[A-Za-z]:\/|\/\/)/.test(normalized) ? normalized.toLowerCase() : normalized);
}

function metadata({ id, at, source, line, lines, chars, sha256 }: Row): TimelineEntry {
  return { id, at, source, line, lines, chars, sha256 };
}

function createBackend(): Backend {
  let connection: Promise<IDBDatabase> | undefined;
  const open = () => connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('texline-timeline', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('versions', { keyPath: 'id' }).createIndex('doc', 'doc');
      req.result.createObjectStore('bodies');
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = db.onclose = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  }).catch(err => { connection = undefined; throw err; });

  const read = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  return {
    async entries(doc) {
      const db = await open();
      return read(db.transaction('versions').objectStore('versions').index('doc').getAll(doc));
    },
    async body(id) {
      const db = await open();
      return read(db.transaction('bodies').objectStore('bodies').get(id));
    },
    async update(plan) {
      const db = await open();
      return new Promise<void>((resolve, reject) => {
        // No asynchronous compression or hashing while holding the write lock.
        const tx = db.transaction(['versions', 'bodies'], 'readwrite', { durability: 'strict' });
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Timeline commit failed'));
        const versions = tx.objectStore('versions'), bodies = tx.objectStore('bodies');
        const req = versions.getAll();
        req.onsuccess = () => {
          try {
            const op = plan(req.result);
            if (op.reset) { versions.clear(); bodies.clear(); return; }
            for (const id of op.remove) versions.delete(id);
            for (const id of op.discard) bodies.delete(id);
            if (op.add) {
              if (op.body) bodies.add(op.body, key(op.add.doc, op.add));
              versions.add(op.add);
            }
          } catch (err) {
            tx.abort();
            reject(err);
          }
        };
      });
    },
  };
}

async function encode(bytes: Uint8Array<ArrayBuffer>, base?: Uint8Array<ArrayBuffer>): Promise<Body> {
  let prefix = 0, suffix = 0;
  if (base) {
    const n = Math.min(base.length, bytes.length);
    while (prefix < n && base[prefix] === bytes[prefix]) prefix++;
    while (prefix + suffix < n && base[base.length - 1 - suffix] === bytes[bytes.length - 1 - suffix]) suffix++;
    if (prefix + suffix < bytes.length * 0.75) prefix = suffix = 0;
  }
  const patch = bytes.subarray(prefix, bytes.length - suffix);
  if (patch.length >= 1024 && typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([patch]).stream().pipeThrough(new CompressionStream('gzip'));
    const data = new Uint8Array(await new Response(stream).arrayBuffer());
    if (data.length < patch.length) return { data, gzip: true, prefix, suffix };
  }
  // IndexedDB serializes the entire backing buffer of an array view.
  return { data: patch.length === bytes.length ? bytes : patch.slice(), gzip: false, prefix, suffix };
}

async function decode(body: Body | undefined, part: Part, base?: Uint8Array<ArrayBuffer>) {
  if (!body || !validPart(part) || !(body.data instanceof Uint8Array) || typeof body.gzip !== 'boolean' ||
      body.data.byteLength !== part.size) return null;
  const { data, prefix, suffix } = body;
  if (!Number.isSafeInteger(prefix) || !Number.isSafeInteger(suffix) || prefix < 0 || suffix < 0
    || prefix + suffix > Math.min(part.raw, base?.length ?? 0)) return null;
  const bytes = new Uint8Array(part.raw);
  const end = bytes.length - suffix;
  if (base) {
    bytes.set(base.subarray(0, prefix));
    bytes.set(base.subarray(base.length - suffix), end);
  }
  if (body.gzip) {
    try {
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
      let pos = prefix;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (pos + value.length > end) { await reader.cancel(); return null; }
        bytes.set(value, pos);
        pos += value.length;
      }
      if (pos !== end) return null;
    } catch {
      // A damaged checkpoint must not prevent the next independent save.
      return null;
    }
  } else {
    if (data.length !== end - prefix) return null;
    bytes.set(data, prefix);
  }
  return await digest(bytes) === part.sha256 ? bytes : null;
}

function removal(rows: Row[], keep: Set<string>): Change {
  const discard = new Set<string>(), retained = new Set<string>();
  const remove: string[] = [];
  for (const row of rows) {
    const alive = keep.has(row.id);
    const keys = alive ? retained : discard;
    if (typeof row.doc === 'string') {
      if (typeof (row.storageId ?? row.sha256) === 'string') keys.add(key(row.doc, row));
      if (row.base && typeof (row.base.storageId ?? row.base.sha256) === 'string') keys.add(key(row.doc, row.base));
    }
    if (!alive) remove.push(row.id);
  }
  for (const id of retained) discard.delete(id);
  return { remove, discard: [...discard] };
}

// Count shared checkpoints only once. A reclaimed checkpoint's payload
// stays live while even one retained delta still references it.
function prune(rows: Row[], limits: typeof TIMELINE_LIMITS, damaged: Row[]): Change {
  const parts = new Set<string>(), keep = new Set<string>(), counts = new Map<string, number>();
  let used = 0;
  for (const row of rows) {
    const count = counts.get(row.doc) ?? 0;
    if (count >= limits.perFile || keep.size >= limits.versions) continue;
    const payload = key(row.doc, row), anchor = row.base && key(row.doc, row.base);
    const size = (parts.has(payload) ? 0 : row.size) + (row.base && anchor && !parts.has(anchor) ? row.base.size : 0);
    if (used + size > limits.bytes) continue;
    keep.add(row.id);
    counts.set(row.doc, count + 1);
    parts.add(payload);
    if (anchor) parts.add(anchor);
    used += size;
  }
  // Never leave unreadable rows outside the eviction plan. A corrupt byte
  // count cannot be trusted for deduplication. Reserve a full payload per
  // unknown part, after all readable history has been considered.
  for (const row of damaged) {
    const count = counts.get(row.doc) ?? 0;
    if (count >= limits.perFile || keep.size >= limits.versions) continue;
    const reserve = (part: Part) => validPart(part) && typeof row.doc === 'string'
      ? (parts.has(key(row.doc, part)) ? 0 : part.size) : TIMELINE_LIMITS.fileBytes;
    const size = reserve(row) + (row.base !== undefined ? reserve(row.base) : 0);
    if (used + size > limits.bytes) continue;
    keep.add(row.id);
    counts.set(row.doc, count + 1);
    used += size;
  }
  return removal(damaged.length ? rows.concat(damaged) : rows, keep);
}

export class TimelineStore {
  private tail = Promise.resolve();
  private db: Backend;
  private locks?: LockManager;
  constructor(db?: Backend, private limits = TIMELINE_LIMITS) {
    this.db = db ?? createBackend();
    // A transaction alone only covers the final commit. Queue the entire
    // operation across editor windows sharing the same private profile,
    // including hashes, compression and a first capture with no prior head.
    if (!db) this.locks = globalThis.navigator?.locks;
  }

  // Capture path and text at the event, never consult the active tab later.
  // Clearing during an in-flight save is ordered after it.
  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.locks) return this.locks.request('texline-timeline', task);
    const result = this.tail.then(task);
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  list(path: string): Promise<TimelineEntry[]> {
    return this.enqueue(async () => path.trim()
      ? (await this.db.entries(await documentKey(path))).filter(validRow).sort(newest).map(metadata) : []);
  }

  async latest(path: string): Promise<TimelineEntry | null> {
    return (await this.list(path))[0] ?? null;
  }

  private async payload(doc: string, part: Part, base?: Part) {
    const anchor = base && await decode(await this.db.body(key(doc, base)), base);
    if (anchor === null) return null;
    return decode(await this.db.body(key(doc, part)), part, anchor);
  }

  read(path: string, id: string): Promise<string | null> {
    return this.enqueue(async () => {
      if (!path.trim() || !id) return null;
      const doc = await documentKey(path);
      const row = (await this.db.entries(doc)).find(item => item.id === id);
      if (!row || !validRow(row)) return null;
      const bytes = await this.payload(doc, row, row.base);
      if (!bytes) return null;
      try {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
        return text.length === row.chars && lineCount(text) === row.lines ? text : null;
      } catch { return null; }
    });
  }

  clear(path: string, visible?: readonly TimelineEntry[]): Promise<void> {
    return this.enqueue(async () => {
      if (!path.trim()) return;
      const doc = await documentKey(path);
      await this.db.update(rows => {
        if (visible) {
          const expected = new Set(visible.map(r => r.id));
          if (rows.some(r => r.doc === doc && validRow(r) && !expected.has(r.id))) {
            throw new Error('Timeline changed during confirmation');
          }
        }
        return removal(rows, new Set(rows.filter(r => r.doc !== doc).map(r => r.id)));
      });
    });
  }

  deleteAll(): Promise<void> {
    return this.enqueue(() => this.db.update(() => ({ remove: [], discard: [], reset: true })));
  }

  record(path: string, text: string, source: TimelineSource, cursorLine = 1): Promise<TimelineEntry | null> {
    if (!path.trim() || text.length > this.limits.fileBytes) return Promise.resolve(null);
    const at = Date.now();
    return this.enqueue(async () => {
      // Encoding an unpaired surrogate as U+FFFD would change the source.
      if (/[\uD800-\uDFFF]/u.test(text)) return null;
      const bytes = encoder.encode(text);
      if (bytes.length > this.limits.fileBytes) return null;
      const doc = await documentKey(path), hash = await digest(bytes);
      const all = await this.db.entries(doc);
      const entries = all.filter(validRow).sort(newest);
      const head = entries[0];
      if (head && source === 'open') source = 'external';
      const lines = lineCount(text);
      const line = Number.isFinite(cursorLine) ? Math.max(1, Math.min(lines, Math.floor(cursorLine))) : 1;
      const existing = entries.find(r => r.sha256 === hash);
      const checkpoint = entries.find(r => r.base?.sha256 === hash)?.base;
      const matching = existing ?? checkpoint;
      let storageId: string | undefined;
      let size: number, base: Part | undefined, body: Body | undefined;
      if (matching && matching.raw === bytes.length && await this.payload(doc, matching, existing?.base)) {
        if (existing === head && head && head.chars === text.length && head.lines === lines) return metadata(head);
        size = matching.size;
        storageId = matching.storageId;
        base = existing?.base;
      } else {
        if (matching || all.some(r => r.sha256 === hash || r.base?.sha256 === hash)) storageId = crypto.randomUUID();
        const ref = !storageId && (head?.base ?? head);
        const anchor = ref && bytes.length && ref.raw >= bytes.length * 0.75
          ? await decode(await this.db.body(key(doc, ref)), ref) : null;
        body = await encode(bytes, anchor ?? undefined);
        size = body.data.length;
        if (ref && (body.prefix || body.suffix)) {
          base = { sha256: ref.sha256, size: ref.size, raw: ref.raw, storageId: ref.storageId };
        }
      }
      if (size + (base?.size ?? 0) > this.limits.bytes) return null;
      const add: Row = { doc, id: crypto.randomUUID(), at, seq: 0, source, line, lines, chars: text.length,
        sha256: hash, raw: bytes.length, size, base, storageId };
      await this.db.update(rows => {
        const valid: Row[] = [], damaged: Row[] = [];
        for (const row of rows) (validRow(row) ? valid : damaged).push(row);
        valid.sort(newest);
        // Never resurrect an old head cleared from another editor instance.
        if (valid.find(r => r.doc === doc)?.id !== head?.id) throw new Error('Timeline changed during capture');
        add.seq = (valid[0]?.seq ?? 0) + 1;
        const plan = prune([add, ...valid], this.limits, damaged);
        return { ...plan, add, body };
      });
      return metadata(add);
    });
  }
}

export const timelineStore = new TimelineStore();
