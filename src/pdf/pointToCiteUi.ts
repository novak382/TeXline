import type { CiteCandidate } from './pointToCite';
import { type Lang, tr } from '../ui/i18n';

export interface CiteClickRequest {
  page: number;
  xPt: number;
  yPt: number;
  clientX: number;
  clientY: number;
  destName?: string;
}

export interface PointToCitePayload {
  reqId: string;
  pdfPath: string;
  synctexPdfPath?: string;
  docDir?: string;
  page: number;
  xPt: number;
  yPt: number;
  clientX: number;
  clientY: number;
  destName?: string;
  pickedKey?: string;
  pickedKind?: CiteCandidate['kind'];
}

export interface PointToCiteResult {
  reqId: string;
  status: 'inserted' | 'duplicate' | 'ambiguous' | 'empty' | 'error';
  insertText?: string;
  key?: string;
  merged?: boolean;
  candidates?: CiteCandidate[];
  message?: string;
}

function clampLocalPosition(host: HTMLElement, clientX: number, clientY: number, boxW: number, boxH: number): { left: number; top: number; isLocal: boolean } {
  const pad = 10;
  if (host.classList.contains('emb-pdf-stage')) {
    const hr = host.getBoundingClientRect();
    const sx = hr.width > 0 ? host.clientWidth / hr.width : 1;
    const sy = hr.height > 0 ? host.clientHeight / hr.height : 1;
    const x = (clientX - hr.left) * sx;
    const y = (clientY - hr.top) * sy;
    let left = Math.max(pad, Math.min(host.clientWidth - boxW - pad, x - boxW * 0.5));
    let top = y - boxH - 12;
    if (top < pad) top = Math.min(host.clientHeight - boxH - 54, y + 14);
    return { left: Math.round(left), top: Math.round(Math.max(pad, top)), isLocal: true };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(pad, Math.min(vw - boxW - pad, clientX - boxW * 0.5));
  let top = clientY - boxH - 14;
  if (top < 52) top = Math.min(vh - boxH - 58, clientY + 16);
  return { left: Math.round(left), top: Math.round(Math.max(50, top)), isLocal: false };
}

export function showCiteTargetRipple(wrap: HTMLElement | null | undefined, relX: number, relY: number): void {
  if (!wrap || !wrap.isConnected) return;
  if (document.documentElement.classList.contains('reduce-motion')) return;
  const ring = document.createElement('span');
  ring.className = 'pdf-cite-ripple';
  ring.setAttribute('aria-hidden', 'true');
  ring.style.left = `${Math.round(relX)}px`;
  ring.style.top = `${Math.round(relY)}px`;
  const core = document.createElement('span');
  core.className = 'pdf-cite-ripple-core';
  ring.appendChild(core);
  wrap.appendChild(ring);
  window.setTimeout(() => ring.remove(), 520);
}

const activeToasts = new WeakMap<HTMLElement, { el: HTMLElement; timer: number }>();

const CHECK_SVG = `<svg class="pdf-cite-toast-ico" viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 6.4L4.9 9.1L9.9 3.4"/></svg>`;
const RETICLE_SVG = `<svg class="pdf-cite-picker-ico" viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="M7 1.4v1.8M7 10.8v1.8M1.4 7h1.8M10.8 7h1.8"/></svg>`;

export function showCiteFeedbackPill(
  host: HTMLElement,
  clientX: number,
  clientY: number,
  text: string,
  muted = false,
  codeToken?: string,
): void {
  const prev = activeToasts.get(host);
  if (prev) {
    window.clearTimeout(prev.timer);
    prev.el.remove();
    activeToasts.delete(host);
  }
  const el = document.createElement('div');
  el.className = `pdf-cite-toast${muted ? ' is-muted' : ''}`;
  el.setAttribute('role', 'status');
  if (!muted && codeToken) {
    el.innerHTML = CHECK_SVG;
    const lbl = document.createElement('span');
    lbl.className = 'pdf-cite-toast-verb';
    lbl.textContent = text;
    const code = document.createElement('code');
    code.className = 'pdf-cite-toast-code';
    code.textContent = codeToken;
    el.append(lbl, code);
  } else {
    el.textContent = text;
  }
  host.appendChild(el);
  const w = Math.max(120, Math.min(360, el.offsetWidth || 190));
  const h = el.offsetHeight || 30;
  const pos = clampLocalPosition(host, clientX, clientY, w, h);
  el.style.position = pos.isLocal ? 'absolute' : 'fixed';
  el.style.left = `${pos.left}px`;
  el.style.top = `${pos.top}px`;
  window.requestAnimationFrame(() => el.classList.add('visible'));

  const timer = window.setTimeout(() => {
    el.classList.remove('visible');
    window.setTimeout(() => {
      el.remove();
      if (activeToasts.get(host)?.el === el) activeToasts.delete(host);
    }, 200);
  }, muted ? 1550 : 1900);
  activeToasts.set(host, { el, timer });
}

const activePickers = new WeakMap<HTMLElement, () => void>();

export function closeCiteCandidatePicker(host: HTMLElement): void {
  activePickers.get(host)?.();
}

export function showCiteCandidatePicker(
  host: HTMLElement,
  clientX: number,
  clientY: number,
  candidates: CiteCandidate[],
  lang: Lang,
  onPick: (cand: CiteCandidate) => void,
): void {
  closeCiteCandidatePicker(host);
  const prevToast = activeToasts.get(host);
  if (prevToast) {
    window.clearTimeout(prevToast.timer);
    prevToast.el.remove();
    activeToasts.delete(host);
  }
  if (!candidates.length) return;

  const list = candidates.slice(0, 7);
  const el = document.createElement('div');
  el.className = 'pdf-cite-picker';
  el.setAttribute('role', 'listbox');
  el.setAttribute('aria-label', tr(lang, 'citeUi.chooseReference'));

  const head = document.createElement('div');
  head.className = 'pdf-cite-picker-head';
  head.innerHTML = `<span class="pdf-cite-picker-head-l">${RETICLE_SVG}<span>${tr(lang, 'citeUi.insertReference')}</span></span><span class="pdf-cite-picker-head-r">1–${list.length}</span>`;
  el.appendChild(head);

  let selectedIdx = 0;
  const buttons: HTMLButtonElement[] = [];

  const cleanup = () => {
    window.removeEventListener('mousedown', onDocDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
    el.remove();
    if (activePickers.get(host) === cleanup) activePickers.delete(host);
  };

  const commit = (idx: number) => {
    const picked = list[idx];
    cleanup();
    if (picked) onPick(picked);
  };

  const syncSelected = () => {
    buttons.forEach((b, i) => {
      b.classList.toggle('is-selected', i === selectedIdx);
      b.setAttribute('aria-selected', String(i === selectedIdx));
    });
  };

  let hasAnySnippet = false;
  list.forEach((cand, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pdf-cite-picker-item';
    btn.setAttribute('role', 'option');

    const numSpan = document.createElement('span');
    numSpan.className = 'pdf-cite-picker-num';
    numSpan.textContent = cand.displayLabel || cand.numberText || String(idx + 1);

    const keySpan = document.createElement('span');
    keySpan.className = 'pdf-cite-picker-key';
    keySpan.textContent = cand.key;

    const idxSpan = document.createElement('span');
    idxSpan.className = 'pdf-cite-picker-idx';
    idxSpan.textContent = String(idx + 1);

    const previewText = (cand.previewText || '').trim();
    if (previewText) {
      hasAnySnippet = true;
      btn.classList.add('has-snippet');
      btn.title = previewText;
      const mainWrap = document.createElement('span');
      mainWrap.className = 'pdf-cite-picker-main';
      const snippetSpan = document.createElement('span');
      snippetSpan.className = 'pdf-cite-picker-snippet';
      snippetSpan.dataset.kind = cand.kind;
      snippetSpan.textContent = previewText;
      mainWrap.append(keySpan, snippetSpan);
      btn.append(numSpan, mainWrap, idxSpan);
    } else {
      btn.append(numSpan, keySpan, idxSpan);
    }
    btn.addEventListener('mouseenter', () => { selectedIdx = idx; syncSelected(); });
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      commit(idx);
    });
    el.appendChild(btn);
    buttons.push(btn);
  });

  syncSelected();
  host.appendChild(el);
  const w = Math.max(hasAnySnippet ? 248 : 210, Math.min(hasAnySnippet ? 368 : 340, el.offsetWidth || (hasAnySnippet ? 300 : 260)));
  const h = Math.max(72, el.offsetHeight || (36 + list.length * (hasAnySnippet ? 42 : 30)));
  const pos = clampLocalPosition(host, clientX, clientY, w, h);
  el.style.position = pos.isLocal ? 'absolute' : 'fixed';
  el.style.left = `${pos.left}px`;
  el.style.top = `${pos.top}px`;
  window.requestAnimationFrame(() => el.classList.add('visible'));

  const onDocDown = (ev: MouseEvent) => {
    if (!el.contains(ev.target as Node)) cleanup();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cleanup(); return; }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); ev.stopPropagation(); selectedIdx = (selectedIdx + 1) % list.length; syncSelected(); return; }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); ev.stopPropagation(); selectedIdx = (selectedIdx - 1 + list.length) % list.length; syncSelected(); return; }
    if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); commit(selectedIdx); return; }
    const digit = parseInt(ev.key, 10);
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && digit >= 1 && digit <= list.length) {
      ev.preventDefault();
      ev.stopPropagation();
      commit(digit - 1);
    }
  };
  window.addEventListener('mousedown', onDocDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  activePickers.set(host, cleanup);
}

export interface LightTableCapsuleState {
  mode: 'none' | 'blink' | 'onion' | 'split' | 'cite' | 'reflowWhisper';
  lang: Lang;
  pageDelta: number;
  changedPagesCount: number;
  hasReflow: boolean;
  onSelectOnion: () => void;
  onSelectSplit: () => void;
  onExit: () => void;
}

const CLOSE_MINI_SVG = `<svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true"><path d="M3 3l6 6M9 3L3 9"/></svg>`;

export function renderLightTableCapsule(el: HTMLElement, st: LightTableCapsuleState): void {
  el.classList.remove('visible', 'is-blink', 'is-onion', 'is-split', 'is-cite', 'is-whisper');
  el.innerHTML = '';
  if (st.mode === 'none') {
    el.removeAttribute('title');
    return;
  }

  const en = st.lang === 'en';
  const pageDeltaText = st.pageDelta > 0
    ? (tr(en ? 'en' : 'zh', 'citeUi.p', { pageDelta: st.pageDelta }))
    : st.pageDelta < 0
      ? (tr(en ? 'en' : 'zh', 'citeUi.p2', { pageDelta: st.pageDelta }))
      : '';

  if (st.mode === 'blink') {
    el.classList.add('visible', 'is-blink');
    el.title = tr(en ? 'en' : 'zh', 'citeUi.releaseBToReturn');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pdf-lt-action';
    btn.innerHTML = `<span class="pdf-lt-dot"></span><span>${tr(en ? 'en' : 'zh', 'citeUi.previousBuild')}</span>${pageDeltaText ? `<span class="pdf-lt-delta">${pageDeltaText}</span>` : ''}`;
    btn.onclick = () => st.onExit();
    el.appendChild(btn);
    return;
  }

  if (st.mode === 'onion' || st.mode === 'split') {
    el.classList.add('visible', st.mode === 'onion' ? 'is-onion' : 'is-split');
    el.title = tr(en ? 'en' : 'zh', 'citeUi.lightTableComparisonShift');

    const seg = document.createElement('div');
    seg.className = 'pdf-lt-seg';
    seg.setAttribute('role', 'tablist');

    const bOnion = document.createElement('button');
    bOnion.type = 'button';
    bOnion.className = `pdf-lt-seg-btn${st.mode === 'onion' ? ' active' : ''}`;
    bOnion.dataset.ltMode = 'onion';
    bOnion.textContent = tr(en ? 'en' : 'zh', 'citeUi.diff');
    bOnion.onclick = (ev) => { ev.stopPropagation(); st.onSelectOnion(); };

    const bSplit = document.createElement('button');
    bSplit.type = 'button';
    bSplit.className = `pdf-lt-seg-btn${st.mode === 'split' ? ' active' : ''}`;
    bSplit.dataset.ltMode = 'split';
    bSplit.textContent = tr(en ? 'en' : 'zh', 'citeUi.split');
    bSplit.onclick = (ev) => { ev.stopPropagation(); st.onSelectSplit(); };

    seg.append(bOnion, bSplit);
    el.appendChild(seg);

    const metaText = pageDeltaText
      || (st.hasReflow
        ? (tr(en ? 'en' : 'zh', 'citeUi.reflow'))
        : st.changedPagesCount > 0
          ? (tr(en ? 'en' : 'zh', 'citeUi.chg', { v0: st.changedPagesCount }))
          : (tr(en ? 'en' : 'zh', 'citeUi.unchanged')));
    const meta = document.createElement('span');
    meta.className = 'pdf-lt-meta';
    meta.textContent = metaText;
    el.appendChild(meta);

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'pdf-lt-exit';
    exitBtn.setAttribute('aria-label', tr(en ? 'en' : 'zh', 'citeUi.exitComparison'));
    exitBtn.innerHTML = CLOSE_MINI_SVG;
    exitBtn.onclick = (ev) => { ev.stopPropagation(); st.onExit(); };
    el.appendChild(exitBtn);
    return;
  }

  if (st.mode === 'cite') {
    el.classList.add('visible', 'is-cite');
    el.title = tr(en ? 'en' : 'zh', 'citeUi.clickAnEquationTheorem');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pdf-lt-action';
    btn.innerHTML = `${RETICLE_SVG}<span>${tr(en ? 'en' : 'zh', 'citeUi.pointToCite')}</span><span class="pdf-lt-hint">Esc</span>`;
    btn.onclick = () => st.onExit();
    el.appendChild(btn);
    return;
  }

  if (st.mode === 'reflowWhisper') {
    el.classList.add('visible', 'is-whisper');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pdf-lt-action';
    const txt = pageDeltaText
      ? (tr(en ? 'en' : 'zh', 'citeUi.reflowed', { pageDeltaText }))
      : (tr(en ? 'en' : 'zh', 'citeUi.layoutReflowed'));
    btn.innerHTML = `<span class="pdf-lt-dot"></span><span>${txt}</span>`;
    btn.onclick = () => st.onSelectSplit();
    el.appendChild(btn);
  }
}
