import { Spring1D, createMotionLoop } from "./springPhysics.js";

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const wrap = (x, n) => ((x % n) + n) % n;

export function shortestCircularDelta(from, to, count) {
  if (!(count > 0) || ![count, from, to].every(Number.isFinite)) return 0;
  const d = wrap(to - from, count);
  return d > count / 2 ? d - count : d;
}

function rememberStyle(el, keys) {
  const saved = keys.map(k => [k, el.style.getPropertyValue(k), el.style.getPropertyPriority(k)]);
  return () => {
    for (const [k, value, priority] of saved) el.style.setProperty(k, value, priority);
  };
}

export function createSpatialDeck({
  stageEl, slides = [], motionLoop, initialIndex = 0, onChange, onDragState
} = {}) {
  const cards = Array.from(slides);
  const n = cards.length;
  const win = stageEl?.ownerDocument?.defaultView;
  if (!n || !win) return {
    goTo() {}, step() {}, getIndex: () => 0, refresh() {}, destroy() {}
  };
  const loop = motionLoop || createMotionLoop();
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const life = new AbortController();
  const opts = { signal: life.signal };
  const restoreStage = rememberStyle(stageEl, ["touch-action"]);
  const restoreCards = cards.map(el => rememberStyle(el,
    ["transform", "filter", "opacity", "z-index", "pointer-events"]));
  stageEl.style.touchAction = "pan-y pinch-zoom";
  let index = wrap(Math.round(Number.isFinite(initialIndex) ? initialIndex : 0), n);
  const position = new Spring1D({ value: index, stiffness: 210, damping: 26 });
  let gesture = null;
  let suppressClick = false;
  let dirty = true;

  function applyLayout() {
    const current = position.value;
    const settled = position.settled && !gesture?.dragging;
    cards.forEach((card, i) => {
      const offset = shortestCircularDelta(current, i, n);
      const abs = Math.abs(offset);
      const style = card.style;
      if (abs > 1.65) {
        style.transform = "";
        style.filter = "";
        style.opacity = "0";
        style.zIndex = "0";
        style.pointerEvents = "none";
      } else if (abs < 0.002 && settled && i === index) {
        style.transform = "";
        style.filter = "";
        style.opacity = "1";
        style.zIndex = "4";
        style.pointerEvents = "";
      } else {
        const x = (offset * 86).toFixed(2);
        style.transform = reduce.matches
          ? `translateX(${x}%)`
          : `translate3d(${x}%, 0, ${(-140*abs).toFixed(1)}px) rotateY(${(-offset*10.5).toFixed(2)}deg) scale(${(1-0.11*abs).toFixed(4)})`;
        style.filter = "";
        style.opacity = String(Math.max(0, 1 - 0.46*abs));
        style.zIndex = abs < 0.002 ? "4" : "2";
        style.pointerEvents = "";
      }
    });
    dirty = false;
  }

  const unsubscribe = loop.subscribe(dt => {
    if (!dirty && position.settled) return false;
    position.step(dt);
    applyLayout();
    return !position.settled;
  });

  function release() {
    const g = gesture;
    gesture = null;
    if (!g?.dragging) return;
    if (stageEl.hasPointerCapture?.(g.id)) stageEl.releasePointerCapture(g.id);
    onDragState?.(false);
  }

  function goTo(next, { instant = false, silent = false } = {}) {
    if (life.signal.aborted || !Number.isFinite(next)) return;
    release();
    const old = index;
    index = wrap(Math.round(next), n);
    const target = position.value + shortestCircularDelta(position.value, index, n);
    if (instant || reduce.matches) position.snap(index);
    else position.setTarget(Math.round(target));
    dirty = true;
    if (position.settled) applyLayout();
    else loop.wake();
    if (!silent && index !== old) onChange?.(index, old);
  }

  function down(e) {
    if (gesture || e.isPrimary === false || e.button !== 0) return;
    suppressClick = false;
    const width = stageEl.getBoundingClientRect().width;
    if (!width || n < 2) return;
    gesture = {
      id: e.pointerId, x: e.clientX, y: e.clientY, width,
      lastX: e.clientX, time: e.timeStamp, velocity: 0, dragging: false
    };
  }

  function sample(g, x, time) {
    const ms = time - g.time;
    if (ms > 0) {
      const speed = (g.lastX - x) * 1000 / (g.width * ms);
      const weight = 1 - Math.exp(-ms / 45);
      g.velocity += weight * (speed - g.velocity);
      g.time = time;
      g.lastX = x;
    }
  }

  function move(e) {
    const g = gesture;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.dragging) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
        gesture = null;
        return;
      }
      if (Math.abs(dx) <= 8 || Math.abs(dx) <= 1.25*Math.abs(dy)) return;
      g.origin = position.value;
      g.anchor = Math.round(g.origin);
      g.dragging = true;
      suppressClick = true;
      try { stageEl.setPointerCapture(e.pointerId); } catch { release(); return; }
      onDragState?.(true);
    }
    if (e.cancelable) e.preventDefault();
    sample(g, e.clientX, e.timeStamp);
    if (!reduce.matches) {
      position.snap(g.origin + clamp(-dx / g.width, -1, 1));
      dirty = true;
      loop.wake();
    }
  }

  function finish(e, canceled) {
    const g = gesture;
    if (!g || (e && e.pointerId !== g.id)) return;
    if (!g.dragging) { release(); return; }
    let next = g.anchor;
    if (!canceled) {
      sample(g, e.clientX, e.timeStamp);
      const travel = (g.x - e.clientX) / g.width;
      if (Math.abs(g.velocity) > 0.55) next += Math.sign(g.velocity);
      else if (Math.abs(travel) > 0.18) next += Math.sign(travel);
    }
    goTo(next);
  }

  function click(e) {
    if (suppressClick && e.detail !== 0) {
      suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const i = cards.findIndex(card => card.contains(e.target));
    if (gesture?.dragging || i < 0 || i === index) return;
    const offset = Math.abs(shortestCircularDelta(position.value, i, n));
    if (Math.abs(offset - 1) <= 0.35) {
      e.preventDefault();
      e.stopPropagation();
      goTo(i);
    }
  }

  stageEl.addEventListener("pointerdown", down, opts);
  win.addEventListener("pointermove", move, { ...opts, passive: false });
  win.addEventListener("pointerup", e => finish(e, false), opts);
  win.addEventListener("pointercancel", e => finish(e, true), opts);
  stageEl.addEventListener("lostpointercapture", e => {
    if (e.target === stageEl && gesture?.dragging) finish(e, true);
  }, opts);
  win.addEventListener("blur", () => finish(null, true), opts);
  stageEl.addEventListener("click", click, { ...opts, capture: true });
  reduce.addEventListener("change", () => goTo(index, { instant: true, silent: true }), opts);
  applyLayout();

  return {
    goTo,
    step(delta) { goTo(index + delta); },
    getIndex: () => index,
    refresh() { if (!life.signal.aborted) applyLayout(); },
    destroy() {
      if (life.signal.aborted) return;
      life.abort();
      release();
      unsubscribe();
      if (!motionLoop) loop.destroy();
      restoreStage();
      restoreCards.forEach(restore => restore());
    }
  };
}

export function createVideoScrubber({ trackEl, fillEl, thumbEl, getActiveVideo, motionLoop } = {}) {
  const doc = trackEl?.ownerDocument;
  const win = doc?.defaultView;
  if (!win || !getActiveVideo) return { setActive() {}, syncNow() {}, destroy() {} };
  const loop = motionLoop || createMotionLoop();
  const life = new AbortController();
  const opts = { signal: life.signal };
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const restore = [rememberStyle(trackEl, ["touch-action"])];
  if (fillEl) restore.push(rememberStyle(fillEl, ["transform", "transform-origin"]));
  if (thumbEl) restore.push(rememberStyle(thumbEl, ["left"]));
  const hadClass = trackEl.classList.contains("is-scrubbing");
  trackEl.style.touchAction = "pan-y pinch-zoom";
  if (fillEl) fillEl.style.transformOrigin = "left center";
  let active = true;
  let video = null;
  let mediaLife = null;
  let drag = null;
  let stalled = false;
  let painted = NaN;

  function paint(ratio) {
    const value = Number.isFinite(ratio) ? clamp(ratio, 0, 1) : 0;
    if (painted === value) return;
    painted = value;
    if (fillEl) fillEl.style.transform = `scaleX(${value})`;
    if (thumbEl) thumbEl.style.left = `${100*value}%`;
    const percent = String(Math.round(100*value));
    if (trackEl.getAttribute("aria-valuenow") !== percent) trackEl.setAttribute("aria-valuenow", percent);
  }

  function playing() {
    return active && !doc.hidden && !reduce.matches && !drag && video
      && !stalled && !video.paused && !video.ended && !video.seeking && video.readyState >= 2;
  }

  function syncPaint() {
    if (active && !doc.hidden && !drag) paint(video?.currentTime / video?.duration);
  }

  function endDrag(resume) {
    const g = drag;
    if (!g) return;
    drag = null;
    trackEl.classList.remove("is-scrubbing");
    if (trackEl.hasPointerCapture?.(g.id)) trackEl.releasePointerCapture(g.id);
    if (resume && g.wasPlaying && video === g.video && video === getActiveVideo()) {
      try { video.play()?.catch(() => {}); } catch {}
    }
  }

  function syncNow() {
    if (life.signal.aborted) return;
    const next = getActiveVideo() || null;
    if (next !== video) {
      endDrag(false);
      mediaLife?.abort();
      mediaLife = null;
      video = next;
      stalled = false;
      if (video) {
        mediaLife = new AbortController();
        const mediaOpts = { signal: mediaLife.signal };
        for (const type of ["playing", "canplay", "seeked", "loadeddata"]) {
          video.addEventListener(type, () => {
            stalled = false;
            syncNow();
          }, mediaOpts);
        }
        video.addEventListener("waiting", () => { stalled = true; syncPaint(); }, mediaOpts);
        for (const type of ["play", "pause", "ended", "timeupdate", "durationchange", "emptied", "seeking"]) {
          video.addEventListener(type, syncNow, mediaOpts);
        }
      }
    }
    syncPaint();
    if (playing()) loop.wake();
  }

  const unsubscribe = loop.subscribe(() => {
    if (!playing()) return false;
    if (getActiveVideo() !== video) syncNow();
    else syncPaint();
    return Boolean(playing());
  });

  function seek(clientX) {
    if (!drag || getActiveVideo() !== drag.video) { syncNow(); return; }
    const r = trackEl.getBoundingClientRect();
    const duration = video.duration;
    if (!(r.width > 0 && duration > 0 && Number.isFinite(duration))) return;
    const ratio = clamp((clientX - r.left) / r.width, 0, 1);
    try {
      video.currentTime = ratio * duration;
      paint(ratio);
    } catch {
      endDrag(true);
      syncPaint();
    }
  }

  trackEl.addEventListener("pointerdown", e => {
    if (!active || drag || e.button !== 0 || e.isPrimary === false) return;
    syncNow();
    if (!video || !(video.duration > 0 && Number.isFinite(video.duration))) return;
    drag = { id: e.pointerId, video, wasPlaying: !video.paused && !video.ended };
    try { trackEl.setPointerCapture(e.pointerId); } catch { drag = null; return; }
    trackEl.classList.add("is-scrubbing");
    if (drag.wasPlaying) video.pause();
    seek(e.clientX);
  }, opts);
  trackEl.addEventListener("pointermove", e => {
    if (drag?.id === e.pointerId) seek(e.clientX);
  }, opts);
  trackEl.addEventListener("pointerup", e => {
    if (drag?.id !== e.pointerId) return;
    seek(e.clientX);
    endDrag(true);
    syncNow();
  }, opts);
  for (const type of ["pointercancel", "lostpointercapture"]) {
    trackEl.addEventListener(type, e => {
      if (drag?.id === e.pointerId) { endDrag(true); syncNow(); }
    }, opts);
  }
  win.addEventListener("blur", () => endDrag(true), opts);
  doc.addEventListener("visibilitychange", () => {
    if (doc.hidden) endDrag(true);
    syncNow();
  }, opts);
  reduce.addEventListener("change", syncNow, opts);
  syncNow();

  return {
    setActive(value) {
      if (life.signal.aborted) return;
      active = Boolean(value);
      if (!active) endDrag(true);
      syncNow();
    },
    syncNow,
    destroy() {
      if (life.signal.aborted) return;
      life.abort();
      mediaLife?.abort();
      unsubscribe();
      if (!motionLoop) loop.destroy();
      endDrag(true);
      trackEl.classList.toggle("is-scrubbing", hadClass);
      restore.forEach(fn => fn());
      video = null;
    }
  };
}
