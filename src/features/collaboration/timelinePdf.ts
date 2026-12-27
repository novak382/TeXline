import { IS_MACOS } from '../../bridge/platform';
import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { CORE_ICON_BODY, renderMonoSvg } from '../../ui/icons';
import { tr, type Lang, type MessageKey } from '../../ui/i18n';
import './timelinePdf.css';

export interface TimelinePdfOptions {
  path: string;
  text: string;
  currentPdfPath: string;
  engine: string;
  lang: Lang;
  signal: AbortSignal;
  current?(): boolean;
  initialPage?: number;
}

function engineFor(text: string, fallback: string) {
  const magic = text.slice(0, 4096).match(/^\s*%\s*!\s*tex\s+(?:ts-)?program\s*=\s*([-\w]+)/im);
  const engine = (magic?.[1] || fallback || 'auto').toLowerCase();
  if (engine === 'auto') {
    return /\\(?:documentclass|usepackage)\s*(?:\[[^\]]*\])?\s*\{[^}]*(?:ctex|fontspec|xeCJK)|[\u3400-\u9fff]/.test(text)
      ? 'xelatex' : 'pdflatex';
  }
  return engine === 'xelatex' || engine === 'pdflatex' ? engine : '';
}

type PdfTask = ReturnType<typeof openAuthenticPdfTask>;
type PdfDoc = Awaited<PdfTask['promise']>;

// Called only after the author chooses PDF. No compile on history capture or
// while dragging a scrubber. Releasing the ticket also drops native files.
export function showTimelinePdf(host: HTMLElement, opts: TimelinePdfOptions): () => void {
  const { signal, initialPage, currentPdfPath, lang } = opts;
  if (signal.aborted) return () => {};
  const t = (key: MessageKey) => tr(lang, key);
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, label = '') => {
    const el = document.createElement(tag);
    el.className = 'tl-history-pdf-' + cls;
    el.textContent = label;
    return el;
  };
  const button = (label: string, title: string, action: () => void) => {
    const b = node('button', 'button', label);
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.onclick = action;
    return b;
  };
  const panel = node('div', 'panel');
  const status = node('span', 'status', t('pdfCompiling'));
  status.setAttribute('role', 'status');
  panel.append(status);
  host.replaceChildren(panel);
  const engine = engineFor(opts.text, opts.engine);
  if (!engine || (bridge.transport !== 'webview2' && !(IS_MACOS && bridge.transport === 'webkit' && !window.__TEXLINE_STORE__)) || !/\.tex$/i.test(opts.path)) {
    status.textContent = t('timeline.pdfEngine');
    const remove = () => { signal.removeEventListener('abort', remove); panel.remove(); };
    signal.addEventListener('abort', remove, {once: true});
    return remove;
  }

  const ticket = crypto.randomUUID();
  const tasks = new Set<PdfTask>();
  const panes: { doc: PdfDoc; slot: HTMLElement; wrap: HTMLElement }[] = [];
  let closed = false, released = false, widthMode = false, historical = true;
  let page = Math.max(1, Math.round(initialPage || 1)), lastPage = 1;
  let resize: ResizeObserver | undefined, scheduled = 0, painting: AbortController | undefined;
  const stage = node('div', 'stage');
  const controls = node('div', 'controls');
  const counter = node('span', 'count');
  const prev = button('', t('pdfPane.previousPage'), () => go(page - 1));
  const next = button('', t('pdfPane.nextPage'), () => go(page + 1));
  const fit = button('', t('setFitWidth'), () => {
    widthMode = !widthMode;
    fit.setAttribute('aria-pressed', String(widthMode));
    schedule();
  });
  prev.innerHTML = renderMonoSvg(CORE_ICON_BODY.chevronRight, 'tl-history-pdf-back');
  next.innerHTML = renderMonoSvg(CORE_ICON_BODY.chevronRight);
  fit.innerHTML = renderMonoSvg('<path d="M1.5 3v10M14.5 3v10M4 8h8m-6-2L4 8l2 2m4-4 2 2-2 2"/>');
  fit.setAttribute('aria-pressed', 'false');
  const currentLabel = t('timeline.pdfDisk'), historicalLabel = t('timeline.past');
  const switcher = button(historicalLabel, t('timeline.pdfSwitch'), () => {
    historical = !historical;
    switcher.textContent = historical ? historicalLabel : currentLabel;
    schedule();
  });
  switcher.hidden = true;
  controls.append(switcher, prev, counter, next, fit);
  function go(to: number) {
    const target = Math.min(lastPage, Math.max(1, to));
    if (target === page) return;
    page = target;
    for (const pane of panes) clear(pane.slot);
    schedule();
  }
  panel.onkeydown = e => {
    if (e.key !== 'PageUp' && e.key !== 'PageDown') return;
    e.preventDefault();
    e.stopPropagation();
    go(page + (e.key === 'PageUp' ? -1 : 1));
  };
  function clear(slot: HTMLElement) {
    for (const c of slot.querySelectorAll('canvas')) c.width = c.height = 0;
    slot.replaceChildren();
  }
  function stale() {
    if (closed) return true;
    if (!opts.current || opts.current()) return false;
    status.textContent = t('timeline.stale');
    if (panel.parentNode === host) host.replaceChildren(status);
    dispose();
    return true;
  }
  function schedule() {
    if (stale()) return;
    painting?.abort();
    if (!scheduled) scheduled = requestAnimationFrame(() => {
      scheduled = 0;
      if (stale()) return;
      prev.disabled = page <= 1;
      next.disabled = page >= lastPage;
      counter.textContent = page + ' / ' + lastPage;
      const compact = panes.length === 2 && stage.clientWidth < 580;
      switcher.hidden = !compact;
      const controller = painting = new AbortController();
      for (const [i, pane] of panes.entries()) {
        pane.wrap.hidden = compact && i !== Number(historical);
        if (pane.wrap.hidden) clear(pane.slot);
        else void draw(pane, page, controller.signal);
      }
    });
  }
  async function draw({doc, slot}: typeof panes[number], number: number, stop: AbortSignal) {
    if (number > doc.numPages) {
      clear(slot);
      slot.textContent = '—';
      return;
    }
    let leaf: Awaited<ReturnType<PdfDoc['getPage']>> | undefined;
    try {
      leaf = await doc.getPage(number);
      if (stop.aborted || stale() || !slot.clientWidth || !slot.clientHeight) return;
      const base = leaf.getViewport({scale: 1});
      const widthScale = Math.max(1, slot.clientWidth - 12) / base.width;
      const scale = widthMode ? widthScale : Math.min(widthScale, Math.max(1, slot.clientHeight - 12) / base.height);
      const canvas = await renderPdfPageToCanvas(leaf, scale, stop);
      if (stop.aborted || stale()) { canvas.width = canvas.height = 0; return; }
      clear(slot);
      canvas.setAttribute('aria-label', tr(lang, 'timeline.pdfPage', { page: number }));
      slot.append(canvas);
      slot.scrollTop = 0;
    } catch {
      if (stop.aborted || stale()) return;
      clear(slot);
      slot.textContent = t('timeline.pdfPageError');
    } finally {
      leaf?.cleanup();
    }
  }
  async function read(path: string) {
    const task = openAuthenticPdfTask(path);
    tasks.add(task);
    return task.promise;
  }
  function add(doc: PdfDoc, title: string) {
    const wrap = node('div', 'pane'), slot = node('div', 'sheet');
    slot.onscroll = () => {
      if (!widthMode || closed || !switcher.hidden || panes.length !== 2) return;
      const peer = panes[0].slot === slot ? panes[1].slot : panes[0].slot;
      const range = slot.scrollHeight - slot.clientHeight;
      if (range <= 0) return;
      const target = (peer.scrollHeight - peer.clientHeight) * slot.scrollTop / range;
      if (Math.abs(peer.scrollTop - target) > 1) peer.scrollTop = target;
    };
    wrap.append(node('span', 'title', title), slot);
    stage.append(wrap);
    panes.push({doc, slot, wrap});
    lastPage = Math.max(lastPage, doc.numPages);
  }
  async function release() {
    if (released) return;
    released = true;
    // Cancelling the native job cannot wait for a pending PDF worker.
    const cancel = bridge.invoke('tex.historyCancel', {ticket});
    const dropping = [...tasks].map(async task => task.destroy());
    tasks.clear();
    await Promise.allSettled([cancel, ...dropping]);
  }
  async function start() {
    try {
      const r = await bridge.invoke('tex.historyPreview', { ticket, filePath: opts.path, texSource: opts.text, engine });
      if (stale()) return;
      if (!r.ok || !r.pdfPath) {
        status.textContent = t(r.error === 'cancelled' ? 'timeline.pdfCancelled' : 'timeline.pdfFailed');
        void release();
        return;
      }
      const past = await read(r.pdfPath);
      if (stale()) return;
      const current = currentPdfPath ? await read(currentPdfPath).catch(() => null) : null;
      if (stale()) return;
      if (current) add(current, currentLabel);
      add(past, historicalLabel);
      page = Math.min(past.numPages, page);
      const note = node('span', 'note', t(r.unresolved ? 'timeline.pdfUnresolved' : 'timeline.pdfDependencies'));
      note.title = t('timeline.pdfHint');
      controls.prepend(note);
      panel.replaceChildren(stage, controls);
      resize = new ResizeObserver(schedule);
      resize.observe(stage);
      schedule();
    } catch {
      if (!closed) status.textContent = t('timeline.pdfError');
      void release();
    }
  }
  function dispose() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', dispose);
    resize?.disconnect();
    cancelAnimationFrame(scheduled);
    painting?.abort();
    for (const pane of panes) clear(pane.slot);
    panes.length = 0;
    panel.remove();
    void release();
  }
  signal.addEventListener('abort', dispose, {once: true});
  void start();
  return dispose;
}
