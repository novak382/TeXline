import { nativePaper } from '../../ui/applePaper';
import { bindMapNodes } from './interactions';
import { containsCursor, cursorLine, retainedNode, sameCursor, type Cursor } from './cursor';
import { tr } from '../../ui/i18n';
import { normalizePathForCompare as key } from '../../bridge/platform';
import { MapFlight, type FlightPoint } from './flight';
import { mountScene } from './scene';
import { nodeLabel } from './nodeLabel';
import type { PaperGraph, PaperLang, PaperLevel, PaperNode } from './types';
import './controller.css';

interface Host {
  lang: PaperLang;
  companion?: boolean;
  transfer?(node: PaperNode, level: PaperLevel): void;
  tile?(): void;
  changed?(node: PaperNode, level: PaperLevel, pinned: boolean): void;
  cursor(): { file: string; line: number; col: number };
  reveal(node: PaperNode, mode: 'source' | 'pdf' | 'near', root: string): Promise<void>;
  refresh(signal: AbortSignal): Promise<PaperGraph>;
  measure(): void;
  dismissPreview(): void;
  previewEquation?(): void;
  onClose(): void;
  onFail(): void;
}
const levels: PaperLevel[] = ['overview', 'relations', 'source'];
const icons = {
  detach: 'M13 4H4v16h16v-9M13 11l8-8m-6 0h6v6',
  dock: 'M13 4H4v16h16v-9M21 3l-10 10m6 0h-6V7',
  tile: 'M3 5h18v14H3z M9 5v14m6-14v14',
  pin: 'M8 4h8M9 4v6l-3 4v1h12v-1l-3-4V4M12 15v6',
  close: 'M14 5l-7 7 7 7',
  source: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  pdf: 'M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9zM13 3v6h6M9 13h6M9 17h4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-2 5 6 6',
};
function create<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '') {
  const el = document.createElement(tag);
  el.className = cls;
  return el;
}

export class PaperMapController {
  private readonly shell = document.getElementById('shell')!;
  private readonly editor = document.getElementById('editor-host')!;
  private readonly root = create('div', 'paper-map');
  private readonly tab = create('button', 'pm-tab');
  private readonly panel = create('div', 'pm-panel');
  private readonly board = create('div', 'pm-board');
  private readonly crumb = create('div', 'pm-crumb');
  private readonly scale = create('nav', 'pm-scale');
  private pin?: HTMLButtonElement;
  private pinned = false;
  private clearNodeEffects?: () => void;
  private readonly input = create('input', 'pm-input');
  private readonly results = create('div', 'pm-results');
  constructor(private graph: PaperGraph, private host: Host) {}
  private readonly flight = new MapFlight(this.editor);
  private readonly abort = new AbortController();
  private readonly observer = new ResizeObserver(() => this.resize());
  private scene?: ReturnType<typeof mountScene>;
  private detach?: () => void;
  private selected!: PaperNode;
  private page = 0;
  private size = '';
  private frame = 0;
  private refreshTimer = 0;
  private pending?: AbortController;
  private closing = false;
  private wheelAt = -Infinity;
  private lastCursor?: Cursor;
  private range?: ReturnType<typeof cursorLine>;
  private stale = false;
  level: PaperLevel = 'overview';

  private button(action: keyof typeof icons, run: () => void) {
    const el = create('button');
    el.dataset.pmAction = action;
    el.title = action === 'detach' || action === 'dock' || action === 'tile' || action === 'pin'
      ? tr(this.host.lang, `map.flow.${action}`) : tr(this.host.lang, `map.toolbar.${action}`);
    el.setAttribute('aria-label', el.title);
    el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[action]}"/></svg>`;
    el.onclick = run;
    return el;
  }

  open(id: string | undefined, level: PaperLevel) {
    const start = this.host.companion ? null : this.flight.captureSource();
    this.selected = (id && this.graph.nodes.find(n => n.id === id)) || this.atCursor();
    this.lastCursor = this.host.cursor();
    this.tab.textContent = tr(this.host.lang, 'map.open');
    this.tab.title = tr(this.host.lang, 'map.toolbar.close');
    this.tab.onclick = () => void this.close();
    if (!this.host.companion) document.getElementById('titlebar-drag')?.before(this.tab);
    this.root.tabIndex = -1;
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', tr(this.host.lang, 'map.open'));
    const back = this.button('close', () => void this.close());
    const search = this.button('search', () => this.search());
    this.input.type = 'search';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.placeholder = search.title;
    this.input.setAttribute('aria-label', search.title);
    this.input.oninput = () => this.matches();
    const nav = create('div', 'pm-nav');
    if (!this.host.companion) nav.append(back);
    nav.append(this.crumb, this.input, search);
    const tools = create('div', 'pm-tools');
    tools.append(this.button('source', () => this.activate('source')), this.button('pdf', () => this.activate('pdf')));
    if (this.host.companion) {
      this.pin = this.button('pin', () => this.togglePin(this.selected));
      tools.append(this.pin, this.button('tile', () => this.host.tile?.()));
    }
    if (this.host.transfer) tools.append(this.button(this.host.companion ? 'dock' : 'detach',
      () => { if (!this.stale) this.host.transfer?.(this.selected, this.level); }));
    nav.append(tools);
    for (const depth of levels) {
      const choice = create('button');
      choice.textContent = tr(this.host.lang, `map.flow.${depth}`);
      choice.dataset.pmDepth = depth;
      choice.onclick = () => { if (depth !== this.level) this.show(depth); };
      this.scale.append(choice);
    }
    this.panel.append(nav, this.results, this.board, this.scale);
    this.root.append(this.panel);
    this.editor.parentElement!.append(this.root);
    this.shell.classList.add('paper-map-open');
    const signal = this.abort.signal;
    this.clearNodeEffects = bindMapNodes(this.board, signal, this.host.lang,
      id => this.graph.nodes.find(n => n.id === id), (node, action) => {
        if (action === 'pin') this.togglePin(node);
        else if (action === 'relations') this.select(node, 'relations');
        else this.activate(action, node);
      }, this.host.companion ? id => this.pinned && id === this.selected.id : undefined);
    window.addEventListener('keydown', e => this.keydown(e), { signal, capture: true });
    this.panel.addEventListener('pointerdown', e => {
      if (e.target !== this.input && !this.results.contains(e.target as Node) && !search.contains(e.target as Node)) this.search(false);
    }, { signal });
    this.panel.addEventListener('wheel', e => {
      if (this.panel.hasAttribute('data-find') || this.panel.querySelector('.pm-actions') || e.altKey || !e.deltaY) return;
      e.preventDefault();
      const now = performance.now(), quiet = now - this.wheelAt > 225;
      this.wheelAt = now;
      if (quiet && Math.abs(e.deltaY) >= (e.ctrlKey ? .1 : 1)) this.step(e.deltaY < 0 ? 1 : -1);
    }, { signal, passive: false });
    if (nativePaper) window.addEventListener('texline-paper-step', e => {
      if (!this.panel.hasAttribute('data-find') && !this.panel.querySelector('.pm-actions')) {
        this.step((e as CustomEvent<number>).detail);
      }
    }, { signal });
    this.show(level, start);
    if (!this.abort.signal.aborted) {
      this.observer.observe(this.board);
      this.root.focus({ preventScroll: true });
    }
  }

  private atCursor(cursor = this.host.cursor()) {
    if (this.range?.graph !== this.graph || this.range.line !== cursor.line || this.range.file !== cursor.file)
      this.range = cursorLine(this.graph, cursor);
    return this.range.at(cursor);
  }

  private step(delta: number) {
    const level = levels[levels.indexOf(this.level) + delta];
    if (level) this.show(level);
  }

  inspect(id: string) {
    const target = this.graph.nodes.find(n => n.id === id);
    if (target && !this.closing && !this.stale) this.select(target,'relations');
  }

  inspectSelected() {
    if (!this.closing && !this.stale) this.select(this.selected,'relations');
  }

  private show(level: PaperLevel, start?: FlightPoint | null) {
    if (this.closing || this.stale) return;
    this.search(false);
    if (level === 'source' && !this.host.companion) {
      const cursor = this.host.cursor(), n = this.selected;
      if (key(n.filePath) !== key(cursor.file)) return this.activate('near');
      if (!containsCursor(n, cursor)) {
        this.lastCursor = { file: cursor.file, line: n.startLine, col: (n.startColumn ?? 1) - 1 };
        void this.host.reveal(n, 'near', this.graph.rootPath);
      }
    } else this.host.dismissPreview();
    if (level === 'source' && this.host.companion && (this.level !== 'source' ||
      key(this.host.cursor().file) !== key(this.selected.filePath) || !containsCursor(this.selected, this.host.cursor()))) {
      void this.host.reveal(this.selected, 'near', this.graph.rootPath);
    }
    const previous = this.flight.capture(this.scene?.origin);
    this.level = level;
    this.page = 0;
    this.root.dataset.level = level;
    this.panel.toggleAttribute('data-pm-rail', level === 'source' && !this.host.companion);
    this.shell.classList.toggle('paper-map-near', level === 'source');
    this.editor.inert = level !== 'source';
    this.host.measure();
    const index = levels.indexOf(level);
    [...this.scale.children].forEach((el, i) => {
      const btn = el as HTMLButtonElement;
      btn.dataset.pmAction = i === index + 1 ? 'zoomIn' : i === index - 1 ? 'zoomOut' : levels[i];
      btn.setAttribute('aria-current', i === index ? 'step' : 'false');
    });
    this.scale.style.setProperty('--pm-depth', String(index));
    this.draw(start === undefined ? 'zoom' : 'enter', start, previous);
    if (nativePaper && level === 'source' && !this.host.companion && this.selected.kind === 'equation') {
      const node = this.selected;
      requestAnimationFrame(() => {
        if (this.selected === node && !this.closing && !this.stale && !this.abort.signal.aborted &&
            this.level === 'source' && containsCursor(node, this.host.cursor())) this.host.previewEquation?.();
      });
    }
  }

  private draw(mode: 'zoom' | 'enter' | 'still', source?: FlightPoint | null, previous?: FlightPoint | null) {
    if (this.closing || this.stale) return;
    const width = this.board.clientWidth, height = this.board.clientHeight;
    if (!width || !height) return;
    this.size = width + '/' + height;
    this.clearNodeEffects?.();
    this.flight.cancel();
    this.detach?.();
    this.detach = undefined;
    this.scene?.dispose();
    const graph = this.graph, selected = this.selected, lang = this.host.lang;
    const parent = graph.nodes.find(n => n.id === selected.parentId);
    const home = create('button');
    home.textContent = graph.title || graph.rootPath.split(/[\\/]/).pop()!;
    home.title = home.textContent;
    home.onclick = () => this.show('overview');
    this.crumb.replaceChildren(home);
    if (selected.kind !== 'document') {
      const detail = create('button'), separator = create('i');
      separator.textContent = '/';
      const focus = parent?.kind === 'section' ? parent : selected;
      detail.textContent = focus.kind === 'section' ? focus.title : nodeLabel(focus, lang);
      detail.title = detail.textContent;
      detail.onclick = () => this.select(focus, 'relations');
      this.crumb.append(separator, detail);
    }
    if (graph.truncated || graph.coverage?.complete === false) {
      const partial = create('span');
      partial.textContent = tr(lang, 'map.toolbar.partial');
      const names = { unread: 'map.coverage.unread', dynamic: 'map.coverage.dynamic',
        conditional: 'map.coverage.conditional', cycle: 'map.coverage.cycle', repeated: 'map.coverage.repeated',
        budget: 'map.coverage.budget', unlinked: 'map.coverage.unlinked',
        ambiguous: 'map.coverage.ambiguous', local: 'map.coverage.local' } as const;
      partial.title = (graph.coverage?.issues ?? []).slice(0, 6).map(issue =>
        tr(lang, names[issue.reason]) + ' · ' + issue.filePath.split(/[\\/]/).pop() + ' ' + issue.line +
        (issue.target ? ' → ' + issue.target.slice(0, 100) : '')).join('\n');
      this.crumb.append(partial);
    }
    const scene = this.scene = mountScene(this.board, {
      graph, selected, lang, width, height, level: this.level, page: this.page,
      onSelect: n => this.select(n, this.level === 'overview' ? 'relations' : this.level),
      onActivate: n => this.activate('source', n),
      onPage: delta => { this.page = (this.page + delta + scene.pages) % scene.pages; this.draw('still'); },
    });
    if (this.pin) {
      this.pin.setAttribute('aria-pressed', String(this.pinned));
      this.pin.title = tr(lang, this.pinned ? 'map.flow.follow' : 'map.flow.pin');
      this.pin.setAttribute('aria-label', this.pin.title);
    }
    this.host.changed?.(selected, this.level, this.pinned);
    if (this.level === 'source' && !this.host.companion) this.detach = this.flight.attach(this.root, scene.selected);
    if (nativePaper) return;
    if (mode === 'zoom') void this.flight.zoom(this.root, scene.origin, previous);
    else if (mode === 'enter') void this.flight.enter(this.root, scene.origin, source);
  }

  private resize() {
    if (this.frame || this.closing) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.size !== this.board.clientWidth + '/' + this.board.clientHeight) this.draw('still');
    });
  }

  private select(node: PaperNode, level: PaperLevel) {
    if (this.stale || !this.graph.nodes.includes(node)) return;
    this.selected = node;
    this.show(level);
    this.root.focus({ preventScroll: true });
  }

  private togglePin(node: PaperNode) {
    if (this.stale) return;
    this.pinned = node !== this.selected || !this.pinned;
    this.select(this.pinned ? node : this.atCursor(), this.level);
  }

  private activate(mode: 'source' | 'pdf' | 'near', target = this.selected) {
    if (this.closing || this.stale || this.pending || this.refreshTimer || !this.graph.nodes.includes(target)) return;
    let node = target;
    if (mode === 'pdf' && /\.bib$/i.test(node.filePath)) {
      const cite = this.graph.edges.find(e => e.to === node.id && e.origin === 'explicit' && e.kind === 'cite');
      if (!cite) return this.host.onFail();
      node = { ...node, filePath: cite.filePath, startLine: cite.line, startColumn: cite.column };
    }
    if (!this.host.companion) this.dispose();
    void this.host.reveal(node, mode, this.graph.rootPath).catch(() => this.host.onFail());
  }

  private search(open = !this.panel.hasAttribute('data-find')) {
    this.panel.toggleAttribute('data-find', open);
    this.results.replaceChildren();
    this.input.value = '';
    if (open) this.input.focus();
  }

  private matches() {
    this.results.replaceChildren();
    const q = this.input.value.trim().toLowerCase();
    if (!q || this.stale) return;
    const { lang } = this.host, graph = this.graph;
    const list = graph.nodes.filter(n =>
      [nodeLabel(n, lang), n.title, n.label, n.labels?.join(' '), n.key, n.bib?.author, n.bib?.year,
        n.startLine, n.filePath.split(/[\\/]/).pop()].join(' ').toLowerCase().includes(q));
    if (!list.length) { this.results.textContent = tr(lang, 'map.toolbar.noMatch'); return; }
    const size = 7, pages = Math.ceil(list.length / size);
    const render = (page: number) => {
      if (this.stale || this.closing || this.graph !== graph) return;
      this.results.replaceChildren();
      this.results.scrollTop = 0;
      for (const n of list.slice(page * size, (page + 1) * size)) {
        const label = nodeLabel(n, lang);
        const row = create('button'), pos = create('span');
        pos.textContent = n.startLine + '_';
        row.textContent = [label, n.title === label ? '' : n.title, n.label || n.key].filter(Boolean).join('  ');
        row.title = row.textContent + '\n' + n.filePath + ':' + n.startLine + ':' + (n.startColumn ?? 1);
        row.append(pos);
        row.onclick = () => this.select(n, 'relations');
        this.results.append(row);
      }
      for (const delta of [-1, 1]) {
        if (page + delta < 0 || page + delta >= pages) continue;
        const more = create('button');
        more.dataset.pmSearchPage = delta > 0 ? 'next' : 'prev';
        more.textContent = tr(lang, delta > 0 ? 'map.nextGroup' : 'map.prevGroup') + '  ' + (page + 1) + ' / ' + pages;
        more.onclick = () => { render(page + delta); this.input.focus({ preventScroll: true }); };
        this.results.append(more);
      }
    };
    render(0);
  }

  private keydown(e: KeyboardEvent) {
    if ((e.target as Element)?.closest?.('.pm-actions') || this.closing || e.defaultPrevented || e.isComposing || e.altKey) return;
    const inside = this.root.contains(e.target as Node);
    if (!this.host.companion && !inside && this.level === 'source' && (e.key !== 'Escape' ||
      this.editor.querySelector('.cm-tooltip-autocomplete, .cm-tooltip-lint'))) return;
    if (document.querySelector('.modal-backdrop.visible, .popover.visible')) return;
    const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
    if (e.key === 'Escape') {
      stop();
      if (this.panel.hasAttribute('data-find')) { this.search(false); this.root.focus(); }
      else void this.close();
    } else if (this.input === e.target) {
      if (e.key === 'Enter') { stop(); this.results.querySelector('button')?.click(); }
      if (e.key === 'PageDown' || e.key === 'PageUp') {
        stop();
        this.results.querySelector<HTMLButtonElement>(e.key === 'PageDown'
          ? '[data-pm-search-page="next"]' : '[data-pm-search-page="prev"]')?.click();
      }
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      stop(); this.search(true);
    } else if (!e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
      stop(); this.activate('source');
    } else if (['+', '=', '-', '0'].includes(e.key)) {
      stop();
      if (e.key === '0') this.show('overview');
      else this.step(e.key === '-' ? -1 : 1);
    } else if (['ArrowLeft', 'ArrowRight'].includes(e.key) && !e.ctrlKey && !e.metaKey) {
      stop();
      const list = this.graph.nodes, at = list.indexOf(this.selected) + (e.key === 'ArrowLeft' ? -1 : 1);
      if (list[at]) this.select(list[at], this.level);
    }
  }

  follow() {
    if ((!this.host.companion && this.level !== 'source') || this.pinned || this.stale || this.closing || this.pending || this.refreshTimer) return;
    const cursor = this.host.cursor();
    if (sameCursor(this.lastCursor, cursor)) return;
    this.lastCursor = cursor;
    const target = this.atCursor(cursor);
    if (target === this.selected) return;
    this.selected = target;
    this.page = 0;
    this.resizeSelection();
  }

  updateGraph(next: PaperGraph, id?: string, level?: PaperLevel) {
    if (this.closing) return;
    if (!next.nodes.length) { this.dispose(); this.host.onFail(); return; }
    const cursor = this.host.cursor();
    const follow = !this.pinned && (this.level === 'source' ||
      (this.host.companion && !sameCursor(this.lastCursor, cursor)));
    const retained = !id && !follow ? retainedNode(this.graph, next, this.selected) : undefined;
    this.graph = next;
    this.range = undefined;
    this.lastCursor = cursor;
    this.stale = false;
    this.board.removeAttribute('aria-busy');
    const found = id && next.nodes.find(n => n.id === id);
    this.selected = found || retained || this.atCursor(cursor);
    if (this.pinned && !retained) this.pinned = false;
    this.page = 0;
    if (level && level !== this.level) this.show(level);
    else { this.draw('still'); if (this.input.value) this.matches(); }
  }

  private resizeSelection() {
    this.size = '';
    this.resize();
  }

  // Never keep a stale PDF canvas, hover menu, or navigation target live
  // during the debounce interval. The companion receives its replacement
  // graph over the editor bridge and must not initiate an independent load.
  markStale() {
    if (this.closing || this.stale) return;
    this.stale = true;
    if (nativePaper) window.dispatchEvent(new Event('texline-paper-abort'));
    this.board.setAttribute('aria-busy', 'true');
    this.clearNodeEffects?.();
    this.flight.cancel();
    this.detach?.();
    this.detach = undefined;
    this.scene?.dispose();
    this.scene = undefined;
    this.range = undefined;
    this.crumb.replaceChildren();
    this.results.replaceChildren();
  }

  invalidate() {
    if (this.closing) return;
    this.markStale();
    clearTimeout(this.refreshTimer);
    this.pending?.abort();
    this.refreshTimer = window.setTimeout(async () => {
      this.refreshTimer = 0;
      const request = this.pending = new AbortController();
      try {
        const graph = await this.host.refresh(request.signal);
        if (request.signal.aborted || this.closing) return;
        this.updateGraph(graph);
      } catch (error) {
        if (request.signal.aborted || this.closing) return;
        if (error instanceof DOMException && error.name === 'AbortError') this.invalidate();
        else { this.dispose(); this.host.onFail(); }
      } finally {
        if (this.pending === request) this.pending = undefined;
      }
    }, 380);
  }

  async close() {
    if (this.closing) return;
    this.closing = true;
    try { if (!nativePaper) await this.flight.leave(this.root, this.scene?.origin); }
    finally {
      if (!this.abort.signal.aborted) {
        this.dispose();
        this.editor.querySelector<HTMLElement>('.cm-content')?.focus({ preventScroll: true });
      }
    }
  }

  dispose() {
    if (this.abort.signal.aborted) return;
    this.closing = true;
    if (nativePaper && this.level === 'source') this.host.dismissPreview();
    if (nativePaper) window.dispatchEvent(new Event('texline-paper-abort'));
    this.abort.abort();
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.refreshTimer);
    this.pending?.abort();
    this.flight.dispose();
    this.scene?.dispose();
    this.root.remove();
    this.tab.remove();
    this.editor.inert = false;
    this.shell.classList.remove('paper-map-open', 'paper-map-near');
    this.host.measure();
    this.host.onClose();
  }
}
