import type * as pdfjsLib from 'pdfjs-dist';
import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { documentStart, isBeamerDocument, dynamicBeamerCode, extractBracketGroup, maskBeamerLiterals, type BeamerFrame } from './beamerParser';

export interface OverlayItem {
  id: number;
  lineIndex: number;
  readonly target: OverlayTarget;
  previewText: string;
  startStep: number;
  endStep: number | null;
}

function splitLineComment(line: string): { code: string; comment: string } {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) return { code: line.slice(0, i), comment: line.slice(i) };
    }
  }
  return { code: line, comment: '' };
}

interface OverlayTarget {
  // Exact source line and token range, never a rendered approximation.
  line: string;
  from: number;
  to: number;
  readOnly: boolean;
}

function scanOverlayLine(line: string, original: string, inherited: string, leading: number) {
  let cursor = leading;
  let from = leading, to = leading, label = '', readOnly = !/^\s*\\item$/.test(original.slice(0, leading));
  const spaces = () => {
    while (cursor < line.length && /\s/.test(line[cursor])) {
      if (!/\s/.test(original[cursor])) readOnly = true;
      cursor++;
    }
  };
  const readSpec = () => {
    if (line[cursor] !== '<') return;
    const close = line.indexOf('>', cursor + 1);
    if (to !== from || close < 0) { readOnly = true; return; }
    from = cursor;
    to = cursor = close + 1;
    spaces();
  };
  spaces();
  readSpec();
  if (line[cursor] === '[') {
    const group = extractBracketGroup(line, cursor);
    if (!group) readOnly = true;
    else {
      label = original.slice(cursor, group.endIdx);
      cursor = group.endIdx;
      spaces();
      readSpec();
    }
  }
  // Never insert ahead of an overlay spec which may continue on another
  // line, or move the spec from after the label to before the label.
  if (line[cursor] === '<' || !line.slice(cursor).trim() || /\\item\b/.test(line.slice(cursor))) readOnly = true;
  const rawSpec = (from === to ? inherited : original.slice(from + 1, to - 1)).trim();
  if (from !== to && !rawSpec) readOnly = true;
  const target: OverlayTarget = { line: original, from, to, readOnly };
  const preview = [label, line.slice(cursor).trim()].filter(Boolean).join(' ');
  return { target, rawSpec, preview };
}

export function parseOverlayItems(src: string): OverlayItem[] {
  const items: OverlayItem[] = [];
  const lines = src.split('\n');
  let step = 1, relative = 1;
  const defaults: string[] = [];
  const safe = maskBeamerLiterals(src), dynamic = dynamicBeamerCode(safe);
  safe.split('\n').forEach((line, i) => {
    const list = /\\begin\s*\{(?:itemize|enumerate|description)\}\s*(?:\[<([^>]*)>\])?/.exec(line);
    if (list) defaults.push(list[1] || defaults.at(-1) || '');
    if (/\\end\s*\{(?:itemize|enumerate|description)\}/.test(line)) defaults.pop();
    if (/^\s*\\pause\b/.test(line)) { step = ++relative; return; }
    const m = /^\s*\\item(?![a-zA-Z@])/.exec(line);
    if (!m) return;
    const { target, rawSpec, preview } = scanOverlayLine(line, lines[i], defaults.at(-1) || '', m[0].length);
    let start = step;
    let end: number | null = null;
    if (rawSpec === '+-' || rawSpec === '+') {
      start = relative++;
      if (rawSpec === '+') end = start;
    } else if (rawSpec) {
      const range = /^(\d+)-(\d*)$/.exec(rawSpec);
      if (range) {
        start = Number(range[1]);
        end = range[2] ? Number(range[2]) : null;
      } else if (/^\d+$/.test(rawSpec)) start = end = Number(rawSpec);
      else target.readOnly = true;
    }
    if (dynamic || !defaults.length || !validSteps(start, end)) target.readOnly = true;
    items.push({
      id: items.length + 1, lineIndex: i, target,
      previewText: target.readOnly ? lines[i].trim() : preview || t('overlay.item', { v0: items.length + 1 }),
      startStep: start, endStep: end,
    });
  });
  return items;
}

function validSteps(start: number, end: number | null) {
  return Number.isInteger(start) && start >= 1 && start <= 40 &&
    (end === null || Number.isInteger(end) && end >= start && end <= 40);
}

// Normalizing every step is a separate, explicit operation. Simply opening
// the workbench must preserve relative specs, existing pauses and CRLF.
export function rebuildFrameWithOverlays(src: string, items: OverlayItem[], edited?: ReadonlySet<number> | 'normalize'): string {
  if (!items.length || edited !== 'normalize' && edited?.size === 0) return src;
  const original = parseOverlayItems(src);
  if (items.length !== original.length) return src;
  const lines = src.split('\n');
  let changed = false;
  for (const [index, item] of items.entries()) {
    const base = original[index], target = base.target;
    if (base.lineIndex !== item.lineIndex || base.id !== item.id || target.line !== item.target?.line) return src;
    if (edited !== 'normalize') {
      if (edited && !edited.has(item.lineIndex)) continue;
      if (item.startStep === base.startStep && item.endStep === base.endStep) continue;
    }
    if (target.readOnly || !validSteps(item.startStep, item.endStep)) return src;
    const spec = item.endStep === item.startStep ? `<${item.startStep}>` : `<${item.startStep}-${item.endStep ?? ''}>`;
    lines[item.lineIndex] = target.line.slice(0, target.from) + spec + target.line.slice(target.to);
    changed = true;
  }
  if (!changed) return src;
  if (edited === 'normalize') {
    const safe = maskBeamerLiterals(src).split('\n');
    for (let i = items[items.length - 1].lineIndex - 1; i > items[0].lineIndex; i--) {
      if (!/^\s*\\pause\s*$/.test(safe[i])) continue;
      const { code, comment } = splitLineComment(lines[i]);
      if (!/^\s*\\pause\s*$/.test(code)) continue;
      if (comment) lines[i] = code.replace('\\pause', '') + comment;
      else lines.splice(i, 1);
    }
  }
  const after = lines.join('\n');
  const reparsed = parseOverlayItems(after);
  if (reparsed.length !== items.length) return src;
  for (const [i, item] of items.entries()) {
    if (edited !== 'normalize' && edited && !edited.has(item.lineIndex)) continue;
    if (edited === undefined && item.startStep === original[i].startStep && item.endStep === original[i].endStep) continue;
    if (reparsed[i].startStep !== item.startStep || reparsed[i].endStep !== item.endStep || reparsed[i].target.readOnly) return src;
  }
  return after;
}


// Render only short inline formulas, using the same macros and lazy KaTeX module as the editor.
async function typesetLabel(label: HTMLElement, text: string): Promise<void> {
  if (text.length > 500 || !text.includes('$') && !text.includes('\\(')) return;
  const matches = Array.from(text.matchAll(/(?<![\\$])\$(?!\$)((?:\\.|[^$\\])+)\$(?!\$)|\\\((.+?)\\\)/g));
  if (!matches.length || matches.length > 8) return;
  const { loadKatex, getMergedKatexMacros } = await import('../../editor/mathPreview');
  const k = await loadKatex();
  if (!label.isConnected) return;
  const content = document.createDocumentFragment();
  let p = 0;
  for (const m of matches) {
    const math = document.createElement('span');
    try {
      k.render(m[1] || m[2], math, { strict: false, trust: false, maxSize: 4, maxExpand: 500, macros: getMergedKatexMacros() });
    } catch { math.textContent = m[0]; }
    content.append(text.slice(p, m.index), math);
    p = m.index! + m[0].length;
  }
  content.append(text.slice(p));
  label.replaceChildren(content);
}

export function openOverlayWorkbench(opts: {
  fullDoc: string;
  isCurrent?: () => boolean;
  onClose?: () => void;
  frame: BeamerFrame;
  workDir: string;
  engine: string;
  compiled?: { doc: pdfjsLib.PDFDocumentProxy; pages: number[]; index: number };
  onApply: (newFrameSrc: string) => boolean | void;
}): { close: () => void; invalidate: () => void } {
  const items = parseOverlayItems(opts.frame.rawSource);
  const preEnd = documentStart(opts.fullDoc);
  const canCompile = preEnd > 0 && isBeamerDocument(opts.fullDoc.slice(0, preEnd));
  let draftSrc = opts.frame.rawSource, pdfDoc = opts.compiled?.doc ?? null, activePage = (opts.compiled?.index ?? 0) + 1;
  const pageCount = () => pdfDoc && pdfDoc === opts.compiled?.doc ? opts.compiled.pages.length : pdfDoc?.numPages ?? 0;
  let closed = false, request = 0;
  let render: AbortController | undefined;
  let loading: pdfjsLib.PDFDocumentLoadingTask | undefined;
  const release = () => {
    ++request;
    render?.abort();
    void loading?.destroy().catch(() => {});
    loading = undefined;
    // Only a separately compiled snippet belongs to this dialog.
    if (pdfDoc && pdfDoc !== opts.compiled?.doc) void pdfDoc.destroy().catch(() => {});
    pdfDoc = null;
    const old = canvasWrap.querySelector('canvas');
    if (old) old.width = old.height = 0;
    for (const card of listEl.querySelectorAll('[aria-current]')) card.removeAttribute('aria-current');
  };
  const { box, close } = mountModal({
    boxClass: 'workbench-box bm-sheet',
    onClose: () => { closed = true; release(); opts.onClose?.(); },
    html: `<div class="wb-header bm-sheet-head"><strong class="wb-header-title">${t('beamer.overlays')} · ${escHtml(opts.frame.title)}</strong><div class="wb-toolbar"><button class="btn-subtle" id="ov-seq">${t('overlay.oneByOne')}</button><button class="btn-subtle" id="ov-all1">${t('overlay.showAll')}</button><button class="btn-subtle" id="ov-refresh">${t('overlay.refreshPreview')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="padding:14px"><div id="ov-canvas-wrap" style="display:flex;align-items:center;justify-content:center;flex:1;overflow:auto;width:100%"><span class="wb-empty">${t('overlay.noPreview')}</span></div><div style="display:flex;align-items:center;gap:10px;padding-top:10px"><button class="btn-subtle" id="ov-prev">${t('overlay.previous')}</button><span id="ov-step-label" style="font-size:12.4px;color:var(--ink-secondary);font-variant-numeric:tabular-nums">${t('overlay.step11')}</span><button class="btn-subtle" id="ov-next">${t('overlay.next')}</button></div></div>
        <div class="workbench-inspector" id="ov-list"></div>
      </div>
      <div class="workbench-foot"><span></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="ov-cancel">${t('setCancel')}</button><button class="btn-save" id="ov-apply">${t('beamer.apply')}</button></div></div>`,
  });

  const listEl = qs(box, '#ov-list'), canvasWrap = qs(box, '#ov-canvas-wrap'), stepLabel = qs(box, '#ov-step-label');
  const prev = qs<HTMLButtonElement>(box, '#ov-prev'), next = qs<HTMLButtonElement>(box, '#ov-next');
  const refresh = qs<HTMLButtonElement>(box, '#ov-refresh');
  refresh.disabled = !canCompile;
  const apply = qs<HTMLButtonElement>(box, '#ov-apply');
  const updateButtons = () => {
    prev.disabled = !pdfDoc || activePage <= 1;
    next.disabled = !pdfDoc || activePage >= pageCount();
    apply.disabled = draftSrc === opts.frame.rawSource;
  };
  updateButtons();
  stepLabel.textContent = '—';
  const edited = new Set<number>();
  const original = items.map(it => ({ start: it.startStep, end: it.endStep }));
  let normalizeAll = false;
  const syncDraft = () => {
    const nextSource = rebuildFrameWithOverlays(opts.frame.rawSource, items, normalizeAll ? 'normalize' : edited);
    if (draftSrc !== nextSource) {
      draftSrc = nextSource;
      release();
      stepLabel.textContent = '—';
      canvasWrap.textContent = t('overlay.noPreview');
      refresh.disabled = !canCompile;
      updateButtons();
    }
  };
  const renderItems = () => {
    listEl.innerHTML = '';
    if (!items.length) { listEl.textContent = t('beamer.noItems'); return; }
    for (const it of items) {
      const card = document.createElement('div'); card.className = 'wb-card';
      card.innerHTML = `<div class="ov-label">${escHtml(it.previewText)}</div>
        <div style="display:flex;align-items:center;gap:8px;font-size:12px"><span>${t('overlay.from')}</span><input type="number" min="1" max="40" value="${it.startStep}" class="settings-num ov-start" style="width:54px;height:26px" /><label class="chk-row" style="font-size:12px"><input type="checkbox" class="ov-cont" ${it.endStep === null ? 'checked' : ''} /><span>${t('overlay.keep')}</span></label><input type="number" min="1" max="40" value="${it.endStep ?? it.startStep}" class="settings-num ov-end" style="width:54px;height:26px;${it.endStep === null ? 'opacity:0.4' : ''}" ${it.endStep === null ? 'disabled' : ''} /></div>`;
      if (it.target.readOnly) {
        // Complex modes and disjoint ranges must not look like one interval.
        card.lastElementChild?.remove();
        card.title = t('beamer.sourceOnly');
        listEl.appendChild(card);
        continue;
      }
      const label = qs(card, '.ov-label');
      label.title = it.previewText;
      void typesetLabel(label, it.previewText).catch(() => {});
      const sIn = qs<HTMLInputElement>(card, '.ov-start'), cIn = qs<HTMLInputElement>(card, '.ov-cont'), eIn = qs<HTMLInputElement>(card, '.ov-end');
      const sync = () => {
        it.startStep = Math.max(1, Math.min(40, parseInt(sIn.value, 10) || 1));
        it.endStep = cIn.checked ? null : Math.max(it.startStep, Math.min(40, parseInt(eIn.value, 10) || it.startStep));
        eIn.disabled = cIn.checked;
        eIn.style.opacity = cIn.checked ? '0.4' : '1';
        eIn.min = String(it.startStep);
        const old = original[it.id - 1];
        if (old.start === it.startStep && old.end === it.endStep) edited.delete(it.lineIndex);
        else edited.add(it.lineIndex);
        syncDraft();
      };
      sIn.oninput = cIn.onchange = eIn.oninput = sync;
      eIn.onchange = sIn.onchange = () => {
        sIn.value = String(it.startStep);
        eIn.value = String(it.endStep ?? it.startStep);
      };
      listEl.appendChild(card);
    }
  };
  const renderPage = async (pNum: number) => {
    const doc = pdfDoc;
    if (!doc || closed) return;
    if (opts.isCurrent?.() === false) { release(); canvasWrap.textContent = t('beamer.sourceChanged'); return; }
    render?.abort();
    const controller = render = new AbortController();
    activePage = Math.max(1, Math.min(pNum, pageCount()));
    updateButtons();
    try {
      const page = await doc.getPage(doc === opts.compiled?.doc ? opts.compiled.pages[activePage - 1] : activePage);
      if (controller.signal.aborted) return;
      const vp = page.getViewport({ scale: 1 });
      const scale = Math.max(.1, Math.min((canvasWrap.clientWidth - 24) / vp.width, (canvasWrap.clientHeight - 24) / vp.height));
      const canvas = await renderPdfPageToCanvas(page, scale, controller.signal);
      if (controller.signal.aborted) { canvas.width = canvas.height = 0; return; }
      if (opts.isCurrent?.() === false) {
        canvas.width = canvas.height = 0;
        release();
        canvasWrap.textContent = t('beamer.sourceChanged');
        return;
      }
      stepLabel.textContent = t('overlay.step', { activePage, numPages: pageCount() });
      const old = canvasWrap.querySelector('canvas');
      canvasWrap.replaceChildren(canvas);
      if (old) old.width = old.height = 0;
      for (const [i, item] of items.entries()) {
        const card = listEl.children[i];
        if (!item.target.readOnly && item.startStep === activePage) card?.setAttribute('aria-current', 'step');
        else card?.removeAttribute('aria-current');
      }
    } catch {
      if (!controller.signal.aborted) canvasWrap.textContent = t('beamer.pageError');
    }
  };
  const seq = qs<HTMLButtonElement>(box, '#ov-seq'), all = qs<HTMLButtonElement>(box, '#ov-all1');
  all.disabled = !items.length || items.some(item => item.target.readOnly);
  seq.disabled = all.disabled || items.length > 40;
  seq.onclick = () => { normalizeAll = true; items.forEach((it, idx) => { it.startStep = idx + 1; it.endStep = null; }); syncDraft(); renderItems(); };
  all.onclick = () => { normalizeAll = true; items.forEach(it => { it.startStep = 1; it.endStep = null; }); syncDraft(); renderItems(); };
  prev.onclick = () => void renderPage(activePage - 1);
  next.onclick = () => void renderPage(activePage + 1);
  refresh.onclick = async () => {
    if (refresh.disabled) return;
    if (opts.isCurrent?.() === false) { release(); canvasWrap.textContent = t('beamer.sourceChanged'); return; }
    release();
    const token = request;
    refresh.disabled = true;
    updateButtons();
    stepLabel.textContent = '—';
    canvasWrap.textContent = t('overlay.compilingPreviewWithProject');
    try {
      const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
        workDir: opts.workDir, texSource: `${opts.fullDoc.slice(0, preEnd)}\n\\begin{document}\n${draftSrc}\n\\end{document}\n`,
        engine: opts.engine, jobTag: 'beamer_overlay', baseName: 'overlay_preview',
      });
      if (token !== request || closed) return;
      if (opts.isCurrent?.() === false) { canvasWrap.textContent = t('beamer.sourceChanged'); return; }
      if (!res?.ok || !res.pdfPath) throw new Error('preview');
      const task = loading = openAuthenticPdfTask(res.pdfPath);
      const doc = await task.promise;
      if (token !== request || closed) return;
      loading = undefined;
      pdfDoc = doc;
      await renderPage(1);
    } catch {
      if (token === request && !closed) {
        void loading?.destroy().catch(() => {});
        loading = undefined;
        canvasWrap.textContent = t('overlay.previewCompilationFailedCheck');
      }
    } finally {
      if (token === request && !closed) refresh.disabled = false;
    }
  };
  qs(box, '#ov-cancel').onclick = close;
  apply.onclick = () => { if (opts.onApply(draftSrc) !== false) close(); };
  renderItems();
  if (pdfDoc) void renderPage(activePage);
  return {
    close,
    invalidate() {
      if (closed || opts.isCurrent?.() !== false) return;
      release();
      canvasWrap.textContent = t('beamer.sourceChanged');
      listEl.inert = true;
      stepLabel.textContent = '—';
      seq.disabled = all.disabled = prev.disabled = next.disabled = refresh.disabled = apply.disabled = true;
    },
  };
}
