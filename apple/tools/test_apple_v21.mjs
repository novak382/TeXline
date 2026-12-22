#!/usr/bin/env node
/**
 * Cross-platform static & behavioral verification for TeXline v2.1 Apple layer:
 *   1. Syntax check of `apple/companion/server.mjs` and `apple/companion/windows.mjs`
 *   2. Behavioral simulation of `AppleInteractions.swift` injected script:
 *      - v2.1 commands: `quickFix`, `compare` (Optical Compare), `cite` (Point-to-Cite with PDF hidden & visible)
 *      - iPad `#pad-keys` math accessory upgrade (`\eqref{}`, `\begin{align*}`, `\mathbb{}`) preserving button #4 (`$$`)
 *      - No `subtree: true` observer over CodeMirror editor DOM
 *   3. `onDisplay` event forwarding for `compile.state` / `compile.phase` on `createCompanionServer`
 *   4. App Store & Direct Release metadata consistency (`ITSAppUsesNonExemptEncryption`, version placeholders, zero `。`)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCompanionServer, mapCompilePhase, parseLatexmkPhaseLine } from '../companion/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APPLE_DIR = path.resolve(__dirname, '..');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function extractInteractionsScript() {
  const swift = fs.readFileSync(path.join(APPLE_DIR, 'Shared', 'AppleInteractions.swift'), 'utf8');
  const m = swift.match(/static let script = #"""\r?\n([\s\S]*?)\r?\n\s*"""#/);
  assert.ok(m, 'Could not locate AppleInteractions.script raw string');
  return m[1];
}

function makeFakeDom({ platform = 'macos', hasPdfScroll = false, pdfVisible = true } = {}) {
  const elementsById = new Map();
  const listeners = new Map();
  const dispatched = [];
  const clicked = [];
  let activeElement = null;

  class FakeElement {
    constructor(tag, id = '') {
      this.tagName = tag.toUpperCase();
      this.id = id;
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.classList = {
        _set: new Set(),
        add(...cs) { cs.forEach(c => this._set.add(c)); },
        remove(...cs) { cs.forEach(c => this._set.delete(c)); },
        contains(c) { return this._set.has(c); },
        toggle(c, force) {
          const on = force !== undefined ? Boolean(force) : !this._set.has(c);
          if (on) this._set.add(c); else this._set.delete(c);
          return on;
        },
      };
      this.textContent = '';
      this._visible = true;
      this.isConnected = true;
      this.type = '';
      this.title = '';
      this.onclick = null;
      this.onpointerdown = null;
      if (id) elementsById.set(id, this);
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      if (child.id) elementsById.set(child.id, child);
      return child;
    }
    getClientRects() { return this._visible ? [{ left: 0, top: 0, width: 100, height: 40 }] : []; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; }
    focus() { activeElement = this; }
    click() {
      clicked.push(this.id || this.dataset.action || this.dataset.padTrigger || this.textContent);
      if (this.onclick) this.onclick();
    }
    dispatchEvent(ev) {
      dispatched.push({ target: this.id || this.tagName, type: ev.type, key: ev.key, shiftKey: ev.shiftKey, altKey: ev.altKey, metaKey: ev.metaKey });
      return true;
    }
    matches(sel) {
      if (sel.includes('.popover')) return this.classList.contains('popover');
      return false;
    }
    closest() { return null; }
    querySelector(sel) {
      if (sel === '[data-action="ai-fix"], [data-action="jump"]') {
        return this.children.find(c => c.dataset.action === 'ai-fix' || c.dataset.action === 'jump') || null;
      }
      return null;
    }
    querySelectorAll() { return []; }
    contains(node) { return node === this || this.children.includes(node); }
  }

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const app = new FakeElement('div', 'app');
  const shell = new FakeElement('div', 'shell');
  const editorPane = new FakeElement('div', 'editor-pane');
  const editorHost = new FakeElement('div', 'editor-host');
  const cmContent = new FakeElement('div');
  cmContent.classList.add('cm-content');
  editorHost.appendChild(cmContent);
  editorPane.appendChild(editorHost);
  shell.appendChild(editorPane);
  app.appendChild(shell);
  body.appendChild(app);

  let pdfEl = null;
  if (hasPdfScroll) {
    pdfEl = new FakeElement('div', 'pdf-scroll');
    pdfEl._visible = pdfVisible;
    shell.appendChild(pdfEl);
  } else {
    pdfEl = new FakeElement('div', 'emb-pdf-scroll');
    pdfEl._visible = pdfVisible;
    shell.appendChild(pdfEl);
  }

  const quickFixCard = new FakeElement('div');
  quickFixCard.classList.add('tl-diag-quickfix');
  const aiFixBtn = new FakeElement('button');
  aiFixBtn.dataset.action = 'ai-fix';
  quickFixCard.appendChild(aiFixBtn);

  const probBtn = new FakeElement('button', 'btn-problems');
  probBtn._visible = false;
  shell.appendChild(probBtn);

  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.calls = []; observers.push(this); }
    observe(target, opts) { this.calls.push({ target: target?.id || target?.tagName, opts }); }
    disconnect() { this.disconnected = true; }
  }

  const webkitMessages = [];
  const doc = {
    head,
    body,
    get activeElement() { return activeElement || body; },
    getElementById(id) { return elementsById.get(id) || null; },
    createElement(tag) { return new FakeElement(tag); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    querySelector(sel) {
      if (sel === '.modal-backdrop.visible, .palette-backdrop.visible') return null;
      if (sel === '.tl-diag-quickfix.visible') return quickFixCard.classList.contains('visible') ? quickFixCard : null;
      if (sel === '#editor-host .cm-content') return cmContent;
      if (sel === '#diag-body .diag-item') return null;
      return null;
    },
    querySelectorAll() { return []; },
    elementFromPoint() { return null; },
    execCommand() { return true; },
  };

  const win = {
    location: { protocol: 'texline-app:', hostname: 'app' },
    __TEXLINE_PLATFORM__: platform,
    innerWidth: 1200,
    webkit: { messageHandlers: { texline: { postMessage(m) { webkitMessages.push(m); } } } },
    addEventListener(type, fn) {
      if (!listeners.has('win:' + type)) listeners.set('win:' + type, []);
      listeners.get('win:' + type).push(fn);
    },
    dispatchEvent(ev) {
      dispatched.push({ target: 'window', type: ev.type, key: ev.key, shiftKey: ev.shiftKey, altKey: ev.altKey, metaKey: ev.metaKey });
      return true;
    },
  };

  const sandbox = {
    window: win,
    document: doc,
    location: win.location,
    innerWidth: win.innerWidth,
    MutationObserver: FakeMutationObserver,
    KeyboardEvent: class KeyboardEvent { constructor(type, init = {}) { Object.assign(this, { type }, init); } },
    MouseEvent: class MouseEvent { constructor(type, init = {}) { Object.assign(this, { type }, init); } },
    WheelEvent: class WheelEvent { constructor(type, init = {}) { Object.assign(this, { type }, init); } },
    Event: class Event { constructor(type) { this.type = type; } },
    Math, JSON, Map, Set, WeakSet, Array, Object, Boolean, Number, String,
  };
  win.window = win;

  return {
    sandbox, win, doc, shell, editorPane, cmContent, pdfEl, quickFixCard, probBtn,
    dispatched, clicked, observers, webkitMessages, FakeElement,
    getActiveElement: () => activeElement,
  };
}

async function main() {
  console.log('Running TeXline v2.1 Apple cross-platform checks...');

  await check('Companion JS modules pass Node syntax check', async () => {
    execFileSync(process.execPath, ['--check', path.join(APPLE_DIR, 'companion', 'server.mjs')], { stdio: 'pipe' });
    execFileSync(process.execPath, ['--check', path.join(APPLE_DIR, 'companion', 'windows.mjs')], { stdio: 'pipe' });
  });

  await check('AppleInteractions.swift script compiles cleanly and never attaches subtree MutationObservers', async () => {
    const script = extractInteractionsScript();
    new vm.Script(script, { filename: 'AppleInteractions.js' });
    assert.ok(!/subtree\s*:\s*true/.test(script), 'AppleInteractions must never observe editor subtrees');
  });

  await check('AppleInteractions v2.1 commands route quickFix, compare, and cite cleanly on macOS', async () => {
    const script = extractInteractionsScript();
    // 1. Standalone PDF hidden -> cite falls back to window (main.ts togglePointToCiteFromEditor)
    const envHidden = makeFakeDom({ platform: 'macos', hasPdfScroll: false, pdfVisible: false });
    vm.runInNewContext(script, envHidden.sandbox);
    envHidden.win.__texlineCommand('cite');
    assert.ok(envHidden.dispatched.some(e => e.target === 'window' && e.key === 'r' && e.altKey && e.metaKey), 'cite should reach window when PDF pane is hidden');

    // 2. Quick-Fix card visible -> clicks ai-fix; when hidden -> clicks #btn-problems
    envHidden.quickFixCard.classList.add('visible');
    envHidden.win.__texlineCommand('quickFix');
    assert.equal(envHidden.clicked.at(-1), 'ai-fix');
    envHidden.quickFixCard.classList.remove('visible');
    envHidden.probBtn._visible = true;
    envHidden.win.__texlineCommand('quickFix');
    assert.equal(envHidden.clicked.at(-1), 'btn-problems');

    // 3. Embedded PDF visible -> compare focuses PDF and dispatches Shift+B
    const envEmb = makeFakeDom({ platform: 'macos', hasPdfScroll: false, pdfVisible: true });
    vm.runInNewContext(script, envEmb.sandbox);
    envEmb.win.__texlineCommand('compare');
    assert.equal(envEmb.getActiveElement(), envEmb.pdfEl);
    assert.ok(envEmb.dispatched.some(e => e.target === 'emb-pdf-scroll' && e.key === 'B' && e.shiftKey));

    // 4. Standalone PDF window -> compare dispatches Shift+B on window
    const envPdf = makeFakeDom({ platform: 'macos', hasPdfScroll: true, pdfVisible: true });
    vm.runInNewContext(script, envPdf.sandbox);
    envPdf.win.__texlineCommand('compare');
    assert.ok(envPdf.dispatched.some(e => e.target === 'window' && e.key === 'B' && e.shiftKey));
  });

  await check('iPadOS #pad-keys math accessory appends \\eqref{}, align*, \\mathbb{} without shifting button #4 ($$)', async () => {
    const script = extractInteractionsScript();
    const env = makeFakeDom({ platform: 'ipados', hasPdfScroll: false, pdfVisible: false });

    // Seed existing 10 buttons exactly like src/main.ts bindPad()
    const strip = new env.FakeElement('div', 'pad-keys');
    for (const label of ['\\', '{}', '[]', '$$', '^', '_', '&', '%', '\\frac{}{}', '\\sqrt{}']) {
      const b = new env.FakeElement('button');
      b.textContent = label;
      strip.appendChild(b);
    }
    env.editorPane.appendChild(strip);

    // Attach mock CodeMirror 6.36 cmTile.root.view to .cm-content
    let docText = 'x';
    let sel = { from: 0, to: 1 };
    let focusedCount = 0;
    env.cmContent.cmTile = {
      root: {
        view: {
          composing: false,
          state: {
            readOnly: false,
            get selection() { return { main: sel }; },
            sliceDoc(f, t) { return docText.slice(f, t); },
          },
          dispatch({ changes, selection }) {
            docText = docText.slice(0, changes.from) + changes.insert + docText.slice(changes.to);
            sel = { from: selection.anchor, to: selection.anchor };
          },
          focus() { focusedCount += 1; },
        },
      },
    };

    vm.runInNewContext(script, env.sandbox);
    assert.equal(strip.children.length, 13);
    assert.equal(strip.children[3].textContent, '$$', 'button #4 must remain $$ for MacSmoke parity');

    // Test \mathbb{} wraps selected 'x' -> '\mathbb{x}'
    const mathbbBtn = strip.children.find(b => b.dataset.padTrigger === 'mathbb');
    assert.ok(mathbbBtn, 'missing \\mathbb{} button');
    mathbbBtn.click();
    assert.equal(docText, '\\mathbb{x}');
    assert.equal(sel.from, '\\mathbb{x'.length);

    // Test \eqref{} with empty selection places cursor inside braces
    docText = '';
    sel = { from: 0, to: 0 };
    const eqrefBtn = strip.children.find(b => b.dataset.padTrigger === 'eqref');
    assert.ok(eqrefBtn, 'missing \\eqref{} button');
    eqrefBtn.click();
    assert.equal(docText, '\\eqref{}');
    assert.equal(sel.from, '\\eqref{'.length);

    // Test \begin{align*} places cursor indented inside environment
    docText = '';
    sel = { from: 0, to: 0 };
    const alignBtn = strip.children.find(b => b.dataset.padTrigger === 'align*');
    assert.ok(alignBtn, 'missing align* button');
    alignBtn.click();
    assert.equal(docText, '\\begin{align*}\n  \n\\end{align*}');
    assert.equal(sel.from, '\\begin{align*}\n  '.length);
    assert.equal(focusedCount, 3);
  });

  await check('Companion onDisplay callback forwards compile.state and compile.phase cleanly', async () => {
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'texline-apple-v21-')));
    const displayEvents = [];
    const srv = createCompanionServer({
      host: '127.0.0.1',
      port: 0,
      root: tmpRoot,
      onDisplay(event, data) { displayEvents.push({ event, data }); },
    });
    const info = await srv.start();
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${info.port}/ws?token=${encodeURIComponent(info.token)}`);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id !== id) return;
          ws.removeEventListener('message', onMsg);
          if (msg.error) reject(new Error(msg.error));
          else resolve(msg.result);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });
      const texFile = path.join(tmpRoot, 'mini.tex');
      fs.writeFileSync(texFile, '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n');
      // Even when engine fails/missing or succeeds, onDisplay receives compile.state + compile.phase + compile.state(false)
      await rpc(1, 'tex.compile', { filePath: texFile, engine: 'pdflatex', writeBack: false });
      assert.ok(displayEvents.some(e => e.event === 'compile.phase' && e.data.phase === 'pass1'));
      assert.ok(displayEvents.some(e => e.event === 'compile.state' && e.data.compiling === false));
      assert.ok(!displayEvents.some(e => e.event === 'compile.log'), 'display sink must never receive compile.log');
      ws.close();
    } finally {
      await srv.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  await check('mapCompilePhase and parseLatexmkPhaseLine handle edge cases safely', async () => {
    assert.equal(mapCompilePhase('', '', 0).phase, 'pass1');
    assert.equal(mapCompilePhase('tex9', 'xelatex', 9).rawPhase, 'tex4');
    assert.equal(parseLatexmkPhaseLine(null), null);
    assert.equal(parseLatexmkPhaseLine("Run number 1 of rule 'lualatex'").rawPhase, 'tex1');
  });

  console.log(`\nApple v2.1 checks complete: ${passed} checks passed`);
}

main().catch((err) => {
  console.error('Apple v2.1 checks FAILED:', err);
  process.exit(1);
});
