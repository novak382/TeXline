// Deterministic motion tests without a WebView, editor transactions or wall-clock sleeps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const src = fs.readFileSync('src/ui/lineMotion.ts', 'utf8');
const { outputText } = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
let now = 0, id = 0, ray, reduced = false, blocked = '', split = true;
const queue = new Map();
const schedule = (fn, wait) => { queue.set(++id, { at: now + wait, fn }); return id; };
const cancel = key => queue.delete(key);
const tick = ms => {
  const end = now + ms;
  while (queue.size) {
    const [key, task] = queue.entries().next().value;
    if (task.at > end) break;
    queue.delete(key);
    now = task.at;
    task.fn();
    assert.ok(queue.size <= 1, 'at most one pending frame or timeout');
  }
  now = end;
};
const win = {
  setTimeout: schedule, clearTimeout: cancel, requestAnimationFrame: fn => schedule(fn, 16),
  cancelAnimationFrame: cancel, matchMedia: () => ({ matches: reduced }),
};
const doc = {
  hidden: false,
  createElement: () => ({ style: { setProperty() {} }, setAttribute() {}, remove() { ray = undefined; } }),
};
const pane = {
  getBoundingClientRect: () => ({ left: 0, top: 0, height: 350, width: 500 }),
  append: el => { assert.equal(ray, undefined); ray = el; },
};
const rows = ['137', '137', '138'].map((textContent, i) => ({
  isConnected: true, textContent, dataset: {}, style: { visibility: i ? '' : 'hidden' },
  getBoundingClientRect: () => ({ top: 15, right: 27 }),
}));
const view = {
  dom: {
    isConnected: true,
    closest: sel => sel.includes('editor-pane') ? (split && pane) : (blocked && sel.includes(blocked)),
    querySelectorAll: () => rows,
  },
  state: { doc: { lineAt: () => ({ number: 137 }) }, selection: { main: { head: 42 } } },
};
const api = {};
Function('exports', 'window', 'document', 'performance', 'getComputedStyle', outputText)(
  api, win, doc, { now: () => now }, () => ({ lineHeight: '24px' }),
);
const motion = new api.LineMotion(view);
const marks = () => rows.map(r => r.dataset.lineMotion).filter(Boolean);
const idle = () => { assert.deepEqual(marks(), []); assert.equal(ray, undefined); assert.equal(queue.size, 0); };
const file = 'D:/Paper/p.tex', ok = { ok: true, rootPath: file, pdfPath: 'p.pdf' };
const finish = (ev = ok, unchanged = true) => { motion.finish(ev, unchanged, file); tick(16); };
const start = () => {
  motion.begin(); tick(196);
  assert.equal(rows[1].dataset.lineMotion, 'start');
  assert.deepEqual(marks(), ['start']);
};

idle();
motion.begin(); tick(179); finish(); idle();
start(); finish(); assert.deepEqual(marks(), ['built']); assert.equal(ray.className, 'line-flight');
motion.onViewportChange(); idle();
split = false; start(); tick(540); idle(); finish();
assert.deepEqual(marks(), ['built']); assert.equal(ray, undefined); tick(540); idle();
start(); finish(ok, false); idle();
start(); finish({ ...ok, cancelled: true }); idle();
start(); motion.cancel(); finish(); idle();
console.log('PASS short, cancelled, stale, long and split-view builds');

const error = (file, line) => ({ file, line, severity: 'error' });
start(); finish({ ok: false, rootPath: file, diagnostics: [
  error('D:/other/p.tex', 137), error(file, 0), { ...error(file, 137), severity: 'warning' },
  error('.\\P.TEX', 138),
] });
assert.equal(rows[2].dataset.lineMotion, 'error'); tick(540); idle();
start(); finish({ ok: false, rootPath: 'D:/other/p.tex', diagnostics: [error('', 137)] }); idle();
start(); finish({ ok: false, rootPath: file, diagnostics: [error(file, 4000)] }); idle();
console.log('PASS active file, relative paths and offscreen diagnostics');

start(); motion.cue('jump', 138); finish(); motion.onViewportChange();
assert.deepEqual(marks(), ['jump'], 'late compile completion must leave a new jump alone');
rows[2].textContent = '190'; motion.onViewportChange(); idle();
motion.cue('accept', 137); tick(16); assert.deepEqual(marks(), ['accept']);
motion.cue('undo'); tick(16); assert.deepEqual(marks(), ['undo']); tick(540); idle();
for (let i = 0; i < 100; i++) motion.cue('jump', 137);
assert.equal(queue.size, 1); motion.cancel(); idle();
console.log('PASS jump scroll, recycled rows, acceptance, undo and burst coalescing');

for (blocked of ['.focus-mode', '.no-hl-line', '.reduce-motion', '.has-ai-pilot', '.has-synctex-pulse']) {
  motion.begin(); motion.cue('jump'); idle();
}
blocked = '';
motion.cue('jump'); reduced = true; tick(16); idle();
motion.begin(); idle(); reduced = false;
doc.hidden = true; motion.begin(); idle(); doc.hidden = false;
view.compositionStarted = true; motion.cue('accept'); idle();
assert.doesNotMatch(fs.readFileSync('src/ui/lineMotion.css', 'utf8'), /infinite|will-change/);
console.log('PASS focus, hidden, reduced motion, IME, AI and SyncTeX suppression');
