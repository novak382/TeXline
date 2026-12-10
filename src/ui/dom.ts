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

export interface MountedModal {
  backdrop: HTMLDivElement;
  box: HTMLElement;
  close: () => void;
}

export function mountModal(opts: {
  boxClass?: string;
  boxStyle?: string;
  html: string;
  onClose?: () => void;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
}): MountedModal {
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
    if (opts.closeOnEsc === false || ev.key !== 'Escape') return;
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
    backdrop.remove();
    opts.onClose?.();
    if (prevFocus?.isConnected) prevFocus.focus();
  };
  if (opts.closeOnBackdrop !== false) {
    backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) close(); });
  }
  window.addEventListener('keydown', onKey, true);
  return { backdrop, box, close };
}
