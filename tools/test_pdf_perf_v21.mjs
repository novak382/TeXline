import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function loadEsbuild() {
  const candidates = [
    path.join(ROOT, 'node_modules', 'esbuild'),
    path.join(ROOT, 'node_modules', 'vite', 'node_modules', 'esbuild'),
    'esbuild',
  ];
  for (const cand of candidates) {
    try {
      return require(cand);
    } catch { /* try next */ }
  }
  throw new Error('esbuild not found in node_modules');
}

async function loadTsModule(relPath, extraPlugins = []) {
  const esbuild = loadEsbuild();
  const absPath = path.join(ROOT, relPath);
  const res = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    mainFields: ['module', 'main'],
    plugins: extraPlugins,
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

// ---------------------------------------------------------------------------
// Minimal deterministic DOM & Canvas mock for PdfOpticalStage + PdfViewerController
// ---------------------------------------------------------------------------

class FakeClassList {
  constructor() { this._set = new Set(); }
  add(...names) { for (const n of names) if (n) this._set.add(n); }
  remove(...names) { for (const n of names) this._set.delete(n); }
  contains(n) { return this._set.has(n); }
  toggle(n, force) {
    if (force === undefined) {
      if (this._set.has(n)) { this._set.delete(n); return false; }
      this._set.add(n); return true;
    }
    if (force) this._set.add(n); else this._set.delete(n);
    return Boolean(force);
  }
  toArray() { return [...this._set]; }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.style = {
      setProperty(k, v) { this[k] = v; },
    };
    this.dataset = {};
    this.classList = new FakeClassList();
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this._listeners = new Map();
    this._innerHTML = '';
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.clientWidth = 800;
    this.clientHeight = 600;
    this.scrollWidth = 800;
    this.scrollHeight = 600;
    this.offsetLeft = 0;
    this.offsetTop = 0;
    this.offsetHeight = 0;
    this.offsetWidth = 0;
    this.offsetParent = null;
    this._rect = null;
  }

  get className() { return this.classList.toArray().join(' '); }
  set className(v) {
    this.classList = new FakeClassList();
    for (const part of String(v || '').split(/\s+/).filter(Boolean)) this.classList.add(part);
  }

  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    // Parse lightweight elements with class="..." so component constructors (e.g. PdfLinkHoverPopover) find child nodes.
    const re = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(this._innerHTML)) !== null) {
      const child = this.ownerDocument.createElement(m[1]);
      const clsMatch = /\bclass="([^"]*)"/i.exec(m[2]);
      if (clsMatch) child.className = clsMatch[1];
      this.appendChild(child);
    }
  }

  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.get(k) ?? null; }

  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChild(child, old) {
    assert.equal(old.parentNode, this);
    if (child.parentNode) child.remove();
    this.children[this.children.indexOf(old)] = child;
    old.parentNode = null;
    child.parentNode = this;
    return old;
  }

  replaceChildren(...nodes) {
    this.innerHTML = '';
    this.append(...nodes);
  }

  appendChild(child) {
    if (child && child._isFragment) {
      for (const c of [...child.children]) this.appendChild(c);
      child.children = [];
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(type, fn) {
    let set = this._listeners.get(type);
    if (!set) { set = new Set(); this._listeners.set(type, set); }
    set.add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev) {
    const set = this._listeners.get(ev.type);
    if (!set) return true;
    for (const fn of [...set]) fn(ev);
    return !ev.defaultPrevented;
  }

  matchesSelector(sel) {
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }

  querySelector(sel) {
    for (const c of this.children) {
      if (c.matchesSelector(sel)) return c;
      const found = c.querySelector(sel);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll(sel) {
    const out = [];
    for (const c of this.children) {
      if (c.matchesSelector(sel)) out.push(c);
      out.push(...c.querySelectorAll(sel));
    }
    return out;
  }

  scrollTo(opts) {
    if (typeof opts === 'object' && opts) {
      if (typeof opts.top === 'number') this.scrollTop = opts.top;
      if (typeof opts.left === 'number') this.scrollLeft = opts.left;
    }
  }

  getBoundingClientRect() {
    if (typeof this._rect === 'function') return this._rect();
    if (this._rect) return { ...this._rect };
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
  }
}

class FakeCanvasContext2D {
  constructor(canvas) {
    this.canvas = canvas;
    this.fillStyle = '#ffffff';
    this.lastPutImageData = null;
    this.putCalls = 0;
    this.clearCalls = 0;
  }

  fillRect(_x, _y, _w, _h) {
    const len = this.canvas.width * this.canvas.height * 4;
    if (!this.canvas._pixels || this.canvas._pixels.length !== len) {
      this.canvas._pixels = new Uint8ClampedArray(len);
    }
    const isWhite = this.fillStyle === '#fff' || this.fillStyle === '#ffffff';
    if (isWhite) {
      this.canvas._pixels.fill(255);
    }
  }

  clearRect(_x, _y, _w, _h) {
    this.clearCalls++;
    const len = this.canvas.width * this.canvas.height * 4;
    this.canvas._pixels = new Uint8ClampedArray(len);
  }

  drawImage(src, _dx = 0, _dy = 0, dw = src.width, dh = src.height) {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const len = w * h * 4;
    if (!this.canvas._pixels || this.canvas._pixels.length !== len) {
      this.canvas._pixels = new Uint8ClampedArray(len);
    }
    if (src._pixels && src.width === w && src.height === h && dw === w && dh === h) {
      this.canvas._pixels.set(src._pixels);
    } else if (src._pixels && src.width > 0 && src.height > 0) {
      for (let y = 0; y < h; y++) {
        const sy = Math.min(src.height - 1, Math.floor((y * src.height) / h));
        for (let x = 0; x < w; x++) {
          const sx = Math.min(src.width - 1, Math.floor((x * src.width) / w));
          const di = (y * w + x) * 4;
          const si = (sy * src.width + sx) * 4;
          this.canvas._pixels[di] = src._pixels[si];
          this.canvas._pixels[di + 1] = src._pixels[si + 1];
          this.canvas._pixels[di + 2] = src._pixels[si + 2];
          this.canvas._pixels[di + 3] = src._pixels[si + 3];
        }
      }
    }
  }

  getImageData(_x, _y, w, h) {
    const len = w * h * 4;
    const data = new Uint8ClampedArray(len);
    if (this.canvas._pixels && this.canvas._pixels.length === len) {
      data.set(this.canvas._pixels);
    } else {
      data.fill(255);
    }
    return { width: w, height: h, data };
  }

  createImageData(w, h) {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }

  putImageData(imgData) {
    this.putCalls++;
    this.lastPutImageData = imgData;
    this.canvas._pixels = new Uint8ClampedArray(imgData.data);
  }

  scale() {}
  createLinearGradient() { return { addColorStop() {} }; }
}

class FakeCanvasElement extends FakeElement {
  constructor(ownerDocument) {
    super('canvas', ownerDocument);
    this._width = 0;
    this._height = 0;
    this._pixels = new Uint8ClampedArray(0);
    this._ctx = new FakeCanvasContext2D(this);
  }
  get width() { return this._width; }
  set width(v) {
    this._width = Math.max(0, Math.trunc(v));
    this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
  }
  get height() { return this._height; }
  set height(v) {
    this._height = Math.max(0, Math.trunc(v));
    this._pixels = new Uint8ClampedArray(this._width * this._height * 4);
  }
  getContext() { return this._ctx; }
}

function createFakeEnvironment() {
  // Surface checks distinguish real canvases from the optional image raster path.
  globalThis.HTMLCanvasElement = FakeCanvasElement;
  globalThis.HTMLImageElement = class FakeImage extends FakeElement {
    constructor(doc) { super('img', doc); this.naturalWidth=0; this.naturalHeight=0; this.src=''; }
  };
  let rafSeq = 0;
  let timerSeq = 0;
  const rafQueue = new Map();
  const timers = new Map();
  const winListeners = new Map();

  const doc = {
    defaultView: null,
    documentElement: null,
    body: null,
    createElement(tag) {
      if (String(tag).toLowerCase() === 'canvas') return new FakeCanvasElement(doc);
      if (String(tag).toLowerCase() === 'img') return new HTMLImageElement(doc);
      return new FakeElement(tag, doc);
    },
    createDocumentFragment() {
      return { _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } };
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    devicePixelRatio: 1,
    innerWidth: 1200,
    innerHeight: 800,
    location: { href: 'https://texline.app/index.html?mode=pdf' },
    performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: false }),
    getSelection: () => null,
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    setTimeout(fn, ms = 0) {
      const id = ++timerSeq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    addEventListener(type, fn) {
      let s = winListeners.get(type);
      if (!s) { s = new Set(); winListeners.set(type, s); }
      s.add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    winListeners,
    dispatchEvent(ev) {
      const set = winListeners.get(ev.type);
      if (!set) return true;
      for (const fn of [...set]) fn(ev);
      return !ev.defaultPrevented;
    },
    _flushRaf() {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of entries) fn(Date.now());
      return entries.length;
    },
    _flushTimers() {
      const entries = [...timers.entries()];
      timers.clear();
      for (const [, t] of entries) t.fn();
      return entries.length;
    },
    _pendingTimers: () => [...timers.values()].map((t) => ({ ms: t.ms })),
    _pendingRafCount: () => rafQueue.size,
    _pendingTimerCount: () => timers.size,
  };
  doc.defaultView = win;

  const resizeObservers = [];
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; resizeObservers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([], this); }
  }

  return { win, doc, FakeResizeObserver, resizeObservers };
}

function makeTestRgbaPair(width, height) {
  const n = width * height * 4;
  const oldData = new Uint8ClampedArray(n).fill(255);
  const newData = new Uint8ClampedArray(n).fill(255);

  const setPx = (arr, x, y, r, g, b, a = 255) => {
    const i = (y * width + x) * 4;
    arr[i] = r; arr[i + 1] = g; arr[i + 2] = b; arr[i + 3] = a;
  };

  // Row 1: unchanged dark ink (prose)
  for (let x = 2; x < 12; x++) {
    setPx(oldData, x, 1, 20, 20, 20);
    setPx(newData, x, 1, 20, 20, 20);
  }
  // Row 3: removed ink (was dark in old, white in new)
  for (let x = 2; x < 10; x++) {
    setPx(oldData, x, 3, 15, 15, 15);
  }
  // Row 5: added ink (white in old, dark in new)
  for (let x = 4; x < 14; x++) {
    setPx(newData, x, 5, 10, 10, 10);
  }
  // Row 7: sub-threshold anti-alias difference (diff <= 24)
  for (let x = 2; x < 8; x++) {
    setPx(oldData, x, 7, 100, 100, 100);
    setPx(newData, x, 7, 112, 112, 112);
  }
  // Row 9: colored anti-aliased edge
  setPx(oldData, 3, 9, 40, 80, 160);
  setPx(newData, 3, 9, 220, 220, 220);

  return { oldData, newData };
}

function makeSolidCanvas(doc, width, height, pixels) {
  const cv = doc.createElement('canvas');
  cv.width = width;
  cv.height = height;
  cv._pixels = new Uint8ClampedArray(pixels);
  cv._rect = { left: 100, top: 100, right: 100 + width, bottom: 100 + height, width, height };
  return cv;
}

// ---------------------------------------------------------------------------
// Test 1: Worker Onion Diff Parity, Transferables, Stale Drop, and Fallbacks
// ---------------------------------------------------------------------------
async function testOpticalWorkerAndStage() {
  const workerMod = await loadTsModule('src/pdf/opticalDiffWorker.ts');
  const stageMod = await loadTsModule('src/pdf/pdfOpticalStage.ts');

  const { processOpticalOnionRequest, computeOnionDiff } = workerMod;
  const { buildOnionDiffRgba, analyzeRgbaDiff, PdfOpticalStage } = stageMod;

  // 1a. Pixel-for-pixel parity across light mode, night mode, and custom threshold
  const w = 16, h = 12;
  const { oldData, newData } = makeTestRgbaPair(w, h);

  for (const opts of [{ nightMode: false }, { nightMode: true }, { nightMode: false, lumaThreshold: 8 }, { nightMode: true, lumaThreshold: 40 }]) {
    const syncBuild = buildOnionDiffRgba(oldData, newData, w, h, opts);
    const syncCompute = computeOnionDiff(oldData, newData, w, h, opts);
    assert.deepEqual(syncBuild, syncCompute, 'buildOnionDiffRgba must match computeOnionDiff');

    const beforeBuf = oldData.slice().buffer;
    const afterBuf = newData.slice().buffer;
    const { response, transfer } = processOpticalOnionRequest({
      type: 'onion',
      reqId: 42,
      pageNum: 1,
      gen: 1,
      width: w,
      height: h,
      nightMode: Boolean(opts.nightMode),
      lumaThreshold: opts.lumaThreshold,
      beforeBuffer: beforeBuf,
      afterBuffer: afterBuf,
    });
    assert.equal(response.type, 'onionResult');
    assert.equal(transfer.length, 1);
    assert.equal(transfer[0], response.outBuffer);
    assert.deepEqual(new Uint8ClampedArray(response.outBuffer), syncBuild, `Worker output must be 100% pixel-identical (${JSON.stringify(opts)})`);
  }

  // Invalid dimensions handled cleanly
  assert.equal(buildOnionDiffRgba(oldData, newData, 0, h).length, 0);
  const badReq = processOpticalOnionRequest({
    type: 'onion', reqId: 1, pageNum: 1, gen: 1, width: 99, height: h, nightMode: false,
    beforeBuffer: oldData.slice().buffer, afterBuffer: newData.slice().buffer,
  });
  assert.equal(badReq.response.type, 'onionError');

  // Backward-compatible analyzeRgbaDiff check + NaN option guards (#68)
  const diffReport = analyzeRgbaDiff(oldData, newData, w, h, { minChangedPixelsPerRow: 2 });
  assert.equal(diffReport.hasChanges, true);
  assert.ok(diffReport.changedBands.length >= 1);

  const identicalNanDiff = analyzeRgbaDiff(oldData, oldData, w, h, { lumaThreshold: Number.NaN, minChangedPixelsPerRow: Number.NaN, mergeGapRows: Number.NaN });
  assert.equal(identicalNanDiff.hasChanges, false, 'Identical images with NaN lumaThreshold must report hasChanges=false');
  assert.equal(identicalNanDiff.changedRatio, 0);

  const onionDefault = buildOnionDiffRgba(oldData, newData, w, h, { nightMode: false });
  const onionNan = buildOnionDiffRgba(oldData, newData, w, h, { nightMode: false, lumaThreshold: Number.NaN });
  assert.deepEqual(onionNan, onionDefault, 'NaN lumaThreshold in paintOnion must safely fall back to default 24');

  // 1b. Async Web Worker flow: transferable buffers, immediate mount, stale-generation drop, destroy terminate
  const { win, doc } = createFakeEnvironment();
  let nightFlag = false;
  const posted = [];
  let terminated = 0;
  let messageCb = null;
  let errorCb = null;

  const mockWorker = {
    postMessage(msg, transfer) { posted.push({ msg, transfer }); },
    addEventListener(type, fn) {
      if (type === 'message') messageCb = fn;
      if (type === 'error') errorCb = fn;
    },
    removeEventListener(type, fn) {
      if (type === 'message' && messageCb === fn) messageCb = null;
      if (type === 'error' && errorCb === fn) errorCb = null;
    },
    terminate() { terminated++; },
  };

  const stage = new PdfOpticalStage({
    isReduceMotion: () => true,
    isNightMode: () => nightFlag,
    createWorker: () => mockWorker,
  });

  const wrap1 = doc.createElement('div');
  wrap1._rect = { left: 100, top: 100, right: 116, bottom: 112, width: w, height: h };
  doc.body.appendChild(wrap1);

  const prevCanvas = makeSolidCanvas(doc, w, h, oldData);
  const curCanvas = makeSolidCanvas(doc, w, h, newData);
  wrap1.appendChild(curCanvas);

  stage.capturePreviousBuild('/tmp/paper.pdf', [{ pageNum: 1, canvas: prevCanvas, hydrated: true }], 1);
  stage.setCurrentPageCount(1);

  const active = stage.setOnionDiffMode(true, [{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  assert.equal(active, true);
  assert.equal(posted.length, 1, 'Expected 1 worker postMessage for page 1');
  assert.equal(posted[0].transfer.length, 2, 'Must transfer both beforeBuffer and afterBuffer');
  assert.ok(posted[0].transfer[0] instanceof ArrayBuffer);
  assert.ok(posted[0].transfer[1] instanceof ArrayBuffer);

  // Mounted immediately (compatible with synchronous .pdf-onion-overlay DOM queries)
  const mountedOverlay1 = wrap1.querySelector('.pdf-onion-overlay');
  assert.ok(mountedOverlay1, 'Onion overlay canvas should mount immediately while worker runs');
  assert.equal(mountedOverlay1.getContext('2d').putCalls, 0, 'Worker has not responded yet');

  // Re-calling syncActiveOverlays while in flight must NOT spawn duplicate worker jobs
  stage.syncActiveOverlays([{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  assert.equal(posted.length, 1, 'In-flight request must be deduplicated across scroll frames');

  // Toggle night mode BEFORE req #1 returns -> triggers req #2 and invalidates req #1!
  nightFlag = true;
  stage.syncActiveOverlays([{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  assert.equal(posted.length, 2, 'Night mode switch must enqueue fresh req #2');
  const mountedOverlay2 = wrap1.querySelector('.pdf-onion-overlay');
  assert.ok(mountedOverlay2);

  // Deliver STALE req #1 response first -> MUST BE DROPPED!
  const staleResult = processOpticalOnionRequest(posted[0].msg);
  messageCb({ data: staleResult.response });
  assert.equal(mountedOverlay2.getContext('2d').putCalls, 0, 'Stale req #1 must be ignored');

  // Deliver CURRENT req #2 response -> MUST PAINT NIGHT PIXELS!
  const currentResult = processOpticalOnionRequest(posted[1].msg);
  messageCb({ data: currentResult.response });
  assert.equal(mountedOverlay2.getContext('2d').putCalls, 1, 'Current req #2 must paint onto mounted overlay');
  const expectedNight = buildOnionDiffRgba(oldData, newData, w, h, { nightMode: true });
  assert.deepEqual(mountedOverlay2._pixels, expectedNight, 'Async worker overlay pixels must match sync night diff');

  // Scrolling off-screen while a request is in flight must drop the late worker reply
  nightFlag = false;
  stage.syncActiveOverlays([{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  assert.equal(posted.length, 3);
  wrap1._rect = { left: 100, top: 2000, right: 116, bottom: 2012, width: w, height: h };
  stage.syncActiveOverlays([{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  assert.equal(wrap1.querySelector('.pdf-onion-overlay'), null, 'Off-screen page overlay must unmount');
  const offscreenResult = processOpticalOnionRequest(posted[2].msg);
  messageCb({ data: offscreenResult.response });
  assert.equal(wrap1.querySelector('.pdf-onion-overlay'), null, 'Stale off-screen worker result must not remount');

  // destroy() must terminate worker cleanly
  stage.destroy();
  assert.equal(terminated, 1, 'destroy() must terminate the Web Worker');

  // 1c. Automatic synchronous fallback when Worker is unavailable (Node / CSP)
  const syncStage = new PdfOpticalStage({
    isReduceMotion: () => true,
    isNightMode: () => false,
  });
  wrap1._rect = { left: 100, top: 100, right: 116, bottom: 112, width: w, height: h };
  syncStage.capturePreviousBuild('/tmp/paper.pdf', [{ pageNum: 1, canvas: prevCanvas, hydrated: true }], 1);
  syncStage.setCurrentPageCount(1);
  syncStage.setOnionDiffMode(true, [{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  const syncOverlay = wrap1.querySelector('.pdf-onion-overlay');
  assert.ok(syncOverlay, 'Sync fallback must mount onion overlay immediately');
  assert.deepEqual(syncOverlay._pixels, buildOnionDiffRgba(oldData, newData, w, h, { nightMode: false }));
  // setSplitRatio(NaN) must not poison splitRatio (#68)
  syncStage.setSplitRatio(0.62);
  assert.equal(syncStage.getSplitRatio(), 0.62);
  syncStage.setSplitRatio(Number.NaN);
  syncStage.setSplitRatio(Number.POSITIVE_INFINITY);
  assert.equal(syncStage.getSplitRatio(), 0.62, 'Non-finite setSplitRatio must be ignored');
  syncStage.destroy();

  // 1d. Automatic synchronous fallback on asynchronous Worker error (e.g., WKWebView scheme/CSP failure)
  let errCb2 = null;
  let errTerminated = 0;
  const failingWorker = {
    postMessage() {},
    addEventListener(type, fn) { if (type === 'error') errCb2 = fn; },
    removeEventListener(type, fn) { if (type === 'error' && errCb2 === fn) errCb2 = null; },
    terminate() { errTerminated++; },
  };
  const errStage = new PdfOpticalStage({
    isReduceMotion: () => true,
    isNightMode: () => false,
    createWorker: () => failingWorker,
  });
  errStage.capturePreviousBuild('/tmp/paper.pdf', [{ pageNum: 1, canvas: prevCanvas, hydrated: true }], 1);
  errStage.setCurrentPageCount(1);
  errStage.setOnionDiffMode(true, [{ pageNum: 1, wrap: wrap1, canvas: curCanvas, hydrated: true }]);
  const errOverlay = wrap1.querySelector('.pdf-onion-overlay');
  assert.ok(errOverlay);
  assert.equal(errOverlay.getContext('2d').putCalls, 0);
  // Simulate worker error event -> must auto-fallback synchronously & terminate broken worker
  errCb2(new Event('error'));
  assert.equal(errTerminated, 1, 'Broken worker must be terminated');
  assert.equal(errOverlay.getContext('2d').putCalls, 1, 'Pending overlay must complete via sync fallback');
  assert.deepEqual(errOverlay._pixels, buildOnionDiffRgba(oldData, newData, w, h, { nightMode: false }));
  errStage.destroy();
  void win;
}

// ---------------------------------------------------------------------------
// Test 2: Pure Cursor-Anchored Zoom Math (Stage 1 + Stage 2 Zero-Jump)
// ---------------------------------------------------------------------------
async function testZoomMath(viewerMod) {
  const {
    PDF_MIN_ZOOM_SCALE,
    PDF_MAX_ZOOM_SCALE,
    clampPdfZoomScale,
    computeWheelZoomFactor,
    computeCursorAnchoredTransform,
    computeCommitAnchoredScroll,
  } = viewerMod;

  assert.equal(PDF_MIN_ZOOM_SCALE, 0.4);
  assert.equal(PDF_MAX_ZOOM_SCALE, 3.5);
  assert.equal(clampPdfZoomScale(0.1), 0.4);
  assert.equal(clampPdfZoomScale(9.0), 3.5);
  assert.equal(clampPdfZoomScale(NaN), 1.0);

  // Windows discrete wheel notches
  assert.ok(Math.abs(computeWheelZoomFactor(-100, 0) - 1.1) < 1e-12);
  assert.ok(Math.abs(computeWheelZoomFactor(100, 0) - 1 / 1.1) < 1e-12);
  assert.equal(computeWheelZoomFactor(0, 0), 1);
  assert.ok(computeWheelZoomFactor(-3, 1) > 1.05);

  // macOS / touchpad fine pinch deltas
  const pinchIn = computeWheelZoomFactor(-5, 0);
  const pinchOut = computeWheelZoomFactor(5, 0);
  assert.ok(pinchIn > 1.01 && pinchIn < 1.08, `Smooth pinch in factor=${pinchIn}`);
  assert.ok(pinchOut < 0.99 && pinchOut > 0.92, `Smooth pinch out factor=${pinchOut}`);

  // Stage 1 -> Stage 2 exact zero-jump verification on multi-page layout
  // Setup: scrollEl viewport 800x600 at (100, 50), padding (66, 32), gap 28px (unscaled at Stage 2!).
  // Page 1 & Page 2: 595 x 842 at S0 = 1.0.
  const scrollLeft0 = 0;
  const scrollTop0 = 700; // viewing Page 2!
  const stageOffsetX = 32;
  const stageOffsetY = 66;
  const gap = 28;
  const baseW = 595, baseH = 842;

  // At S0 = 1.0, stage content width = 800 - 64 = 736 (min-width: 100%), page centered at (736 - 595)/2 = 70.5 inside stage.
  const p2LocalLeft0 = (736 - baseW) / 2;
  const p2LocalTop0 = baseH + gap;

  // Pointer rests on an equation inside Page 2 at (fracX=0.42, fracY=0.35):
  const eqLocalX = p2LocalLeft0 + 0.42 * baseW;
  const eqLocalY = p2LocalTop0 + 0.35 * baseH;
  const vpX = stageOffsetX - scrollLeft0 + eqLocalX;
  const vpY = stageOffsetY - scrollTop0 + eqLocalY;

  // Simulate 10 rapid zoom-in ticks from S0=1.0 to S1=2.0
  let ratio = 1, tx = 0, ty = 0;
  const steps = 10;
  const stepFactor = Math.pow(2.0, 1 / steps);
  for (let i = 0; i < steps; i++) {
    const nextRatio = ratio * stepFactor;
    const out = computeCursorAnchoredTransform({
      oldRatio: ratio,
      newRatio: nextRatio,
      oldTx: tx,
      oldTy: ty,
      vpX,
      vpY,
      stageOffsetX,
      stageOffsetY,
      scrollLeft: scrollLeft0,
      scrollTop: scrollTop0,
    });
    ratio = out.ratio; tx = out.tx; ty = out.ty;

    // Check equation screen position in Stage 1 at every tick:
    const visEqX = stageOffsetX - scrollLeft0 + tx + ratio * eqLocalX;
    const visEqY = stageOffsetY - scrollTop0 + ty + ratio * eqLocalY;
    assert.ok(Math.abs(visEqX - vpX) < 1e-9, `Stage 1 X drift=${Math.abs(visEqX - vpX)}`);
    assert.ok(Math.abs(visEqY - vpY) < 1e-9, `Stage 1 Y drift=${Math.abs(visEqY - vpY)}`);
  }

  // Stage 2: clear transform, layout pages at S1 = 2.0 (gap stays 28px, NOT 56px!).
  const newW = baseW * 2; // 1190 > 736, so page left inside stage = 0 -> pageContentLeft = 32
  const newH = baseH * 2; // 1684
  const page2ContentLeft1 = stageOffsetX;
  const page2ContentTop1 = stageOffsetY + newH + gap; // Notice gap = 28!
  const maxScrollLeft1 = (stageOffsetX + newW + 32) - 800;
  const maxScrollTop1 = (stageOffsetY + 2 * newH + gap + 86) - 600;

  const commitScroll = computeCommitAnchoredScroll({
    pageContentLeft: page2ContentLeft1,
    pageContentTop: page2ContentTop1,
    newPageWidth: newW,
    newPageHeight: newH,
    fracX: 0.42,
    fracY: 0.35,
    vpX,
    vpY,
    maxScrollLeft: maxScrollLeft1,
    maxScrollTop: maxScrollTop1,
  });

  // Verify equation visual screen position AFTER Stage 2 commit === EXACTLY (vpX, vpY)!
  const committedEqX = page2ContentLeft1 + 0.42 * newW - commitScroll.scrollLeft;
  const committedEqY = page2ContentTop1 + 0.35 * newH - commitScroll.scrollTop;
  assert.ok(Math.abs(committedEqX - vpX) < 1e-9, `Stage 2 X jump=${Math.abs(committedEqX - vpX)}`);
  assert.ok(Math.abs(committedEqY - vpY) < 1e-9, `Stage 2 Y jump=${Math.abs(committedEqY - vpY)}`);
}

// ---------------------------------------------------------------------------
// Test 3: End-to-End PdfViewerController Zoom Lifecycle + rAF Scroll Coalescing
// ---------------------------------------------------------------------------
async function testPdfViewerLifecycle() {
  const { win, doc, FakeResizeObserver, resizeObservers } = createFakeEnvironment();
  win.__TEXLINE_PLATFORM__ = 'windows';
  globalThis.window = win;
  globalThis.location = win.location;
  globalThis.document = doc;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.Element = FakeElement;

  let getDocumentCalls = 0;
  let pageRenderCalls = 0;
  const renderedPageOrder = [];
  const fakePdfDoc = {
    numPages: 12,
    async getPage(p) {
      return {
        pageNumber: p,
        cleanup() { return true; },
        getViewport({ scale }) { return { width: 595 * scale, height: 842 * scale }; },
        render() { pageRenderCalls++; renderedPageOrder.push(p); return { promise: Promise.resolve(), cancel() {} }; },
        streamTextContent() { return {}; },
        getAnnotations: async () => [],
      };
    },
    async destroy() {},
  };

  const viewerMod = await loadTsModule('src/pdf/pdfViewer.ts', [
    {
      name: 'mock-pdfjs-and-url',
      setup(build) {
        build.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: 'mock-url' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({ contents: 'export default "pdf.worker.mjs";' }));
        build.onResolve({ filter: /^pdfjs-dist$/ }, () => ({ path: 'pdfjs-dist', namespace: 'mock-pdfjs' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-pdfjs' }, () => ({
          contents: `
            export const GlobalWorkerOptions = { workerSrc: '' };
            export class TextLayer {
              constructor() {}
              async render() {}
              cancel() {}
            }
            export function getDocument(options) {
              return globalThis.__mockGetDocument(options);
            }
          `,
        }));
      },
    },
  ]);

  globalThis.__mockGetDocument = options => {
    assert.equal(options.useSystemFonts, false);
    assert.equal(options.isEvalSupported, false);
    assert.equal(options.cMapUrl, new URL('/pdfjs/cmaps/',win.location.href).href);
    assert.equal(options.standardFontDataUrl, new URL('/pdfjs/standard_fonts/',win.location.href).href);
    getDocumentCalls++;
    return { promise: Promise.resolve(fakePdfDoc), destroy: async () => {} };
  };

  await testZoomMath(viewerMod);

  const container = doc.createElement('div');
  const scrollEl = doc.createElement('div');
  scrollEl.clientWidth = 800;
  scrollEl.clientHeight = 600;
  scrollEl._rect = { left: 100, top: 50, right: 900, bottom: 650, width: 800, height: 600 };
  container.appendChild(scrollEl);
  doc.body.appendChild(container);

  const statusLog = [];
  const viewer = new viewerMod.PdfViewerController(container, scrollEl, {
    onInverseSync: () => {},
    onStatusChange: (cur, total, zoom) => statusLog.push({ cur, total, zoom }),
  });

  // Metadata-only test: four large backing stores fit the page-count
  // cap, but only two fit the pixel budget. Visible pages take priority.
  const models = [1, 2, 3, 4].map(pageNum => ({
    pageNum, lastUsedSeq: pageNum, hydrated: true,
    canvas: { width: 2400, height: 2600 }, wrap: document.createElement('div'),
  }));
  viewer.evictFarPages.call({ pages: models }, new Set([1]));
  assert.deepEqual(models.map(p => p.hydrated), [true, false, false, true]);
  assert.equal(models[1].canvas.width + models[2].canvas.height, 0);
  assert.equal(models[0].canvas.width, 2400);

  // Load fake 12-page PDF
  const ok = await viewer.loadPdf('/tmp/book.pdf');
  assert.equal(ok, true);
  assert.equal(getDocumentCalls, 1);

  // A PDF can have the same page count and even valid page dictionaries
  // while failing to decode the current page's content stream.
  {
    const original = globalThis.__mockGetDocument;
    const active = viewer.getPageMeta(viewer.getCurrentPageNumber());
    const old = active.canvas;
    let discarded = 0;
    const broken = {
      ...fakePdfDoc,
      async getPage(p) {
        const page = await fakePdfDoc.getPage(p);
        if (p === active.pageNum) page.render = () => ({ promise: Promise.reject(new Error('broken stream')) });
        return page;
      },
    };
    globalThis.__mockGetDocument = () => ({
      promise: Promise.resolve(broken), destroy: async () => { discarded++; },
    });
    const log = console.error;
    const failures = [];
    console.error = (...args) => failures.push(args);
    try {
      assert.equal(await viewer.loadPdf('/tmp/book.pdf', { opticalReveal: false }), false);
    } finally { console.error = log; globalThis.__mockGetDocument = original; }
    assert.match(String(failures[0]), /broken stream/);
    assert.equal(discarded, 1, 'Destroy the unpublished PDF on a failed same-length reload');
    assert.equal(viewer.doc === fakePdfDoc, true, 'Keep reading the previous document after failed decode');
    assert.equal(active.stale, false);
    assert.equal(active.canvas === old && old.width > 0, true);
    viewer.historyStack = [5, 8];
    for (const fault of ['tree', 'content']) {
      const refused = { ...fakePdfDoc, async getPage(p) {
        if (fault === 'tree') throw Error('invalid page tree');
        const page = await fakePdfDoc.getPage(p);
        if (p === 1) page.render = () => ({ promise: Promise.reject(Error('invalid first stream')) });
        return page;
      }};
      let closed = 0;
      globalThis.__mockGetDocument = () => ({ promise: Promise.resolve(refused), destroy: async () => { closed++; } });
      console.error = (...args) => failures.push(args);
      try {
        assert.equal(await viewer.loadPdf('/tmp/other.pdf'), false);
      } finally { console.error = log; globalThis.__mockGetDocument = original; }
      assert.equal(viewer.currentPath, '/tmp/book.pdf', 'A failed file switch must not relabel the visible PDF');
      assert.deepEqual(viewer.historyStack, [5, 8]);
      assert.equal(closed, 1);
      assert.ok(viewer.doc === fakePdfDoc && active.canvas === old && old.width);
    }
    viewer.historyStack = [];

    // Delay actual painting, ensure the old page remains usable until the
    // replacement is rendered, then check that only the visible page blocked.
    let resolveRender;
    const requested = [];
    const next = { ...fakePdfDoc, async getPage(p) {
      const page = await fakePdfDoc.getPage(p);
      page.render = () => {
        requested.push(p);
        return { promise: new Promise(resolve => { resolveRender = resolve; }) };
      };
      return page;
    }};
    globalThis.__mockGetDocument = () => ({ promise: Promise.resolve(next), destroy: async () => {} });
    const update = viewer.loadPdf('/tmp/book.pdf', { opticalReveal: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(viewer.doc === fakePdfDoc && active.canvas === old && !active.stale);
    assert.deepEqual(requested, [active.pageNum]);
    resolveRender();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requested, [active.pageNum]);
    assert.equal(await update, true);
    assert.ok(viewer.doc === next && viewer.getPageMeta(active.pageNum) === active);
    assert.ok(active.canvas !== old && !old.width && !old.height && !active.stale);
    assert.ok(viewer.pages.every(m => m === active || (!m.hydrated && m.stale && !m.canvas.width)));
    globalThis.__mockGetDocument = original;
    // A retired PDF.js worker rejects the queued neighbour render on destroy.
    // Do not propagate its failure to the replacement's hydration loop.
    let rejectPending, pendingCancels = 0;
    next.getPage = async p => {
      const page = await fakePdfDoc.getPage(p);
      page.render = () => ({ promise: new Promise((_, reject) => { rejectPending = reject; }),
        cancel() { pendingCancels++; } });
      return page;
    };
    const inFlight = viewer.ensureVisibleWindowHydrated();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof rejectPending, 'function');
    next.destroy = async () => rejectPending(new Error('retired worker'));
    assert.ok(await viewer.loadPdf('/tmp/book.pdf', { opticalReveal: false }));
    win._flushRaf();
    await Promise.all([inFlight, viewer.ensureVisibleWindowHydrated()]);
    assert.equal(pendingCancels, 1, 'retired raster must be cancelled exactly once');
    assert.equal(viewer.rasters.size, 0);
  }

  const stageEl = scrollEl.querySelector('.pdf-zoom-stage');
  assert.ok(stageEl, 'PdfViewerController must mount .pdf-zoom-stage inside scrollEl');
  const wraps = stageEl.querySelectorAll('.pdf-page-wrap');
  assert.equal(wraps.length, 12);

  // Wire dynamic geometry simulation for stage & wraps so getBoundingClientRect reflects scale + transform!
  const GAP = 28;
  const PAD_X = 32;
  const PAD_Y = 66;
  const parseStageTransform = () => {
    const tr = stageEl.style.transform || '';
    const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0\)\s*scale\(([-\d.]+)\)/.exec(tr);
    return m ? { tx: parseFloat(m[1]), ty: parseFloat(m[2]), ratio: parseFloat(m[3]) } : { tx: 0, ty: 0, ratio: 1 };
  };
  const layoutGeometry = () => {
    const contentW = scrollEl.clientWidth - 2 * PAD_X;
    let y = 0;
    let maxW = contentW;
    for (const wEl of wraps) {
      const ww = parseFloat(wEl.style.width) || 595;
      const wh = parseFloat(wEl.style.height) || 842;
      if (ww > maxW) maxW = ww;
      wEl.offsetTop = PAD_Y + y;
      wEl.offsetHeight = wh;
      wEl._localTop = y;
      wEl._w = ww;
      wEl._h = wh;
      y += wh + GAP;
    }
    for (const wEl of wraps) {
      wEl._localLeft = Math.max(0, (maxW - wEl._w) / 2);
    }
    scrollEl.scrollWidth = PAD_X + maxW + PAD_X;
    scrollEl.scrollHeight = PAD_Y + y + 86;
  };
  stageEl._rect = () => {
    layoutGeometry();
    const { tx, ty, ratio } = parseStageTransform();
    const sr = scrollEl.getBoundingClientRect();
    const left = sr.left + PAD_X - scrollEl.scrollLeft + tx;
    const top = sr.top + PAD_Y - scrollEl.scrollTop + ty;
    return { left, top, right: left + (scrollEl.scrollWidth - 2 * PAD_X) * ratio, bottom: top + scrollEl.scrollHeight * ratio, width: (scrollEl.scrollWidth - 2 * PAD_X) * ratio, height: scrollEl.scrollHeight * ratio };
  };
  for (const wEl of wraps) {
    wEl._rect = () => {
      layoutGeometry();
      const { tx, ty, ratio } = parseStageTransform();
      const sr = scrollEl.getBoundingClientRect();
      const left = sr.left + PAD_X - scrollEl.scrollLeft + tx + wEl._localLeft * ratio;
      const top = sr.top + PAD_Y - scrollEl.scrollTop + ty + wEl._localTop * ratio;
      const width = wEl._w * ratio;
      const height = wEl._h * ratio;
      return { left, top, right: left + width, bottom: top + height, width, height };
    };
  }
  layoutGeometry();

  // 3a. rAF-Coalesced onScroll: 15 rapid scroll events -> ONLY 1 rAF batch!
  statusLog.length = 0;
  let overlaySyncCount = 0;
  const origSync = viewer.opticalStage.syncActiveOverlays.bind(viewer.opticalStage);
  viewer.opticalStage.syncActiveOverlays = (pages) => {
    overlaySyncCount++;
    return origSync(pages);
  };
  for (let i = 0; i < 15; i++) {
    scrollEl.scrollTop = 100 + i * 20;
    scrollEl.dispatchEvent({ type: 'scroll' });
  }
  assert.equal(statusLog.length, 0, 'onScroll must NOT call reportCurrentPage synchronously');
  assert.equal(overlaySyncCount, 0, 'onScroll must NOT call syncActiveOverlays synchronously');
  win._flushRaf();
  assert.equal(statusLog.length, 1, '15 scroll events in 1 frame must coalesce to 1 reportCurrentPage');
  assert.equal(overlaySyncCount, 1, '15 scroll events in 1 frame must coalesce to 1 syncActiveOverlays');

  // 3b-0. Regression: ResizeObserver firing in fitWidth mode during Stage 1 (scrollbar appearance)
  // and an earlier armed resizeTimer must NEVER cancel Stage 1 or revert Stage 2 commit!
  await viewer.setFitMode('fitWidth');
  layoutGeometry();
  assert.equal(viewer.getFitMode(), 'fitWidth');
  const fitScaleBefore = viewer.getActiveScale();
  const activeRo = resizeObservers.at(-1);
  assert.ok(activeRo, 'PdfViewerController must construct a ResizeObserver');

  // Case (i): Pre-existing resizeTimer armed right before Ctrl+wheel starts
  activeRo.trigger();
  assert.equal(win._pendingTimerCount(), 1, 'ResizeObserver should arm 130ms resizeTimer while idle in fitWidth');

  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: -120, deltaMode: 0,
    clientX: 400, clientY: 250, preventDefault() {},
  });
  assert.equal(stageEl.classList.contains('is-zooming'), true, 'Ctrl+wheel in fitWidth must enter Stage 1');
  assert.equal(win._pendingTimerCount(), 1, 'Starting zoom gesture must clear prior resizeTimer leaving only zoomCommitTimer');

  // Verify transient optical zoom HUD is visible during Stage 1
  const zoomHudEl = container.querySelector('.pdf-zoom-hud');
  assert.ok(zoomHudEl, 'Stage 1 must mount .pdf-zoom-hud inside container');
  assert.equal(zoomHudEl.getAttribute('aria-hidden'), 'true');
  assert.equal(zoomHudEl.classList.contains('visible'), true);

  // Case (ii): Scrollbar appearance fires ResizeObserver at t=10ms during Stage 1
  win._flushRaf();
  activeRo.trigger();
  assert.equal(win._pendingTimerCount(), 1, 'ResizeObserver during active Stage 1 must NOT schedule a 130ms resizeTimer');

  // Flush Stage-2 commit timer (140ms) -> Stage 2 MUST commit new scale & switch to actual mode!
  win._flushTimers();
  await new Promise((r) => setTimeout(r, 20));
  win._flushRaf();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(stageEl.classList.contains('is-zooming'), false);
  assert.equal(viewer.getFitMode(), 'actual', 'Stage 2 commit must switch fitMode to actual');
  assert.ok(viewer.getActiveScale() > fitScaleBefore * 1.08, `Stage 2 must commit zoomed scale (before=${fitScaleBefore}, after=${viewer.getActiveScale()})`);

  // Verify HUD stays visible immediately after Stage-2 commit with 480ms fade timer, then fades out!
  assert.equal(zoomHudEl.classList.contains('visible'), true, 'HUD must stay visible for 480ms after Stage-2 commit');
  assert.equal(zoomHudEl.textContent, `${Math.round(viewer.getActiveScale() * 100)}%`);
  assert.deepEqual(win._pendingTimers(), [{ ms: viewerMod.PDF_ZOOM_HUD_FADE_MS }]);
  win._flushTimers();
  assert.equal(zoomHudEl.classList.contains('visible'), false, 'HUD must fade out after 480ms timer');
  assert.equal(container.querySelectorAll('.pdf-zoom-hud').length, 1, 'HUD DOM node must be reused, never duplicated');

  // Reset to fitWidth for the remaining cursor-anchor tests
  await viewer.setFitMode('fitWidth');
  layoutGeometry();

  // 3b. Two-Stage GPU Cursor-Anchored Zoom: 8 rapid Ctrl+wheel ticks
  scrollEl.scrollTop = 120;
  scrollEl.scrollLeft = 0;
  layoutGeometry();
  const initialScale = viewer.getActiveScale();
  const page1RectBefore = wraps[0].getBoundingClientRect();
  const anchorClientX = page1RectBefore.left + page1RectBefore.width * 0.45;
  const anchorClientY = page1RectBefore.top + page1RectBefore.height * 0.30;

  const rendersBeforeZoom = pageRenderCalls;
  statusLog.length = 0;

  for (let i = 0; i < 8; i++) {
    let prevented = false;
    scrollEl.dispatchEvent({
      type: 'wheel',
      ctrlKey: true,
      deltaY: -100,
      deltaMode: 0,
      clientX: anchorClientX,
      clientY: anchorClientY,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true, 'Ctrl+wheel must preventDefault');
  }

  // Stage 1 assertions (BEFORE 140ms commit):
  assert.equal(viewer.getActiveScale(), initialScale, 'Stage 1 must NOT commit activeScale synchronously');
  assert.equal(pageRenderCalls, rendersBeforeZoom, 'Stage 1 must NOT trigger PDF.js re-renders');
  assert.equal(stageEl.classList.contains('is-zooming'), true, 'Stage 1 must set .is-zooming');

  // Flush Stage 1 paint rAF:
  win._flushRaf();
  assert.ok(stageEl.style.transform.includes('translate3d(') && stageEl.style.transform.includes('scale('), 'Stage 1 must apply GPU transform');
  const expectedTargetScale = Math.min(3.5, initialScale * Math.pow(1.1, 8));
  assert.equal(statusLog.at(-1).zoom, Math.round(expectedTargetScale * 100), 'Live zoom percentage must update during Stage 1');

  // Check visual anchor point during Stage 1:
  const page1Stage1Rect = wraps[0].getBoundingClientRect();
  const stage1FracX = (anchorClientX - page1Stage1Rect.left) / page1Stage1Rect.width;
  const stage1FracY = (anchorClientY - page1Stage1Rect.top) / page1Stage1Rect.height;
  assert.ok(Math.abs(stage1FracX - 0.45) < 1e-4, `Stage 1 X anchor drifted: ${stage1FracX}`);
  assert.ok(Math.abs(stage1FracY - 0.30) < 1e-4, `Stage 1 Y anchor drifted: ${stage1FracY}`);

  // Stage 2: fire 140ms idle timer -> commits setZoom cleanly with ZERO jump!
  win._flushTimers();
  await new Promise((r) => setTimeout(r, 20));
  win._flushRaf();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(stageEl.classList.contains('is-zooming'), false, 'Stage 2 must remove .is-zooming');
  assert.equal(stageEl.style.transform, '', 'Stage 2 must clear temporary CSS transform');
  assert.ok(Math.abs(viewer.getActiveScale() - expectedTargetScale) < 1e-6, 'Stage 2 must commit exact targetScale');
  assert.ok(pageRenderCalls > rendersBeforeZoom, 'Stage 2 must hydrate visible pages at new scale');

  // Check visual anchor point AFTER Stage 2 commit (zero jump!):
  const page1Stage2Rect = wraps[0].getBoundingClientRect();
  const stage2FracX = (anchorClientX - page1Stage2Rect.left) / page1Stage2Rect.width;
  const stage2FracY = (anchorClientY - page1Stage2Rect.top) / page1Stage2Rect.height;
  assert.ok(Math.abs(stage2FracX - 0.45) < 0.005, `Stage 2 X jumped: ${stage2FracX}`);
  assert.ok(Math.abs(stage2FracY - 0.30) < 0.005, `Stage 2 Y jumped: ${stage2FracY}`);

  // 3c. Edge case: zoom in then back to committed scale within 140ms -> clears transform without redundant re-render
  const rendersBeforeNoOp = pageRenderCalls;
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: -100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: 100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  win._flushTimers();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(stageEl.classList.contains('is-zooming'), false);
  assert.equal(pageRenderCalls, rendersBeforeNoOp, 'Net-zero zoom gesture must not trigger redundant re-renders');

  // 3d. Edge case: non-Ctrl wheel during 140ms idle immediately commits pending zoom
  const scaleBeforeFlushWheel = viewer.getActiveScale();
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: -100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  assert.equal(stageEl.classList.contains('is-zooming'), true);
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: false, deltaY: 80, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stageEl.classList.contains('is-zooming'), false, 'Non-Ctrl wheel must flush pending zoom immediately');
  assert.ok(viewer.getActiveScale() > scaleBeforeFlushWheel, 'Flushed zoom must commit new scale');

  // 3e. Edge case: goToPage mid-zoom cancels Stage 1 cleanly
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: -100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  assert.equal(stageEl.classList.contains('is-zooming'), true);
  viewer.goToPage(5, true);
  assert.equal(stageEl.classList.contains('is-zooming'), false, 'goToPage mid-zoom must cancel active GPU zoom');
  assert.equal(stageEl.style.transform, '');

  // 3f. Edge case: switching PDFs mid-zoom cancels pending zoom timer immediately before new PDF finishes loading
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: -100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  assert.equal(stageEl.classList.contains('is-zooming'), true);
  assert.ok(win._pendingTimerCount() > 0);
  const prevMockGetDoc = globalThis.__mockGetDocument;
  let resolveNextDoc;
  const nextDoc = new Promise(res => { resolveNextDoc = res; });
  globalThis.__mockGetDocument = () => ({
    promise: nextDoc,
    destroy: async () => {},
  });
  const loadNextPromise = viewer.loadPdf('/tmp/paper_b.pdf');
  assert.equal(stageEl.classList.contains('is-zooming'), false, 'loadPdf must cancel pending GPU zoom immediately');
  assert.equal(win._pendingTimerCount(), 0, 'loadPdf must clear pending zoom timer before async PDF load resolves');
  resolveNextDoc(fakePdfDoc);
  assert.equal(await loadNextPromise, true);
  globalThis.__mockGetDocument = prevMockGetDoc;
  const stageEl2 = scrollEl.querySelector('.pdf-zoom-stage');
  assert.ok(stageEl2, 'New PDF load must mount fresh .pdf-zoom-stage');
  assert.notEqual(stageEl2 === stageEl, true, 'A different file must not inherit same-count page geometry');

  // 3g. Edge case: reduce-motion honors transition: none
  doc.documentElement.classList.add('reduce-motion');
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: 100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  win._flushRaf();
  assert.equal(stageEl2.style.transition, 'none', 'reduce-motion must force transition: none');

  // 3g2. Wave 2: Direction-aware predictive pre-hydration order (pure + live scroll)
  assert.deepEqual(viewerMod.buildPredictivePageOrder(8, 12, 10, 1), [10, 11, 12, 9, 8]);
  assert.deepEqual(viewerMod.buildPredictivePageOrder(8, 12, 10, -1), [10, 9, 8, 11, 12]);
  assert.deepEqual(viewerMod.buildPredictivePageOrder(1, 3, 1, -1), [1, 2, 3]);
  assert.deepEqual(viewerMod.buildPredictivePageOrder(10, 12, 12, 1), [12, 11, 10]);
  assert.deepEqual(viewerMod.buildPredictivePageOrder(7, 14, 10, 1), [10, 11, 12, 9, 13, 8, 14, 7]);

  // Re-wire layout geometry for stageEl2 after paper_b load & verify live direction bias
  const wraps2 = stageEl2.querySelectorAll('.pdf-page-wrap');
  const layoutGeometry2 = () => {
    let y = 0;
    for (const wEl of wraps2) {
      const wh = parseFloat(wEl.style.height) || 842;
      wEl.offsetTop = PAD_Y + y;
      wEl.offsetHeight = wh;
      y += wh + GAP;
    }
    scrollEl.scrollHeight = PAD_Y + y + 86;
  };
  await viewer.setZoom(1.0);
  layoutGeometry2();

  // An instant navigation has no scroll trajectory. Keep the landing screen,
  // including partial sheets, but do not block on distant speculative pages.
  viewer.goToPage(10,true);
  const landing=viewer.getWindowPageOrder(0);
  renderedPageOrder.length=0;
  for (const m of viewer.pages) { m.hydrated=false; m.stale=true; }
  await viewer.ensureVisibleWindowHydrated();
  assert.ok(renderedPageOrder.includes(10));
  assert.ok(renderedPageOrder.every(p=>landing.keepSet.has(p)),
    'Instant jump blocked on offscreen pages: '+renderedPageOrder);
  win._flushRaf();
  await viewer.ensureVisibleWindowHydrated();

  // Scroll DOWN to page 7 -> pages ahead (7, 8, 9) must hydrate before page behind (6)
  for (let p = 1; p <= 12; p++) {
    const m = viewer.getPageMeta(p);
    if (m) { m.hydrated = false; m.stale = true; }
  }
  renderedPageOrder.length = 0;
  scrollEl.scrollTop = 0;
  viewer.lastScrollTop = 0;
  scrollEl.scrollTop = wraps2[6].offsetTop + 10; // page 7 (index 6)
  scrollEl.dispatchEvent({ type: 'scroll' });
  win._flushRaf(); // runs onScroll rAF -> sets scrollDir = +1 & schedules hydrateRaf
  win._flushRaf(); // runs hydrateRaf
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(renderedPageOrder.length >= 4, `Expected >=4 hydrated pages scrolling down, got ${renderedPageOrder}`);
  assert.equal(renderedPageOrder[0], 7);
  assert.ok(renderedPageOrder.indexOf(8) < renderedPageOrder.indexOf(6), `Downward scroll must hydrate p8 before p6: ${renderedPageOrder}`);
  assert.ok(renderedPageOrder.indexOf(9) < renderedPageOrder.indexOf(6), `Downward scroll must hydrate p9 before p6: ${renderedPageOrder}`);

  // Scroll UP to page 5 -> pages ahead upward (5, 4, 3) must hydrate before page behind (6)
  for (let p = 1; p <= 12; p++) {
    const m = viewer.getPageMeta(p);
    if (m) { m.hydrated = false; m.stale = true; }
  }
  renderedPageOrder.length = 0;
  scrollEl.scrollTop = wraps2[4].offsetTop + 10; // page 5 (index 4), < page 7 scrollTop -> dir = -1
  scrollEl.dispatchEvent({ type: 'scroll' });
  win._flushRaf(); // runs onScroll rAF -> sets scrollDir = -1 & schedules hydrateRaf
  win._flushRaf(); // runs hydrateRaf
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(renderedPageOrder.length >= 4, `Expected >=4 hydrated pages scrolling up, got ${renderedPageOrder}`);
  assert.equal(renderedPageOrder[0], 5);
  assert.ok(renderedPageOrder.indexOf(4) < renderedPageOrder.indexOf(6), `Upward scroll must hydrate p4 before p6: ${renderedPageOrder}`);
  assert.ok(renderedPageOrder.indexOf(3) < renderedPageOrder.indexOf(6), `Upward scroll must hydrate p3 before p6: ${renderedPageOrder}`);

  // 3g3. Wave 2: High-Zoom GPU Canvas Pixel Budget Cap (MAX_PAGE_CANVAS_PIXELS = 6_500_000)
  assert.equal(viewerMod.MAX_PAGE_CANVAS_PIXELS, 6_500_000);
  assert.equal(viewerMod.computeCappedRenderDpr(595, 842, 2), 2, '100% A4 @ 2x must stay full Retina 2x');
  assert.equal(viewerMod.computeCappedRenderDpr(893, 1263, 2), 2, '150% A4 @ 2x must stay full Retina 2x');
  const dpr250 = viewerMod.computeCappedRenderDpr(1488, 2105, 2);
  assert.ok(dpr250 < 2 && dpr250 > 1.3, `250% A4 @ 2x should clamp cleanly: ${dpr250}`);
  assert.ok(Math.floor(1488 * dpr250) * Math.floor(2105 * dpr250) <= 6_500_000);
  const dpr350 = viewerMod.computeCappedRenderDpr(2083, 2947, 3);
  assert.ok(Math.floor(2083 * dpr350) * Math.floor(2947 * dpr350) <= 6_500_000);

  // Live hydratePage at 350% zoom on a 2x HiDPI display must cap canvas pixels <= 6_500_000
  win.devicePixelRatio = 2;
  const retired = viewer.getPageMeta(viewer.getCurrentPageNumber() || 1).canvas;
  const completed = new Set();
  const renderOffscreen = viewer.renderPageToOffscreen;
  viewer.renderPageToOffscreen = async (...args) => {
    const canvas = await renderOffscreen.apply(viewer, args);
    completed.add(canvas);
    return canvas;
  };
  await viewer.setZoom(3.5);
  layoutGeometry2();
  await viewer.ensureVisibleWindowHydrated();
  const hiZoomMeta = viewer.getPageMeta(viewer.getCurrentPageNumber() || 1);
  assert.ok(hiZoomMeta && hiZoomMeta.canvas.width > 0 && hiZoomMeta.canvas.height > 0);
  viewer.renderPageToOffscreen = renderOffscreen;
  assert.ok(completed.has(hiZoomMeta.canvas), 'Display the completed PDF canvas without copying it');
  {
    const paint = viewer.paintPage;
    const token = viewer.renderToken;
    let starts = 0;
    viewer.paintPage = async () => { starts++; };
    try {
      const a = viewer.hydratePage(viewer.doc, hiZoomMeta, token);
      const b = viewer.hydratePage(viewer.doc, hiZoomMeta, token);
      assert.equal(a,b,'SyncTeX and viewport should await one raster');
      await Promise.all([a,b]);
      assert.equal(starts,1);
      assert.equal(viewer.inFlight.has(hiZoomMeta),false);
      const far = viewer.pages.find(p=>!viewer.getWindowPageOrder(1).keepSet.has(p.pageNum));
      assert.ok(far);
      const saved = hiZoomMeta.canvas;
      far.hydrated=true; far.canvas.width=18; far.canvas.height=17;
      viewer.evictFarPages(viewer.getWindowPageOrder(1).keepSet,true);
      assert.equal(far.canvas.width,0);
      assert.equal(far.hydrated,false);
      assert.ok(saved===hiZoomMeta.canvas && saved.width && saved.height);
    } finally { viewer.paintPage=paint; }
  }
  assert.ok(!retired.width && !retired.height, 'Release the replaced page backing store');
  const hiZoomPixels = hiZoomMeta.canvas.width * hiZoomMeta.canvas.height;
  assert.ok(hiZoomPixels <= 6_500_000, `High-zoom backing pixels exceeded budget: ${hiZoomPixels}`);
  assert.ok(hiZoomPixels >= 5_500_000, `High-zoom backing pixels over-clamped: ${hiZoomPixels}`);
  assert.equal(hiZoomMeta.canvas.style.width, `${Math.round(595 * 3.5)}px`);
  assert.equal(hiZoomMeta.canvas.style.height, `${Math.round(842 * 3.5)}px`);

  // Standalone renderPdfPageToCanvas helper must also obey the pixel budget cap
  const standaloneCanvas = await viewerMod.renderPdfPageToCanvas(await fakePdfDoc.getPage(1), 3.5);
  assert.ok(standaloneCanvas.width * standaloneCanvas.height <= 6_500_000, 'renderPdfPageToCanvas must enforce pixel budget cap');
  win.devicePixelRatio = 1;

  // 3g4. Wave 2: clear() cancels pending HUD timer and hides HUD immediately
  win._flushTimers();
  assert.equal(container.querySelector('.pdf-zoom-hud')?.classList.contains('visible'), false);
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: 100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  assert.equal(container.querySelector('.pdf-zoom-hud')?.classList.contains('visible'), true);
  win._flushTimers(); // commits Stage 2 -> arms 480ms HUD fade timer
  assert.equal(container.querySelector('.pdf-zoom-hud')?.classList.contains('visible'), true);
  assert.deepEqual(win._pendingTimers(), [{ ms: viewerMod.PDF_ZOOM_HUD_FADE_MS }]);
  viewer.clear('<img src=x onerror=alert(1)>');
  assert.equal(container.querySelector('.pdf-zoom-hud')?.classList.contains('visible'), false, 'clear() must hide HUD immediately');
  assert.equal(win._pendingTimerCount(), 0, 'clear() must cancel pending HUD fade timer');
  assert.equal(scrollEl.querySelector('img'), null, 'clear(emptyMessage) must escape HTML via textContent (no raw img injection)');
  assert.equal(scrollEl.querySelector('.pdf-empty')?.children[0]?.textContent, '<img src=x onerror=alert(1)>');

  // Re-load once to test destroy() cleanup with active HUD + zoom + scroll rAF
  await viewer.loadPdf('/tmp/paper_c.pdf');
  const stageEl3 = scrollEl.querySelector('.pdf-zoom-stage');
  scrollEl.dispatchEvent({
    type: 'wheel', ctrlKey: true, deltaY: 100, deltaMode: 0,
    clientX: anchorClientX, clientY: anchorClientY, preventDefault() {},
  });
  assert.equal(container.querySelector('.pdf-zoom-hud')?.classList.contains('visible'), true);

  // 3h. Edge case: destroy() mid-zoom + active HUD + pending scroll rAF cancels all timers & rAFs cleanly
  scrollEl.dispatchEvent({ type: 'scroll' });
  assert.ok(win._pendingTimerCount() > 0 || win._pendingRafCount() > 0);
  const canvases = stageEl3.querySelectorAll('canvas');
  viewer.destroy();
  assert.equal(scrollEl.children.length, 0, 'destroy() must detach the PDF pages');
  assert.ok(canvases.length && canvases.every(c => !c.width && !c.height), 'destroy() must release canvas backing stores');
  assert.equal(win._pendingTimerCount(), 0, 'destroy() must clear pending zoom commit & HUD timers');
  assert.equal(win._pendingRafCount(), 0, 'destroy() must cancel pending scroll/zoom/hydrate rAFs');
  assert.equal(stageEl3.classList.contains('is-zooming'), false);
  assert.equal(stageEl3.style.transform, '');
  assert.equal(container.querySelector('.pdf-zoom-hud'), null, 'destroy() must remove .pdf-zoom-hud element');
}

// ---------------------------------------------------------------------------
// Test 5: Wave 3 Smart Multi-Cite Merging & Candidate Snippet Preview
// ---------------------------------------------------------------------------
async function testWave3PointToCite() {
  const citeMod = await loadTsModule('src/pdf/pointToCite.ts');
  const uiMod = await loadTsModule('src/pdf/pointToCiteUi.ts');
  const {
    buildCiteInsertion,
    applyCiteInsertionToText,
    resolveLabelsAtSourceLine,
    parseAuxLabels,
    sanitizePreviewSnippet,
  } = citeMod;

  const applyAt = (docWithPipe, key, kind = 'other', hasCleveref = false) => {
    const pos = docWithPipe.indexOf('|');
    assert.ok(pos >= 0, 'Test helper expects | cursor marker');
    const text = docWithPipe.slice(0, pos) + docWithPipe.slice(pos + 1);
    const ins = buildCiteInsertion({
      key,
      kind,
      hasCleveref,
      textBeforeCursor: text.slice(0, pos),
      textAfterCursor: text.slice(pos),
    });
    const next = applyCiteInsertionToText(text, pos, ins);
    return {
      ins,
      result: next.text.slice(0, next.cursorPos) + '|' + next.text.slice(next.cursorPos),
    };
  };

  // Multi-cite adjacent & interior merging
  {
    const r1 = applyAt('See \\cite{a}|', 'b');
    assert.equal(r1.result, 'See \\cite{a, b}|');
    assert.equal(r1.ins.merged, true);
    assert.equal(r1.ins.duplicate, false);

    const r2 = applyAt(r1.result, 'c');
    assert.equal(r2.result, 'See \\cite{a, b, c}|');

    const dup = applyAt(r2.result, 'b');
    assert.equal(dup.ins.duplicate, true);
    assert.equal(dup.result, 'See \\cite{a, b, c}|');
  }

  // natbib \citep with optional bracket argument
  assert.equal(applyAt('By \\citep[Thm.~1]{smith2024}|', 'jones2025').result, 'By \\citep[Thm.~1]{smith2024, jones2025}|');

  // Preserve compact comma style if already used inside \cite
  assert.equal(applyAt('\\cite{a,b}|', 'c').result, '\\cite{a,b,c}|');

  // Interior cursor positions inside \cite{...}
  assert.equal(applyAt('\\cite{a|}', 'b').result, '\\cite{a, b|}');
  assert.equal(applyAt('\\cite{|a}', 'b').result, '\\cite{b, |a}');
  assert.equal(applyAt('\\cite{smi|th2024}', 'jones2025').result, '\\cite{smith2024, jones2025|}');
  assert.equal(applyAt('\\cite{a|, b}', 'b').ins.duplicate, true);
  assert.equal(applyAt('\\cite{|}', 'a').result, '\\cite{a|}');

  // cleveref \cref merges with compact `,` (no spaces) and blocks duplicates
  {
    const c1 = applyAt('By \\cref{thm:1}|', 'thm:2', 'theorem', true);
    assert.equal(c1.result, 'By \\cref{thm:1,thm:2}|');
    assert.equal(c1.ins.merged, true);
    assert.equal(applyAt('By \\cref{thm:1|}', 'thm:2', 'theorem', true).result, 'By \\cref{thm:1,thm:2|}');
    assert.equal(applyAt(c1.result, 'thm:1', 'theorem', true).ins.duplicate, true);
  }

  // amsmath \eqref stays properly paired `\eqref{a}, \eqref{b}` (never `\eqref{a, b}`)
  {
    const e1 = applyAt('From \\eqref{eq:1}|', 'eq:2', 'equation');
    assert.equal(e1.result, 'From \\eqref{eq:1}, \\eqref{eq:2}|');
    assert.equal(e1.ins.merged, true);
    assert.equal(applyAt(e1.result, 'eq:1', 'equation').ins.duplicate, true);
    assert.equal(applyAt('From \\eqref{eq:1|}', 'eq:2', 'equation').result, 'From \\eqref{eq:1}, \\eqref{eq:2}|');
    assert.equal(applyAt('From \\eqref{eq:1}, \\eqref{eq:2|}', 'eq:1', 'equation').ins.duplicate, true);
    assert.equal(applyAt('From \\eqref{|}', 'eq:1', 'equation').result, 'From \\eqref{eq:1|}');
    assert.equal(applyAt('From \\eqref{eq:1}|', 'thm:1', 'theorem', true).result, 'From \\eqref{eq:1}, \\cref{thm:1}|');
  }

  // Escaped double backslash before cite is NOT a LaTeX command
  {
    const esc = applyAt('\\\\cite{a}|', 'eq:1', 'equation');
    assert.equal(esc.ins.merged, false);
    assert.equal(esc.result, '\\\\cite{a}\\eqref{eq:1}|');
  }

  // Candidate preview snippet extraction on multi-row align, theorem, figure, section
  const sampleTex = [
    '\\section{Spectral Estimates}\\label{sec:spec}',
    '\\begin{theorem}[Spectral Gap]\\label{thm:gap}',
    'Every regular graph satisfies $\\lambda_2 \\le 2\\sqrt{d-1}$.',
    '\\end{theorem}',
    '\\begin{align}',
    '\\det(I - uA + u^2(D-I)) &= (1 - u^2)^{m-n} \\label{eq:ihara} \\\\',
    '\\mathrm{Tr}(A^k) &= \\sum_{i=1}^n \\lambda_i^k \\label{eq:trace}',
    '\\end{align}',
    '\\begin{figure}[htbp]',
    '\\caption{Phase portrait of eigenvalues}',
    '\\label{fig:phase}',
    '\\end{figure}',
  ].join('\n');

  const auxMap = parseAuxLabels([
    '\\newlabel{sec:spec}{{1}{1}{Spectral Estimates}{section.1}{}}',
    '\\newlabel{thm:gap}{{1}{1}{Spectral Gap}{theorem.1}{}}',
    '\\newlabel{eq:ihara}{{1}{1}{}{equation.1}{}}',
    '\\newlabel{eq:trace}{{2}{1}{}{equation.2}{}}',
    '\\newlabel{fig:phase}{{1}{1}{Phase portrait of eigenvalues}{figure.1}{}}',
  ]);

  // Clicking on \begin{align} line (line 5) yields both equation candidates with distinct snippets!
  const alignCands = resolveLabelsAtSourceLine({ sourceText: sampleTex, filePath: 'main.tex', lineNumber: 5, auxMap });
  assert.equal(alignCands.length, 2);
  assert.ok(alignCands[0].previewText?.includes('\\det(I - uA'), `Expected eq:ihara snippet, got: ${alignCands[0].previewText}`);
  assert.ok(alignCands[1].previewText?.includes('\\mathrm{Tr}(A^k)'), `Expected eq:trace snippet, got: ${alignCands[1].previewText}`);

  const thmCands = resolveLabelsAtSourceLine({ sourceText: sampleTex, filePath: 'main.tex', lineNumber: 3, auxMap });
  assert.equal(thmCands[0].previewText, 'Spectral Gap');

  const figCands = resolveLabelsAtSourceLine({ sourceText: sampleTex, filePath: 'main.tex', lineNumber: 10, auxMap });
  assert.equal(figCands[0].previewText, 'Phase portrait of eigenvalues');

  const secCands = resolveLabelsAtSourceLine({ sourceText: sampleTex, filePath: 'main.tex', lineNumber: 1, auxMap });
  assert.equal(secCands[0].previewText, 'Spectral Estimates');

  assert.ok(sanitizePreviewSnippet('a'.repeat(80), 20).endsWith('…'));

  // Candidate picker DOM renders .has-snippet + .pdf-cite-picker-snippet safely via textContent
  const { win, doc } = createFakeEnvironment();
  globalThis.window = win;
  globalThis.document = doc;
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  let picked = null;
  uiMod.showCiteCandidatePicker(host, 200, 200, alignCands, 'zh', (c) => { picked = c; });
  const items = host.querySelectorAll('.pdf-cite-picker-item');
  assert.equal(items.length, 2);
  assert.equal(items[0].classList.contains('has-snippet'), true);
  const snip0 = items[0].querySelector('.pdf-cite-picker-snippet');
  assert.ok(snip0, 'Picker item must render .pdf-cite-picker-snippet');
  assert.equal(snip0.dataset.kind, 'equation');
  assert.equal(snip0.textContent, alignCands[0].previewText);
  // Press '2' to pick second candidate cleanly
  win.dispatchEvent({ type: 'keydown', key: '2', preventDefault() {}, stopPropagation() {} });
  assert.equal(picked?.key, 'eq:trace');
  assert.equal(host.querySelector('.pdf-cite-picker'), null, 'Picker must close after selection');
}

// ---------------------------------------------------------------------------
// Test 6: Wave 3 PDF Link Hover Preview (140ms intent, Esc dismiss, Pin to sidebar)
// ---------------------------------------------------------------------------
async function testWave3LinkPreview() {
  const lpMod = await loadTsModule('src/pdf/pdfLinkPreview.ts');
  assert.equal(lpMod.PDF_LINK_HOVER_INTENT_MS, 140);

  const { win, doc } = createFakeEnvironment();
  globalThis.window = win;
  globalThis.document = doc;

  const host = doc.createElement('div');
  host.classList.add('emb-pdf-stage');
  doc.body.appendChild(host);

  const anchor = doc.createElement('a');
  anchor._rect = { left: 160, top: 240, right: 200, bottom: 256, width: 40, height: 16 };
  host.appendChild(anchor);

  const fakeDoc = {
    numPages: 3,
    async getDestination(name) {
      return name === 'equation.1' ? [0, { name: 'XYZ' }, 72, 600, null] : null;
    },
    async getPageIndex() { return 0; },
  };
  const fakePage = {
    getViewport({ scale }) { return { width: 300 * scale, height: 400 * scale }; },
    render({ canvas }) {
      // Paint dark ink band near anchor y so content-aware crop succeeds
      const w = canvas.width, h = canvas.height;
      const px = new Uint8ClampedArray(w * h * 4).fill(255);
      for (let y = 10; y < Math.min(h - 4, 48); y++) {
        for (let x = 20; x < Math.min(w - 20, 220); x++) {
          const i = (y * w + x) * 4;
          px[i] = 20; px[i + 1] = 20; px[i + 2] = 20; px[i + 3] = 255;
        }
      }
      canvas._pixels = px;
      return { promise: Promise.resolve(), cancel() {} };
    },
  };

  let pinnedReq = null;
  let jumpedDest = null;
  const pop = new lpMod.PdfLinkHoverPopover(host, {
    getLang: () => 'zh',
    getDoc: () => fakeDoc,
    getPage: async () => fakePage,
    getScale: () => 1.0,
    onJumpDest: (d) => { jumpedDest = d; },
    onPinDest: (req) => { pinnedReq = req; },
  });

  // 140ms hover-intent delay + cancel on early leave
  pop.scheduleShow(anchor, 'equation.1');
  assert.deepEqual(win._pendingTimers(), [{ ms: 140 }], 'Hover preview must use 140ms intent delay');
  pop.scheduleHide();
  // Hover timer cleared; hide timer armed (150ms), popover still hidden
  assert.equal(pop.isVisible(), false);

  // Trigger show and verify Esc dismisses immediately and swallows Esc
  const shown = await pop.showForDest(anchor, 'equation.1');
  assert.equal(shown, true);
  assert.equal(pop.isVisible(), true);
  const pinBtn = host.querySelector('.pdf-lp-pin');
  assert.ok(pinBtn && !pinBtn.hidden, 'Pin button must be visible when onPinDest is wired');
  assert.equal(pinBtn.textContent, '固定');

  let escPrevented = false, escStopped = false;
  win.dispatchEvent({
    type: 'keydown', key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(pop.isVisible(), false, 'Esc must dismiss visible link preview immediately');
  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);

  // Destination lookup runs before PDF.js exposes a cancellable render task.
  const duringLookup = pop.showForDest(anchor, 'equation.1');
  win.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(await duringLookup, false, 'Esc during destination lookup must not reopen the card');
  const leaving = pop.showForDest(anchor, 'equation.1');
  pop.scheduleHide();
  assert.equal(await leaving, false, 'Pointer exit cancels pending work before the grace period');
  assert.equal(pop.isVisible(), false);
  const oldLayer = doc.createElement('div');
  oldLayer.className = 'pdf-link-layer';
  host.appendChild(oldLayer);
  const staleLayer = await lpMod.mountPdfLinkLayer({
    doc: fakeDoc, wrap: host, page: { async getAnnotations() { return []; } },
    scale: 1, popover: pop, isCurrent: () => false,
  });
  assert.equal(staleLayer, null);
  assert.ok(oldLayer.isConnected, 'A late response must leave the newer link layer intact');

  // Show again and click Pin to sidebar
  await pop.showForDest(anchor, 'equation.1');
  assert.equal(pop.isVisible(), true);
  pinBtn.onclick();
  assert.equal(pop.isVisible(), false, 'Pinning must close hover preview');
  assert.ok(pinnedReq, 'Clicking Pin must invoke onPinDest');
  assert.equal(pinnedReq.dest.pageNum, 1);
  assert.equal(pinnedReq.dest.kind, 'equation');
  assert.ok(pinnedReq.previewWidth > 0 && pinnedReq.previewHeight > 0);
  assert.equal(jumpedDest, null);

  // Popover without onPinDest must keep .pdf-lp-pin hidden
  const hostNoPin = doc.createElement('div');
  doc.body.appendChild(hostNoPin);
  const popNoPin = new lpMod.PdfLinkHoverPopover(hostNoPin, {
    getLang: () => 'en',
    getDoc: () => fakeDoc,
    getPage: async () => fakePage,
    getScale: () => 1.0,
    onJumpDest: () => {},
  });
  await popNoPin.showForDest(anchor, 'equation.1');
  assert.equal(hostNoPin.querySelector('.pdf-lp-pin').hidden, true, 'Pin button must hide when onPinDest is omitted');

  // destroy() removes keydown listeners cleanly
  const listenersBefore = win.winListeners.get('keydown')?.size || 0;
  pop.destroy();
  popNoPin.destroy();
  const listenersAfter = win.winListeners.get('keydown')?.size || 0;
  assert.equal(listenersAfter, Math.max(0, listenersBefore - 2), 'destroy() must remove window keydown listeners');
}

// ---------------------------------------------------------------------------
// Test 4: Static Hard Invariants Check
// ---------------------------------------------------------------------------
function testHardInvariants() {
  const viewerSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pdfViewer.ts'), 'utf8');
  const stageSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pdfOpticalStage.ts'), 'utf8');
  const workerSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/opticalDiffWorker.ts'), 'utf8');
  const citeSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pointToCite.ts'), 'utf8');
  const citeUiSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pointToCiteUi.ts'), 'utf8');
  const linkSrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pdfLinkPreview.ts'), 'utf8');

  const compatibilitySrc = fs.readFileSync(path.join(ROOT, 'src/pdf/pdfCompatibility.ts'), 'utf8');
  assert.ok(compatibilitySrc.includes('useSystemFonts: false'), 'Must preserve useSystemFonts: false');
  assert.ok(viewerSrc.includes('MAX_HYDRATED_PAGES = getMaxHydratedPdfPages()'), 'Must preserve MAX_HYDRATED_PAGES');
  assert.ok(viewerSrc.includes("new Worker(new URL('./opticalDiffWorker.ts', import.meta.url), { type: 'module' })") ||
            stageSrc.includes("new Worker(new URL('./opticalDiffWorker.ts', import.meta.url), { type: 'module' })"),
            'Must instantiate module Web Worker via import.meta.url');
  for (const [name, src] of [
    ['pdfViewer.ts', viewerSrc],
    ['pdfOpticalStage.ts', stageSrc],
    ['opticalDiffWorker.ts', workerSrc],
    ['pointToCite.ts', citeSrc],
    ['pointToCiteUi.ts', citeUiSrc],
    ['pdfLinkPreview.ts', linkSrc],
  ]) {
    assert.ok(!src.includes('。'), `Zero Chinese periods allowed in ${name}`);
  }
}

async function main() {
  await testOpticalWorkerAndStage();
  await testPdfViewerLifecycle();
  await testWave3PointToCite();
  await testWave3LinkPreview();
  testHardInvariants();
  console.log('PASS test_pdf_perf_v21: worker onion parity + 2-stage zoom + HUD(480ms) + predictive hydration + 6.5M cap + multi-cite merge + picker snippets + link preview (140ms/Esc/pin)');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
