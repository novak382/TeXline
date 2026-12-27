// One fixed-size reading state. Resize the glass surface only at state changes,
// never on animation frames or as the page number changes.
export function readingDock(el: HTMLElement) {
  const glass = document.createElement('span');
  glass.className = 'bubble-glass';
  glass.setAttribute('aria-hidden', 'true');
  const tools = document.createElement('div');
  tools.className = 'pdf-dock-tools';
  tools.append(...el.childNodes);
  const summary = document.createElement('span');
  summary.className = 'pdf-reading-count';
  summary.setAttribute('aria-hidden', 'true');
  el.append(glass, summary, tools);
  const input = el.querySelector<HTMLInputElement>('.pdf-page-input')!;
  input.inputMode = 'numeric';
  let page = '0', total = 0, zoom = 0, reset = 0;
  const showPage = () => {
    reset = 0;
    summary.textContent = page + ' / ' + total;
  };
  input.addEventListener('blur', () => { input.value = page; });
  el.addEventListener('pointerleave', e => {
    const focused = document.activeElement;
    if (e.pointerType === 'mouse' && focused instanceof HTMLButtonElement && el.contains(focused) &&
        !focused.matches(':focus-visible')) focused.blur();
  });
  el.addEventListener('pointerdown', e => {
    if (e.target === summary || e.target === el || e.target === tools) {
      el.tabIndex = -1;
      el.focus({ preventScroll: true });
    }
  });
  return (cur: number, pages: number, percent: number) => {
    const next = String(pages > 0 ? cur : 0);
    const changed = page !== next || pages !== total;
    const zooming = pages > 0 && total === pages && zoom !== percent;
    page = next;
    zoom = percent;
    if (total !== pages) {
      total = pages;
      el.classList.toggle('can-read', total > 0);
      input.style.width = Math.max(26, 10 + String(total).length * 8) + 'px';
    }
    if (document.activeElement !== input && input.value !== page) input.value = page;
    if (zooming || changed) {
      window.clearTimeout(reset);
      if (zooming) {
        summary.textContent = percent + '%';
        reset = window.setTimeout(showPage, 850);
      } else showPage();
    }
  };
}
