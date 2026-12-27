// Deliberately damaged and delayed histories. Neither user files nor the
// installed WebView profile are opened by these tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EditorState } from '@codemirror/state';
import ts from 'typescript';

function load(name) {
  const code = readFileSync('src/features/collaboration/' + name + '.ts', 'utf8');
  const result = {};
  Function('exports', ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(result);
  return result;
}
const { TimelineStore, TIMELINE_LIMITS } = load('timelineStore');
const { DraftRecovery, parseDraftRecord, computeDraftHash } = load('draftRecovery');
const { timelineEdit } = load('timelineEdit');
const { computeLineDiffHunks } = load('hunkDiff');
const tests = [];
const test = (label, run) => tests.push({ label, run });
const file = 'D:/论文/第一卷/a.tex';
const other = 'D:/论文/第二卷/a.tex';
const source = '\\section{边界}\n' + '实验组 & 12 \\\\[4pt] % 不可修改\n'.repeat(500);

class History {
  rows = new Map();
  blobs = new Map();
  async entries(doc) {
    return structuredClone([...this.rows.values()].filter(row => row.doc === doc));
  }
  async body(id) { return structuredClone(this.blobs.get(id)); }
  async update(plan) {
    const change = plan(structuredClone([...this.rows.values()]));
    if (change.reset) { this.rows.clear(); this.blobs.clear(); }
    for (const id of change.remove) this.rows.delete(id);
    for (const id of change.discard) this.blobs.delete(id);
    const row = change.add;
    if (!row) return;
    assert(!this.rows.has(row.id), 'duplicate metadata');
    if (change.body) {
      const key = row.doc + '/' + (row.storageId ?? row.sha256);
      assert(!this.blobs.has(key), 'duplicate blob key');
      this.blobs.set(key, structuredClone(change.body));
    }
    this.rows.set(row.id, structuredClone(row));
  }
}

for (const shape of ['head', 'retired checkpoint', 'delta', 'delta with corrupt parent']) {
  test('recording the same source after damage to ' + shape, async () => {
    const db = new History(), store = new TimelineStore(db, { ...TIMELINE_LIMITS, perFile: 2 });
    await store.record(file, source, 'save');
    const a = [...db.blobs.values()][0];
    let target = source;
    if (shape !== 'head') {
      target = source + '末尾';
      await store.record(file, target, 'save');
      if (shape === 'retired checkpoint') {
        await store.record(file, source + '附件', 'save');
        target = source;
      }
    }
    const broken = shape === 'delta' ? [...db.blobs.values()][1] : a;
    broken.data[0] ^= 0x40;
    const saved = await store.record(file, target, 'save');
    assert.equal(await store.read(file, saved.id) === target, true, 'corrupted payload incorrectly reused');
    const next = await store.record(file, target + '!', 'save');
    assert.equal(await store.read(file, next.id) === target + '!', true, 'new checkpoint must also anchor deltas');
    await store.clear(file);
    assert.equal(db.blobs.size, 0);
  });
}

test('invalid binary body does not disable later revisions', async () => {
  const db = new History(), store = new TimelineStore(db);
  const damaged = await store.record(file, source, 'save');
  delete [...db.blobs.values()][0].data;
  assert.equal(await store.read(file, damaged.id), null);
  const revised = await store.record(file, source + 'A', 'open');
  assert.equal(await store.read(file, revised.id) === source + 'A', true);
});

test('invalid dates, sources and line metadata do not poison comparison view', async () => {
  const db = new History(), store = new TimelineStore(db);
  const head = await store.record(file, source, 'save');
  for (const props of [{ at: 1e30 }, { line: -1 }, { lines: 0 }, { source: 'constructor' }, { seq: -1 }]) {
    const damaged = await store.record(file, source + JSON.stringify(props), 'external');
    Object.assign(db.rows.get(damaged.id), props);
    assert.equal(await store.read(file, damaged.id) === null, true, 'invalid row offered for restore');
    assert.deepEqual((await store.list(file)).map(r => r.id), [head.id]);
  }
  const next = await store.record(file, source + 'current', 'save');
  assert.equal(await store.read(file, next.id) === source + 'current', true);
  await store.clear(file);
  assert.equal(db.blobs.size, 0);
});

test('unreadable metadata cannot bypass retention budgets', async () => {
  const db = new History(), store = new TimelineStore(db, { ...TIMELINE_LIMITS, perFile: 2 });
  for (let i = 0; i < 9; i++) {
    const damaged = await store.record(file, source + i, 'save');
    db.rows.get(damaged.id).at = Infinity;
  }
  const healthy = await store.record(file, source, 'save');
  assert(db.rows.size <= 2, 'invalid rows permanently excluded from eviction');
  assert.equal(await store.read(file, healthy.id), source);
  await store.clear(file);
  assert.equal(db.blobs.size, 0);
});

for (const defect of ['raw', 'size', 'base']) {
  test('broken ' + defect + ' metadata cannot bypass either quota or reclaim a shared checkpoint', async () => {
    const db = new History(), store = new TimelineStore(db, { ...TIMELINE_LIMITS, versions: 4, perFile: 3 });
    const checkpoint = await store.record(file, source, 'save');
    const delta = await store.record(file, source + 'tail', 'save');
    const parent = db.rows.get(checkpoint.id), child = db.rows.get(delta.id);
    assert.equal(child.base?.sha256, parent.sha256);
    parent.size = -1;
    for (let i = 0; i < 7; i++) {
      const v = await store.record(other, source + 'part' + i, 'external');
      const row = db.rows.get(v.id);
      if (defect === 'base') row.base = { sha256: 'bad', raw: 1, size: 0 };
      else row[defect] = -1;
    }
    const latest = await store.record(other, 'last', 'save');
    assert(db.rows.size <= 4, 'corrupt metadata bypassed global retention');
    assert([...db.rows.values()].filter(r => r.doc === db.rows.get(latest.id).doc).length <= 3);
    assert.equal(await store.read(file, delta.id) === source + 'tail', true);
    assert.equal(await store.read(other, latest.id), 'last');
    await store.clear(other);
    assert.equal(db.blobs.size, 2, 'the delta and its checkpoint must remain');
    await store.clear(file);
    assert.equal(db.blobs.size, 0, 'unreferenced payloads leaked');
  });
}

test('a broken size cannot release space for free or evict healthy history', async () => {
  const db = new History(), store = new TimelineStore(db, { ...TIMELINE_LIMITS, bytes: 512 });
  const good = await store.record(file, 'retained', 'save');
  const broken = await store.record(other, 'unknown', 'save');
  db.rows.get(broken.id).size = -1;
  const next = await store.record(file, 'next', 'save');
  assert.equal(await store.read(file, good.id), 'retained');
  assert.equal(await store.read(file, next.id), 'next');
  assert.equal(db.rows.has(broken.id), false);
  assert.equal(db.blobs.size, 2);
});

test('two paths, save-as, switching while queued and clearing one history', async () => {
  const db = new History(), store = new TimelineStore(db);
  const [x, y] = await Promise.all([store.record(file, source, 'save', 99), store.record(other, source + 'x', 'save', 2)]);
  assert.equal(await store.read(other, x.id), null);
  assert.equal(await store.read(file, y.id), null);
  assert.equal((await store.latest(file)).line, 99);
  const renamed = other.replace('a.tex', '附 录.1.tex');
  const z = await store.record(renamed, source, 'save');
  assert.equal(await store.read(renamed, x.id), null);
  await Promise.all([store.record(file, 'pending', 'agent'), store.clear(file)]);
  assert.deepEqual(await store.list(file), []);
  assert.equal(await store.read(renamed, z.id), source);
  assert.equal(await store.read(other, y.id), source + 'x');
});

test('stale and malformed source intervals cannot be applied', () => {
  const current = 'first\nold\nlast\n';
  const [h] = computeLineDiffHunks(current, 'first\nnew\nlast\n').hunks;
  const doc = text => EditorState.create({ doc: text }).doc;
  assert.equal(timelineEdit(doc('first\nAI revision\nlast\n'), h), undefined);
  assert.equal(timelineEdit(doc('first'), h), undefined);
  assert.equal(timelineEdit(doc(current), { ...h, baseToIdx: 42 }), undefined);
  assert.equal(timelineEdit(doc(current), h, { start: 1.5, end: 2 }), undefined);
  assert.equal(timelineEdit(doc(current), h).insert, 'new\n');
});

test('actual storage limits across nine independent projects and delayed confirmation', async () => {
  const db = new History(), store = new TimelineStore(db);
  const projects = Array.from({ length: 9 }, (_, i) => 'D:/项目 ' + i + '/main.tex');
  const expected = new Map();
  for (let i = 0; i < projects.length; i++) {
    for (let version = 0; version < 68; version++) {
      const text = '\\section{项目 ' + i + '}\n' + '样本 A & 样本 B \\\\\n'.repeat(8) + version;
      const row = await store.record(projects[i], text, 'save');
      expected.set(row.id, text);
    }
  }
  assert.equal(db.rows.size, 512);
  assert.equal((await store.list(projects[0])).length, 0);
  for (const path of projects.slice(1)) {
    const rows = await store.list(path);
    assert.equal(rows.length, 64);
    for (const row of rows) assert.equal(await store.read(path, row.id), expected.get(row.id));
  }
  const visible = await store.list(projects[1]);
  const latest = await store.record(projects[1], 'late save', 'save');
  await assert.rejects(store.clear(projects[1], visible), /changed/);
  assert.equal(await store.read(projects[1], latest.id), 'late save');
  await store.deleteAll();
  assert.equal(db.rows.size, 0);
  assert.equal(db.blobs.size, 0);
});

test('legacy draft without hash allowed, malformed present hash cannot authenticate content', () => {
  const old = { key: 'A', name: 'a.tex', time: 2, text: 'legacy text' };
  assert.equal(parseDraftRecord(old).draft.text, old.text);
  for (const hash of [null, 32, '']) {
    const history = [{ text: 'valid', time: 1, hash: computeDraftHash('valid') }];
    const parsed = parseDraftRecord({ ...old, text: 'broken', hash, history });
    assert.equal(parsed.draft.text, 'valid');
    assert.equal(parsed.recoveredFromHistory, true);
  }
});

for (const op of ['put', 'delete']) {
  test('immutable document A restored while ' + op + ' in flight', async () => {
    const records = new Map();
    let wake;
    const storage = {
      async getAll() { return [...records.values()]; },
      async applyBatch(ops) {
        if (records.size) await new Promise(resolve => { wake = resolve; });
        for (const entry of ops) {
          if (entry.kind === 'put') records.set(entry.record.key, entry.record);
          else records.delete(entry.key);
        }
      },
    };
    const journal = new DraftRecovery(() => assert.fail('write failed'), { storage, debounceMs: 60_000 });
    const doc = EditorState.create({ doc: 'A' }).doc;
    const stage = next => journal.stage('A', 'draft.tex', next);
    try {
      stage(doc);
      await journal.flush();
      stage(op === 'delete' ? null : EditorState.create({ doc: 'B' }).doc);
      const saving = journal.flush();
      assert(wake, 'write must already be in flight');
      stage(doc);
      wake();
      await saving;
      const latest = journal.flush();
      wake();
      await latest;
      assert.equal(records.get('A')?.text, 'A');
    } finally { journal.dispose(); }
  });
}

let failures = 0;
for (const { label, run } of tests) {
  try { await run(); console.log('PASS', label); }
  catch (err) {
    ++failures;
    console.error('FAIL', label, '\n', String(err).slice(0, 200));
  }
}
console.log(tests.length, 'scenarios,', failures, 'failed');
if (failures) process.exitCode = 1;
