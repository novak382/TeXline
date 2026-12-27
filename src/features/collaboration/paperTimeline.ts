import { EditorState, Text } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers } from '@codemirror/view';
import { IS_MACOS } from '../../bridge/platform';
import { bridge } from '../../bridge/nativeBridge';
import type { LatexEditorController } from '../../editor/latexEditor';
import { texlineSyntaxExtension } from '../../editor/latexLanguage';
import { mountModal, selectSegment } from '../../ui/dom';
import { monoIcon, renderMonoSvg } from '../../ui/icons';
import { tr, type Lang, type MessageKey } from '../../ui/i18n';
import { detachLiquidGlassElement, syncLiquidGlassElement } from '../../ui/liquidGlass';
import { computeLineDiffHunks, type DiffHunk } from './hunkDiff';
import { timelineEdit, type LineInterval } from './timelineEdit';
import { timelineStore, type TimelineEntry, type TimelineSource } from './timelineStore';
import './paperTimeline.css';

export interface PaperTimelineHost {
  lang: Lang;
  editor: LatexEditorController;
  getPath(): string;
  getGeneration(): number;
  getPdfPath(): string;
  getPdfPage?(): number;
  engine: string;
  isBlocked(): boolean;
  verifyDisk?(): Promise<boolean>;
  onRestored?(line: number): void;
  onClear?(): void;
  onClose?(): void;
}

const origins: Record<TimelineSource, MessageKey> = {
  open: 'timeline.openSource', save: 'timeline.save', agent: 'timeline.agent',
  restore: 'timeline.restored', external: 'timeline.external',
};

function dateLabels(items: TimelineEntry[], lang: Lang) {
  const locale = lang === 'zh' ? 'zh-CN' : 'en';
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
  const sameMinute = items.some((x, i) => i > 0 && Math.floor(x.at / 60000) === Math.floor(items[i - 1].at / 60000));
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: sameMinute ? '2-digit' : undefined, hourCycle: 'h23' });
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  const today = day(new Date());
  return items.map(item => {
    const instant = new Date(item.at);
    const offset = day(instant) - today;
    const label = offset === 0 || offset === -1 ? relative.format(offset, 'day') : date.format(instant);
    return { day: label, time: time.format(instant), exact: instant.toLocaleString(locale) };
  });
}

const smallChange = (h?: DiffHunk) => h && h.baseCount + h.nextCount <= 4 &&
  h.removed.every(s => s.length <= 140) && h.added.every(s => s.length <= 140);

// CodeMirror virtualizes the long comparison. Decorate only visible lines,
// including a thin gap for an insertion at the start, middle or end.
function sourceView(node: HTMLElement, doc: Text, start: number, count: number, compact: boolean, label: string) {
  const mark = Decoration.line({ class: count ? 'pt-mark' : start < doc.lines ? 'pt-gap-before' : 'pt-gap-after' });
  const view = new EditorView({
    parent: node, doc,
    extensions: [
      EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': label, tabindex: '0' }),
      texlineSyntaxExtension,
      compact ? [] : [
        lineNumbers(),
        EditorView.decorations.of(v => {
          const lo = Math.max(v.state.doc.lineAt(v.viewport.from).number, Math.min(doc.lines, start + 1));
          const hi = Math.min(v.state.doc.lineAt(v.viewport.to).number, Math.min(doc.lines, start + Math.max(count, 1)));
          const marks = [];
          for (let i = lo; i <= hi; i++) marks.push(mark.range(doc.line(i).from));
          return Decoration.set(marks);
        }),
      ],
    ],
  });
  if (!compact) {
    const line = doc.line(Math.min(doc.lines, start + 1));
    view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
  }
  return view;
}

export function openPaperTimeline(host: PaperTimelineHost): () => void {
  const { editor, lang } = host;
  const path = host.getPath(), generation = host.getGeneration(), version = editor.getDocVersion();
  const working = editor.view.state.doc;
  const sameDocument = () => path === host.getPath() && generation === host.getGeneration() &&
    editor.getDocVersion() === version && editor.view.state.doc === working;
  const t = (key: MessageKey, vars?: Record<string, string | number>) => tr(lang, key, vars);
  const clock = renderMonoSvg('<path d="M2 3v3.6h3.6M2.4 6.4A5.8 5.8 0 1 1 3 11M8 4.8V8l2.4 1.5"/>');
  const icon = (name: string, glyph: Parameters<typeof monoIcon>[0], key: MessageKey) =>
    `<button class="pt-icon" data-pt="${name}" type="button" title="${t(key)}" aria-label="${t(key)}">${monoIcon(glyph)}</button>`;
  const { backdrop, box, close, isOpen } = mountModal({
    boxClass: 'pt-panel', closeOnEsc: false,
    html: `<div class="pt-head">
      ${clock}<time data-pt="stamp"></time><span class="pt-file" data-pt="file"></span>
      <div class="pt-mode" data-pt="mode">
        <button data-pt="source" class="active" aria-pressed="true">${t('timeline.source')}</button>
        <button data-pt="pdf" title="${t('timeline.pdfHint')}" aria-pressed="false">PDF</button>
      </div>
      ${icon('more', 'more', 'timeline.more')}${icon('close', 'close', 'timeline.close')}
    </div>
    <div data-pt="menu" class="pt-menu" hidden>
      <button data-pt="full">${t('timeline.full')}</button>
      <button data-pt="all">${t('timeline.all')}</button>
      <button data-pt="clear">${t('timeline.clear')}</button>
    </div>
    <div class="pt-content" data-pt="content"></div>
    <div class="pt-rail" data-pt="rail" hidden>
      <div class="pt-track" data-pt="track">
        <div class="pt-ticks" data-pt="ticks" aria-hidden="true"></div>
        <input type="range" min="0" step="1" data-pt="slider" aria-label="${t('timeline.read')}"/>
      </div>
      <div class="pt-labels" data-pt="labels" aria-hidden="true"></div>
    </div>
    <div class="pt-actions" data-pt="actions" hidden>
      <div class="pt-nav" data-pt="nav">
        ${icon('prev', 'back', 'timeline.prev')}<span data-pt="counter" aria-live="polite"></span>${icon('next', 'chevronRight', 'timeline.next')}
      </div>
      <span data-pt="feedback" role="status"></span>
      <button class="pt-primary" data-pt="restore">${t('timeline.restore')}</button>
    </div>
    <div class="pt-ask" data-pt="ask" hidden>
      <span data-pt="question" role="alert"></span>
      <button data-pt="cancel">${t('timeline.cancel')}</button>
      <button data-pt="confirm" class="pt-primary"></button>
    </div>`,
    onClose: () => {
      ++request;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      document.removeEventListener('selectionchange', selectionChanged);
      clearTimeout(debounce);
      clearTimeout(revealTimer);
      abort?.abort();
      // Keep the source layout intact until the modal finishes fading out.
      const release = () => {
        disposeViewer();
        detachLiquidGlassElement(box);
        detachLiquidGlassElement(menu);
      };
      const fade = backdrop.getAnimations().find(a => 'transitionProperty' in a && a.transitionProperty === 'opacity');
      if (fade) void fade.finished.then(release, release);
      else release();
      host.onClose?.();
    },
  });
  backdrop.classList.add('paper-timeline');
  box.setAttribute('aria-label', t('timeline.open'));
  const elements = new Map([...box.querySelectorAll<HTMLElement>('[data-pt]')].map(el => [el.dataset.pt!, el]));
  const get = (name: string) => elements.get(name)!;
  const button = (name: string) => get(name) as HTMLButtonElement;
  const slider = get('slider') as HTMLInputElement;
  const content = get('content'), menu = get('menu'), ask = get('ask');
  get('file').textContent = path.split(/[\\/]/).pop() || '';
  get('file').title = path;
  get('mode').hidden = (bridge.transport !== 'webview2' && !(IS_MACOS && bridge.transport === 'webkit' && !window.__TEXLINE_STORE__)) || !/\.tex$/i.test(path);
  button('more').setAttribute('aria-expanded', 'false');
  button('close').onclick = close;
  button('close').focus({ preventScroll: true });
  let revisions: TimelineEntry[] = [], labels: ReturnType<typeof dateLabels> = [];
  let revision = 0, change = 0, request = 0, debounce = 0, revealTimer = 0;
  let text: string | null = null, hunks: DiffHunk[] = [];
  let whole = false, pdf = false, busy = false;
  let left: EditorView | undefined, right: EditorView | undefined;
  let abort: AbortController | undefined, disposePdf: (() => void) | undefined;
  let confirm: (() => void) | undefined;
  const ready = () => !busy && text !== null && !pdf && hunks.length > 0;
  function disposeViewer() {
    abort?.abort(); abort = undefined;
    disposePdf?.(); disposePdf = undefined;
    left?.destroy(); left = undefined;
    right?.destroy(); right = undefined;
    content.replaceChildren();
  }
  function controls() {
    const h = hunks[change];
    button('more').disabled = !revisions.length || busy;
    button('all').disabled = !ready();
    button('full').hidden = !ready() || !smallChange(h);
    button('full').textContent = t(whole ? 'timeline.compact' : 'timeline.full');
    button('pdf').disabled = text === null || busy;
    button('source').setAttribute('aria-pressed', String(!pdf));
    button('pdf').setAttribute('aria-pressed', String(pdf));
    selectSegment(button(pdf ? 'pdf' : 'source'));
    button('restore').hidden = !h;
    button('restore').disabled = !ready();
    button('restore').textContent = t('timeline.restore');
    button('prev').disabled = busy || change === 0;
    button('next').disabled = busy || change + 1 >= hunks.length;
    get('actions').hidden = !ask.hidden || pdf || text === null;
    get('nav').hidden = hunks.length < 2;
    get('counter').textContent = `${change + 1} / ${hunks.length}`;
    get('counter').setAttribute('aria-label', t('timeline.change', { i: change + 1, n: hunks.length }));
    get('feedback').textContent = text !== null && !h ? t('timeline.same') : '';
    box.setAttribute('aria-busy', String(busy));
    if (!busy) reveal();
  }
  function reveal() {
    if (!box.classList.contains('pt-opening')) return;
    clearTimeout(revealTimer);
    box.classList.remove('pt-opening');
    syncLiquidGlassElement(box);
  }
  function message(key: MessageKey) {
    disposeViewer();
    content.className = 'pt-content pt-message';
    content.textContent = t(key);
    controls();
  }
  function failure(key: MessageKey) {
    hunks = []; text = null; busy = pdf = false;
    message(key);
  }
  function guard(action = false): boolean {
    if (!isOpen()) return false;
    if (!sameDocument()) {
      ++request;
      revisions = [];
      get('rail').hidden = true;
      failure('timeline.stale');
      return false;
    }
    if (action && (host.isBlocked() || editor.view.compositionStarted || editor.view.state.readOnly)) {
      if (pdf && text !== null) returnToSource();
      get('feedback').textContent = t('timeline.busy');
      return false;
    }
    return true;
  }
  function pane(side: 'now' | 'past', label: string) {
    const col = document.createElement('section');
    col.className = 'pt-' + side;
    col.dataset.pt = side;
    const heading = document.createElement('span');
    heading.className = 'pt-caption';
    heading.textContent = label;
    const body = document.createElement('div');
    body.className = 'pt-code';
    col.append(heading, body);
    content.append(col);
    return body;
  }
  function showSource() {
    disposeViewer();
    const h = hunks[change];
    const compact = !whole && !!smallChange(h);
    const current = t(editor.isDirty() ? 'timeline.unsaved' : 'timeline.now');
    const previous = t('timeline.past');
    const line = Math.max(0, (revisions[revision]?.line ?? 1) - 1);
    content.className = 'pt-content ' + (compact ? 'pt-inline' : h ? 'pt-compare' : 'pt-identical');
    if (h && (!compact || h.baseCount)) {
      left = sourceView(pane('now', current), compact ? Text.of(h.removed) : working,
        h.baseFromIdx, h.baseCount, !!compact, current);
    }
    if (!compact || h?.nextCount) {
      const old = compact ? Text.of(h.added) : editor.view.state.toText(text!);
      right = sourceView(pane('past', previous), old, h?.nextFromIdx ?? line, h?.nextCount ?? 0, !!compact, previous);
    }
    controls();
  }
  async function showPdf(token: number) {
    disposeViewer();
    content.className = 'pt-content pt-pdf';
    controls();
    try {
      const { showTimelinePdf } = await import('./timelinePdf');
      if (token !== request || !guard(true)) return;
      abort = new AbortController();
      disposePdf = showTimelinePdf(content, {
        path, text: text!,
        currentPdfPath: host.getPdfPath(), initialPage: host.getPdfPage?.(),
        engine: host.engine, lang, signal: abort.signal, current: sameDocument,
      });
    } catch {
      if (token === request && guard()) {
        returnToSource();
        get('feedback').textContent = t('timeline.pdfError');
      }
    }
  }
  function returnToSource() {
    ++request;
    pdf = false;
    if (!hunks.length && text !== null) hunks = differences(text);
    showSource();
  }

  function hideMenu() {
    menu.hidden = true;
    button('more').setAttribute('aria-expanded', 'false');
    detachLiquidGlassElement(menu);
  }
  function prompt(question = '', action?: () => void, clear = false) {
    hideMenu();
    confirm = action;
    ask.hidden = !action;
    get('question').textContent = question;
    button('confirm').textContent = t(clear ? 'timeline.clearYes' : 'timeline.apply');
    button('confirm').classList.toggle('pt-danger', clear);
    for (const node of [content, get('mode'), get('rail'), get('more')]) node.inert = !!action;
    controls();
    if (action) button('cancel').focus();
    else slider.focus();
  }
  button('cancel').onclick = () => prompt();
  button('confirm').onclick = () => {
    const action = confirm;
    prompt();
    if (action && guard()) action();
  };
  button('more').onclick = () => {
    if (!menu.hidden) return hideMenu();
    menu.hidden = false;
    button('more').setAttribute('aria-expanded', 'true');
    syncLiquidGlassElement(menu);
    menu.querySelector<HTMLButtonElement>('button:not(:disabled):not([hidden])')?.focus();
  };
  box.onpointerdown = e => {
    if (!menu.hidden && !menu.contains(e.target as Node) && !button('more').contains(e.target as Node)) hideMenu();
  };
  box.addEventListener('focusin', e => {
    if (!menu.hidden && !menu.contains(e.target as Node) && e.target !== button('more')) hideMenu();
  });
  button('clear').onclick = () => prompt(t('timeline.clearAsk'), async () => {
    if (!guard(true)) return;
    busy = true; pdf = false; text = null; ++request;
    clearTimeout(debounce);
    slider.disabled = true;
    message('timeline.loading');
    button('more').disabled = true;
    try {
      await timelineStore.clear(path, revisions);
      if (sameDocument()) host.onClear?.();
      close();
    } catch {
      if (isOpen()) {
        slider.disabled = revisions.length < 2;
        failure('timeline.clearError');
      }
    }
  }, true);
  async function apply(from: number, to: number, insert: string, line: number) {
    if (!ready() || !guard(true)) return;
    // A different window can clear or evict the selected row while a
    // confirmation is on screen. Recheck both sides at the commit point.
    const token = ++request, id = revisions[revision].id;
    busy = slider.disabled = true;
    controls();
    let selected: string | null;
    try { selected = await timelineStore.read(path, id); }
    catch {
      if (token === request && guard()) {
        slider.disabled = revisions.length < 2;
        failure('timeline.error');
      }
      return;
    }
    if (token !== request || !guard()) return;
    if (selected !== null && selected === text && host.verifyDisk) {
      const current = await host.verifyDisk().catch(() => false);
      if (token !== request || !guard()) return;
      if (!current) {
        revisions = [];
        get('rail').hidden = true;
        return failure('timeline.stale');
      }
    }
    busy = false;
    slider.disabled = revisions.length < 2;
    if (selected === null || selected !== text) return failure('timeline.missing');
    controls();
    if (!guard(true)) return;
    editor.replaceRangeAtomic(from, to, insert, from, true);
    host.onRestored?.(Math.min(line, editor.view.state.doc.lines));
    close();
    editor.jumpToLine(line);
  }
  button('all').onclick = () => {
    hideMenu();
    if (!ready() || !guard(true)) return;
    const snapshot = text!;
    prompt(t(editor.isDirty() ? 'timeline.dirtyAsk' : 'timeline.allAsk'),
      () => apply(0, working.length, snapshot, revisions[revision].line));
  };

  function selection(view: EditorView | undefined, offset: number): LineInterval | undefined {
    const s = window.getSelection();
    if (!view || !s || s.isCollapsed || !s.rangeCount) return;
    const r = s.getRangeAt(0);
    if (!r.intersectsNode(view.contentDOM)) return;
    if (!view.contentDOM.contains(r.startContainer) || !view.contentDOM.contains(r.endContainer)) return { start: -1, end: -1 };
    const from = view.posAtDOM(r.startContainer, r.startOffset), to = view.posAtDOM(r.endContainer, r.endOffset);
    if (from === to) return;
    return {
      start: offset + view.state.doc.lineAt(from).number - 1,
      end: offset + view.state.doc.lineAt(Math.max(from, to - 1)).number,
    };
  }
  function selected() {
    const h = hunks[change], small = content.classList.contains('pt-inline');
    return [selection(left, small ? h.baseFromIdx : 0), selection(right, small ? h.nextFromIdx : 0)] as const;
  }
  function selectionChanged() {
    if (!ready() || confirm) return;
    const label = t(selected().some(Boolean) ? 'timeline.restoreLines' : 'timeline.restore');
    if (button('restore').textContent !== label) button('restore').textContent = label;
    get('feedback').textContent = '';
  }
  document.addEventListener('selectionchange', selectionChanged);
  button('restore').onmousedown = e => e.preventDefault();
  button('restore').onclick = () => {
    if (!ready() || !guard(true)) return;
    const rows = selected();
    const edit = timelineEdit(working, hunks[change], ...rows);
    if (!edit) { get('feedback').textContent = t('timeline.range'); return; }
    const { from, to, insert, removed, added, line } = edit;
    const restore = () => apply(from, to, insert, line);
    if (rows.some(Boolean) || editor.isDirty() || removed + added > 8) {
      const question = !removed ? t('timeline.insertAsk', { n: added }) :
        !added ? t('timeline.deleteAsk', { n: removed }) : t('timeline.linesAsk', { a: removed, b: added });
      prompt(question, restore);
    } else restore();
  };
  button('full').onclick = () => {
    hideMenu();
    if (!ready() || !guard()) return;
    whole = !whole;
    showSource();
    slider.focus();
  };
  function step(delta: number) {
    if (!ready() || !guard() || !hunks[change + delta]) return;
    change += delta;
    showSource();
    if (!box.contains(document.activeElement)) slider.focus();
  }
  button('prev').onclick = () => step(-1);
  button('next').onclick = () => step(1);

  function stamp(index: number) {
    const item = revisions[index], label = labels[index];
    slider.value = String(index);
    get('track').style.setProperty('--pt-at', `${revisions.length === 1 ? 50 : index * 100 / (revisions.length - 1)}%`);
    get('stamp').textContent = label.day + ' ' + label.time;
    get('stamp').title = `${label.exact} · ${t(origins[item.source])}`;
    slider.setAttribute('aria-valuetext', get('stamp').title);
  }
  function differences(next: string) {
    const current = working.toString();
    return current === next ? [] : computeLineDiffHunks(current, next, 0).hunks;
  }
  async function read(index: number, token: number, initial = false) {
    try {
      const next = await timelineStore.read(path, revisions[index].id);
      if (token !== request || !guard()) return;
      if (next === null) return failure('timeline.missing');
      const changes = pdf ? [] : differences(next);
      if (initial && !changes.length && index > 0) {
        stamp(index - 1);
        return read(index - 1, token);
      }
      revision = index; text = next; hunks = changes;
      change = 0; busy = false;
      if (pdf) await showPdf(token);
      else showSource();
    } catch {
      if (token === request && isOpen()) failure('timeline.error');
    }
  }
  let dragging = false;
  function choose() {
    if (!guard() || confirm) return;
    clearTimeout(debounce);
    const index = Number(slider.value), token = ++request;
    stamp(index);
    if (!busy) {
      busy = true;
      controls();
      if (pdf) disposeViewer();
    }
    // While the pointer is pressed, keep the rail at a fixed size and move
    // only its marker. Don't decode or typeset the intermediate revisions.
    if (dragging) return;
    debounce = window.setTimeout(() => void read(index, token), pdf ? 180 : 64);
  }
  slider.onpointerdown = () => { dragging = true; };
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    if (busy) choose();
  }
  window.addEventListener('pointerup', endDrag, true);
  window.addEventListener('pointercancel', endDrag, true);
  slider.onlostpointercapture = endDrag;
  slider.oninput = choose;
  slider.onchange = () => {
    if (Number(slider.value) !== revision && !busy) choose();
  };
  button('source').onclick = () => {
    if (!pdf || !guard()) return;
    if (!busy && text !== null) returnToSource();
    else { pdf = false; controls(); choose(); }
  };
  button('pdf').onclick = () => {
    if (pdf || busy || text === null || get('mode').hidden || !guard(true)) return;
    pdf = true;
    void showPdf(++request);
  };

  function drawRail() {
    const n = revisions.length;
    labels = dateLabels(revisions, lang);
    slider.max = String(n - 1);
    slider.disabled = n < 2;
    const ticks = get('ticks');
    // Give short histories some intermediate ruler marks.
    const minor = Math.max(1, Math.floor(24 / Math.max(n - 1, 1)));
    for (let i = 0; i <= (n - 1) * minor; i++) {
      const tick = document.createElement('i');
      if (i % minor === 0) tick.classList.add(i % (minor * 4) ? 'pt-tick' : 'pt-major');
      ticks.append(tick);
    }
    const dates = get('labels');
    const points = n < 3 ? labels : [labels[0], labels[Math.round((n - 1) / 2)], labels[n - 1]];
    const repeat = points.some((p, i) => points.findIndex(q => q.day === p.day && q.time === p.time) !== i);
    const names = repeat ? [t('timeline.earlier'), t('timeline.later')] : points.map(p =>
      points.some(x => x !== p && x.day === p.day) ? p.time : p.day);
    for (const name of names) {
      const label = document.createElement('span');
      label.textContent = name;
      dates.append(label);
    }
    get('rail').hidden = false;
  }
  function onKey(e: KeyboardEvent) {
    if (e.isComposing || !isOpen() || backdrop.matches(':has(~ .modal-backdrop.visible)')) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (confirm) prompt();
      else if (!menu.hidden) { hideMenu(); button('more').focus(); }
      else close();
    } else if (e.key === 'Tab') {
      const nodes = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
        .filter(el => el.getClientRects().length && !el.closest('[inert]'));
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (!box.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
  }
  window.addEventListener('keydown', onKey, true);
  box.addEventListener('keydown', e => e.stopPropagation());
  async function start() {
    busy = true;
    box.classList.add('pt-opening');
    revealTimer = window.setTimeout(reveal, 100);
    message('timeline.loading');
    try {
      const list = await timelineStore.list(path);
      if (!guard()) return;
      if (!list.length) return failure('timeline.empty');
      revisions = list.slice().reverse();
      drawRail();
      stamp(revisions.length - 1);
      if (!slider.disabled && document.activeElement === button('close')) slider.focus();
      await read(revisions.length - 1, ++request, true);
    } catch {
      if (isOpen()) failure('timeline.error');
    }
  }
  void start();
  return close;
}
