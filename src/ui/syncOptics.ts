import type { EditorView } from '@codemirror/view';

type Direction = 'forward' | 'inverse';

const applePaper = () => !!(window as Window & { __TEXLINE_PAPER__?: boolean }).__TEXLINE_PAPER__;

// A reversible, tangent-continuous stroke. Bend over the divider, but
// reserve a short horizontal run inside both real underline markers.
export function syncPath(x: number, y: number, seam: number, tx: number, ty: number, dir: Direction): string {
  if (![x, y, seam, tx, ty].every(Number.isFinite) || seam <= x || seam >= tx || tx - x < 12) return '';
  const radius = Math.min(148, 28 + Math.abs(y - ty) * .28);
  const a = Math.max(x + 4, seam - radius), b = Math.min(tx - 4, seam + radius);
  const cx = (a + b) / 2;
  return dir === 'forward'
    ? `M${x} ${y} H${a} C${cx} ${y} ${cx} ${ty} ${b} ${ty} H${tx}`
    : `M${tx} ${ty} H${b} C${cx} ${ty} ${cx} ${y} ${a} ${y} H${x}`;
}

type PDFEndpoint = { scroll: HTMLElement; overlay: HTMLElement; release?: () => void };
const endpoints = new WeakMap<HTMLElement, PDFEndpoint>();

function joinBeams(
  split: HTMLElement, anchor: HTMLElement, source: HTMLElement, x: number, y: number, seam: number, dir: Direction,
): (() => void) | undefined {
  const point = endpoints.get(anchor);
  if (!point || point.release || anchor.dataset.syncDir !== dir || !point.overlay.isConnected) return;
  const box = anchor.getBoundingClientRect(), page = point.scroll.getBoundingClientRect();
  const tx = box.right - 2, ty = box.top + box.height / 2;
  if (tx < page.left || tx > page.right || ty < page.top || ty > page.bottom) return;
  const left = x - 2, top = Math.min(y, ty) - 2;
  const d = syncPath(x - left, y - top, seam - left, tx - left, ty - top, dir);
  if (!d) return;
  const host = split.getBoundingClientRect();
  const overlay = layer('source', dir);
  overlay.classList.add('optical-joined');
  Object.assign(overlay.style, {
    inset: 'auto', left: left - host.left + 'px', top: top - host.top + 'px',
    width: tx - x + 4 + 'px', height: Math.abs(ty - y) + 4 + 'px',
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  path.setAttribute('pathLength', '1');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'var(--accent-cool)');
  path.setAttribute('stroke-width', '1.6');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-dasharray', '1 1');
  svg.append(path);
  overlay.append(svg);
  split.append(overlay);
  // Keep the short sweep across the matched PDF words on forward sync.
  point.overlay.querySelector('.optical-entry, .optical-launch')?.remove();
  const animation = path.animate([
    { strokeDashoffset: '1', opacity: .95, easing: 'cubic-bezier(.24,.52,.31,1)' },
    { strokeDashoffset: '0', opacity: .95, offset: dir === 'forward' ? .46 : .68 },
    { strokeDashoffset: '0', opacity: 0, offset: dir === 'forward' ? .70 : 1 },
    { strokeDashoffset: '0', opacity: 0 },
  ], { duration: dir === 'forward' ? 760 : 520, fill: 'both' });
  const life = new AbortController(), { signal } = life;
  const release = () => {
    if (signal.aborted) return;
    life.abort();
    animation.cancel();
    overlay.remove();
    point.overlay.remove();
    endpoints.delete(anchor);
    point.release = undefined;
  };
  point.release = release;
  animation.addEventListener('finish', release, { signal });
  animation.addEventListener('cancel', release, { signal });
  for (const pane of [source, point.scroll]) {
    // A pending instant scroll from SyncTeX may dispatch *after* measuring.
    const { scrollTop, scrollLeft } = pane;
    pane.addEventListener('scroll', () => {
      if (scrollTop !== pane.scrollTop || scrollLeft !== pane.scrollLeft) release();
    }, { signal, passive: true });
  }
  window.addEventListener('resize', release, { signal });
  split.addEventListener('pointerdown', release, { signal, capture: true });
  source.addEventListener('beforeinput', release, { signal, capture: true });
  return release;
}

function motionAllowed(host: HTMLElement): boolean {
  return !host.closest('.reduce-motion, .shell.focus-mode, .pdf-shell.sync-hidden') &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function layer(role: 'source' | 'pdf' | 'prism', dir: Direction): HTMLElement {
  const el = document.createElement('div');
  el.className = 'sync-optics optical-' + role;
  el.dataset.syncDir = dir;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

// Clip each flight to its own interval. Mirroring the interval also reverses
// the gradient and the tip, without changing either animation timeline.
function segment(host: HTMLElement, kind: 'launch' | 'entry' | 'sweep', from: number, to: number, y: number): void {
  const track = document.createElement('div');
  track.className = 'optical-track optical-' + kind;
  track.style.left = Math.min(from, to) + 'px';
  track.style.top = (y - 5) + 'px';
  track.style.width = Math.abs(to - from) + 'px';
  if (to < from) track.style.transform = 'scaleX(-1)';
  const ray = document.createElement('div');
  ray.className = 'optical-ray';
  track.append(ray);
  host.append(track);
}

export function pdfSyncBeam(scroll: HTMLElement, anchor: HTMLElement, width: number, dir: Direction, offset = 6) {
  const stage = scroll.parentElement;
  if (!stage || !motionAllowed(scroll)) return;
  const viewport = scroll.getBoundingClientRect(), rect = anchor.getBoundingClientRect();
  const y = rect.top - viewport.top, x = rect.right - viewport.left;
  const target = x + offset;
  if (y < 0 || y >= viewport.height || target + width < 0 || target > viewport.width) return;
  const overlay = layer('pdf', dir);
  if (dir === 'forward') {
    if (x > 0) segment(overlay, 'entry', 0, x, y);
    segment(overlay, 'sweep', target, target + width, y);
  } else {
    segment(overlay, 'launch', target, 0, y);
  }
  stage.append(overlay);
  if (applePaper() && anchor.classList.contains('pdf-synctex-highlight')) {
    const point: PDFEndpoint = { scroll, overlay };
    endpoints.set(anchor, point);
    return () => {
      point.release?.();
      endpoints.delete(anchor);
      overlay.remove();
    };
  }
  return () => overlay.remove();
}

export function sourceSyncBeam(view: EditorView, line: number, dir: Direction) {
  const pane = view.dom.closest<HTMLElement>('.editor-pane');
  if (!pane || !motionAllowed(pane)) return;
  const doc = view.state.doc;
  let release: (() => void) | undefined;
  let overlay: HTMLElement | undefined, prism: HTMLElement | undefined;
  const mount = () => {
    if (!pane.isConnected || !motionAllowed(pane) || view.state.doc !== doc || line < 1 || line > doc.lines) return;
    // Flush the pending CM scrollIntoView before measuring an inverse jump.
    const coords = view.coordsAtPos(view.state.doc.line(line).from);
    const marker = view.dom.querySelector<HTMLElement>('.cm-lineNumbers .cm-synctex-pulse');
    if (!marker && !coords) return;
    const bounds = pane.getBoundingClientRect(), viewport = view.scrollDOM.getBoundingClientRect();
    const gutter = marker?.getBoundingClientRect();
    const y = marker && gutter ? gutter.top + parseFloat(getComputedStyle(marker).lineHeight) / 2 + 4
      : (coords!.top + coords!.bottom) / 2 + 4;
    if (!Number.isFinite(y) || y < viewport.top || y + 2 > viewport.bottom) return;
    const x = Math.max(0, (gutter ? gutter.right - 3 : coords!.left - 6) - bounds.left);
    if (x >= bounds.width) return;
    const forward = dir === 'forward';
    // The studio seam is #split-resizer. The PDF compare handle belongs to a different split.
    const split = pane.closest<HTMLElement>('.single-window-mode.single-pdf-open');
    const seam = split?.querySelector<HTMLElement>('#split-resizer');
    const anchor = split?.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-synctex-highlight');
    if (split && seam && anchor) {
      const rail = seam.getBoundingClientRect(), target = anchor.getBoundingClientRect().top;
      if (rail.width && target >= rail.top && target < rail.bottom) {
        if (marker && applePaper()) {
          release = joinBeams(split, anchor, view.scrollDOM, bounds.left + x, y + 1, rail.left + rail.width / 2, dir);
          if (release) return;
        }
        prism = layer('prism', dir);
        prism.style.top = ((forward ? y : target) - rail.top - 23) + 'px';
        prism.style.setProperty('--travel-y', (forward ? target - y : y - target) + 'px');
        seam.append(prism);
      }
    }
    overlay = layer('source', dir);
    segment(overlay, forward ? 'launch' : 'entry', forward ? x : bounds.width, forward ? bounds.width : x, y - bounds.top);
    pane.append(overlay);
  };
  // Inverse navigation may first have to render a completely new CM viewport.
  const frame = dir === 'inverse' ? requestAnimationFrame(mount) : null;
  if (frame === null) mount();
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    release?.();
    overlay?.remove();
    prism?.remove();
  };
}

let activeInverseCleanup: (() => void) | null = null;

export function clearInverseAgentBeam(): void {
  const cleanup = activeInverseCleanup;
  activeInverseCleanup = null;
  cleanup?.();
}

// Single-beam inverse optical filament ("The Paper Answers"): PDF seam prism -> offending source line.
export function fireInverseAgentBeam(opts: {
  editorHost: HTMLElement;
  splitResizer?: HTMLElement | null;
  lineTop: number;
}): void {
  clearInverseAgentBeam();
  const host = opts?.editorHost;
  if (!host || !host.isConnected) return;
  const pane = host.closest<HTMLElement>('.editor-pane') || host;
  if (!motionAllowed(pane)) return;

  const bounds = pane.getBoundingClientRect();
  if (!Number.isFinite(opts.lineTop) || bounds.width <= 0 || bounds.height <= 0) return;
  const y = opts.lineTop - bounds.top;
  if (!Number.isFinite(y) || y < 0 || y > bounds.height) return;

  const gutterEl = host.querySelector<HTMLElement>('.cm-lineNumbers');
  const gutterRect = gutterEl?.getBoundingClientRect();
  const targetX = gutterRect && gutterRect.width > 0
    ? Math.max(0, Math.min(bounds.width - 8, gutterRect.right - 3 - bounds.left))
    : Math.min(bounds.width - 8, 42);
  if (targetX >= bounds.width) return;

  const overlay = layer('source', 'inverse');
  overlay.dataset.aiBeam = 'answer';
  segment(overlay, 'entry', bounds.width, targetX, y);

  let prism: HTMLElement | undefined;
  const seam = opts.splitResizer;
  if (seam && seam.isConnected) {
    const rail = seam.getBoundingClientRect();
    if (rail.width > 0 && opts.lineTop >= rail.top && opts.lineTop <= rail.bottom) {
      prism = layer('prism', 'inverse');
      prism.dataset.aiBeam = 'answer';
      prism.style.top = (opts.lineTop - rail.top - 23) + 'px';
      prism.style.setProperty('--travel-y', '0px');
      seam.append(prism);
    }
  }

  pane.append(overlay);
  const timer = window.setTimeout(() => {
    if (activeInverseCleanup === cleanup) activeInverseCleanup = null;
    overlay.remove();
    prism?.remove();
  }, 560);

  const cleanup = () => {
    window.clearTimeout(timer);
    overlay.remove();
    prism?.remove();
  };
  activeInverseCleanup = cleanup;
}
