import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/features/collaboration/timelineStore.ts', import.meta.url), 'utf8');
const mod = {};
Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(mod);
const { TimelineStore, TIMELINE_LIMITS, timelineDigest } = mod;

// Same transactional planning and codec as the real browser backend. Tests
// neither open nor alter the user's IndexedDB profile.
class Memory {
  rows = new Map();
  bodies = new Map();
  writes = 0;
  async entries(doc) {
    return [...this.rows.values()].filter(row => row.doc === doc);
  }
  async body(key) { return this.bodies.get(key); }
  async update(plan) {
    const { add, body, remove, discard, reset } = plan([...this.rows.values()]);
    if (this.fail) throw Error('quota');
    if (reset) { this.rows.clear(); this.bodies.clear(); }
    for (const id of remove) this.rows.delete(id);
    for (const id of discard) this.bodies.delete(id);
    if (add) {
      this.rows.set(add.id, add);
      if (body) {
        const id = add.doc + '/' + add.sha256;
        assert(!this.bodies.has(id));
        this.bodies.set(id, body);
      }
    }
    this.writes++;
  }
  check(limits = TIMELINE_LIMITS) {
    const expected = new Set();
    for (const row of this.rows.values()) {
      expected.add(row.doc + '/' + row.sha256);
      if (row.base) expected.add(row.doc + '/' + row.base.sha256);
    }
    assert.deepEqual(new Set(this.bodies.keys()), expected);
    assert(this.rows.size <= limits.versions);
    assert([...this.bodies.values()].reduce((n, body) => n + body.data.buffer.byteLength, 0) <= limits.bytes);
  }
}

const file = 'D:/稿件/A.tex', alias = 'd:\\稿件\\a.tex', other = 'D:/稿件/B.tex';
const text = '\ufeff' + '\\begin{proof}\r\n引理成立 😁\r\n\\end{proof}\r\n'.repeat(350);
{
  const db = new Memory(), store = new TimelineStore(db);
  assert.equal(await store.latest(file), null);
  const open = await store.record(file, text, 'open', 1900);
  assert.equal(open.sha256, await timelineDigest(text));
  assert.equal(open.lines, 1051);
  assert.equal(open.line, open.lines);
  assert.equal(await store.read(alias, open.id), text);
  assert.equal(await store.read(other, open.id), null);
  assert.equal((await store.record(alias, text, 'save')).id, open.id);
  assert.equal(db.writes, 1);
  assert.equal([...db.bodies.values()][0].gzip, true);
  const revised = text.replace('😁', '😀');
  const changed = await store.record(file, revised, 'open');
  assert.equal(changed.source, 'external');
  assert.equal(await store.read(file, changed.id), revised);
  assert.equal(db.rows.get(changed.id).size, 1, 'a UTF-8 change can differ in just one byte');
  const restored = await new TimelineStore(db).record(file, text, 'restore');
  assert.equal(db.bodies.size, 2, 'recurring contents should reuse their payload');
  assert.deepEqual(await store.list(file), [restored, changed, open]);
  assert.equal((await store.latest(file)).source, 'restore');
  assert.equal(await store.record('', 'abc', 'save'), null);
  assert.equal(await store.record(file, '\ud800', 'save'), null);
  const empty = await store.record(file, '', 'save');
  assert.equal(await store.read(file, empty.id), '');
  assert.equal(empty.line, 1);
  assert.equal(empty.lines, 1);
  db.check();
  console.log('PASS digest, gzip, BOM, CRLF, exact UTF-8 deltas, aliases, deduplication and empty source');
}
{
  const limits = { ...TIMELINE_LIMITS, versions: 3, perFile: 2 };
  const db = new Memory(), store = new TimelineStore(db, limits);
  const a = await store.record(file, text, 'open');
  const b = await store.record(file, text + '1', 'save');
  const c = await store.record(file, text + '2', 'agent');
  assert.deepEqual(await store.list(file), [c, b]);
  assert.equal(await store.read(file, a.id), null);
  assert.equal(await store.read(file, b.id), text + '1', 'retiring a checkpoint must not orphan its dependents');
  db.check(limits);
  const d = await store.record(file, text, 'restore');
  assert.equal(await store.read(file, d.id), text);
  const x = await store.record(other, text, 'open');
  const y = await store.record(other, text + '3', 'save');
  assert.deepEqual(await store.list(file), [d]);
  db.check(limits);
  await store.clear(file);
  assert.deepEqual(await store.list(file), []);
  assert.deepEqual(await store.list(other), [y, x]);
  assert.equal(await store.read(other, y.id), text + '3');
  db.check(limits);
  await store.deleteAll();
  assert.equal(db.rows.size, 0);
  assert.equal(db.bodies.size, 0);
  console.log('PASS per-file and global eviction, orphan-free checkpoints, scoped clear and clear all');
}
{
  const limits = { ...TIMELINE_LIMITS, bytes: 8, fileBytes: 8 };
  const db = new Memory(), store = new TimelineStore(db, limits);
  assert.equal(await store.record(file, '中文文', 'open'), null);
  assert.equal(await store.record(file, '123456789', 'open'), null);
  await store.record(file, '1234', 'save');
  const b = await store.record(other, '45678', 'agent');
  assert.deepEqual(await store.list(file), []);
  db.check(limits);
  db.fail = true;
  await assert.rejects(store.record(other, '123', 'save'), /quota/);
  db.fail = false;
  assert.deepEqual(await store.list(other), [b]);
  [...db.bodies.values()][0].data[0] ^= 1;
  assert.equal(await store.read(other, b.id), null, 'never restore a corrupted snapshot');
  await store.clear(other);
  await Promise.all([
    store.record(file, 'first', 'save'), store.clear(file), store.record(file, 'new', 'save'),
  ]);
  const entries = await store.list(file);
  assert.equal(entries.length, 1);
  assert.equal(await store.read(file, entries[0].id), 'new');
  db.check(limits);
  console.log('PASS byte budgets, failure recovery, corrupt snapshot refusal and queued clear');
}
{
  const db = new Memory(), store = new TimelineStore(db);
  await store.record(file, text, 'open');
  const prior = db.body.bind(db);
  db.body = async key => {
    const body = await prior(key);
    await new TimelineStore(db).clear(file);
    return body;
  };
  await assert.rejects(store.record(file, text + 'a', 'save'), /changed/);
  assert.deepEqual(await store.list(file), []);
  db.check();
  console.log('PASS second-window clear cannot be undone by a stale delta commit');
}
{
  const db = new Memory(), store = new TimelineStore(db);
  const old = await store.record(file, text, 'open');
  const encoded = [...db.bodies.values()][0];
  encoded.data[0] ^= 1;
  assert.equal(await store.read(file, old.id), null);
  const revised = await store.record(file, text + 'x', 'agent');
  assert.equal(await store.read(file, revised.id), text + 'x');
  assert.equal(db.rows.get(revised.id).base, undefined);
  console.log('PASS damaged gzip checkpoint cannot block later independent revisions');
}
{
  const limits = { ...TIMELINE_LIMITS, bytes: 1600, versions: 14, perFile: 5 };
  const db = new Memory(), store = new TimelineStore(db, limits);
  const originals = new Map(), paths = [file, other, 'D:/稿件/C.tex', 'D:/论文/A.tex'];
  let seed = 2503;
  const rand = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 12) % n;
  for (let i = 0; i < 240; i++) {
    const path = paths[rand(paths.length)];
    const source = '片段'.repeat(40) + rand(9) + '😀'.repeat(rand(5) + 1) + '段末'.repeat(22);
    if (i % 29 === 0) await store.clear(path);
    const entry = await store.record(path, source, 'save');
    originals.set(entry.id, source);
    assert.equal((await store.latest(path)).id, entry.id);
    db.check(limits);
    if (i % 10 === 0 || i === 239) for (const p of paths) {
      const saved = await store.list(p);
      assert(saved.length <= limits.perFile);
      for (const item of saved) assert.equal(await store.read(p, item.id), originals.get(item.id));
    }
  }
  console.log('PASS 240 seeded revisions across four documents with simultaneous storage limits');
}
