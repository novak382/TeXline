// Exercise DOM ownership, frame scheduling and geometry independently of the editor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(fs.readFileSync('src/features/paperMap/flight.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
let id = 0;
const timers = new Map(), frames = new Map(), observers = new Set(), running = new Set();
const enqueue = into => fn => { into.set(++id, fn); return id; };
const tick = into => {
  const jobs = Array.from(into.values());
  into.clear();
  for (const fn of jobs) fn();
};
class Observer {
  constructor(fn) { this.fn = fn; observers.add(this); }
  observe() {}
  disconnect() { observers.delete(this); }
}
const win = new EventTarget(), doc = new EventTarget(), media = new EventTarget();
win.matchMedia = () => media;
win.setTimeout = enqueue(timers);
win.clearTimeout = k => timers.delete(k);
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
class Box extends EventTarget {
  attributes = new Map();
  style = {};
  children = [];
  isConnected = true;
  constructor(x, y, w, h) { super(); this.rect = rect(x, y, w, h); }
  querySelector(s) { return this[s] ?? null; }
  closest(s) { return this[s] ?? null; }
  getBoundingClientRect() {
    if (this.style.width) return rect(...['left','top','width','height'].map(k => parseFloat(this.style[k])));
    return this.rect;
  }
  setAttribute(k, v) { this.attributes.set(k, v); }
  toggleAttribute(k, yes) { if (yes) this.attributes.set(k, ''); else this.attributes.delete(k); }
  getTotalLength() { return 400; }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) { this.attributes.delete(k); }
  append(node) { node.parentElement = this; this.children.push(node); }
  remove() { this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); }
  animate(keys, options) {
    let end;
    const finished = new Promise(r => { end = r; });
    const a = { keys, ...options, finished, cancel() { end(); running.delete(a); } };
    running.add(a);
    return a;
  }
}
doc.body = new Box();
doc.createElementNS = () => new Box(90.25, 100, 1000, 700);
const host = new Box();
const scroller = host['.cm-scroller'] = new Box(90, 100, 600, 700);
scroller['.cm-gutters'] = new Box();
const row = host['.cm-lineNumbers .cm-activeLineGutter'] = new Box(100.125, 300.5, 31, 88);
row.textContent = '137';
row['.cm-scroller'] = scroller;
const edge = { left: '28px', top: '15.5px', width: '16px', height: '2px' };
const computed = (_, pseudo) => pseudo ? edge : { lineHeight: '23px' };
const root = new Box(), selected = new Box(800, 200, 220, 120);
selected['[data-pm-rail]'] = new Box(680, 100, 400, 700);
selected['[data-pm-port]'] = new Box(796, 256, 8, 8);
const origin = new Box(975.75, 227, 12, 2);
origin['.pm-node.selected'] = selected;
const primary = root['path[data-pm-link]'] = new Box();
primary.getTotalLength = () => 200;

const { MapFlight } = new Function('exports','require','window','document','getComputedStyle',
  'MutationObserver','ResizeObserver','requestAnimationFrame','cancelAnimationFrame',outputText + '\nreturn exports;')(
  {}, () => {}, win, doc, computed, Observer, Observer, enqueue(frames), k => frames.delete(k));
const flight = new MapFlight(host);
assert.deepEqual(flight.capture(origin), { x: 987.75, y: 228 });
assert.deepEqual(flight.captureSource(), { x: 128.125, y: 317, width: 16, restingY: 317 });
edge.display = 'none';
assert.equal(flight.captureSource(), null);
delete edge.display;
edge.top = '19.93px';
win.devicePixelRatio = 1.25;
const detach = flight.attach(root, selected);
const path = root.children[0].children[0];
const coords = () => path.getAttribute('d').match(/\d+(\.\d+)?/g).map(Number);
assert.ok(host.hasAttribute('data-pm-stroke'));
assert.match(path.getAttribute('d'), /^M37\.875 [\d.]+H588\.75C[\d. ]+ 709\.75 160$/);
assert.equal(coords()[1], coords()[4], 'No step or sloping tangent after the line number');
assert.ok(Math.abs(coords()[1] - 221.6) < 1e-6);
const scroll = () => scroller.dispatchEvent(new Event('scroll'));
row.rect.top = 800;
for (let i = 0; i < 100; i++) scroll();
assert.equal(frames.size, 1);
tick(frames);
assert.equal(path.getAttribute('d'), null);
assert.ok(!host.hasAttribute('data-pm-stroke'));
row.rect.top = 310;
for (const observer of observers) observer.fn();
assert.equal(frames.size, 1);
tick(frames);
assert.ok(Math.abs(coords()[1] - 231.2) < 1e-6);
assert.equal(frames.size, 0);

const has = id => Array.from(running).find(a => a.id === 'pm-' + id);
const idle = () => {
  assert.equal(observers.size + frames.size + timers.size + running.size, 0);
  assert.equal(doc.body.children.length + root.children.length, 0);
  assert.ok(!host.hasAttribute('data-pm-stroke'));
};
const enter = flight.enter(root, origin);
assert.ok(has('source'));
assert.equal(has('source').keys[0].strokeDashoffset, '0.96px');
assert.ok(has('baseline'));
assert.ok(!has('flight'));
const leave = flight.leave(root, origin);
assert.equal(has('source').direction, 'reverse');
assert.equal(timers.size, 1);
scroll();
detach();
tick(timers);
await Promise.all([enter, leave]);
scroll();
idle();

origin.rect = rect(975.75, 500, 12, 2);
const downward = flight.enter(root, origin);
assert.equal(doc.body.children[0].getBoundingClientRect().top, 323.5,
  'The resting underline must stay inside the overlay while the baseline glides down');
flight.cancel();
await downward;
idle();
origin.rect = rect(975.75, 227, 12, 2);
edge.top = '15.5px';
const start = flight.enter(root, origin, { x: 900, y: 20 });
const trail = doc.body.children[0].children[0];
assert.match(trail.getAttribute('d'), /^M2 101\.5H[\d.]+C[\d.]+ 101\.5 .+ 673\.875 3H861\.625$/);
assert.equal(has('link').keys[0].strokeDashoffset, '200px');
assert.ok(has('flight'));
const zoom = flight.zoom(root, origin, { x: 955, y: 228 });
assert.ok(has('zoom'));
assert.ok(!has('flight'));
media.dispatchEvent(new Event('change'));
await Promise.all([start, zoom]);
idle();

origin['.paper-map'] = root;
root.dataset = { level: 'overview' };
const before = flight.capture(origin);
root.dataset.level = 'relations';
const deeper = flight.zoom(root, origin, before);
assert.match(has('zoom').keys[0].transform, /scale\(0\.974\)/);
flight.cancel();
await deeper;
idle();

primary.setAttribute('stroke-dasharray','3 5');
const dashed = flight.enter(root, origin);
assert.ok(!has('link'), 'Never turn an inferred edge into a solid stroke');
win.dispatchEvent(new Event('resize'));
await dashed;
idle();
media.matches = true;
await flight.enter(root, origin);
idle();
media.matches = false;
for (let i = 0; i < 100; i++) {
  flight.attach(root, selected);
  const pending = flight.zoom(root, origin);
  scroll();
  flight.dispose();
  await pending;
  idle();
}
console.log('Paper Map flight passed (fractional roots, wrapped rows, coalescing, reduced motion, 100 interruptions)');
