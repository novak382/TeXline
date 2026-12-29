import { snellProfile } from '../../ui/liquidGlass';

// A flat page only needs the optical rim. Project the shared Snell profile
// on that rim once. A synchronous redraw can hand off one identical lens.
// Nothing is cached after close, invalidation or a change of surface.
export function mountMapLens(scene: HTMLElement, card: HTMLElement, previous?: HTMLCanvasElement): () => void {
  const skin = document.createElement('span');
  skin.className = 'pm-surface';
  skin.setAttribute('aria-hidden', 'true');
  card.prepend(skin);
  const cw = card.offsetWidth, ch = card.offsetHeight;
  const pad = 16, radius = Math.min(32, cw / 2, ch / 2);
  const width = cw + 2 * pad, height = ch + 2 * pad;
  const scale = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(245760 / (width * height)));
  const dark = document.documentElement.classList.contains('theme-dark');
  const key = [width,height,scale,dark].join('/');
  if (previous && previous.dataset.rim !== key) previous.width = previous.height = 0;
  const canvas = previous?.dataset.rim === key ? previous : document.createElement('canvas');
  canvas.className = 'pm-lens';
  canvas.setAttribute('aria-hidden', 'true');
  const left = card.offsetLeft - pad, top = card.offsetTop - pad;
  Object.assign(canvas.style, { position: 'absolute', pointerEvents: 'none',
    left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
  const drop = () => {
    canvas.width = canvas.height = 0;
    canvas.remove();
  };
  if (canvas === previous) {
    card.before(canvas);
    return drop;
  }
  const w = canvas.width = Math.ceil(width * scale), h = canvas.height = Math.ceil(height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  if (!g) { drop(); return () => {}; }
  canvas.dataset.rim = key;
  const { profile, maxMag, SAMPLES } = snellProfile();
  const pixels = g.createImageData(w, h), data = pixels.data;
  const dx = width / w, dy = height / h;
  const insetX = cw / 2 - radius, insetY = ch / 2 - radius;
  const bezel = 12;
  const skip = Math.max(1, Math.floor((pad + bezel - dx) / dx));
  for (let y = 0; y < h; y++) {
    const v = (y + .5) * dy, py = v - height / 2, qy = Math.abs(py) - insetY;
    for (let x = 0; x < w; x++) {
      if (x === skip && Math.abs(py) < insetY && w > 2 * skip) x = w - skip;
      const u = (x + .5) * dx, px = u - width / 2, qx = Math.abs(px) - insetX;
      const corner = qx > 0 && qy > 0;
      const d = corner ? Math.sqrt(qx * qx + qy * qy) : Math.max(qx, qy);
      const depth = radius - d;
      if (depth >= bezel || depth <= -pad) continue;
      const ny = (py < 0 ? -1 : 1) * (corner ? qy / d : qy >= qx ? 1 : 0);
      const i = 4 * (y * w + x);
      if (depth < 0) {
        const a = 1 + depth / pad;
        data[i] = 22; data[i + 1] = 40; data[i + 2] = 74;
        data[i + 3] = (dark ? 32 : 18) * a * a * (1 + ny * .57);
        continue;
      }
      const nx = (px < 0 ? -1 : 1) * (corner ? qx / d : qx > qy ? 1 : 0);
      const t = depth * SAMPLES / bezel, j = Math.floor(t), f = t - j;
      const offset = (profile[j] * (1 - f) + profile[j + 1] * f) * 8 / maxMag;
      const light = Math.max(0, 1 - depth / 2) * (.58 - .27 * (nx + ny));
      if (light > .04) {
        data[i] = data[i + 1] = data[i + 2] = 255;
        data[i + 3] = light * (dark ? 80 : 218);
      } else {
        const rim = Math.abs(offset) / 8;
        const shade = 1 - depth / bezel;
        data[i] = dark ? 188 : 56; data[i + 1] = dark ? 202 : 94; data[i + 2] = dark ? 236 : 166;
        data[i + 3] = rim * (7 + 3 * nx) + shade * shade * (12 + 6 * ny);
      }
    }
  }
  g.putImageData(pixels, 0, 0);
  card.before(canvas);
  return drop;
}
