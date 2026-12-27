import './flight.css';

// All measurements are viewport CSS pixels until the final SVG projection.
export interface FlightPoint { x: number; y: number; depth?: number }
export interface Underline extends FlightPoint { width: number; restingY: number }
type Mark = HTMLElement | null | undefined;
const ns = 'http://www.w3.org/2000/svg';
const ease = 'cubic-bezier(.21,.72,.28,1)';
const depths = ['overview', 'relations', 'source'];

function createLine(persistent: boolean) {
  const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('class', persistent ? 'pm-source-link' : 'pm-flight');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('pathLength', '1');
  svg.append(path);
  return { svg, path };
}

function tip(el: Mark, center = false): FlightPoint | null {
  if (!el?.isConnected) return null;
  const r = el.getBoundingClientRect();
  return r.width && r.height ? { x: center ? r.left + r.width / 2 : r.right, y: r.top + r.height / 2 } : null;
}

// One unbroken stroke covers the entire existing underline before leaving it.
// In source view the line clears the text descenders, travelling horizontally
// under the code until it reaches the relation rail.
function route(board: DOMRect, from: Underline, to: FlightPoint, rail: number, heading?: number) {
  const x = from.x - board.left;
  let y = from.y - board.top;
  if (heading === undefined) {
    // WebView snaps the SVG viewport itself. Align in its local pixel grid.
    const dpi = window.devicePixelRatio || 1;
    const half = Math.round(1.45 * dpi) / 2;
    y = (Math.round(y * dpi - half) + half) / dpi;
  }
  const end = to.x - board.left, dest = to.y - board.top;
  const start = Math.max(x + from.width, Math.min(end - 8, rail - board.left - 1));
  // Cross the glass on the underline baseline, never diagonally through its content.
  const join = heading === undefined ? end : Math.min(end, Math.max(heading - board.left, start + 20));
  const mid = start + (join - start) / 2;
  const d = `M${x} ${y}H${start}C${mid} ${y} ${mid} ${dest} ${join} ${dest}`;
  return join === end ? d : d + `H${end}`;
}

export class MapFlight {
  private stop?: () => void;
  private tether?: { root: HTMLElement; path: SVGPathElement; dispose(): void };

  constructor(private readonly editorHost: HTMLElement) {}

  capture(origin?: Mark): FlightPoint | null {
    const point = tip(origin);
    const depth = depths.indexOf(origin?.closest<HTMLElement>('.paper-map')?.dataset.level ?? '');
    if (point && depth >= 0) point.depth = depth;
    return point;
  }

  captureSource(): Underline | null {
    const host = this.editorHost;
    if (!host.isConnected || host.closest('.focus-mode, .no-hl-line') ||
        host.querySelector('.cm-editor.has-ai-pilot, .cm-editor.has-synctex-pulse')) return null;
    const row = host.querySelector<HTMLElement>('.cm-lineNumbers .cm-activeLineGutter');
    const viewport = row?.closest<HTMLElement>('.cm-scroller')?.getBoundingClientRect();
    if (!row || !viewport || !row.textContent?.trim()) return null;
    const rect = row.getBoundingClientRect(), mark = getComputedStyle(row, '::before');
    if (!rect.width || !rect.height || mark.display === 'none' || mark.content === 'none' ||
        mark.visibility === 'hidden' || mark.opacity === '0') return null;
    const rowHeight = parseFloat(getComputedStyle(row).lineHeight) || rect.height;
    const offsetX = parseFloat(mark.left), offsetY = parseFloat(mark.top);
    const x = Number.isFinite(offsetX) ? rect.left + offsetX : rect.right - 3;
    const restingY = rect.top + rowHeight / 2 + 5;
    const y = Number.isFinite(offsetY) ? rect.top + offsetY + (parseFloat(mark.height) || 2) / 2 : restingY;
    if (!(x >= viewport.left && x < viewport.right && y >= viewport.top && y < viewport.bottom)) return null;
    return { x, y, width: parseFloat(mark.width) || 16, restingY };
  }

  // CodeMirror may recycle rows and rewrap text after the sidebars collapse.
  // Watch only the visible gutter and anchor boxes while a stroke exists.
  private trackSource(root: HTMLElement, selected: HTMLElement, signal: AbortSignal, draw: () => void) {
    const host = this.editorHost;
    const scroller = host.querySelector<HTMLElement>('.cm-scroller');
    const gutter = scroller?.querySelector('.cm-gutters');
    const rail = selected.closest<HTMLElement>('[data-pm-rail]');
    let frame = 0;
    const schedule = () => {
      if (frame || signal.aborted) return;
      frame = requestAnimationFrame(() => { frame = 0; draw(); });
    };
    const events = { passive: true, signal };
    scroller?.addEventListener('scroll', schedule, events);
    gutter?.addEventListener('pointerenter', schedule, events);
    gutter?.addEventListener('pointerleave', schedule, events);
    window.addEventListener('resize', schedule, events);
    document.addEventListener('visibilitychange', schedule, events);
    const size = new ResizeObserver(schedule);
    for (const el of [root, selected, rail, scroller]) if (el) size.observe(el);
    const movement = new MutationObserver(schedule);
    if (gutter) movement.observe(gutter, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    for (const el of [scroller?.closest('.cm-editor'), host.closest('.shell')]) {
      if (el) movement.observe(el, { attributeFilter: ['class'] });
    }
    for (let node: HTMLElement | null = selected; node && node !== root; node = node.parentElement) {
      movement.observe(node, { attributeFilter: ['style', 'class'] });
    }
    signal.addEventListener('abort', () => {
      size.disconnect();
      movement.disconnect();
      if (frame) cancelAnimationFrame(frame);
    }, { once: true });
    draw();
  }

  attach(root: HTMLElement, selected: HTMLElement): () => void {
    this.tether?.dispose();
    const { svg, path } = createLine(true);
    const rail = selected.closest<HTMLElement>('[data-pm-rail]');
    const abort = new AbortController();
    const hide = () => {
      this.editorHost.removeAttribute('data-pm-stroke');
      path.removeAttribute('d');
    };
    const draw = () => {
      if (document.hidden || !root.isConnected || !selected.isConnected) {
        hide();
        return;
      }
      const source = this.captureSource();
      const port = tip(selected.querySelector<HTMLElement>('[data-pm-port]'), true);
      const card = selected.getBoundingClientRect(), board = svg.getBoundingClientRect();
      const dest = port ?? { x: card.left, y: card.top + card.height / 2 };
      if (!source || !board.width || !card.width ||
          source.x < board.left || source.y < board.top || source.y >= board.bottom ||
          dest.y < board.top || dest.y > board.bottom || dest.x > board.right || dest.x <= source.x + source.width + 20) {
        hide();
        return;
      }
      const seam = rail?.getBoundingClientRect().left ?? card.left - 104;
      const d = route(board, source, dest, seam);
      if (path.getAttribute('d') !== d) path.setAttribute('d', d);
      this.editorHost.toggleAttribute('data-pm-stroke', true);
    };
    const dispose = () => {
      abort.abort();
      svg.remove();
      if (this.tether?.path === path) {
        this.tether = undefined;
        this.editorHost.removeAttribute('data-pm-stroke');
      }
    };
    this.tether = { root, path, dispose };
    root.append(svg);
    this.trackSource(root, selected, abort.signal, draw);
    return dispose;
  }

  cancel(): void { this.stop?.(); }

  dispose(): void {
    this.cancel();
    this.tether?.dispose();
  }

  enter(root: HTMLElement, origin?: Mark, source: FlightPoint | null = this.captureSource()): Promise<void> {
    return this.move('enter', root, origin, source);
  }

  leave(root: HTMLElement, origin?: Mark, source: FlightPoint | null = this.captureSource()): Promise<void> {
    return this.move('leave', root, origin, source);
  }

  zoom(root: HTMLElement, origin?: Mark, previous?: FlightPoint | null): Promise<void> {
    return this.move('zoom', root, origin, previous);
  }

  private async move(mode: 'enter' | 'leave' | 'zoom', root: HTMLElement, origin: Mark, from?: FlightPoint | null) {
    this.cancel();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (document.hidden || !root.isConnected || reduced.matches || !root.animate ||
        root.closest('.reduce-motion, .focus-mode')) return;

    const to = tip(origin), zoom = mode === 'zoom', reverse = mode === 'leave';
    const duration = zoom ? 286 : reverse ? 265 : 362;
    const motions: Animation[] = [];
    const abort = new AbortController();
    let track: SVGSVGElement | undefined;
    let timer = 0, complete: (() => void) | undefined;
    const stop = () => {
      if (abort.signal.aborted) return;
      abort.abort();
      window.clearTimeout(timer);
      for (const a of motions) a.cancel();
      track?.remove();
      this.stop = undefined;
      complete?.();
    };
    this.stop = stop;
    const play = (el: Element, id: string, frames: Keyframe[]) => {
      motions.push(el.animate(frames, { id: 'pm-' + id, duration, direction: reverse ? 'reverse' : 'normal', fill: 'both' }));
    };

    try {
      // The route and its reverse share a clock. Normalized stroke lengths
      // keep the hand-off to the first relation at the same instant at any DPI.
      const attached = this.tether?.root === root ? this.tether.path : undefined;
      const link = root.querySelector<SVGPathElement>('path[data-pm-link]');
      const node = origin?.closest<HTMLElement>('.pm-node.selected');
      const trace = (path: SVGPathElement, length: number, start: number, end: number, transient = false) => {
        const lengthPx = length + 'px', strokeDasharray = lengthPx + ' ' + lengthPx;
        const mark = path !== link && path.hasAttribute('d') ? this.captureSource() : null;
        const offset = mark ? Math.max(0, 1 - mark.width / path.getTotalLength()) + 'px' : lengthPx;
        if (!zoom && mark && Math.abs(mark.restingY - mark.y) > .25) {
          play(path, 'baseline', [
            { transform: `translateY(${mark.restingY - mark.y}px)`, easing: ease },
            { transform: 'none', offset: .16 }, { transform: 'none' },
          ]);
        }
        play(path, transient ? 'flight' : path === link ? 'link' : 'source', [
          { offset: 0, strokeDasharray, strokeDashoffset: offset },
          { offset: start, strokeDasharray, strokeDashoffset: offset, easing: 'cubic-bezier(.36,0,.5,1)' },
          { offset: end, strokeDasharray, strokeDashoffset: '0px', easing: ease },
          { offset: 1, strokeDasharray, strokeDashoffset: transient ? '-' + lengthPx : '0px' },
        ]);
      };
      if (attached?.hasAttribute('d')) {
        trace(attached, 1, 0, .58);
      } else if (!zoom && !attached && from && to && origin) {
        const { svg, path } = createLine(false);
        track = svg;
        document.body.append(svg);
        abort.signal.addEventListener('abort', () => {
          if (!this.tether) this.editorHost.removeAttribute('data-pm-stroke');
        }, { once: true });
        this.trackSource(root, node ?? origin, abort.signal, () => {
          const mark = this.captureSource(), dest = tip(origin);
          if (!mark || !dest || dest.x <= mark.x + mark.width + 20) {
            path.removeAttribute('d');
            this.editorHost.removeAttribute('data-pm-stroke');
            return;
          }
          const heading = node?.getBoundingClientRect().left;
          const rail = mark.x + .48 * ((heading ?? dest.x) - mark.x);
          // Include the resting position when the selected card is below the cursor.
          const top = Math.min(mark.y, mark.restingY, dest.y) - 3;
          svg.style.left = (mark.x - 2) + 'px';
          svg.style.top = top + 'px';
          svg.style.width = (dest.x - mark.x + 4) + 'px';
          svg.style.height = (Math.max(mark.y, mark.restingY, dest.y) - top + 3) + 'px';
          path.setAttribute('d', route(svg.getBoundingClientRect(), mark, dest, rail, heading));
          this.editorHost.toggleAttribute('data-pm-stroke', true);
        });
        trace(path, 1, 0, .52, true);
        for (const part of ['scene', 'nav', 'scale']) {
          const layer = root.querySelector('.pm-' + part);
          if (layer) play(layer, 'reveal-' + part, [
            { opacity: 0 }, { opacity: 0, offset: .22, easing: ease },
            { opacity: 1, offset: .66 }, { opacity: 1 },
          ]);
        }
      }
      if (link && !link.hasAttribute('stroke-dasharray')) {
        const length = link.hasAttribute('pathLength') ? Number(link.getAttribute('pathLength')) : link.getTotalLength();
        if (length > 0) trace(link, length, track || attached ? .52 : zoom ? .36 : .12, .99);
      }

      // The glass and its optical rim grow together. Leave the actual
      // node, its ports, and the line number at their measured coordinates.
      if (node && to && typeof node.querySelectorAll === 'function') {
        const scene = node.closest('.pm-scene');
        const pop = zoom ? .84 : .70;
        for (const skin of scene?.querySelectorAll('.pm-lens, .pm-surface') ?? []) {
          const box = skin.getBoundingClientRect();
          const pivot = (to.x - box.left) + 'px ' + (to.y - box.top) + 'px';
          play(skin, 'bloom', [
            { transformOrigin: pivot, transform: 'scale(' + pop + ',.76)', opacity: 0, easing: ease },
            { transformOrigin: pivot, transform: 'scale(1.009,1.021)', opacity: 1, offset: .69, easing: ease },
            { transformOrigin: pivot, transform: 'none', opacity: 1 },
          ]);
        }
        for (const text of node.querySelectorAll('.pm-media, .pm-caption')) play(text, 'ink', [
          { opacity: 0, transform: 'translateY(3px) scale(.97)', easing: ease },
          { opacity: 1, transform: 'none', offset: .82 }, { opacity: 1, transform: 'none' }
        ]);
      }
      if (zoom && node && from && to) {
        // Keep ports, labels and edges on the same layer for the whole glide.
        const plane = node.closest<HTMLElement>('.pm-scene') ?? root;
        const depth = depths.indexOf(root.dataset?.level ?? '');
        const direction = from.depth == null || depth < 0 ? 0 : Math.sign(depth - from.depth);
        const dx = from.x - to.x, dy = from.y - to.y;
        const distance = Math.hypot(dx, dy);
        if (attached) {
          if (direction) play(plane, 'near', [{ opacity: .56, easing: ease }, { opacity: 1 }]);
        } else if (distance > .5 || direction) {
          const box = plane.getBoundingClientRect();
          const pivot = `${to.x - box.left}px ${to.y - box.top}px`;
          const ratio = Math.min(1, 68 / (distance || 1));
          const start = `translate(${dx * ratio}px,${dy * ratio}px) scale(${1 - direction * .026})`;
          play(plane, 'zoom', [
            { transformOrigin: pivot, transform: start, easing: ease },
            { transformOrigin: pivot, transform: 'none' },
          ]);
        }
      }
      const stage = attached ? root.querySelector('.pm-panel') ?? root : root;
      if (!zoom) play(stage, 'stage', [
        { opacity: 0, easing: 'cubic-bezier(.36,0,.26,1)' },
        { opacity: 1, offset: track ? .42 : .62 },
        { opacity: 1 },
      ]);
      const opts = { signal: abort.signal };
      window.addEventListener('resize', stop, opts);
      document.addEventListener('visibilitychange', stop, opts);
      reduced.addEventListener('change', stop, opts);
      timer = window.setTimeout(stop, duration + 520);
      await Promise.race([
        Promise.allSettled(motions.map(a => a.finished)),
        new Promise<void>(resolve => { complete = resolve; }),
      ]);
    } catch {
      // A detached WebView or unavailable WAAPI should still show the static scene.
    } finally {
      stop();
    }
  }
}
