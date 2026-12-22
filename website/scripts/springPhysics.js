const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const unit = x => clamp(x, 0, 1);

export class Spring1D {
  #x;
  #v;
  #target;
  #k;
  #c;
  #precision;

  constructor({
    value = 0, target = value, velocity = 0,
    stiffness = 220, damping = 28, mass = 1, precision = 0.0005
  } = {}) {
    if (![value, target, velocity, stiffness, damping, mass, precision].every(Number.isFinite)
        || mass <= 0 || stiffness < 0 || damping < 0 || precision < 0) {
      throw new RangeError("Invalid spring parameters");
    }
    this.#x = value;
    this.#target = target;
    this.#v = velocity;
    this.#k = stiffness / mass;
    this.#c = damping / mass;
    this.#precision = precision;
  }

  get value() { return this.#x; }
  get target() { return this.#target; }
  get velocity() { return this.#v; }
  get settled() { return this.#x === this.#target && this.#v === 0; }

  setTarget(t) {
    if (Number.isFinite(t)) this.#target = t;
  }

  impulse(dv) {
    if (Number.isFinite(dv)) this.#v += dv;
  }

  snap(v) {
    if (!Number.isFinite(v)) return;
    this.#x = this.#target = v;
    this.#v = 0;
  }

  step(dtSec) {
    if (this.settled) return true;
    const dt = clamp(Number(dtSec) || 0, 0, 0.033);
    const count = Math.max(1, Math.ceil(dt * 240));
    const h = dt / count;
    const k = this.#k;
    const c = this.#c;
    let x = this.#x - this.#target;
    let v = this.#v;

    for (let i = 0; i < count; ++i) {
      const v1 = v;
      const a1 = -k * x - c * v1;
      const v2 = v + 0.5 * h * a1;
      const a2 = -k * (x + 0.5 * h * v1) - c * v2;
      const v3 = v + 0.5 * h * a2;
      const a3 = -k * (x + 0.5 * h * v2) - c * v3;
      const v4 = v + h * a3;
      const a4 = -k * (x + h * v3) - c * v4;
      x += h * (v1 + 2 * v2 + 2 * v3 + v4) / 6;
      v += h * (a1 + 2 * a2 + 2 * a3 + a4) / 6;
    }

    if (Math.abs(x) <= this.#precision && Math.abs(v) <= 4 * this.#precision) {
      this.snap(this.#target);
      return true;
    }
    this.#x = this.#target + x;
    this.#v = v;
    return this.settled;
  }
}

export class Spring2D {
  #x;
  #y;

  constructor({ x = 0, y = 0, ...parameters } = {}) {
    this.#x = new Spring1D({ ...parameters, value: x, target: x });
    this.#y = new Spring1D({ ...parameters, value: y, target: y });
  }

  get x() { return this.#x.value; }
  get y() { return this.#y.value; }
  get vx() { return this.#x.velocity; }
  get vy() { return this.#y.velocity; }
  get settled() { return this.#x.settled && this.#y.settled; }

  setTarget(tx, ty) {
    this.#x.setTarget(tx);
    this.#y.setTarget(ty);
  }

  snap(x, y) {
    this.#x.snap(x);
    this.#y.snap(y);
  }

  step(dtSec) {
    const xDone = this.#x.step(dtSec);
    const yDone = this.#y.step(dtSec);
    return xDone && yDone;
  }
}

export function createMotionLoop() {
  const subscribers = new Set();
  let frame = null;
  let last = null;
  let dead = false;
  let ticking = false;
  let requested = false;

  function stop() {
    if (frame !== null) globalThis.cancelAnimationFrame(frame);
    frame = null;
    last = null;
  }

  function wake() {
    if (dead || !subscribers.size) return;
    if (ticking) {
      requested = true;
      return;
    }
    if (frame === null && typeof globalThis.requestAnimationFrame === "function") {
      frame = globalThis.requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    frame = null;
    const dt = last === null ? 0 : clamp((now - last) / 1000, 0, 0.033);
    last = now;
    ticking = true;
    requested = false;
    let again = false;
    try {
      for (const entry of subscribers) {
        if (entry.fn(dt, now)) again = true;
      }
    } finally {
      ticking = false;
      if ((again || requested) && subscribers.size && !dead) wake();
      else last = null;
    }
  }

  return {
    subscribe(fn) {
      if (typeof fn !== "function") throw new TypeError("Expected a frame callback");
      if (dead) return () => {};
      const entry = { fn };
      subscribers.add(entry);
      return () => {
        subscribers.delete(entry);
        if (!subscribers.size) stop();
      };
    },
    wake,
    destroy() {
      dead = true;
      subscribers.clear();
      stop();
    }
  };
}

export function hexToRgb(hex) {
  if (typeof hex !== "string" || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(hex)) {
    throw new TypeError("Expected #rgb or #rrggbb");
  }
  let digits = hex.slice(1);
  if (digits.length === 3) digits = [...digits].map(c => c + c).join("");
  const n = Number.parseInt(digits, 16);
  return [(n >>> 16) / 255, ((n >>> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToCss(rgb, alpha = 1) {
  const channels = rgb.map(x => Math.round(255 * unit(x))).join(", ");
  const a = unit(alpha);
  return a === 1 ? `rgb(${channels})` : `rgba(${channels}, ${a})`;
}

const linear = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const gamma = x => unit(x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

function toLab(rgb) {
  const [r, g, b] = rgb.map(linear);
  const l = Math.cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b);
  const m = Math.cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b);
  const s = Math.cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b);
  return [
    0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
    1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
    0.0259040371*l + 0.7827717662*m - 0.8086757660*s
  ];
}

export function lerpOklab(rgbA, rgbB, t) {
  t = unit(t);
  if (t === 0) return rgbA.map(unit);
  if (t === 1) return rgbB.map(unit);
  const a = toLab(rgbA);
  const b = toLab(rgbB);
  const [L, A, B] = a.map((v, i) => v + t * (b[i] - v));
  const l = (L + 0.3963377774*A + 0.2158037573*B) ** 3;
  const m = (L - 0.1055613458*A - 0.0638541728*B) ** 3;
  const s = (L - 0.0894841775*A - 1.2914855480*B) ** 3;
  return [
    gamma(4.0767416621*l - 3.3077115913*m + 0.2309699292*s),
    gamma(-1.2684380046*l + 2.6097574011*m - 0.3413193965*s),
    gamma(-0.0041960863*l - 0.7034186147*m + 1.7076147010*s)
  ];
}

function pointerController(el, loop, parameters, properties, paint, magnetic) {
  const win = el?.ownerDocument?.defaultView;
  if (!win || !loop) return { setScrollLift() {}, destroy() {} };
  const life = new AbortController();
  const options = { signal: life.signal };
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const coarse = win.matchMedia("(pointer: coarse)");
  const point = new Spring2D(parameters);
  const lift = new Spring2D({ ...parameters, y: 1 });
  const glint = new Spring1D(parameters);
  const saved = properties.map(key => [
    key, el.style.getPropertyValue(key), el.style.getPropertyPriority(key)
  ]);
  const hadHover = el.classList.contains("is-mag-hover");
  let dirty = true;
  let pitch = 0;
  let scale = 1;

  function render(dt) {
    if (!dirty && point.settled && lift.settled && glint.settled) return false;
    point.step(dt);
    lift.step(dt);
    glint.step(dt);
    paint(el.style, point, lift, glint.value);
    dirty = false;
    return !(point.settled && lift.settled && glint.settled);
  }

  function leave() {
    point.setTarget(0, 0);
    glint.setTarget(0);
    if (magnetic) el.classList.remove("is-mag-hover");
    if (!point.settled || !glint.settled) loop.wake();
  }

  function preference() {
    if (reduce.matches || coarse.matches) {
      point.snap(0, 0);
      glint.snap(0);
      if (magnetic) el.classList.remove("is-mag-hover");
    }
    if (reduce.matches) lift.snap(0, 1);
    else lift.setTarget(pitch, scale);
    dirty = true;
    if (render(0)) loop.wake();
  }

  function move(event) {
    if (reduce.matches || coarse.matches || event.pointerType === "touch") return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    point.setTarget(
      2 * unit((event.clientX - r.left) / r.width) - 1,
      2 * unit((event.clientY - r.top) / r.height) - 1
    );
    glint.setTarget(1);
    if (magnetic) el.classList.add("is-mag-hover");
    loop.wake();
  }

  for (const type of ["pointerenter", "pointermove"]) el.addEventListener(type, move, options);
  for (const type of ["pointerleave", "pointercancel", "blur"]) el.addEventListener(type, leave, options);
  win.addEventListener("blur", leave, options);
  reduce.addEventListener("change", preference, options);
  coarse.addEventListener("change", preference, options);
  const unsubscribe = loop.subscribe(render);
  preference();

  return {
    setScrollLift(pitchDeg = 0, nextScale = 1) {
      if (life.signal.aborted || !Number.isFinite(pitchDeg) || !Number.isFinite(nextScale)) return;
      pitch = pitchDeg;
      scale = nextScale;
      if (!reduce.matches) {
        lift.setTarget(pitch, scale);
        if (!lift.settled) loop.wake();
      }
    },
    destroy() {
      if (life.signal.aborted) return;
      life.abort();
      unsubscribe();
      for (const [key, value, priority] of saved) el.style.setProperty(key, value, priority);
      if (magnetic) el.classList.toggle("is-mag-hover", hadHover);
    }
  };
}

export function createMagneticController(el, motionLoop, {
  maxOffset = 4.5, stiffness = 260, damping = 24
} = {}) {
  const keys = ["--mag-x", "--mag-y", "--mag-gx", "--mag-gy"];
  const { destroy } = pointerController(el, motionLoop, { stiffness, damping }, keys, (s, p) => {
    const x = clamp(p.x, -1, 1);
    const y = clamp(p.y, -1, 1);
    s.setProperty("--mag-x", `${x * maxOffset}px`);
    s.setProperty("--mag-y", `${y * maxOffset}px`);
    s.setProperty("--mag-gx", `${50 + 50*x}%`);
    s.setProperty("--mag-gy", `${50 + 50*y}%`);
  }, true);
  return { destroy };
}

export function createGimbalController(el, motionLoop, {
  maxPitch = 3.8, maxYaw = 4.8, stiffness = 175, damping = 25
} = {}) {
  const keys = ["--gimbal-rx", "--gimbal-ry", "--gimbal-s", "--glint-angle",
    "--glint-x", "--glint-y", "--glint-o", "--sh-x", "--sh-y"];
  return pointerController(el, motionLoop, { stiffness, damping }, keys, (s, p, lift, opacity) => {
    const x = clamp(p.x, -1, 1);
    const y = clamp(p.y, -1, 1);
    s.setProperty("--gimbal-rx", `${lift.x - maxPitch*y}deg`);
    s.setProperty("--gimbal-ry", `${maxYaw*x}deg`);
    s.setProperty("--gimbal-s", String(lift.y));
    s.setProperty("--glint-angle", `${115 + 18*x - 8*y}deg`);
    s.setProperty("--glint-x", `${50 + 45*x}%`);
    s.setProperty("--glint-y", `${50 + 45*y}%`);
    s.setProperty("--glint-o", String(unit(opacity)));
    s.setProperty("--sh-x", `${-14*x}px`);
    s.setProperty("--sh-y", `${-14*y}px`);
  }, false);
}
