import { Spring1D, Spring2D, hexToRgb, lerpOklab } from "./springPhysics.js";

const unit = x => Math.max(0, Math.min(1, x));
const noop = () => {};
const instant = () => Promise.resolve();
const attributes = {
  alpha: true, antialias: false, depth: false, stencil: false,
  premultipliedAlpha: false, preserveDrawingBuffer: false
};

let probed;
export function isWebGL2Supported() {
  if (probed !== undefined) return probed;
  let gl;
  try {
    gl = globalThis.document?.createElement("canvas").getContext("webgl2", attributes);
    probed = Boolean(gl);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    probed = false;
  }
  return probed;
}

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`;

const HERO = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform vec3 u_bg;
uniform vec3 u_accent;
uniform vec2 u_pointer;
uniform vec2 u_velocity;
uniform float u_aspect;
uniform float u_scroll;
uniform float u_intensity;
uniform float u_dark;
uniform float u_time;
void main() {
  vec2 p = (v_uv - vec2(0.5, 0.36)) * vec2(u_aspect, 1.0);
  vec2 drift = 0.055 * u_pointer + 0.008 * clamp(u_velocity, -2.0, 2.0);
  vec2 q = p - drift;
  float t = u_time * 0.16;
  // Asymmetric dual-lens optical caustic envelope (no periodic zebra stripes)
  vec2 c1 = q - vec2(0.26 * sin(t * 0.7), -0.08 + 0.06 * cos(t * 0.5) - 0.14 * u_scroll);
  vec2 c2 = q + vec2(0.32 * cos(t * 0.6), 0.10 + 0.05 * sin(t * 0.8) + 0.10 * u_scroll);
  float r1 = length(c1 * vec2(0.78, 1.18));
  float r2 = length(c2 * vec2(0.92, 1.05));
  float caustic1 = exp(-18.0 * pow(r1 - 0.46 - 0.05 * sin(atan(c1.y, c1.x) * 2.0 + t), 2.0));
  float caustic2 = exp(-26.0 * pow(r2 - 0.54 + 0.04 * cos(atan(c2.y, c2.x) * 3.0 - t * 0.8), 2.0));
  float glow = exp(-2.4 * dot(q, q));
  // Soft radial edge mask so the hero bottom & sides blend 100% invisibly into --bg-canvas
  float edgeFade = smoothstep(0.0, 0.22, v_uv.y) * smoothstep(1.0, 0.68, v_uv.y)
                 * smoothstep(0.0, 0.16, v_uv.x) * smoothstep(1.0, 0.84, v_uv.x);
  float ridge = (0.52 * caustic1 + 0.42 * caustic2) * edgeFade;
  float halo = 0.34 * glow * edgeFade;
  vec3 coolSilver = mix(vec3(0.76, 0.82, 0.92), u_accent, 0.46);
  vec3 tint = mix(coolSilver, mix(vec3(0.42, 0.54, 0.78), u_accent, 0.55), u_dark);
  float weight = clamp(u_intensity * (halo + 1.35 * ridge), 0.0, 0.32);
  vec3 col = mix(u_bg, tint, weight);
  col = mix(col, vec3(1.0), u_intensity * ridge * (0.28 - 0.14 * u_dark));
  outColor = vec4(col, 1.0);
}`;

const GLASS = `
const float P = 2.15;
const float IOR = 1.50;
vec2 coverUV(vec2 uv, float sourceAspect, float canvasAspect) {
  vec2 extent = min(vec2(1.0), vec2(canvasAspect / sourceAspect, sourceAspect / canvasAspect));
  return (uv - 0.5) * extent + 0.5;
}
// Outward normal of the upper superellipse z=(1-|q|^P)^(1/P).
vec3 convexNormal(float q, vec2 axis) {
  float a = min(abs(q), 0.9999);
  float slope = pow(a, P - 1.0) * pow(max(0.0001, 1.0 - pow(a, P)), 1.0 / P - 1.0);
  return normalize(vec3(sign(q) * slope * axis, 1.0));
}
vec2 snellShift(vec3 normal, float q) {
  vec3 ray = refract(vec3(0.0, 0.0, -1.0), normal, 1.0 / IOR);
  float thickness = pow(max(0.0, 1.0 - pow(abs(q), P)), 1.0 / P);
  return thickness * ray.xy / max(0.001, -ray.z);
}
float fresnel(vec3 normal) {
  return 0.04 + 0.96 * pow(1.0 - normal.z, 5.0);
}
vec3 prism(sampler2D tex, vec2 uv, vec2 shift, float dispersion, float aspect, float canvasAspect) {
  float r = texture(tex, coverUV(uv + shift * (1.0 + dispersion), aspect, canvasAspect)).r;
  float g = texture(tex, coverUV(uv + shift, aspect, canvasAspect)).g;
  float b = texture(tex, coverUV(uv + shift * (1.0 - dispersion), aspect, canvasAspect)).b;
  return vec3(r, g, b);
}`;

const BRIDGE = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_texFrom;
uniform sampler2D u_texTo;
uniform float u_fromAspect;
uniform float u_toAspect;
uniform float u_canvasAspect;
uniform float u_progress;
uniform float u_direction;
uniform float u_dark;
${GLASS}
void main() {
  const float halfW = 0.08;
  float x = u_direction > 0.0 ? v_uv.x : 1.0 - v_uv.x;
  float bend = 0.085 * (v_uv.y - 0.5) * (v_uv.y - 0.5);
  float front = mix(-0.12, 1.12, u_progress) + bend;
  float q = (x - front) / halfW;
  if (q >= 1.0) {
    outColor = texture(u_texFrom, coverUV(v_uv, u_fromAspect, u_canvasAspect));
    return;
  }
  if (q <= -1.0) {
    outColor = texture(u_texTo, coverUV(v_uv, u_toAspect, u_canvasAspect));
    return;
  }
  vec2 axis = normalize(vec2(u_direction, -0.17 * (v_uv.y - 0.5) * u_canvasAspect));
  vec3 n = convexNormal(q, axis);
  vec2 shift = 0.052 * snellShift(n, q) * vec2(1.0, u_canvasAspect);
  vec3 a = prism(u_texFrom, v_uv, shift, 0.024, u_fromAspect, u_canvasAspect);
  vec3 b = prism(u_texTo, v_uv, shift, 0.024, u_toAspect, u_canvasAspect);
  vec3 color = mix(b, a, smoothstep(-0.35, 0.35, q));
  float crest = exp(-36.0 * pow(q - 0.57, 2.0)) * (1.0 - q*q);
  outColor = vec4(mix(color, vec3(1.0), crest * (0.065 + fresnel(n)) * (1.0 - 0.25*u_dark)), 1.0);
}`;

const LENS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_texPrimary;
uniform sampler2D u_texPrev;
uniform sampler2D u_texCompare;
uniform float u_texAspect;
uniform float u_prevAspect;
uniform float u_compareAspect;
uniform float u_canvasAspect;
uniform float u_progress;
uniform vec2 u_origin;
uniform float u_splitX;
uniform float u_splitAmount;
uniform float u_speed;
uniform float u_cssWidth;
uniform float u_pixelWidth;
${GLASS}
vec3 primary(vec2 uv) {
  return texture(u_texPrimary, coverUV(uv, u_texAspect, u_canvasAspect)).rgb;
}
vec3 shockwave() {
  if (u_progress >= 1.0) return primary(v_uv);
  vec2 metric = vec2(u_canvasAspect, 1.0);
  vec2 delta = (v_uv - u_origin) * metric;
  float r = length(delta);
  vec2 farCorner = max(u_origin, 1.0 - u_origin) * metric;
  float w = 0.036;
  float radius = mix(-w, length(farCorner) + w, u_progress);
  float q = (r - radius) / w;
  if (q <= -1.0) return primary(v_uv);
  if (q >= 1.0) return texture(u_texPrev, coverUV(v_uv, u_prevAspect, u_canvasAspect)).rgb;
  vec3 n = convexNormal(q, delta / max(r, 0.00001));
  vec2 shift = 0.025 * snellShift(n, q) / metric;
  vec3 a = prism(u_texPrimary, v_uv, shift, 0.022, u_texAspect, u_canvasAspect);
  vec3 b = prism(u_texPrev, v_uv, shift, 0.022, u_prevAspect, u_canvasAspect);
  float highlight = exp(-52.0 * pow(q - 0.50, 2.0)) * (1.0 - q*q);
  return mix(mix(a, b, smoothstep(-0.27, 0.27, q)), vec3(1.0), highlight * (0.07 + fresnel(n)));
}
void main() {
  vec3 base = shockwave();
  if (u_splitAmount <= 0.0) {
    outColor = vec4(base, 1.0);
    return;
  }
  float w = (12.0 + 3.2 * u_speed) / u_cssWidth;
  float q = (v_uv.x - u_splitX) / w;
  vec3 color = base;
  if (q >= 1.0) {
    color = texture(u_texCompare, coverUV(v_uv, u_compareAspect, u_canvasAspect)).rgb;
  } else if (q > -1.0) {
    vec3 n = convexNormal(q, vec2(1.0, 0.0));
    vec2 shift = w * (1.15 + 0.30 * u_speed) * snellShift(n, q);
    vec3 left = prism(u_texPrimary, v_uv, shift, 0.024, u_texAspect, u_canvasAspect);
    vec3 right = prism(u_texCompare, v_uv, shift, 0.024, u_compareAspect, u_canvasAspect);
    float aa = 1.0 / (w * u_pixelWidth);
    color = mix(left, right, smoothstep(-0.5*aa, 0.5*aa, q));
    float lightLine = 1.0 - smoothstep(0.0, 1.35*aa, abs(q + 0.72));
    float darkLine = 1.0 - smoothstep(0.0, 1.25*aa, abs(q - 0.73));
    color *= 1.0 - 0.22 * darkLine;
    color = mix(color, vec3(1.0), lightLine * (0.48 + fresnel(n)));
  }
  outColor = vec4(mix(base, color, u_splitAmount), 1.0);
}`;

function link(gl, fragment) {
  const shaders = [];
  const program = gl.createProgram();
  if (!program) throw new Error("program");
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("shader");
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error("compile");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("link");
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

// Each canvas owns one context. Context-local handles are discarded together.
function surface(canvas, fragment, names, cap, hooks) {
  const win = canvas?.ownerDocument?.defaultView;
  if (!win || typeof win.requestAnimationFrame !== "function") return null;
  let gl;
  try { gl = canvas.getContext("webgl2", attributes); } catch { return null; }
  if (!gl) return null;

  const life = new AbortController();
  const opts = { signal: life.signal };
  const doc = canvas.ownerDocument;
  const media = win.matchMedia("(prefers-reduced-motion: reduce)");
  const originalOpacity = canvas.style.opacity;
  const textures = new Set();
  let program = null;
  let uniforms = null;
  let anisotropy = null;
  let maxAnisotropy = 1;
  let limit = 0;
  let viewLimit;
  let raf = null;
  let last = null;
  let active = true;
  let dead = false;
  let cssW = 0;
  let cssH = 0;
  let observer;

  function stop() {
    if (raf !== null) win.cancelAnimationFrame(raf);
    raf = null;
    last = null;
  }

  function drop(lost) {
    if (!lost) {
      for (const texture of textures) gl.deleteTexture(texture);
      if (program) gl.deleteProgram(program);
    }
    textures.clear();
    program = null;
    uniforms = null;
    hooks.reset?.();
  }

  function init() {
    try {
      program = link(gl, fragment);
      uniforms = Object.create(null);
      for (const name of names.split(" ")) {
        const loc = gl.getUniformLocation(program, name);
        if (loc === null) throw new Error("uniform");
        uniforms[name] = loc;
      }
      limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      viewLimit = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
      anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
      maxAnisotropy = anisotropy ? Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      return true;
    } catch {
      drop(gl.isContextLost());
      return false;
    }
  }

  function visible() {
    return !dead && program !== null && active && !doc.hidden && cssW > 0 && cssH > 0;
  }

  function wake() {
    if (raf === null && visible() && hooks.ready()) raf = win.requestAnimationFrame(frame);
  }

  function frame(now) {
    raf = null;
    if (!visible() || !hooks.ready()) {
      last = null;
      return;
    }
    const dpr = Math.min(cap, win.devicePixelRatio || 1, viewLimit[0]/cssW, viewLimit[1]/cssH);
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const dt = last === null ? 0 : Math.min(0.033, Math.max(0, (now-last)/1000));
    last = now;
    try {
      gl.viewport(0, 0, w, h);
      gl.useProgram(program);
      if (hooks.draw(gl, uniforms, dt, now, w/h, cssW) && visible()) wake();
      else last = null;
    } catch {
      last = null;
      canvas.style.opacity = "0";
      hooks.suspend?.();
    }
  }

  function suspend() {
    stop();
    hooks.suspend?.();
  }

  function resize() {
    if (dead) return;
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    if (visible()) wake();
    else suspend();
  }

  function texture() {
    const tex = gl.createTexture();
    if (!tex) throw new Error("texture");
    textures.add(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, maxAnisotropy);
    return { tex, width: 0, height: 0 };
  }

  function upload(slot, source, unitIndex) {
    const w = source.videoWidth || source.naturalWidth;
    const h = source.videoHeight || source.naturalHeight;
    if (!w || !h || w > limit || h > limit) throw new Error("source dimensions");
    bind(slot, unitIndex);
    if (w !== slot.width || h !== slot.height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("texture upload");
      slot.width = w;
      slot.height = h;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
  }

  function bind(slot, unitIndex) {
    gl.activeTexture(gl.TEXTURE0 + unitIndex);
    gl.bindTexture(gl.TEXTURE_2D, slot.tex);
  }

  if (!init()) return null;
  canvas.style.opacity = "0";
  canvas.addEventListener("webglcontextlost", e => {
    e.preventDefault();
    stop();
    canvas.style.opacity = "0";
    drop(true);
    hooks.suspend?.();
  }, opts);
  canvas.addEventListener("webglcontextrestored", () => {
    if (init()) resize();
    else hooks.suspend?.();
  }, opts);
  doc.addEventListener("visibilitychange", () => {
    if (doc.hidden) suspend();
    else resize();
  }, opts);
  media.addEventListener("change", () => {
    hooks.preference?.(media.matches);
    wake();
  }, opts);
  win.addEventListener("resize", resize, opts);
  if (win.ResizeObserver) {
    observer = new win.ResizeObserver(resize);
    observer.observe(canvas);
  }
  cssW = canvas.clientWidth;
  cssH = canvas.clientHeight;

  return {
    win, gl, media, opts, wake, resize, stop, visible, texture, bind, upload,
    get supported() { return !dead && program !== null; },
    release(slot) {
      if (slot && textures.delete(slot.tex)) gl.deleteTexture(slot.tex);
    },
    show() { canvas.style.opacity = "1"; },
    hide() { canvas.style.opacity = "0"; },
    setActive(value) {
      active = Boolean(value);
      if (active) resize();
      else suspend();
    },
    destroy() {
      if (dead) return;
      dead = true;
      stop();
      observer?.disconnect();
      life.abort();
      drop(gl.isContextLost());
      canvas.style.opacity = originalOpacity;
    }
  };
}

export function createHeroCausticField(canvas, {
  bgHex = "#ffffff", accentHex = "#2563eb", isDark = false,
  intensityLight = 0.085, intensityDark = 0.135
} = {}) {
  const pointer = new Spring2D({ stiffness: 120, damping: 23 });
  const scroll = new Spring1D({ stiffness: 125, damping: 23 });
  const mix = new Spring1D({ value: 1, stiffness: 110, damping: 22 });
  let bg = hexToRgb(bgHex);
  let accent = hexToRgb(accentHex);
  let dark = Number(Boolean(isDark));
  let bgStart = bg, bgEnd = bg, accentStart = accent, accentEnd = accent;
  let darkStart = dark, darkEnd = dark;
  let dead = false;

  function colors() {
    const t = unit(mix.value);
    bg = lerpOklab(bgStart, bgEnd, t);
    accent = lerpOklab(accentStart, accentEnd, t);
    dark = darkStart + (darkEnd - darkStart) * t;
  }

  function preference(reduced) {
    if (!reduced) return;
    pointer.snap(0, 0);
    scroll.snap(scroll.target);
    mix.snap(1);
    colors();
  }

  function draw(gl, u, dt, now, aspect) {
    pointer.step(dt);
    scroll.step(dt);
    if (!mix.settled) {
      mix.step(dt);
      colors();
    }
    gl.uniform3fv(u.u_bg, bg);
    gl.uniform3fv(u.u_accent, accent);
    gl.uniform2f(u.u_pointer, pointer.x, pointer.y);
    gl.uniform2f(u.u_velocity, pointer.vx, pointer.vy);
    gl.uniform1f(u.u_aspect, aspect);
    gl.uniform1f(u.u_scroll, scroll.value);
    gl.uniform1f(u.u_dark, dark);
    gl.uniform1f(u.u_intensity, intensityLight + (intensityDark-intensityLight)*dark);
    gl.uniform1f(u.u_time, s.media.matches ? 0 : now * 0.001);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    s.show();
    return !s.media.matches || !(pointer.settled && scroll.settled && mix.settled);
  }

  const s = surface(canvas, HERO,
    "u_bg u_accent u_pointer u_velocity u_aspect u_scroll u_intensity u_dark u_time",
    1.5, { draw, ready: () => true, preference });
  if (!s) return { supported: false, setActive: noop, setPalette: noop, setScroll: noop, destroy: noop };

  const region = canvas.parentElement || canvas;
  region.addEventListener("pointermove", e => {
    if (s.media.matches || !s.visible() || e.pointerType === "touch") return;
    const r = region.getBoundingClientRect();
    if (!r.width || !r.height) return;
    pointer.setTarget(2*unit((e.clientX-r.left)/r.width)-1, 2*unit((e.clientY-r.top)/r.height)-1);
    s.wake();
  }, s.opts);
  const center = () => { pointer.setTarget(0, 0); if (!pointer.settled) s.wake(); };
  region.addEventListener("pointerleave", center, s.opts);
  region.addEventListener("pointercancel", center, s.opts);
  s.win.addEventListener("blur", center, s.opts);
  s.wake();

  return {
    get supported() { return s.supported; },
    setActive: s.setActive,
    setScroll(t) {
      if (dead || !Number.isFinite(t)) return;
      if (s.media.matches) return;
      scroll.setTarget(unit(t));
      if (!scroll.settled) s.wake();
    },
    setPalette({ bgHex: b, accentHex: a, isDark: d } = {}) {
      if (dead) return;
      const nextBg = b === undefined ? bgEnd : hexToRgb(b);
      const nextAccent = a === undefined ? accentEnd : hexToRgb(a);
      bgStart = bg;
      accentStart = accent;
      darkStart = dark;
      bgEnd = nextBg;
      accentEnd = nextAccent;
      darkEnd = d === undefined ? darkEnd : Number(Boolean(d));
      mix.snap(0);
      mix.setTarget(1);
      preference(s.media.matches);
      s.wake();
    },
    destroy() { dead = true; s.destroy(); }
  };
}

function decodedImage(win, input, signal) {
  if (!input || signal.aborted) return Promise.resolve(null);
  const owned = typeof input === "string" || input instanceof URL;
  const img = owned ? new win.Image() : input;
  if (!img || typeof img.decode !== "function") return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    function finish(value) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", abort);
      resolve(value);
    }
    function abort() {
      if (owned) img.removeAttribute("src");
      finish(null);
    }
    signal.addEventListener("abort", abort, { once: true });
    try {
      if (owned) {
        img.crossOrigin = "anonymous";
        img.src = String(input);
      }
      img.decode().then(() => finish(img.naturalWidth && img.naturalHeight ? img : null),
        () => finish(null));
    } catch {
      finish(null);
    }
  });
}

const drawableVideo = video => Boolean(video && video.readyState >= 2 && video.videoWidth && video.videoHeight);

export function createVideoRefractionBridge(canvas) {
  let task = null;
  let seq = 0;
  let slots = [];
  const originalOpacity = canvas?.style?.opacity;
  const originalPointerEvents = canvas?.style?.pointerEvents;
  if (canvas?.style) {
    canvas.style.opacity = "0";
    canvas.style.pointerEvents = "none";
  }

  function restoreStyle() {
    if (canvas?.style) {
      canvas.style.opacity = originalOpacity;
      canvas.style.pointerEvents = originalPointerEvents;
    }
  }

  function cancel() {
    ++seq;
    s?.stop();
    s?.hide();
    const old = task;
    task = null;
    if (old) {
      old.abort.abort();
      old.resolve();
    }
    for (const slot of slots) s?.release(slot);
    slots = [];
  }

  function draw(gl, u, dt, now, aspect) {
    const t = task;
    t.start ??= now;
    const p = unit((now - t.start) / t.duration);
    if (p >= 1) {
      cancel();
      return false;
    }
    const eased = p < 0.5 ? 8 * p * p * p * p : 1 - ((-2 * p + 2) ** 4) / 2;
    for (let i = 0; i < 2; ++i) {
      const src = t.sources[i];
      const isVideo = "videoWidth" in src;
      let slot = slots[i];
      if (!slot) slot = slots[i] = s.texture();
      if (!slot.width || (isVideo && drawableVideo(src))) s.upload(slot, src, i);
      else s.bind(slot, i);
    }
    gl.uniform1i(u.u_texFrom, 0);
    gl.uniform1i(u.u_texTo, 1);
    gl.uniform1f(u.u_fromAspect, slots[0].width / slots[0].height);
    gl.uniform1f(u.u_toAspect, slots[1].width / slots[1].height);
    gl.uniform1f(u.u_canvasAspect, aspect);
    gl.uniform1f(u.u_progress, eased);
    gl.uniform1f(u.u_direction, t.direction);
    gl.uniform1f(u.u_dark, t.dark);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    s.show();
    return true;
  }

  const s = surface(canvas, BRIDGE,
    "u_texFrom u_texTo u_fromAspect u_toAspect u_canvasAspect u_progress u_direction u_dark",
    2, {
      ready: () => Boolean(task?.sources), draw, suspend: cancel,
      preference: reduced => { if (reduced) cancel(); }
    });
  if (!s) return { supported: false, morph: instant, cancel: noop, destroy: restoreStyle };

  return {
    get supported() { return s.supported; },
    morph({ fromVideo, toVideo, fromPoster, toPoster, direction = 1, durationMs = 660, isDark = false } = {}) {
      cancel();
      if (!s.visible() || s.media.matches || !(durationMs > 0 && Number.isFinite(durationMs))) return instant();
      const id = seq;
      const abort = new AbortController();
      const source = (video, poster) => drawableVideo(video)
        ? video : decodedImage(s.win, poster || video?.poster, abort.signal);
      return new Promise(resolve => {
        task = { abort, resolve, duration: durationMs, direction: direction < 0 ? -1 : 1, dark: +Boolean(isDark) };
        Promise.all([source(fromVideo, fromPoster), source(toVideo, toPoster)]).then(sources => {
          if (seq !== id) return;
          if (!sources.every(Boolean) || !s.visible() || s.media.matches) return cancel();
          task.sources = sources;
          s.wake();
        }, () => { if (seq === id) cancel(); });
      });
    },
    cancel,
    destroy() {
      cancel();
      s.destroy();
      restoreStyle();
    }
  };
}

export function createThemeOpticalLens(canvas, { onTextureReady } = {}) {
  const life = new AbortController();
  const images = new Map();
  const resolved = new Map();
  const textures = new Map();
  const split = new Spring1D({ stiffness: 230, damping: 32 });
  const speed = new Spring1D({ stiffness: 170, damping: 26 });
  let primary = null, previous = null, comparison = null;
  let splitX = 0.5;
  let primaryId = 0, compareId = 0;
  let request = null;
  let wave = null;
  let notified = null;

  function complete() {
    wave = null;
    previous = null;
    request?.resolve();
    request = null;
  }

  function suspend() {
    if (wave) complete();
    split.snap(split.target);
    speed.snap(0);
  }

  function load(url) {
    if (!url || life.signal.aborted) return Promise.resolve(null);
    let pending = images.get(url);
    if (!pending) {
      pending = decodedImage(s.win, url, life.signal).then(image => {
        if (!image || life.signal.aborted) {
          images.delete(url);
          return null;
        }
        const entry = { url, image, aspect: image.naturalWidth / image.naturalHeight };
        resolved.set(url, entry);
        return entry;
      });
      images.set(url, pending);
    }
    return pending;
  }

  function bind(entry, unitIndex) {
    let slot = textures.get(entry.url);
    if (!slot) {
      slot = s.texture();
      try {
        s.upload(slot, entry.image, unitIndex);
        textures.set(entry.url, slot);
      } catch (error) {
        s.release(slot);
        throw error;
      }
    } else s.bind(slot, unitIndex);
  }

  function draw(gl, u, dt, now, aspect, cssWidth) {
    const prev = previous || primary;
    const comp = comparison || primary;
    bind(primary, 0);
    bind(prev, 1);
    bind(comp, 2);
    let progress = 1;
    let rawProgress = 1;
    if (wave) {
      wave.start ??= now;
      rawProgress = unit((now - wave.start) / wave.duration);
      progress = 1 - (1 - rawProgress) ** 3;
    }
    split.step(dt);
    speed.step(dt);
    gl.uniform1i(u.u_texPrimary, 0);
    gl.uniform1i(u.u_texPrev, 1);
    gl.uniform1i(u.u_texCompare, 2);
    gl.uniform1f(u.u_texAspect, primary.aspect);
    gl.uniform1f(u.u_prevAspect, prev.aspect);
    gl.uniform1f(u.u_compareAspect, comp.aspect);
    gl.uniform1f(u.u_canvasAspect, aspect);
    gl.uniform1f(u.u_progress, progress);
    gl.uniform2f(u.u_origin, wave?.x ?? 0.5, wave?.y ?? 0.5);
    gl.uniform1f(u.u_splitX, splitX);
    gl.uniform1f(u.u_splitAmount, comparison ? unit(split.value) : 0);
    gl.uniform1f(u.u_speed, unit(speed.value));
    gl.uniform1f(u.u_cssWidth, cssWidth);
    gl.uniform1f(u.u_pixelWidth, gl.drawingBufferWidth);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    s.show();
    if (wave && rawProgress === 1) complete();
    if (notified !== primary) {
      notified = primary;
      onTextureReady?.(primary.url);
    }
    return Boolean(wave || !split.settled || !speed.settled);
  }

  const s = surface(canvas, LENS,
    "u_texPrimary u_texPrev u_texCompare u_texAspect u_prevAspect u_compareAspect u_canvasAspect u_progress u_origin u_splitX u_splitAmount u_speed u_cssWidth u_pixelWidth",
    2, {
      draw, ready: () => Boolean(primary), suspend,
      reset() { textures.clear(); notified = null; },
      preference(reduced) { if (reduced) suspend(); }
    });
  if (!s) return {
    supported: false, setInitial: instant, setCompareUrl: instant, transitionTo: instant,
    setSplit: noop, setActive: noop, resize: noop, destroy: noop
  };

  function transitionTo(url, { originX = 0.5, originY = 0.5, durationMs = 760 } = {}) {
    if (life.signal.aborted) return instant();
    const id = ++primaryId;
    complete();
    s.wake();
    return new Promise(resolve => {
      request = { resolve };
      load(url).then(entry => {
        if (id !== primaryId) return;
        if (!entry) return complete();
        // Validate the GPU upload before retiring the visible image.
        if (s.supported) {
          try { bind(entry, 0); } catch { return complete(); }
        }
        previous = primary;
        primary = entry;
        if (previous && previous !== entry && s.visible() && !s.media.matches
            && durationMs > 0 && Number.isFinite(durationMs)) {
          wave = { x: unit(originX), y: unit(originY), duration: durationMs };
        } else {
          complete();
        }
        s.wake();
      }, () => { if (id === primaryId) complete(); });
    });
  }

  async function setCompareUrl(url) {
    if (life.signal.aborted) return;
    const id = ++compareId;
    const cached = url ? resolved.get(url) : null;
    const entry = cached || (await load(url));
    if (id !== compareId || (url && !entry)) return;
    if (entry && s.supported) {
      try { bind(entry, 2); } catch { return; }
    }
    comparison = entry;
    s.wake();
  }

  return {
    get supported() { return s.supported; },
    setInitial(primaryUrl, compareUrl) {
      return Promise.all([transitionTo(primaryUrl, { durationMs: 0 }), setCompareUrl(compareUrl)]).then(noop);
    },
    setCompareUrl, transitionTo,
    setSplit(normX, active, velocity = 0) {
      if (life.signal.aborted) return;
      const x = Number.isFinite(normX) ? unit(normX) : splitX;
      const amount = Number(Boolean(active));
      const v = active && Number.isFinite(velocity) ? unit(Math.abs(velocity)) : 0;
      const changed = x !== splitX || amount !== split.target || v > 0;
      splitX = x;
      if (!changed) return;
      if (s.media.matches || !s.visible()) {
        split.snap(amount);
        speed.snap(0);
      } else {
        split.setTarget(amount);
        if (v > 0) speed.snap(v);
        speed.setTarget(0);
      }
      s.wake();
    },
    setActive: s.setActive,
    resize: s.resize,
    destroy() {
      ++primaryId;
      ++compareId;
      complete();
      life.abort();
      primary = comparison = notified = null;
      images.clear();
      resolved.clear();
      s.destroy();
    }
  };
}
