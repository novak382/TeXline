/**
 * TeXline 2.0 — Physical Snell-Refraction Liquid Glass Engine (Web Port)
 * Ported directly from src/ui/liquidGlass.ts (P = 2.15, IOR = 1.50, +-3.2% RGB dispersion)
 * with automatic Chromium SVG backdrop-filter detection and graceful frosted fallback.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const GLASS_SELECTOR = '[data-glass]';

const MAX_CACHE_ENTRIES = 48;
const mapCache = new Map();
const elAppliedKey = new WeakMap();
let filterSeq = 0;
let svgDefsEl = null;
let initialized = false;

function supportsSvgBackdropFilter() {
  if (typeof navigator === 'undefined' || typeof CSS === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isChromium = /Chrome|Chromium|Edg\//.test(ua) && !/OPR\//.test(ua);
  const isSafari = /Safari/.test(ua) && !isChromium;
  const isFirefox = /Firefox/.test(ua);
  if (isSafari || isFirefox || !isChromium) return false;
  return CSS.supports('backdrop-filter', 'blur(2px)');
}

function svgEl(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, v);
    if (k === 'href') n.setAttributeNS(XLINK_NS, 'xlink:href', v);
  }
  return n;
}

function ensureSvgDefs() {
  if (svgDefsEl && svgDefsEl.isConnected) return svgDefsEl;
  const svg = svgEl('svg', { width: '0', height: '0', 'aria-hidden': 'true' });
  svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none;overflow:hidden;';
  const defs = document.createElementNS(SVG_NS, 'defs');
  svg.appendChild(defs);
  document.body.prepend(svg);
  svgDefsEl = defs;
  return defs;
}

function generateLiquidGlassMaps(cssW, cssH, cssR, cssBezel, specStrength, isDark, ior = 1.50) {
  const scaleDown = Math.min(1, 520 / Math.max(cssW, cssH, 1));
  const w = Math.max(16, Math.round(cssW * scaleDown));
  const h = Math.max(16, Math.round(cssH * scaleDown));
  const r = Math.max(4, Math.min(cssR * scaleDown, Math.min(w, h) * 0.5));
  const b = Math.max(6, Math.min(cssBezel * scaleDown, Math.min(w, h) * 0.48));

  const SAMPLES = 128;
  const P = 2.15;
  const T_MAX = 0.85;
  const profile = new Float32Array(SAMPLES + 1);
  let maxMag = 1e-5;
  for (let i = 0; i <= SAMPLES; i++) {
    const t = (1 - i / SAMPLES) * T_MAX;
    const oneMinus = Math.max(0.01, 1 - Math.pow(t, P));
    const height = Math.pow(oneMinus, 1 / P);
    const slope = t > 1e-5 ? Math.pow(t, P - 1) / Math.pow(oneMinus, (P - 1) / P) : 0;
    const th1 = Math.atan(slope);
    const mag = (1.05 + height) * Math.tan(th1 - Math.asin(Math.min(0.999, Math.sin(th1) / ior)));
    profile[i] = mag;
    if (mag > maxMag) maxMag = mag;
  }

  const dispScale = Math.min(30, Math.max(14, cssBezel * 1.12));
  const mkCanvas = () => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    return { c, ctx, img: ctx.createImageData(w, h) };
  };
  const disp = mkCanvas();
  const spec = mkCanvas();
  const dd = disp.img.data;
  const sd = spec.img.data;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const hx = Math.max(0, cx - r);
  const hy = Math.max(0, cy - r);
  const rimW = Math.max(1.5, 2.4 * scaleDown);
  const menIn = Math.max(4.0, Math.min(b * 0.68, 11.5 * scaleDown));

  for (let y = 0; y < h; y++) {
    const py = y + 0.5 - cy;
    const sy = py < 0 ? -1 : 1;
    const qy = Math.abs(py) - hy;
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - cx;
      const sx = px < 0 ? -1 : 1;
      const qx = Math.abs(px) - hx;
      let sdf, nx, ny;
      if (qx > 0 && qy > 0) {
        const d = Math.hypot(qx, qy);
        const inv = d > 1e-5 ? 1 / d : 0;
        sdf = d - r;
        nx = sx * qx * inv;
        ny = sy * qy * inv;
      } else if (qx > qy) {
        sdf = qx - r;
        nx = sx;
        ny = 0;
      } else {
        sdf = qy - r;
        nx = 0;
        ny = sy;
      }

      const dEdge = -sdf;
      const idx = (y * w + x) * 4;
      if (dEdge >= b) {
        dd[idx] = dd[idx + 1] = dd[idx + 2] = 128;
        dd[idx + 3] = 255;
        sd[idx] = sd[idx + 1] = sd[idx + 2] = 255;
        sd[idx + 3] = 0;
        continue;
      }

      const u = dEdge <= 0 ? 0 : dEdge / b;
      const sPos = u * SAMPLES;
      const s0 = Math.min(SAMPLES - 1, Math.floor(sPos));
      const mag = (profile[s0] * (1 - (sPos - s0)) + profile[s0 + 1] * (sPos - s0)) / maxMag;
      dd[idx] = Math.max(0, Math.min(255, Math.round(128 - nx * mag * 127)));
      dd[idx + 1] = Math.max(0, Math.min(255, Math.round(128 - ny * mag * 127)));
      dd[idx + 2] = 128;
      dd[idx + 3] = 255;

      if (dEdge <= 0) {
        sd[idx] = sd[idx + 1] = sd[idx + 2] = 255;
        sd[idx + 3] = 0;
        continue;
      }

      const dot1 = Math.max(0, -0.7071 * (nx + ny));
      const dot2 = Math.max(0, 0.7071 * (nx + ny));
      let brightA = 0;
      let darkA = 0;
      if (dEdge < rimW) {
        const rf = 1 - dEdge / rimW;
        brightA = rf * rf * (3 - 2 * rf) * specStrength *
          (0.32 + 0.68 * Math.pow(dot1, 1.45) + 0.58 * Math.pow(dot2, 1.75)) *
          (isDark ? 0.56 : 0.90);
      }
      if (!isDark && dEdge > 1.4 * scaleDown && dEdge < menIn) {
        const bell = Math.sin(((dEdge - 1.4 * scaleDown) / Math.max(1, menIn - 1.4 * scaleDown)) * Math.PI);
        darkA = bell * bell * (0.20 + 0.80 * Math.max(0, ny * 0.75 + nx * 0.35)) * specStrength * 0.036;
        brightA = Math.max(brightA, bell * (Math.pow(dot1, 1.4) + 0.55 * Math.pow(dot2, 1.8)) * specStrength * 0.22);
      }
      if (brightA >= darkA) {
        sd[idx] = sd[idx + 1] = sd[idx + 2] = 255;
        sd[idx + 3] = Math.max(0, Math.min(255, Math.round(brightA * 255)));
      } else {
        sd[idx] = 16;
        sd[idx + 1] = 26;
        sd[idx + 2] = 44;
        sd[idx + 3] = Math.max(0, Math.min(255, Math.round(darkA * 255)));
      }
    }
  }

  disp.ctx.putImageData(disp.img, 0, 0);
  spec.ctx.putImageData(spec.img, 0, 0);
  return { dispUrl: disp.c.toDataURL('image/png'), specUrl: spec.c.toDataURL('image/png'), dispScale };
}

function getOrCreateGlassFilter(w, h, r, bezel, blurPx, specStrength, isDark) {
  const ew = Math.max(20, Math.round(w));
  const eh = Math.max(18, Math.round(h));
  const er = Math.min(Math.round(r), Math.floor(Math.min(ew, eh) / 2));
  const eb = Math.round(bezel);
  const key = `${ew}x${eh}r${er}b${eb}s${blurPx}p${specStrength}d${isDark ? 1 : 0}`;
  const existing = mapCache.get(key);
  if (existing) {
    mapCache.delete(key);
    mapCache.set(key, existing);
    return existing;
  }
  if (mapCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = mapCache.keys().next().value;
    if (oldest) {
      mapCache.get(oldest)?.filterEl.remove();
      mapCache.delete(oldest);
    }
  }

  const { dispUrl, specUrl, dispScale } = generateLiquidGlassMaps(ew, eh, er, eb, specStrength, isDark);
  const defs = ensureSvgDefs();
  const filterId = `tl-web-lg-${++filterSeq}`;
  const filter = svgEl('filter', {
    id: filterId,
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    x: '0',
    y: '0',
    width: String(ew),
    height: String(eh),
    'color-interpolation-filters': 'sRGB',
  });

  const bright = svgEl('feComponentTransfer', { in: 'vividSat', result: 'vivid' });
  for (const ch of ['feFuncR', 'feFuncG', 'feFuncB']) {
    bright.appendChild(svgEl(ch, { type: 'linear', slope: isDark ? '1.02' : '1.03', intercept: isDark ? '0.0' : '0.01' }));
  }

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
    svgEl('feColorMatrix', { in: 'refracted', type: 'saturate', values: isDark ? '1.28' : '1.56', result: 'vividSat' }),
    bright,
    svgEl('feImage', { href: specUrl, x: '0', y: '0', width: String(ew), height: String(eh), preserveAspectRatio: 'none', result: 'specMap' }),
    svgEl('feComposite', { in: 'specMap', in2: 'vivid', operator: 'over' })
  );

  defs.appendChild(filter);
  const bundle = { filterId, key, filterEl: filter };
  mapCache.set(key, bundle);
  return bundle;
}

function syncElementLens(el, svgEnabled) {
  if (!svgEnabled || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.style.removeProperty('--lg-lens-url');
    elAppliedKey.delete(el);
    return;
  }
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (w < 20 || h < 18) return;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;

  const rad = parseFloat(cs.borderTopLeftRadius || '16') || 16;
  const kind = el.dataset.glass || 'dock';
  const isDark =
    document.documentElement.classList.contains('theme-dark') ||
    el.dataset.glassDark === 'true';

  const [bezel, blurPx, spec] =
    kind === 'nav'
      ? [Math.min(18, h * 0.42), 2.2, 0.94]
      : kind === 'panel'
        ? [22, 3.0, 0.92]
        : kind === 'capsule'
          ? [Math.min(15, h * 0.48), 1.4, 0.98]
          : [Math.min(18, h * 0.45), 1.8, 0.96];

  const bundle = getOrCreateGlassFilter(w, h, rad, bezel, blurPx, spec, isDark);
  if (elAppliedKey.get(el) !== bundle.filterId) {
    el.style.setProperty('--lg-lens-url', `url(#${bundle.filterId})`);
    elAppliedKey.set(el, bundle.filterId);
  }
}

export function refreshLiquidGlass() {
  const svgEnabled = supportsSvgBackdropFilter();
  document.querySelectorAll(GLASS_SELECTOR).forEach((el) => syncElementLens(el, svgEnabled));
}

export function initLiquidGlass() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  const svgEnabled = supportsSvgBackdropFilter();

  const observed = new WeakSet();
  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const target = entry.target;
      if (target.isConnected) syncElementLens(target, svgEnabled);
    }
  });

  const attachAll = () => {
    document.querySelectorAll(GLASS_SELECTOR).forEach((el) => {
      if (!observed.has(el)) {
        observed.add(el);
        ro.observe(el);
      }
      syncElementLens(el, svgEnabled);
    });
  };

  window.requestAnimationFrame(attachAll);

  // Pointer-tracking crystal sheen (same physics as src/ui/liquidGlass.ts)
  let activeEl = null;
  let pendingX = 0;
  let pendingY = 0;
  let rafId = 0;
  const clearActive = () => {
    if (activeEl) activeEl.classList.remove('lg-active');
    activeEl = null;
  };
  const commit = () => {
    rafId = 0;
    if (!activeEl || !activeEl.isConnected) {
      activeEl = null;
      return;
    }
    const r = activeEl.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      activeEl.style.setProperty('--lg-x', `${(pendingX - r.left).toFixed(1)}px`);
      activeEl.style.setProperty('--lg-y', `${(pendingY - r.top).toFixed(1)}px`);
    }
  };

  window.addEventListener(
    'pointermove',
    (ev) => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        clearActive();
        return;
      }
      const host = ev.target && ev.target.closest ? ev.target.closest(GLASS_SELECTOR) : null;
      if (!host) {
        clearActive();
        return;
      }
      if (activeEl !== host) {
        clearActive();
        activeEl = host;
        activeEl.classList.add('lg-active');
      }
      pendingX = ev.clientX;
      pendingY = ev.clientY;
      if (!rafId) rafId = window.requestAnimationFrame(commit);
    },
    { passive: true }
  );
  window.addEventListener('pointerleave', clearActive, { passive: true });
  window.addEventListener('blur', clearActive, { passive: true });
}
