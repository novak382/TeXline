import { isWebKitEngine } from '../bridge/platform';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
export const LIQUID_LENS_SELECTOR = [
  '.research-resume', '.status-group', '.tl-find-bar', '.pdf-find-bar', '.pdf-float-dock', '.pdf-link-preview', '.pdf-sel-pill',
  '.emb-top-pill', '.focus-capsule', '.ai-pilot-capsule', '.ambient-chip-btn',
  '.popover', '.submenu-panel', '.completion-popup', '.tl-peek-card', '.tl-diag-tooltip',
  '.tl-diag-quickfix', '.pdf-lt-badge', '.pdf-cite-picker',
  '.math-preview-card', '.palette-box', '.settings-box', '.workbench-box', '.side-drawer', '.toast', '.bm-sheet-head',
].join(',');

const IGNORED_SUBTREE_SELECTOR = '.cm-content, .cm-gutters, .cm-cursorLayer, .cm-selectionLayer, .pdf-text-layer';
const THEME_CONTAINER_CLASSES = ['shell', 'pdf-window-body', 'emb-pdf-stage'] as const;

export interface LiquidGlassMutationRecord {
  type: string;
  target: Node | null;
  addedNodes?: Iterable<Node> | ArrayLike<Node>;
  removedNodes?: Iterable<Node> | ArrayLike<Node>;
  attributeName?: string | null;
}

interface LensMapBundle { filterId: string; key: string; filterEl: SVGFilterElement; }
export const MAX_FILTER_CACHE = 48;
const mapCache = new Map<string, LensMapBundle>();
const elAppliedKey = new WeakMap<HTMLElement, string>();
let observedElements = new WeakSet<HTMLElement>();
const trackedElements = new Set<HTMLElement>();
const themeSigCache = new WeakMap<HTMLElement, string>();
let filterSeq = 0, svgDefsEl: SVGDefsElement | null = null, initialized = false;
let sharedRo: ResizeObserver | null = null;
let bodyObserver: MutationObserver | null = null;
let rootObserver: MutationObserver | null = null;
let teardownRuntime: (() => void) | null = null;

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, v);
    if (k === 'href') n.setAttributeNS(XLINK_NS, 'xlink:href', v);
  }
  return n;
}

function ensureSvgDefs(): SVGDefsElement {
  if (svgDefsEl?.isConnected) return svgDefsEl;
  mapCache.clear();
  const svg = svgEl('svg', { width: '0', height: '0', 'aria-hidden': 'true' });
  svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden;';
  const defs = document.createElementNS(SVG_NS, 'defs');
  svg.appendChild(defs);
  document.body.prepend(svg);
  return (svgDefsEl = defs);
}

function evictOneFilter(): void {
  const activeIds = new Set<string>();
  for (const el of trackedElements) {
    if (!el.isConnected) {
      trackedElements.delete(el);
      continue;
    }
    const fid = elAppliedKey.get(el);
    if (fid) activeIds.add(fid);
  }
  let victimKey: string | undefined;
  for (const [k, bundle] of mapCache.entries()) {
    if (!activeIds.has(bundle.filterId)) {
      victimKey = k;
      break;
    }
  }
  if (!victimKey) victimKey = mapCache.keys().next().value;
  if (!victimKey) return;
  const victim = mapCache.get(victimKey);
  if (victim) {
    victim.filterEl.remove();
    mapCache.delete(victimKey);
    for (const el of trackedElements) {
      if (elAppliedKey.get(el) === victim.filterId) {
        elAppliedKey.delete(el);
        el.style.removeProperty('--lg-lens-url');
      }
    }
  }
}

export function snellProfile(ior = 1.50) {
  const SAMPLES = 128, P = 2.15, T_MAX = 0.85, profile = new Float32Array(SAMPLES + 1);
  let maxMag = 1e-5;
  for (let i = 0; i <= SAMPLES; i++) {
    const t = (1 - i / SAMPLES) * T_MAX, oneMinus = Math.max(0.01, 1 - Math.pow(t, P));
    const height = Math.pow(oneMinus, 1 / P);
    const slope = t > 1e-5 ? Math.pow(t, P - 1) / Math.pow(oneMinus, (P - 1) / P) : 0;
    const th1 = Math.atan(slope), mag = (1.05 + height) * Math.tan(th1 - Math.asin(Math.min(0.999, Math.sin(th1) / ior)));
    profile[i] = mag; if (mag > maxMag) maxMag = mag;
  }
  return { SAMPLES, profile, maxMag };
}

function generateAppleLiquidGlassMaps(cssW: number, cssH: number, cssR: number, cssBezel: number, specStrength: number, isDark: boolean, ior = 1.50) {
  const scaleDown = Math.min(1, 560 / Math.max(cssW, cssH, 1));
  const w = Math.max(16, Math.round(cssW * scaleDown)), h = Math.max(16, Math.round(cssH * scaleDown));
  const r = Math.max(4, Math.min(cssR * scaleDown, Math.min(w, h) * 0.5));
  const b = Math.max(6, Math.min(cssBezel * scaleDown, Math.min(w, h) * 0.48));
  const { SAMPLES, profile, maxMag } = snellProfile(ior);
  const dispScale = Math.min(34, Math.max(16, cssBezel * 1.16));
  const mkCanvas = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; const ctx = c.getContext('2d')!; return { c, ctx, img: ctx.createImageData(w, h) }; };
  const disp = mkCanvas(), spec = mkCanvas(), dd = disp.img.data, sd = spec.img.data;
  const cx = w * 0.5, cy = h * 0.5, hx = Math.max(0, cx - r), hy = Math.max(0, cy - r);
  const rimW = Math.max(1.5, 2.4 * scaleDown), menIn = Math.max(4.0, Math.min(b * 0.68, 11.5 * scaleDown));

  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - cy, sy = py < 0 ? -1 : 1, qy = Math.abs(py) - hy;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - cx, sx = px < 0 ? -1 : 1, qx = Math.abs(px) - hx;
      let sdf: number, nx: number, ny: number;
      if (qx > 0 && qy > 0) { const d = Math.hypot(qx, qy), inv = d > 1e-5 ? 1 / d : 0; sdf = d - r; nx = sx * qx * inv; ny = sy * qy * inv; }
      else if (qx > qy) { sdf = qx - r; nx = sx; ny = 0; }
      else { sdf = qy - r; nx = 0; ny = sy; }
      const dEdge = -sdf, idx = (y * w + x) * 4;
      if (dEdge >= b) {
        dd[idx] = dd[idx + 1] = dd[idx + 2] = 128; dd[idx + 3] = 255;
        sd[idx] = sd[idx + 1] = sd[idx + 2] = 255; sd[idx + 3] = 0; continue;
      }
      const u = dEdge <= 0 ? 0 : dEdge / b, sPos = u * SAMPLES, s0 = Math.min(SAMPLES - 1, Math.floor(sPos));
      const mag = (profile[s0] * (1 - (sPos - s0)) + profile[s0 + 1] * (sPos - s0)) / maxMag;
      dd[idx] = Math.max(0, Math.min(255, Math.round(128 - nx * mag * 127)));
      dd[idx + 1] = Math.max(0, Math.min(255, Math.round(128 - ny * mag * 127)));
      dd[idx + 2] = 128; dd[idx + 3] = 255;
      if (dEdge <= 0) { sd[idx] = sd[idx + 1] = sd[idx + 2] = 255; sd[idx + 3] = 0; continue; }
      const dot1 = Math.max(0, -0.7071 * (nx + ny)), dot2 = Math.max(0, 0.7071 * (nx + ny));
      let brightA = 0, darkA = 0;
      if (dEdge < rimW) {
        const rf = 1 - dEdge / rimW;
        brightA = rf * rf * (3 - 2 * rf) * specStrength * (0.32 + 0.68 * Math.pow(dot1, 1.45) + 0.58 * Math.pow(dot2, 1.75)) * (isDark ? 0.58 : 0.92);
      }
      if (!isDark && dEdge > 1.4 * scaleDown && dEdge < menIn) {
        const bell = Math.sin(((dEdge - 1.4 * scaleDown) / Math.max(1, menIn - 1.4 * scaleDown)) * Math.PI);
        darkA = bell * bell * (0.20 + 0.80 * Math.max(0, ny * 0.75 + nx * 0.35)) * specStrength * 0.036;
        brightA = Math.max(brightA, bell * (Math.pow(dot1, 1.4) + 0.55 * Math.pow(dot2, 1.8)) * specStrength * 0.22);
      }
      if (brightA >= darkA) { sd[idx] = sd[idx + 1] = sd[idx + 2] = 255; sd[idx + 3] = Math.max(0, Math.min(255, Math.round(brightA * 255))); }
      else { sd[idx] = 16; sd[idx + 1] = 26; sd[idx + 2] = 44; sd[idx + 3] = Math.max(0, Math.min(255, Math.round(darkA * 255))); }
    }
  }
  disp.ctx.putImageData(disp.img, 0, 0); spec.ctx.putImageData(spec.img, 0, 0);
  return { dispUrl: disp.c.toDataURL('image/png'), specUrl: spec.c.toDataURL('image/png'), dispScale };
}

function getOrCreateGlassFilter(w: number, h: number, r: number, bezel: number, blurPx: number, specStrength: number, isDark: boolean, transient = false): LensMapBundle {
  const ew = Math.max(20, Math.round(w)), eh = Math.max(18, Math.round(h));
  const er = Math.min(Math.round(r), Math.floor(Math.min(ew, eh) / 2)), eb = Math.round(bezel);
  const key = `${ew}x${eh}r${er}b${eb}s${blurPx}p${specStrength}d${isDark ? 1 : 0}`;
  const existing = transient ? undefined : mapCache.get(key);
  if (existing && existing.filterEl.isConnected) {
    mapCache.delete(key);
    mapCache.set(key, existing);
    return existing;
  }
  if (existing) mapCache.delete(key);
  while (!transient && mapCache.size >= MAX_FILTER_CACHE) evictOneFilter();

  const { dispUrl, specUrl, dispScale } = generateAppleLiquidGlassMaps(ew, eh, er, eb, specStrength, isDark);
  const defs = ensureSvgDefs(), filterId = `tl-lg-lens-${++filterSeq}`;
  const filter = svgEl('filter', { id: filterId, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', x: '0', y: '0', width: String(ew), height: String(eh), 'color-interpolation-filters': 'sRGB' }) as SVGFilterElement;

  const bright = svgEl('feComponentTransfer', { in: 'vividSat', result: 'vivid' });
  for (const ch of ['feFuncR', 'feFuncG', 'feFuncB']) bright.appendChild(svgEl(ch, { type: 'linear', slope: isDark ? '1.02' : '1.03', intercept: isDark ? '0.0' : '0.01' }));

  filter.append(
    svgEl('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: String(blurPx), edgeMode: 'duplicate', result: 'softBg' }),
    svgEl('feImage', { href: dispUrl, x: '0', y: '0', width: String(ew), height: String(eh), preserveAspectRatio: 'none', result: 'dispMap' }),
    svgEl('feDisplacementMap', { in: 'softBg', in2: 'dispMap', scale: (dispScale * 1.032).toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'refrR' }),
    svgEl('feDisplacementMap', { in: 'softBg', in2: 'dispMap', scale: dispScale.toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'refrG' }),
    svgEl('feDisplacementMap', { in: 'softBg', in2: 'dispMap', scale: (dispScale * 0.968).toFixed(2), xChannelSelector: 'R', yChannelSelector: 'G', result: 'refrB' }),
    svgEl('feColorMatrix', { in: 'refrR', type: 'matrix', values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'chR' }),
    svgEl('feColorMatrix', { in: 'refrG', type: 'matrix', values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', result: 'chG' }),
    svgEl('feColorMatrix', { in: 'refrB', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', result: 'chB' }),
    svgEl('feBlend', { in: 'chR', in2: 'chG', mode: 'screen', result: 'chRG' }),
    svgEl('feBlend', { in: 'chRG', in2: 'chB', mode: 'screen', result: 'refracted' }),
    svgEl('feColorMatrix', { in: 'refracted', type: 'saturate', values: isDark ? '1.30' : '1.62', result: 'vividSat' }),
    bright,
    svgEl('feImage', { href: specUrl, x: '0', y: '0', width: String(ew), height: String(eh), preserveAspectRatio: 'none', result: 'specMap' }),
    svgEl('feComposite', { in: 'specMap', in2: 'vivid', operator: 'over' }),
  );
  defs.appendChild(filter);
  const bundle: LensMapBundle = { filterId, key, filterEl: filter };
  if (!transient) mapCache.set(key, bundle);
  return bundle;
}

// Formula widths change on every keystroke. Keep just the settled lens, outside
// the shared menu LRU and its ResizeObserver, and release it on hide or resize.
export function attachPreviewGlass(el: HTMLElement, dark: boolean): (() => void) | undefined {
  if (isWebKitEngine() || !el.isConnected || el.offsetWidth < 20 || el.offsetHeight < 18) return;
  const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius);
  const lens = getOrCreateGlassFilter(el.offsetWidth, el.offsetHeight, radius, 12, 3.2, .82, dark, true);
  el.style.setProperty('--lg-lens-url', 'url(#' + lens.filterId + ')');
  return () => {
    el.style.removeProperty('--lg-lens-url');
    lens.filterEl.remove();
  };
}

function getThemeClassSig(el: HTMLElement): string {
  const cl = el.classList;
  if (!cl) return '';
  return `${cl.contains('theme-dark') ? 1 : 0}${cl.contains('reduce-motion') ? 1 : 0}${cl.contains('pdf-night-mode') ? 1 : 0}${cl.contains('tint-night') ? 1 : 0}${cl.contains('focus-warm') ? 1 : 0}`;
}

function isThemeContainer(el: HTMLElement): boolean {
  if (typeof document !== 'undefined' && el === document.documentElement) return true;
  const cl = el.classList;
  if (!cl) return false;
  for (const cls of THEME_CONTAINER_CLASSES) {
    if (cl.contains(cls)) return true;
  }
  return false;
}

function isIgnoredEditorSubtree(node: Node | null): boolean {
  if (!node) return false;
  const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
  if (!el) return false;
  const cl = el.classList;
  if (cl && (cl.contains('cm-content') || cl.contains('cm-line') || cl.contains('cm-gutters') || cl.contains('cm-cursorLayer') || cl.contains('cm-selectionLayer') || cl.contains('pdf-text-layer'))) {
    return true;
  }
  return typeof el.closest === 'function' && Boolean(el.closest(IGNORED_SUBTREE_SELECTOR));
}

function isStaticContentSubtree(el: HTMLElement): boolean {
  const cl = el.classList;
  if (!cl) return false;
  return cl.contains('cm-line') || cl.contains('cm-content') || cl.contains('cm-gutters')
    || cl.contains('pdf-text-layer') || cl.contains('pdf-page-wrap') || cl.contains('pdf-zoom-stage');
}

function toNodeArray(nodes?: Iterable<Node> | ArrayLike<Node>): Node[] {
  if (!nodes) return [];
  return Array.from(nodes);
}

/**
 * Surgically filters MutationRecords so only actual liquid-glass elements
 * (or newly inserted subtrees containing one, or theme/night containers whose
 * dark/motion class actually changed) are scheduled for lens sync.
 * CodeMirror typing, cursor blinks, active-line highlights, and PDF text-layer
 * mutations are ignored in O(1) without touching querySelectorAll on the document.
 */
export function collectLiquidGlassMutationTargets(
  records: Iterable<LiquidGlassMutationRecord>,
  tracked?: ReadonlySet<HTMLElement>,
): { toSync: Set<HTMLElement>; removed: Set<HTMLElement> } {
  const toSync = new Set<HTMLElement>();
  const removed = new Set<HTMLElement>();

  for (const rec of records) {
    if (rec.type === 'attributes') {
      const target = rec.target;
      if (!target || target.nodeType !== 1) continue;
      const el = target as HTMLElement;
      if (typeof el.matches === 'function' && el.matches(LIQUID_LENS_SELECTOR)) {
        toSync.add(el);
        continue;
      }
      if (el.classList?.contains('modal-backdrop')) {
        if (el.classList.contains('visible') && typeof el.querySelectorAll === 'function') {
          for (const child of el.querySelectorAll<HTMLElement>(LIQUID_LENS_SELECTOR)) toSync.add(child);
        }
        continue;
      }
      if (isThemeContainer(el)) {
        const sig = getThemeClassSig(el);
        if (themeSigCache.get(el) === sig) continue;
        themeSigCache.set(el, sig);
        if (tracked) {
          const isRoot = typeof document !== 'undefined' && el === document.documentElement;
          for (const item of tracked) {
            if (!item.isConnected) {
              removed.add(item);
            } else if (isRoot || (typeof el.contains === 'function' && el.contains(item))) {
              toSync.add(item);
            }
          }
        }
      }
      continue;
    }

    if (rec.type === 'childList') {
      if (isIgnoredEditorSubtree(rec.target)) continue;

      if (tracked && tracked.size > 0 && rec.removedNodes) {
        for (const node of toNodeArray(rec.removedNodes)) {
          if (!node || node.nodeType !== 1) continue;
          const el = node as HTMLElement;
          if (tracked.has(el)) {
            removed.add(el);
          } else if (((el.childElementCount ?? el.children?.length ?? 0) > 0) && !isStaticContentSubtree(el)) {
            for (const item of tracked) {
              if (!item.isConnected || (typeof el.contains === 'function' && el.contains(item))) {
                removed.add(item);
              }
            }
          }
        }
      }

      if (rec.addedNodes) {
        for (const node of toNodeArray(rec.addedNodes)) {
          if (!node || node.nodeType !== 1) continue;
          const el = node as HTMLElement;
          if (typeof el.matches === 'function' && el.matches(LIQUID_LENS_SELECTOR)) {
            toSync.add(el);
          }
          if (((el.childElementCount ?? el.children?.length ?? 0) > 0) && !isStaticContentSubtree(el) && typeof el.querySelectorAll === 'function') {
            for (const child of el.querySelectorAll<HTMLElement>(LIQUID_LENS_SELECTOR)) toSync.add(child);
          }
        }
      }
    }
  }

  return { toSync, removed };
}

// Track the layout box, not the animated skin. A page turn or a same-size
// message costs nothing, and the Snell filter is built only at the target size.
type BubbleBox = { width: number; height: number; motion?: Animation; reveal?: Animation };
const bubbleBoxes = new WeakMap<HTMLElement, BubbleBox>();

function resetBubble(host: HTMLElement): void {
  const box = bubbleBoxes.get(host);
  if (!box) return;
  box.motion?.cancel();
  box.reveal?.cancel();
  bubbleBoxes.delete(host);
}

function resizeBubble(host: HTMLElement, size: ResizeObserverSize): void {
  const skin = host.firstElementChild as HTMLElement | null;
  if (!skin?.classList.contains('bubble-glass')) return;
  const width = size.inlineSize, height = size.blockSize;
  if (!width || !height) { resetBubble(host); return; }
  if (document.documentElement.classList.contains('reduce-motion') || host.closest('.shell.reduce-motion') ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    resetBubble(host);
    bubbleBoxes.set(host, { width, height });
    return;
  }
  const old = bubbleBoxes.get(host);
  if (old?.width === width && old.height === height) return;
  const box: BubbleBox = { width, height };
  bubbleBoxes.set(host, box);
  if (!old) return;
  let fromWidth = old.width, fromHeight = old.height;
  if (old.motion && old.motion.playState !== 'finished' && old.motion.playState !== 'idle') {
    // Layout has already changed, so apply the current scale to the *old*
    // dimensions when the user reverses the transition halfway through.
    const transform = getComputedStyle(skin).transform;
    if (transform !== 'none') {
      const m = new DOMMatrixReadOnly(transform);
      fromWidth *= m.a;
      fromHeight *= m.d;
    }
  }
  old.motion?.cancel();
  old.reveal?.cancel();
  const dw = fromWidth - width, dh = fromHeight - height;
  const delta = Math.max(Math.abs(dw), Math.abs(dh));
  if (delta < 1 || (host.classList.contains('toast') && Number(getComputedStyle(host).opacity) < .05)) return;

  const duration = Math.min(245, 165 + delta * .36);
  const bounce = Math.min(4.5 / delta, .068);
  // Compensate the two corner radii for nonuniform scale. Otherwise the
  // narrow reading pill turns into an ellipse at the start of a collapse.
  const radius = parseFloat(getComputedStyle(host).borderTopLeftRadius);
  const capsule = host.classList.contains('pdf-float-dock');
  const shape = (t: number, offset: number): Keyframe => {
    const w = width + dw * t, h = height + dh * t;
    const r = Math.min(capsule ? h / 2 : radius, w / 2, h / 2);
    return {
      offset, transform: `scale(${w / width}, ${h / height})`,
      borderRadius: `${r * width / w}px / ${r * height / h}px`,
    };
  };
  const frames = Array.from({length: 9}, (_, i) => {
    const p = i / 8;
    return shape((1 - p) ** 3 * (1 + bounce) - bounce, .72 * p);
  });
  frames[8].easing = 'ease-in-out';
  frames.push(shape(0, 1));
  box.motion = skin.animate(frames, { duration });
  box.motion.onfinish = () => { box.motion = undefined; };

  // Reveal longer messages inside the growing rim, without scaling any type.
  const label = host.querySelector<HTMLElement>('.toast-label, #status-msg');
  if (label && dw < -1) {
    const left = host.classList.contains('toast') ? -dw / 2 : 0;
    box.reveal = label.animate([
      { clipPath: `inset(0px ${-dw - left}px 0px ${left}px)`, opacity: .6 },
      { clipPath: 'inset(0px)', opacity: 1 },
    ], { duration: duration * .72, easing: 'cubic-bezier(.2,.72,.26,1)' });
    box.reveal.onfinish = () => { box.reveal = undefined; };
  }
}

function syncElementLens(el: HTMLElement): void {
  // The scrolling Beamer sheets use the lens on their header only.
  if (!el.isConnected || el.classList.contains('bm-sheet')) return;
  const reduced = document.documentElement.classList.contains('reduce-motion') || Boolean(el.closest('.shell.reduce-motion'));
  if (reduced) {
    const box = bubbleBoxes.get(el);
    if (box?.motion || box?.reveal) {
      resetBubble(el);
      bubbleBoxes.set(el, { width: box.width, height: box.height });
    }
    el.style.removeProperty('--lg-lens-url');
    elAppliedKey.delete(el);
    return;
  }
  const w = el.offsetWidth, h = el.offsetHeight;
  if (w < 18 || h < 16) return;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  const rad = parseFloat(cs.borderTopLeftRadius || '16') || 16;
  const isModal = el.classList.contains('settings-box') || el.classList.contains('workbench-box') || el.classList.contains('side-drawer');
  const isPalette = el.classList.contains('palette-box');
  const isMenu = el.classList.contains('popover') || el.classList.contains('submenu-panel') || el.classList.contains('completion-popup')
    || el.classList.contains('tl-peek-card') || el.classList.contains('tl-diag-tooltip')
    || el.classList.contains('pdf-link-preview') || el.classList.contains('pdf-cite-picker');
  const isFindBar = el.classList.contains('tl-find-bar') || el.classList.contains('pdf-find-bar');
  const isDock = el.classList.contains('status-group') || el.classList.contains('pdf-float-dock') || el.classList.contains('pdf-sel-pill') || el.classList.contains('emb-top-pill')
    || el.classList.contains('pdf-lt-badge') || el.classList.contains('tl-diag-quickfix');
  const isPilot = el.classList.contains('ai-pilot-capsule');
  const isToast = el.classList.contains('toast');
  const isDark = isToast || (!window.__TEXLINE_APPEARANCE__ && Boolean(el.closest('.shell.pdf-night-mode, .pdf-window-body.tint-night, .emb-pdf-stage.pdf-night-mode'))) || document.documentElement.classList.contains('theme-dark');
  const [bezel, blurPx, spec] = isModal ? [24, 3.8, 0.90] : isPalette ? [24, 2.8, 0.96]
    : isMenu ? [Math.min(20, h * 0.30), 2.4, 0.96] : isFindBar ? [Math.min(18, h * 0.36), 1.8, 0.98]
    : isPilot ? [Math.min(14, h * 0.46), 1.4, 0.98]
    : isDock ? [Math.min(18, h * 0.46), 1.8, 0.98]
    : isToast ? [Math.min(14, h * 0.45), 1.5, 0.78] : [Math.min(15, h * 0.48), 1.2, 1.0];
  const bundle = getOrCreateGlassFilter(w, h, rad, bezel, blurPx, spec, isDark);
  if (elAppliedKey.get(el) !== bundle.filterId) { el.style.setProperty('--lg-lens-url', `url(#${bundle.filterId})`); elAppliedKey.set(el, bundle.filterId); }
}

function observeAndSyncElement(el: HTMLElement): void {
  if (!el.isConnected) return;
  if (sharedRo && !observedElements.has(el)) {
    observedElements.add(el);
    trackedElements.add(el);
    sharedRo.observe(el);
  }
  syncElementLens(el);
}

function evictFilterIfUnused(filterId: string | undefined): void {
  if (!filterId) return;
  for (const item of trackedElements) {
    if (!item.isConnected) {
      trackedElements.delete(item);
      continue;
    }
    if (elAppliedKey.get(item) === filterId) return;
  }
  for (const [k, bundle] of mapCache.entries()) {
    if (bundle.filterId === filterId) {
      bundle.filterEl.remove();
      mapCache.delete(k);
      break;
    }
  }
}

export function syncLiquidGlassElement(el: HTMLElement): void {
  if (typeof window === 'undefined' || !el?.isConnected) return;
  if (isWebKitEngine()) return;
  observeAndSyncElement(el);
}

export function detachLiquidGlassElement(el: HTMLElement | null | undefined): void {
  if (!el) return;
  sharedRo?.unobserve(el);
  observedElements.delete(el);
  trackedElements.delete(el);
  const fid = elAppliedKey.get(el);
  elAppliedKey.delete(el);
  el.style?.removeProperty('--lg-lens-url');
  el.classList?.remove('lg-active');
  evictFilterIfUnused(fid);
}

export function destroyLiquidGlassRuntime(): void {
  if (teardownRuntime) {
    const cleanup = teardownRuntime;
    teardownRuntime = null;
    cleanup();
  }
  if (sharedRo) {
    sharedRo.disconnect();
    sharedRo = null;
  }
  if (bodyObserver) {
    bodyObserver.disconnect();
    bodyObserver = null;
  }
  if (rootObserver) {
    rootObserver.disconnect();
    rootObserver = null;
  }
  for (const el of trackedElements) resetBubble(el);
  trackedElements.clear();
  observedElements = new WeakSet<HTMLElement>();
  initialized = false;
}

export function initLiquidGlassMotion(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  // Safari/WKWebView does not support Chromium's SVG backdrop-filter: url(#...).
  // On macOS / iPadOS, native SwiftUI/AppKit Liquid Glass owns primary chrome
  // while in-page popovers use clean GPU-accelerated WebKit backdrop blur.
  if (isWebKitEngine()) {
    document.documentElement.classList.add('apple-webkit');
    return;
  }

  sharedRo = new ResizeObserver((entries) => {
    for (const e of entries) {
      const t = e.target as HTMLElement;
      if (t.isConnected) {
        if (e.borderBoxSize?.length) resizeBubble(t, e.borderBoxSize[0]);
        syncElementLens(t);
      } else {
        sharedRo?.unobserve(t);
        observedElements.delete(t);
        trackedElements.delete(t);
      }
    }
  });

  const seedThemeCaches = () => {
    themeSigCache.set(document.documentElement, getThemeClassSig(document.documentElement));
    document.querySelectorAll<HTMLElement>('.shell, .pdf-window-body, .emb-pdf-stage').forEach((el) => {
      themeSigCache.set(el, getThemeClassSig(el));
    });
  };

  let attachRaf = 0;
  const attachInitial = () => {
    attachRaf = 0;
    if (!initialized) return;
    seedThemeCaches();
    document.querySelectorAll<HTMLElement>(LIQUID_LENS_SELECTOR).forEach(observeAndSyncElement);
  };

  const pendingSync = new Set<HTMLElement>();
  let mutRaf = 0;
  const flushPending = () => {
    mutRaf = 0;
    if (!initialized) { pendingSync.clear(); return; }
    const batch = Array.from(pendingSync);
    pendingSync.clear();
    for (const el of batch) {
      if (el.isConnected) observeAndSyncElement(el);
      else trackedElements.delete(el);
    }
  };

  const handleMutations = (records: MutationRecord[]) => {
    if (!initialized) return;
    const { toSync, removed } = collectLiquidGlassMutationTargets(records, trackedElements);
    for (const el of removed) {
      if (!el.isConnected) {
        resetBubble(el);
        const isTransient = Boolean(el.classList?.contains('ai-pilot-capsule'));
        const fid = isTransient ? elAppliedKey.get(el) : undefined;
        sharedRo?.unobserve(el);
        observedElements.delete(el);
        trackedElements.delete(el);
        pendingSync.delete(el);
        if (isTransient) {
          elAppliedKey.delete(el);
          evictFilterIfUnused(fid);
        }
      }
    }
    if (toSync.size === 0) return;
    for (const el of toSync) pendingSync.add(el);
    if (!mutRaf) mutRaf = window.requestAnimationFrame(flushPending);
  };

  bodyObserver = new MutationObserver(handleMutations);
  bodyObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  rootObserver = new MutationObserver(handleMutations);
  rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  const onAnimationEnd = (ev: AnimationEvent) => {
    const el = ev.target as HTMLElement | null;
    if (el?.matches?.(LIQUID_LENS_SELECTOR)) observeAndSyncElement(el);
  };
  document.addEventListener('animationend', onAnimationEnd, { passive: true });
  attachRaf = window.requestAnimationFrame(attachInitial);

  let activeEl: HTMLElement | null = null, pendingX = 0, pendingY = 0, rafId = 0;
  const clearActive = () => { activeEl?.classList.remove('lg-active'); activeEl = null; };
  const commit = () => {
    rafId = 0;
    if (!initialized || !activeEl?.isConnected) { activeEl = null; return; }
    const r = activeEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) { activeEl.style.setProperty('--lg-x', `${(pendingX - r.left).toFixed(1)}px`); activeEl.style.setProperty('--lg-y', `${(pendingY - r.top).toFixed(1)}px`); }
  };
  const onPointerMove = (ev: PointerEvent) => {
    if (document.documentElement.classList.contains('reduce-motion')) { clearActive(); return; }
    const host = (ev.target as HTMLElement | null)?.closest?.(LIQUID_LENS_SELECTOR) as HTMLElement | null;
    if (!host) { clearActive(); return; }
    if (activeEl !== host) { clearActive(); activeEl = host; activeEl.classList.add('lg-active'); observeAndSyncElement(host); }
    pendingX = ev.clientX; pendingY = ev.clientY;
    if (!rafId) rafId = window.requestAnimationFrame(commit);
  };
  const onTeardown = () => { destroyLiquidGlassRuntime(); };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', clearActive, { passive: true });
  window.addEventListener('blur', clearActive, { passive: true });
  window.addEventListener('pagehide', onTeardown, { passive: true });
  window.addEventListener('beforeunload', onTeardown);

  teardownRuntime = () => {
    if (attachRaf) { window.cancelAnimationFrame?.(attachRaf); attachRaf = 0; }
    if (mutRaf) { window.cancelAnimationFrame?.(mutRaf); mutRaf = 0; }
    if (rafId) { window.cancelAnimationFrame?.(rafId); rafId = 0; }
    pendingSync.clear();
    clearActive();
    document.removeEventListener?.('animationend', onAnimationEnd);
    window.removeEventListener?.('pointermove', onPointerMove);
    window.removeEventListener?.('pointerleave', clearActive);
    window.removeEventListener?.('blur', clearActive);
    window.removeEventListener?.('pagehide', onTeardown);
    window.removeEventListener?.('beforeunload', onTeardown);
  };
}
