import { tr } from '../../ui/i18n';
import { attachPreviewGlass } from '../../ui/liquidGlass';
import type { PaperLang, PaperNode } from './types';

type Action = 'relations' | 'source' | 'pdf' | 'pin';
export function bindMapNodes(board: HTMLElement, signal: AbortSignal, lang: PaperLang,
    lookup: (id: string) => PaperNode | undefined,
    run: (node: PaperNode, action: Action) => void, pinned?: (id: string) => boolean) {
  const root = board.parentElement!;
  let close: (() => void) | undefined, lit: HTMLElement | null = null;
  const get = (target: EventTarget | null) => target instanceof Element ?
    target.closest<HTMLElement>('[data-pm-node]') : null;
  function highlight(mark: HTMLElement | null) {
    if (lit === mark) return;
    lit = mark;
    const adjacent = new Set<string>();
    const id = lit?.dataset.pmNode;
    for (const wire of board.querySelectorAll<SVGPathElement>('path[data-pm-from]')) {
      const { pmFrom, pmTo } = wire.dataset;
      const linked = !!id && (pmFrom === id || pmTo === id);
      if (linked) { if (pmFrom) adjacent.add(pmFrom); if (pmTo) adjacent.add(pmTo); }
      wire.classList.toggle('pm-traced', linked);
    }
    board.classList.toggle('pm-tracing', adjacent.size > 0);
    for (const n of board.querySelectorAll<HTMLElement>('[data-pm-node]'))
      n.classList.toggle('pm-linked', adjacent.has(n.dataset.pmNode!));
  }
  function show(el: HTMLElement, x: number, y: number) {
    const node = lookup(el.dataset.pmNode!);
    if (!node) return;
    close?.();
    highlight(el);
    const menu = document.createElement('div');
    menu.className = 'pm-actions';
    menu.setAttribute('role', 'menu');
    const abort = new AbortController();
    const add = (text: string, onClick: () => void, action: string) => {
      const button = document.createElement('button');
      button.setAttribute('role', 'menuitem');
      button.dataset.pmMenu = action;
      button.textContent = text;
      button.onclick = () => { dismiss(); onClick(); };
      menu.append(button);
    };
    const act = (text: string, action: Action) => add(text, () => run(node, action), action);
    act(tr(lang, 'map.flow.explore'), 'relations');
    act(tr(lang, 'map.toolbar.source'), 'source');
    act(tr(lang, 'map.toolbar.pdf'), 'pdf');
    if (pinned) act(tr(lang, pinned(node.id) ? 'map.flow.follow' : 'map.flow.pin'), 'pin');
    const cite = node.kind === 'reference';
    const key = cite ? node.key : node.label ?? node.labels?.[0];
    if (key && !/[\\{}%#\s,]/u.test(key)) {
      const value = '\\' + (cite ? 'cite' : 'ref') + '{' + key + '}';
      add(tr(lang, cite ? 'map.flow.copyCite' : 'map.flow.copyRef'), () => {
        const report = (ok: boolean) => {
          if (signal.aborted || !el.isConnected) return;
          const note = document.createElement('span');
          note.className = 'pm-copy-state';
          note.setAttribute('role', 'status');
          note.textContent = tr(lang, ok ? 'map.flow.copied' : 'map.flow.copyFailed');
          root.append(note);
          const timer = window.setTimeout(() => { note.remove(); signal.removeEventListener('abort', clear); }, 1150);
          function clear() { clearTimeout(timer); note.remove(); }
          signal.addEventListener('abort', clear, { once: true });
        };
        if (!navigator.clipboard) report(false);
        else void navigator.clipboard.writeText(value).then(() => report(true), () => report(false));
      }, 'copy');
    }
    root.append(menu);
    const rect = root.getBoundingClientRect();
    const nodeRect = el.getBoundingClientRect();
    const near = nodeRect.bottom + 9, far = nodeRect.top - 9 - menu.offsetHeight;
    const top = near + menu.offsetHeight < rect.bottom - 10 ? near : far > rect.top + 8 ? far : y;
    menu.style.left = Math.max(6, Math.min(x - rect.left - menu.offsetWidth / 2, rect.width - menu.offsetWidth - 6)) + 'px';
    menu.style.top = Math.max(5, Math.min(top - rect.top, rect.height - menu.offsetHeight - 5)) + 'px';
    const glass = attachPreviewGlass(menu, document.documentElement.classList.contains('theme-dark'));
    function dismiss() {
      abort.abort();
      glass?.();
      menu.remove();
      close = undefined;
      highlight(null);
    }
    close = dismiss;
    const options = { capture: true, signal: abort.signal };
    window.addEventListener('pointerdown', e => { if (!menu.contains(e.target as Node)) dismiss(); }, options);
    window.addEventListener('blur', dismiss, options);
    const items = [...menu.querySelectorAll('button')];
    items[0].focus({ preventScroll: true });
    menu.onkeydown = e => {
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Tab' || e.key === 'Escape') { dismiss(); el.focus({ preventScroll: true }); }
      else if (['ArrowUp','ArrowDown','Home','End'].includes(e.key))
        items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 :
          (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
      else return;
      e.preventDefault();
    };
  }
  board.addEventListener('contextmenu', e => {
    const el = get(e.target);
    if (el) { e.preventDefault(); show(el, e.clientX, e.clientY); }
  }, { signal });
  board.addEventListener('keydown', e => {
    const el = get(e.target);
    if (!el || !(e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10')) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    show(el, r.x + r.width / 2, r.y + r.height / 2);
  }, { signal });
  board.addEventListener('pointerover', e => { if (!close && e.pointerType !== 'touch') highlight(get(e.target)); }, { signal });
  board.addEventListener('pointerout', e => { if (!close) highlight(get(e.relatedTarget)); }, { signal });
  board.addEventListener('focusin', e => { if (!close) highlight(get(e.target)); }, { signal });
  board.addEventListener('focusout', () => { if (!close) highlight(null); }, { signal });
  const reset = () => { close?.(); highlight(null); };
  signal.addEventListener('abort', reset, { once: true });
  return reset;
}
