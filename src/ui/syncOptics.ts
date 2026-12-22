import type { EditorView } from '@codemirror/view';

type Direction = 'forward' | 'inverse';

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
  return () => overlay.remove();
}

export function sourceSyncBeam(view: EditorView, line: number, dir: Direction) {
  const pane = view.dom.closest<HTMLElement>('.editor-pane');
  if (!pane || !motionAllowed(pane)) return;
  let overlay: HTMLElement | undefined, prism: HTMLElement | undefined;
  const mount = () => {
    if (!pane.isConnected || !motionAllowed(pane)) return;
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
    overlay = layer('source', dir);
    segment(overlay, forward ? 'launch' : 'entry', forward ? x : bounds.width, forward ? bounds.width : x, y - bounds.top);

    // The studio seam is #split-resizer. The PDF compare handle belongs to a different split.
    const split = pane.closest('.single-window-mode.single-pdf-open');
    const seam = split?.querySelector<HTMLElement>('#split-resizer');
    const anchor = split?.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-synctex-highlight');
    if (seam && anchor) {
      const rail = seam.getBoundingClientRect(), target = anchor.getBoundingClientRect().top;
      if (rail.width && target >= rail.top && target < rail.bottom) {
        prism = layer('prism', dir);
        prism.style.top = ((forward ? y : target) - rail.top - 23) + 'px';
        prism.style.setProperty('--travel-y', (forward ? target - y : y - target) + 'px');
        seam.append(prism);
      }
    }
    pane.append(overlay);
  };
  // Inverse navigation may first have to render a completely new CM viewport.
  const frame = dir === 'inverse' ? requestAnimationFrame(mount) : null;
  if (frame === null) mount();
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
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
