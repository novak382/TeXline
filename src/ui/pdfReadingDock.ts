import { monoIcon } from './icons';

export function embeddedDockMarkup() {
  const EMB_ICONS = {
    historyBack: monoIcon('arrowLeft'), back: monoIcon('back'), next: monoIcon('chevronRight'),
    search: monoIcon('search'), loupe: monoIcon('loupe'), view: monoIcon('pdf'), more: monoIcon('more'),
  };
  return `<div class="pdf-float-dock emb-pdf-dock" id="emb-pdf-dock" role="toolbar">
        <button type="button" class="pdf-dock-btn emb-auto-hide" id="emb-btn-back" disabled>${EMB_ICONS.historyBack}</button>
        <span class="pdf-dock-sep emb-auto-hide" id="emb-back-sep" aria-hidden="true"></span>
        <div class="pdf-dock-group">
          <button type="button" class="pdf-dock-btn" id="emb-btn-prev">${EMB_ICONS.back}</button>
          <div class="pdf-dock-page"><input class="pdf-page-input" id="emb-page-input" value="0" /><span class="pdf-page-total" id="emb-page-total">/ 0</span></div>
          <button type="button" class="pdf-dock-btn" id="emb-btn-next">${EMB_ICONS.next}</button>
        </div>
        <span class="pdf-dock-sep emb-sep-zoom" aria-hidden="true"></span>
        <div class="pdf-dock-group emb-zoom-group">
          <button type="button" class="pdf-dock-btn emb-zoom-step" id="emb-zoom-out">−</button>
          <button type="button" class="pdf-dock-zoom" id="emb-zoom-label">100%</button>
          <button type="button" class="pdf-dock-btn emb-zoom-step" id="emb-zoom-in">+</button>
        </div>
        <span class="pdf-dock-sep" aria-hidden="true"></span>
        <div class="pdf-dock-group">
          <button type="button" class="pdf-dock-btn" id="emb-btn-find">${EMB_ICONS.search}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-loupe" aria-pressed="false">${EMB_ICONS.loupe}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-view">${EMB_ICONS.view}</button>
          <button type="button" class="pdf-dock-btn" id="emb-btn-more">${EMB_ICONS.more}</button>
        </div>
      </div>`;
}

// One fixed-size reading state. Resize the glass surface only at state changes,
// never on animation frames or as the page number changes.
export function readingDock(el: HTMLElement, navigate: (page: number) => void, returnFocus?: HTMLElement) {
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
  const clearInvalid = () => input.removeAttribute('aria-invalid');
  input.addEventListener('focus', () => input.select());
  input.addEventListener('input', clearInvalid);
  const restore = () => { clearInvalid(); input.value = page; };
  input.addEventListener('blur', restore);
  input.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
    ev.stopPropagation();
    if (ev.isComposing || ev.keyCode === 229) return;
    ev.preventDefault();
    if (ev.key === 'Enter') {
      const target = parsePageNumber(input.value, total);
      if (target == null) {
        input.setAttribute('aria-invalid', 'true');
        input.select();
        return;
      }
      navigate(target);
    }
    // A WebView in an inactive window does not always dispatch blur.
    restore();
    input.blur();
    returnFocus?.focus({preventScroll:true});
  });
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
      clearInvalid();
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

/** Accept decimal digits typed directly or with a full-width IME, never a numeric prefix. */
export function parsePageNumber(value: string, total: number): number | undefined {
  const digits = value.trim().replace(/[０-９]/g, d => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  if (!/^[0-9]+$/.test(digits)) return;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n >= 1 && n <= total ? n : undefined;
}
