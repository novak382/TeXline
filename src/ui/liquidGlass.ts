import { isWebKitEngine } from '../bridge/platform';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const LIQUID_LENS_SELECTOR = [
  '.tl-find-bar', '.pdf-find-bar', '.pdf-float-dock', '.pdf-link-preview', '.pdf-sel-pill',
  '.emb-top-pill', '.focus-capsule', '.ambient-chip-btn',
  '.popover', '.submenu-panel', '.completion-popup', '.tl-peek-card', '.tl-diag-tooltip',
  '.math-preview-card', '.palette-box', '.settings-box', '.workbench-box', '.side-drawer', '.toast',
].join(',');

interface LensMapBundle { filterId: string; key: string; filterEl: SVGFilterElement; }
const MAX_CACHE_ENTRIES = 64;
const mapCache = new Map<string, LensMapBundle>();
const elAppliedKey = new WeakMap<HTMLElement, string>();
let filterSeq = 0, svgDefsEl: SVGDefsElement | null = null, initialized = false;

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
  const svg = svgEl('svg', { width: '0', height: '0', 'aria-hidden': 'true' });
  svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden;';
  const defs = document.createElementNS(SVG_NS, 'defs');
  svg.appendChild(defs);
  document.body.prepend(svg);
  return (svgDefsEl = defs);
}

function generateAppleLiquidGlassMaps(cssW: number, cssH: number, cssR: number, cssBezel: number, specStrength: number, isDark: boolean, ior = 1.50) {
  const scaleDown = Math.min(1, 560 / Math.max(cssW, cssH, 1));
  const w = Math.max(16, Math.round(cssW * scaleDown)), h = Math.max(16, Math.round(cssH * scaleDown));
  const r = Math.max(4, Math.min(cssR * scaleDown, Math.min(w, h) * 0.5));
  const b = Math.max(6, Math.min(cssBezel * scaleDown, Math.min(w, h) * 0.48));
  const SAMPLES = 128, P = 2.15, T_MAX = 0.85, profile = new Float32Array(SAMPLES + 1);
  let maxMag = 1e-5;
  for (let i = 0; i <= SAMPLES; i++) {
    const t = (1 - i / SAMPLES) * T_MAX, oneMinus = Math.max(0.01, 1 - Math.pow(t, P));
    const height = Math.pow(oneMinus, 1 / P);
    const slope = t > 1e-5 ? Math.pow(t, P - 1) / Math.pow(oneMinus, (P - 1) / P) : 0;
    const th1 = Math.atan(slope), mag = (1.05 + height) * Math.tan(th1 - Math.asin(Math.min(0.999, Math.sin(th1) / ior)));
    profile[i] = mag; if (mag > maxMag) maxMag = mag;
  }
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

function getOrCreateGlassFilter(w: number, h: number, r: number, bezel: number, blurPx: number, specStrength: number, isDark: boolean): LensMapBundle {
  const ew = Math.max(20, Math.round(w)), eh = Math.max(18, Math.round(h));
  const er = Math.min(Math.round(r), Math.floor(Math.min(ew, eh) / 2)), eb = Math.round(bezel);
  const key = `${ew}x${eh}r${er}b${eb}s${blurPx}p${specStrength}d${isDark ? 1 : 0}`;
  const existing = mapCache.get(key);
  if (existing) { mapCache.delete(key); mapCache.set(key, existing); return existing; }
  if (mapCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = mapCache.keys().next().value;
    if (oldest) { mapCache.get(oldest)?.filterEl.remove(); mapCache.delete(oldest); }
  }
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
  mapCache.set(key, bundle);
  return bundle;
}

function syncElementLens(el: HTMLElement): void {
  if (document.documentElement.classList.contains('reduce-motion')) { el.style.removeProperty('--lg-lens-url'); elAppliedKey.delete(el); return; }
  const w = el.offsetWidth, h = el.offsetHeight;
  if (w < 18 || h < 16) return;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  const rad = parseFloat(cs.borderTopLeftRadius || '16') || 16;
  const isModal = el.classList.contains('settings-box') || el.classList.contains('workbench-box') || el.classList.contains('side-drawer');
  const isPalette = el.classList.contains('palette-box');
  const isMenu = el.classList.contains('popover') || el.classList.contains('submenu-panel') || el.classList.contains('completion-popup') || el.classList.contains('tl-peek-card') || el.classList.contains('tl-diag-tooltip') || el.classList.contains('pdf-link-preview');
  const isFindBar = el.classList.contains('tl-find-bar') || el.classList.contains('pdf-find-bar');
  const isDock = el.classList.contains('pdf-float-dock') || el.classList.contains('pdf-sel-pill') || el.classList.contains('emb-top-pill');
  const isToast = el.classList.contains('toast');
  const isDark = isToast || (!window.__TEXLINE_APPEARANCE__ && Boolean(el.closest('.shell.pdf-night-mode, .pdf-window-body.tint-night'))) || document.documentElement.classList.contains('theme-dark');
  const [bezel, blurPx, spec] = isModal ? [24, 3.8, 0.90] : isPalette ? [24, 2.8, 0.96]
    : isMenu ? [Math.min(20, h * 0.30), 2.4, 0.96] : isFindBar ? [Math.min(18, h * 0.36), 1.8, 0.98]
    : isDock ? [Math.min(18, h * 0.46), 1.8, 0.98]
    : isToast ? [Math.min(14, h * 0.45), 1.5, 0.78] : [Math.min(15, h * 0.48), 1.2, 1.0];
  const bundle = getOrCreateGlassFilter(w, h, rad, bezel, blurPx, spec, isDark);
  if (elAppliedKey.get(el) !== bundle.filterId) { el.style.setProperty('--lg-lens-url', `url(#${bundle.filterId})`); elAppliedKey.set(el, bundle.filterId); }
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
  const observed = new WeakSet<HTMLElement>();
  const ro = new ResizeObserver((entries) => { for (const e of entries) { const t = e.target as HTMLElement; if (t.isConnected) syncElementLens(t); } });
  const attachAll = () => document.querySelectorAll<HTMLElement>(LIQUID_LENS_SELECTOR).forEach((el) => {
    if (!observed.has(el)) { observed.add(el); ro.observe(el); }
    syncElementLens(el);
  });
  let mutRaf = 0;
  new MutationObserver(() => { if (!mutRaf) mutRaf = window.requestAnimationFrame(() => { mutRaf = 0; attachAll(); }); })
    .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  document.addEventListener('animationend', (ev: AnimationEvent) => { const el = ev.target as HTMLElement | null; if (el?.matches?.(LIQUID_LENS_SELECTOR)) syncElementLens(el); }, { passive: true });
  window.requestAnimationFrame(attachAll);

  let activeEl: HTMLElement | null = null, pendingX = 0, pendingY = 0, rafId = 0;
  const clearActive = () => { activeEl?.classList.remove('lg-active'); activeEl = null; };
  const commit = () => {
    rafId = 0;
    if (!activeEl?.isConnected) { activeEl = null; return; }
    const r = activeEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) { activeEl.style.setProperty('--lg-x', `${(pendingX - r.left).toFixed(1)}px`); activeEl.style.setProperty('--lg-y', `${(pendingY - r.top).toFixed(1)}px`); }
  };
  window.addEventListener('pointermove', (ev: PointerEvent) => {
    if (document.documentElement.classList.contains('reduce-motion')) { clearActive(); return; }
    const host = (ev.target as HTMLElement | null)?.closest?.(LIQUID_LENS_SELECTOR) as HTMLElement | null;
    if (!host) { clearActive(); return; }
    if (activeEl !== host) { clearActive(); activeEl = host; activeEl.classList.add('lg-active'); syncElementLens(host); }
    pendingX = ev.clientX; pendingY = ev.clientY;
    if (!rafId) rafId = window.requestAnimationFrame(commit);
  }, { passive: true });
  window.addEventListener('pointerleave', clearActive, { passive: true });
  window.addEventListener('blur', clearActive, { passive: true });
}
