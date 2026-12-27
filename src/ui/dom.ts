export const escHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const qs = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string): T =>
  root.querySelector<T>(sel)!;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  html?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

// The ::after mark is the only moving part. Read its painted position before
// changing the selection so a rapid second click can reverse mid-flight.
export function takeSelection(el: HTMLElement | null) {
  if (!el || !el.isConnected || typeof KeyframeEffect === 'undefined' ||
      !('pseudoElement' in KeyframeEffect.prototype)) return;
  const flight = el.getAnimations({ subtree: true }).find(a => a.id === 'tl-selection');
  const reduced = el.closest('.reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rect = el.getBoundingClientRect();
  const m = flight && !reduced ? getComputedStyle(el, '::after').transform : 'none';
  flight?.cancel();
  if (reduced || !rect.width || !rect.height) return;
  const transform = m === 'none' ? null : new DOMMatrixReadOnly(m);
  return {
    x: rect.left + rect.width / 2 + (transform?.e ?? 0),
    y: rect.top + rect.height / 2 + (transform?.f ?? 0),
    width: (rect.width - (el.classList.contains('buffer-tab') ? 16 : 0)) * (transform?.a ?? 1),
    height: rect.height * (transform?.d ?? 1),
  };
}

export function settleSelection(el: HTMLElement, from: ReturnType<typeof takeSelection>): void {
  if (!from) return;
  const rect = el.getBoundingClientRect();
  const line = el.classList.contains('buffer-tab');
  const width = rect.width - (line ? 16 : 0);
  if (width <= 0 || !rect.height) return;
  const dx = from.x - (rect.left + rect.width / 2);
  const dy = line ? 0 : from.y - (rect.top + rect.height / 2);
  const travel = Math.hypot(dx, dy);
  if (travel < 1 || travel > 520) return;
  const vertical = Math.abs(dy) > Math.abs(dx);
  const axis = vertical ? rect.height : width;
  const stretch = Math.min(travel * .15, line ? 26 : 7) / axis;
  const frame = (p: number, extra: number) => {
    const sx = 1 + p * (from.width / width - 1) + (vertical ? 0 : extra);
    const sy = line ? 1 : 1 + p * (from.height / rect.height - 1) + (vertical ? extra : 0);
    return { transform: `translate(${dx * p}px,${dy * p}px) scale(${sx},${sy})` };
  };
  el.animate([
    { ...frame(1, 0), easing: 'cubic-bezier(.24,0,.54,.4)' },
    { ...frame(.49, stretch), offset: .34, easing: 'cubic-bezier(.24,.635,.32,1)' },
    { ...frame(0, 0) },
  ], { pseudoElement: '::after', duration: Math.min(225, 156 + travel * .23), id: 'tl-selection' });
}

export function selectSegment(next: HTMLElement | null): void {
  if (!next?.parentElement || next.classList.contains('active')) return;
  const previous = next.parentElement.querySelector<HTMLElement>(':scope > .active');
  const from = takeSelection(previous);
  previous?.classList.remove('active');
  next.classList.add('active');
  settleSelection(next, from);
}

export interface MountedModal {
  backdrop: HTMLDivElement;
  box: HTMLElement;
  close: () => void;
  isOpen: () => boolean;
}

// Invalidate the old cleanup if the same surface opens and closes again mid-fade.
const pendingExits = new WeakMap<HTMLElement, Animation>();
export function afterSurfaceExit(node: HTMLElement, cleanup: () => void): void {
  const fade = node.getAnimations?.().find(a => 'transitionProperty' in a && a.transitionProperty === 'opacity');
  if (!fade) {
    pendingExits.delete(node);
    cleanup();
    return;
  }
  pendingExits.set(node, fade);
  const finish = () => {
    if (pendingExits.get(node) !== fade) return;
    pendingExits.delete(node);
    if (!node.classList.contains('visible')) cleanup();
  };
  void fade.finished.then(finish, finish);
}

export function mountModal(opts: {
  boxClass?: string;
  boxStyle?: string;
  html: string;
  onClose?: () => void;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
}): MountedModal {
  // A new dialog can reuse field IDs before the previous exit has finished.
  for (const closing of document.querySelectorAll('body > .modal-backdrop[inert]:not(.visible)')) closing.remove();
  const prevFocus = document.activeElement as HTMLElement | null;
  const backdrop = el('div', 'modal-backdrop visible');
  const box = el('div', opts.boxClass || 'workbench-box', opts.html);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  if (opts.boxStyle) box.setAttribute('style', opts.boxStyle);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  let closed = false;
  const onKey = (ev: KeyboardEvent) => {
    if (ev.isComposing || ev.keyCode === 229 || opts.closeOnEsc === false || ev.key !== 'Escape') return;
    const visibleModals = Array.from(document.querySelectorAll('body > .modal-backdrop.visible'));
    if (visibleModals.length && visibleModals[visibleModals.length - 1] !== backdrop) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey, true);
    const restore = backdrop.contains(document.activeElement) || document.activeElement === document.body;
    backdrop.inert = true;
    backdrop.classList.remove('visible');
    afterSurfaceExit(backdrop, () => backdrop.remove());
    opts.onClose?.();
    if (restore && prevFocus?.isConnected && (document.activeElement === document.body || backdrop.contains(document.activeElement))) {
      prevFocus.focus({ preventScroll: true });
    }
  };
  if (opts.closeOnBackdrop !== false) {
    backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) close(); });
  }
  window.addEventListener('keydown', onKey, true);
  return { backdrop, box, close, isOpen: () => !closed && backdrop.isConnected };
}

export interface ModalShell extends MountedModal {
  body: HTMLElement;
  footer: HTMLElement;
}

export function createModalShell(opts: {
  title: string;
  width?: number;
  bodyHtml: string;
  footerHtml?: string;
  onClose?: () => void;
}): ModalShell {
  const w = opts.width || 520;
  const mounted = mountModal({
    boxStyle: `width:min(${w}px,calc(100vw - 36px));height:auto;max-height:calc(100vh - 56px)`,
    html: `<div class="wb-header"><strong class="wb-header-title">${escHtml(opts.title)}</strong></div>
      <div class="workbench-body" style="display:block;flex:1 1 auto;min-height:0;padding:16px 18px;overflow-y:auto">${opts.bodyHtml}</div>
      <div class="workbench-foot" style="justify-content:flex-end;gap:8px">${opts.footerHtml || ''}</div>`,
    onClose: opts.onClose,
  });
  const body = mounted.box.querySelector<HTMLElement>('.workbench-body')!;
  const footer = mounted.box.querySelector<HTMLElement>('.workbench-foot')!;
  mounted.box.querySelectorAll<HTMLElement>('[data-close]').forEach((b) => b.addEventListener('click', mounted.close));
  return { ...mounted, body, footer };
}
