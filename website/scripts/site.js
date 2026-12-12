/* global COPY, THEATRE_SCENES, PALETTES, renderThemeOptions */
import {
  Spring1D,
  createMotionLoop,
  hexToRgb,
  rgbToCss,
  lerpOklab,
  createMagneticController,
} from './springPhysics.js';
import { createSpatialDeck, createVideoScrubber } from './spatialDeck.js';

let glassEffects;
let optics;

const STATE = {
  lang: 'en',
  palette: 'light-classic',
  comparePalette: 'dark-obsidian',
  sceneIdx: 0,
  activeShot: 'a',
  activeNavId: null,
  splitActive: true,
  splitNorm: 0.34,
  themesNear: false,
  themesInView: false,
  scrolling: false,
};

const ENGINES = {
  motionLoop: null,
  videoBridge: null,
  spatialDeck: null,
  scrubber: null,
  themeLens: null,
  splitSpring: null,
  updateSplitUi: null,
};

function getPaletteObj(id) {
  return PALETTES.find((p) => p.id === id) || PALETTES[0];
}

function themeShotUrl(paletteId, lang = STATE.lang) {
  return `assets/media/theme_${paletteId}_${lang}.webp`;
}

function detectInitialLang() {
  const qs = new URLSearchParams(window.location.search).get('lang');
  if (qs === 'zh' || qs === 'en') return qs;
  try {
    const saved = localStorage.getItem('texline_site_lang');
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
  return 'en';
}

function positionSegThumb(trackEl, instant = false) {
  if (!trackEl) return;
  const thumb = trackEl.querySelector('.seg-thumb');
  const active = trackEl.querySelector('.seg-btn.active');
  if (!thumb || !active) return;
  if (instant) thumb.style.transition = 'none';
  thumb.style.width = `${active.offsetWidth}px`;
  thumb.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
  if (instant) {
    void thumb.offsetWidth;
    thumb.style.transition = '';
  }
}

function positionAllSegThumbs(instant = false) {
  document.querySelectorAll('.seg-track').forEach((t) => positionSegThumb(t, instant));
}

function positionNavSpy(instant = false) {
  const wrap = document.querySelector('.nav-links');
  const pill = document.getElementById('nav-spy-pill');
  if (!wrap || !pill) return;
  const active = STATE.activeNavId ? wrap.querySelector(`a[href="#${STATE.activeNavId}"]`) : null;
  wrap.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a === active));
  if (!active) {
    pill.classList.remove('visible');
    return;
  }
  if (instant) pill.style.transition = 'none';
  pill.style.width = `${active.offsetWidth}px`;
  pill.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
  pill.classList.add('visible');
  if (instant) {
    void pill.offsetWidth;
    pill.style.transition = '';
  }
}

function updateThemeShotFallback(paletteId, instant = false) {
  const shotA = document.getElementById('theme-shot-a');
  const shotB = document.getElementById('theme-shot-b');
  if (!shotA || !shotB || !STATE.themesNear) return;
  const nextSrc = themeShotUrl(paletteId, STATE.lang);
  if (ENGINES.themeLens && !ENGINES.themeLens.supported) {
    shotA.src = nextSrc;
    shotB.src = themeShotUrl(STATE.comparePalette, STATE.lang);
    return;
  }
  const curEl = STATE.activeShot === 'a' ? shotA : shotB;
  const nextEl = STATE.activeShot === 'a' ? shotB : shotA;

  if (instant || curEl.getAttribute('src') === nextSrc) {
    if (curEl.getAttribute('src') !== nextSrc) curEl.src = nextSrc;
    curEl.classList.add('active');
    nextEl.classList.remove('active');
    return;
  }

  const swap = () => {
    nextEl.classList.add('active');
    curEl.classList.remove('active');
    STATE.activeShot = STATE.activeShot === 'a' ? 'b' : 'a';
  };
  nextEl.onload = swap;
  nextEl.src = nextSrc;
  if (nextEl.complete && nextEl.naturalWidth > 0) {
    nextEl.onload = null;
    swap();
  }
}

function applyPaletteImmediate(paletteId, { instantShot = false, originNorm = null } = {}) {
  const prevPalette = STATE.palette;
  if (prevPalette && prevPalette !== paletteId) {
    STATE.comparePalette = prevPalette;
  } else if (STATE.comparePalette === paletteId) {
    STATE.comparePalette = paletteId === 'dark-obsidian' ? 'light-classic' : 'dark-obsidian';
  }
  STATE.palette = paletteId;

  const root = document.documentElement;
  root.classList.remove(
    'theme-dark',
    'palette-paper-sepia',
    'palette-nord-frost',
    'palette-slate-ink',
    'palette-forest-night'
  );
  const pal = getPaletteObj(paletteId);
  if (pal.isDark) root.classList.add('theme-dark');
  if (pal.id !== 'light-classic' && pal.id !== 'dark-obsidian') {
    root.classList.add(`palette-${pal.id}`);
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', pal.bg);

  const themesAmbient = document.getElementById('themes-ambient');
  if (themesAmbient && pal.glow) themesAmbient.style.setProperty('--theme-glow', pal.glow);

  document.querySelectorAll('.pal-chip').forEach((btn) => {
    const active = btn.dataset.palette === pal.id;
    btn.tabIndex = active ? 0 : -1;
    btn.setAttribute('aria-checked', String(active));
  });

  updateThemeShotFallback(pal.id, instantShot);

  if (ENGINES.themeLens?.supported) {
    const nextUrl = themeShotUrl(pal.id);
    const cmpUrl = themeShotUrl(STATE.comparePalette);
    void ENGINES.themeLens.setCompareUrl(cmpUrl);
    if (instantShot && !originNorm) {
      void ENGINES.themeLens.transitionTo(nextUrl, { durationMs: 0 });
    } else {
      void ENGINES.themeLens.transitionTo(nextUrl, {
        originX: originNorm ? originNorm.x : 0.5,
        originY: originNorm ? originNorm.y : 0.5,
        durationMs: 780,
      });
    }
  }

  if (glassEffects) window.requestAnimationFrame(() => glassEffects.refreshLiquidGlass());
}

function getShellNormalizedOrigin(originEv) {
  const shell = document.getElementById('theme-showcase-shell');
  if (!shell || !originEv) return { x: 0.5, y: 0.5 };
  const r = shell.getBoundingClientRect();
  if (!r.width || !r.height) return { x: 0.5, y: 0.5 };
  let cx = r.left + r.width * 0.5;
  let cy = r.top + r.height * 0.5;
  if (typeof originEv.clientX === 'number' && (originEv.clientX > 0 || originEv.clientY > 0)) {
    cx = originEv.clientX;
    cy = originEv.clientY;
  } else if (originEv.currentTarget?.getBoundingClientRect) {
    const tr = originEv.currentTarget.getBoundingClientRect();
    cx = tr.left + tr.width * 0.5;
    cy = tr.top + tr.height * 0.5;
  }
  return {
    x: Math.max(0.08, Math.min(0.92, (cx - r.left) / r.width)),
    y: Math.max(0.08, Math.min(0.92, (cy - r.top) / r.height)),
  };
}

function transitionPalette(paletteId, originEv) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const originNorm = getShellNormalizedOrigin(originEv);
  if (reduceMotion || typeof document.startViewTransition !== 'function') {
    applyPaletteImmediate(paletteId, { instantShot: reduceMotion, originNorm });
    return;
  }

  let x = window.innerWidth * 0.5;
  let y = window.innerHeight * 0.5;
  if (originEv) {
    if (typeof originEv.clientX === 'number' && (originEv.clientX > 0 || originEv.clientY > 0)) {
      x = originEv.clientX;
      y = originEv.clientY;
    } else if (originEv.currentTarget?.getBoundingClientRect) {
      const r = originEv.currentTarget.getBoundingClientRect();
      x = r.left + r.width * 0.5;
      y = r.top + r.height * 0.5;
    }
  }

  const endRadius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y)
  );

  const transition = document.startViewTransition(() => {
    applyPaletteImmediate(paletteId, { instantShot: true, originNorm });
  });

  transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${Math.ceil(endRadius)}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 540,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)',
        }
      );
    })
    .catch(() => {});
}

function buildPaletteRow() {
  renderThemeOptions(document.getElementById('palette-row'), STATE.lang, STATE.palette, (item, event) => {
    if (item.id !== STATE.palette) transitionPalette(item.id, event);
  });
}

let playingVideo = null;
const pageRoot = document.documentElement;

function demoPath(video) {
  return 'assets/media/demo_' + video.dataset.chapterVideo + '_' + STATE.lang;
}

function setDemoPoster(video) {
  const url = demoPath(video) + '_poster.webp';
  if (video.getAttribute('poster') !== url) video.poster = url;
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const exposure = new Map();
function syncVisibleVideo() {
  let candidate = null;
  if (!document.hidden && !pageRoot.classList.contains('watching-demo')) {
    for (const [video, ratio] of exposure) {
      if (ratio < 0.2 || video.closest('.theatre-slide:not(.active)')) continue;
      if (!candidate || ratio > exposure.get(candidate)) candidate = video;
    }
  }
  // Crossing a scroll threshold must not restart a decoder or discard its position.
  if (playingVideo === candidate) return;
  playingVideo?.pause();
  playingVideo = candidate;
  ENGINES.scrubber?.setActive(Boolean(candidate?.closest('.theatre-slide')));
  if (!candidate) return;
  const src = demoPath(candidate) + (candidate.canPlayType('video/mp4; codecs="avc1.42E01E"') ? '.mp4' : '.webm');
  if (candidate.getAttribute('src') !== src) candidate.src = src;
  const button = candidate.parentNode.querySelector('.demo-play');
  if (reducedMotion.matches) { button.hidden = false; return; }
  button.hidden = true;
  candidate.play()?.catch(() => { if (playingVideo === candidate) button.hidden = false; });
}

function syncMediaForLang() {
  document.querySelectorAll('video[data-chapter-video]').forEach((video) => {
    if (video.hasAttribute('poster')) setDemoPoster(video);
    video.parentNode.querySelector('.demo-play')?.setAttribute('aria-label', STATE.lang === 'zh' ? '播放演示' : 'Play demo');
    if (video.hasAttribute('src')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
  });
  playingVideo = null;
  document.querySelectorAll('img[data-theme-gallery]').forEach((img) => {
    const url = themeShotUrl(img.dataset.themeGallery);
    const source = img.parentElement.querySelector('source');
    if (source.getAttribute('srcset') !== url) source.srcset = url;
    const jpg = url.replace(/\.webp$/, '.jpg');
    if (img.getAttribute('src') !== jpg) img.src = jpg;
  });
  updateThemeShotFallback(STATE.palette, true);
  if (ENGINES.themeLens?.supported) {
    void ENGINES.themeLens.setInitial(themeShotUrl(STATE.palette), themeShotUrl(STATE.comparePalette));
  }
  syncVisibleVideo();
}

function renderTheatreCaption(animate = false) {
  const scene = THEATRE_SCENES[STATE.sceneIdx];
  const copyWrap = document.getElementById('theatre-caption-copy');
  const titleEl = document.getElementById('theatre-cap-title');
  const bodyEl = document.getElementById('theatre-cap-body');
  const ambient = document.getElementById('theatre-ambient');
  if (!scene || !titleEl || !bodyEl) return;

  const commit = () => {
    titleEl.textContent = STATE.lang === 'zh' ? scene.titleZh : scene.titleEn;
    bodyEl.textContent = STATE.lang === 'zh' ? scene.bodyZh : scene.bodyEn;
    if (ambient) ambient.style.setProperty('--theatre-glow', scene.glow);
    if (copyWrap) copyWrap.classList.remove('switching');
  };

  if (animate && copyWrap) {
    copyWrap.classList.add('switching');
    window.setTimeout(commit, 130);
  } else {
    commit();
  }
}

function syncTheatreActiveDom(nextIdx) {
  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  slides.forEach((s, i) => {
    const active = i === nextIdx;
    s.classList.toggle('active', active);
    const vid = s.querySelector('video');
    if (vid && (active || Math.abs(i - nextIdx) === 1)) setDemoPoster(vid);
  });

  document.querySelectorAll('#theatre-seg .seg-btn').forEach((b, i) => {
    const active = i === nextIdx;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  positionSegThumb(document.getElementById('theatre-seg'));
  renderTheatreCaption(true);
  ENGINES.scrubber?.syncNow();
  syncVisibleVideo();
}

function selectTheatreScene(nextIdx, { mode = 'deck' } = {}) {
  const total = THEATRE_SCENES.length;
  const wrapped = ((nextIdx % total) + total) % total;
  const prevIdx = STATE.sceneIdx;
  if (wrapped === prevIdx && mode !== 'init') return;

  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  const fromVid = slides[prevIdx]?.querySelector('video') || null;
  const toVid = slides[wrapped]?.querySelector('video') || null;
  const dir = wrapped > prevIdx || (prevIdx === total - 1 && wrapped === 0) ? 1 : -1;

  STATE.sceneIdx = wrapped;

  // Only tab transitions need this WebGL context. The first paint and swipes do not.
  if (mode === 'refract' && optics && !ENGINES.videoBridge) {
    const canvas = document.getElementById('theatre-refract-canvas');
    if (canvas) ENGINES.videoBridge = optics.createVideoRefractionBridge(canvas);
  }
  if (mode === 'refract' && ENGINES.videoBridge?.supported && fromVid && toVid) {
    // Optical Snell glass refraction wave morph on direct tab jump
    setDemoPoster(fromVid);
    syncTheatreActiveDom(wrapped);
    ENGINES.spatialDeck?.goTo(wrapped, { instant: true, silent: true });
    void ENGINES.videoBridge.morph({
      fromPoster: fromVid.getAttribute('poster'),
      toPoster: toVid.getAttribute('poster'),
      direction: dir,
      durationMs: 660,
      isDark: document.documentElement.classList.contains('theme-dark'),
    });
    return;
  }

  ENGINES.videoBridge?.cancel();
  syncTheatreActiveDom(wrapped);
  if (ENGINES.spatialDeck && mode !== 'from-deck') {
    ENGINES.spatialDeck.goTo(wrapped, { instant: mode === 'init', silent: true });
  }
}

function initTheatre() {
  const stageEl = document.getElementById('theatre-stage');
  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  slides.forEach((slide) => { slide.hidden = false; });
  const trackEl = document.getElementById('theatre-progress-track');
  const fillEl = document.getElementById('theatre-progress-fill');
  const thumbEl = document.getElementById('theatre-progress-thumb');
  if (!stageEl || !slides.length || !ENGINES.motionLoop) return;

  ENGINES.spatialDeck = createSpatialDeck({
    stageEl,
    slides,
    motionLoop: ENGINES.motionLoop,
    initialIndex: STATE.sceneIdx,
    onDragState: (dragging) => {
      stageEl.classList.toggle('is-dragging', dragging);
      if (dragging) ENGINES.videoBridge?.cancel();
    },
    onChange: (idx) => {
      if (idx !== STATE.sceneIdx) {
        selectTheatreScene(idx, { mode: 'from-deck' });
      }
    },
  });

  if (trackEl && fillEl) {
    ENGINES.scrubber = createVideoScrubber({
      trackEl,
      fillEl,
      thumbEl,
      motionLoop: ENGINES.motionLoop,
      getActiveVideo: () => document.querySelector('.theatre-slide.active video'),
    });
    trackEl.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      const vid = document.querySelector('.theatre-slide.active video');
      if (!vid || !Number.isFinite(vid.duration) || vid.duration <= 0) return;
      ev.preventDefault();
      const step = ev.key === 'ArrowRight' ? 1.2 : -1.2;
      vid.currentTime = Math.max(0, Math.min(vid.duration, vid.currentTime + step));
      ENGINES.scrubber?.syncNow();
    });
  }

  // Keyboard ArrowLeft / ArrowRight when theatre is centered in viewport
  window.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.target === trackEl || ev.target === document.getElementById('theme-split-seam')) return;
    if (ev.target.closest?.('#theatre-seg')) {
      ev.preventDefault();
      selectTheatreScene(STATE.sceneIdx + (ev.key === 'ArrowRight' ? 1 : -1), { mode: 'deck' });
      document.querySelector('#theatre-seg .active')?.focus();
      return;
    }
    const r = stageEl.getBoundingClientRect();
    const vh = window.innerHeight || 900;
    if (r.top < vh * 0.72 && r.bottom > vh * 0.25) {
      ev.preventDefault();
      selectTheatreScene(STATE.sceneIdx + (ev.key === 'ArrowRight' ? 1 : -1), { mode: 'deck' });
    }
  });
}

function observeThemeOpticalStage() {
  const shell = document.getElementById('theme-showcase-shell');
  if (!shell) return;
  const io = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    io.disconnect();
    STATE.themesNear = true;
    updateThemeShotFallback(STATE.palette, true);
    import('./opticalStage.js').then(initThemeOpticalStage, () => initThemeOpticalStage(null));
  }, { rootMargin: '120px 0px' });
  io.observe(shell);
}

function initThemeOpticalStage(module) {
  const shell = document.getElementById('theme-showcase-shell');
  const canvas = document.getElementById('theme-optical-canvas');
  const seam = document.getElementById('theme-split-seam');
  if (!shell || !canvas || !ENGINES.motionLoop) return;

  const lens = module?.createThemeOpticalLens(canvas) ?? {
    supported: false, setActive() {}, setSplit() {}, async setInitial() {},
  };
  ENGINES.themeLens = lens;
  if (!lens.supported) updateThemeShotFallback(STATE.palette, true);

  shell.classList.toggle('has-webgl', lens.supported);
  shell.classList.add('has-split');
  const splitSpring = new Spring1D({
    value: STATE.splitNorm,
    target: STATE.splitNorm,
    stiffness: 260,
    damping: 29,
    precision: 0.0004,
  });
  ENGINES.splitSpring = splitSpring;

  const applySplitFrame = () => {
    const x = Math.max(0.04, Math.min(0.96, splitSpring.value));
    STATE.splitNorm = x;
    shell.style.setProperty('--split-x', `${(x * 100).toFixed(2)}%`);
    if (seam) seam.setAttribute('aria-valuenow', String(Math.round(x * 100)));
    lens.setSplit(x, STATE.splitActive, Math.min(1, Math.abs(splitSpring.velocity) * 0.42));
  };
  ENGINES.updateSplitUi = applySplitFrame;

  ENGINES.motionLoop.subscribe((dt) => {
    if (splitSpring.settled) return false;
    splitSpring.step(dt);
    applySplitFrame();
    return !splitSpring.settled;
  });

  void lens.setInitial(themeShotUrl(STATE.palette), themeShotUrl(STATE.comparePalette)).then(() => {
    applySplitFrame();
  });

  // Pointer drag across the 2K TeXline window to glide the crystal glass prism seam
  let dragging = false;
  let dragId = null;

  const moveToClientX = (clientX) => {
    const r = shell.getBoundingClientRect();
    if (!r.width) return;
    const norm = Math.max(0.05, Math.min(0.95, (clientX - r.left) / r.width));
    if (!STATE.splitActive) {
      STATE.splitActive = true;
      shell.classList.add('has-split');
    }
    if (reducedMotion.matches) {
      splitSpring.snap(norm);
      applySplitFrame();
    } else {
      splitSpring.setTarget(norm);
      ENGINES.motionLoop.wake();
    }
  };

  shell.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || ev.isPrimary === false) return;
    dragging = true;
    dragId = ev.pointerId;
    shell.classList.add('is-splitting');
    try {
      shell.setPointerCapture(ev.pointerId);
    } catch {
      // ignore if capture unavailable
    }
    moveToClientX(ev.clientX);
  });

  shell.addEventListener('pointermove', (ev) => {
    // Subtle machined rim glint on hover
    const r = shell.getBoundingClientRect();
    if (r.width && r.height) {
      const gx = ((ev.clientX - r.left) / r.width) * 100;
      const gy = ((ev.clientY - r.top) / r.height) * 100;
      shell.style.setProperty('--glint-x', `${gx.toFixed(1)}%`);
      shell.style.setProperty('--glint-y', `${gy.toFixed(1)}%`);
      shell.style.setProperty('--glint-o', '0.72');
    }
    if (!dragging || ev.pointerId !== dragId) return;
    moveToClientX(ev.clientX);
  });

  const endSplitDrag = (ev) => {
    if (!dragging || (ev && ev.pointerId !== dragId)) return;
    dragging = false;
    if (dragId !== null && shell.hasPointerCapture?.(dragId)) {
      shell.releasePointerCapture(dragId);
    }
    dragId = null;
    shell.classList.remove('is-splitting');
  };
  shell.addEventListener('pointerup', endSplitDrag);
  shell.addEventListener('pointercancel', endSplitDrag);
  shell.addEventListener('lostpointercapture', endSplitDrag);
  shell.addEventListener('pointerleave', () => {
    shell.style.setProperty('--glint-o', '0');
  });

  shell.addEventListener('dblclick', () => {
    STATE.splitActive = !STATE.splitActive;
    shell.classList.toggle('has-split', STATE.splitActive);
    if (STATE.splitActive) {
      splitSpring.setTarget(0.34);
      ENGINES.motionLoop.wake();
    }
    applySplitFrame();
  });

  if (seam) {
    seam.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      const delta = ev.key === 'ArrowRight' ? 0.06 : -0.06;
      STATE.splitActive = true;
      shell.classList.add('has-split');
      splitSpring.setTarget(Math.max(0.05, Math.min(0.95, splitSpring.target + delta)));
      ENGINES.motionLoop.wake();
    });
  }

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          STATE.themesInView = entry.isIntersecting;
          lens.setActive(entry.isIntersecting && !STATE.scrolling);
          if (entry.isIntersecting && !STATE.scrolling) applySplitFrame();
        }
      },
      { rootMargin: '220px 0px' }
    );
    io.observe(shell);
  }
}

function initMotionEngine() {
  const progressBar = document.getElementById('scroll-progress-bar');
  const heroShell = document.getElementById('hero-cinema-shell');
  const focusBand = document.getElementById('focus');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Magnetic tactile pull on primary CTAs & theatre arrows
  if (ENGINES.motionLoop) {
    document.querySelectorAll('.btn-magnetic').forEach((btn) => {
      createMagneticController(btn, ENGINES.motionLoop, {
        maxOffset: btn.classList.contains('circle-nav-btn') ? 3.5 : 4.5,
        stiffness: 260,
        damping: 24,
      });
    });
  }

  // Top-edge pointer wake for Focus Mode Sanctuary chrome dissolution
  let topEdgeTimer = 0;
  window.addEventListener(
    'pointermove',
    (ev) => {
      if (!document.body.classList.contains('in-focus-sanctuary')) return;
      if (ev.clientY <= 74) {
        window.clearTimeout(topEdgeTimer);
        document.body.classList.add('focus-nav-peek');
      } else if (document.body.classList.contains('focus-nav-peek')) {
        window.clearTimeout(topEdgeTimer);
        topEdgeTimer = window.setTimeout(() => {
          document.body.classList.remove('focus-nav-peek');
        }, 280);
      }
    },
    { passive: true }
  );

  // Keep document scrolling on the compositor. Resume optical work once the viewport settles.
  const nativeProgress = CSS.supports('animation-timeline', 'scroll(root)');
  let scrollTimer;
  const settleViewport = () => {
    const vh = window.innerHeight;
    const y = window.scrollY;
    const focusRect = focusBand?.getBoundingClientRect();
    const maxScroll = !nativeProgress && progressBar
      ? Math.max(1, pageRoot.scrollHeight - vh) : 1;
    STATE.scrolling = false;
    pageRoot.classList.remove('is-scrolling');
    if (!nativeProgress && progressBar) progressBar.style.transform = 'scaleX(' + Math.min(1, y / maxScroll) + ')';

    ENGINES.themeLens?.setActive(STATE.themesInView);

    if (focusRect) {
      const distance = Math.abs(focusRect.top + focusRect.height * 0.5 - vh * 0.5);
      const presence = Math.max(0, Math.min(1, 1 - distance / (vh * 0.78)));
      const pal = getPaletteObj(STATE.palette);
      const paper = hexToRgb(pal.isDark ? '#171411' : '#fcfaf6');
      focusBand.style.setProperty('--focus-bg-live',
        rgbToCss(lerpOklab(hexToRgb(pal.bg), paper, Math.min(1, presence * 1.25))));
      const inSanctuary = !reduceMotion && presence > 0.64 && focusRect.top < vh * 0.34 && focusRect.bottom > vh * 0.55;
      document.body.classList.toggle('in-focus-sanctuary', inSanctuary);
      if (!inSanctuary) document.body.classList.remove('focus-nav-peek');
    }
    syncVisibleVideo();
  };

  if (heroShell) {
    window.addEventListener('scroll', () => {
      if (!STATE.scrolling) {
        STATE.scrolling = true;
        pageRoot.classList.add('is-scrolling');
        ENGINES.themeLens?.setActive(false);
        ENGINES.videoBridge?.cancel();
      }
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(settleViewport, 120);
    }, { passive: true });
    window.addEventListener('resize', settleViewport, { passive: true });
    settleViewport();
  }

  // Scroll reveal
  const revealEls = document.querySelectorAll('[data-reveal]');
  if ('IntersectionObserver' in window && !reduceMotion) {
    const ro = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('revealed');
            ro.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -36px 0px' }
    );
    revealEls.forEach((el) => ro.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('revealed'));
  }

  // The workspace is drawn as vector type. Its animation only runs in view.
  if (heroShell) {
    new IntersectionObserver(([entry]) => {
      heroShell.classList.toggle('in-view', entry.isIntersecting);
    }).observe(heroShell);
  }
  const videos = document.querySelectorAll('video[data-chapter-video]');
  if (videos.length) {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const video = entry.target;
        exposure.set(video, entry.isIntersecting ? entry.intersectionRatio : 0);
        if (entry.isIntersecting && !video.closest('.theatre-slide:not(.active)')) setDemoPoster(video);
      }
      syncVisibleVideo();
    }, { threshold: [0, 0.2, 0.5, 0.8, 1] });
    videos.forEach((video) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'demo-play';
      button.hidden = true;
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l12 7-12 7z"/></svg>';
      button.addEventListener('click', () => {
        video.play()?.then(() => { button.hidden = true; }).catch(() => { video.controls = true; });
      });
      video.parentNode.appendChild(button);
      observer.observe(video);
    });
    document.addEventListener('visibilitychange', syncVisibleVideo);
    document.getElementById('demo-dialog')?.addEventListener('close', syncVisibleVideo);
    document.addEventListener('texline:dialog-open', syncVisibleVideo);
    reducedMotion.addEventListener('change', () => {
      playingVideo?.pause();
      playingVideo = null;
      syncVisibleVideo();
    });
  }

  // Nav scroll-spy indicator
  const spySections = ['features', 'focus', 'themes', 'download']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (spySections.length && 'IntersectionObserver' in window) {
    const ratios = new Map();
    const spyIo = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          ratios.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0);
        }
        let bestId = null;
        let bestRatio = 0;
        for (const [id, r] of ratios.entries()) {
          if (r > bestRatio) {
            bestRatio = r;
            bestId = id;
          }
        }
        if (window.scrollY < 260) bestId = null;
        if (STATE.activeNavId !== bestId) {
          STATE.activeNavId = bestId;
          positionNavSpy(false);
        }
      },
      { threshold: [0, 0.2, 0.45, 0.7], rootMargin: '-18% 0px -32% 0px' }
    );
    spySections.forEach((s) => spyIo.observe(s));
  }
}

function applyI18n(lang) {
  STATE.lang = lang === 'zh' ? 'zh' : 'en';
  try { localStorage.setItem('texline_site_lang', STATE.lang); } catch {}
  document.documentElement.lang = STATE.lang === 'zh' ? 'zh-CN' : 'en';

  const dict = COPY[STATE.lang];
  if (document.body.dataset.page === 'home') {
    document.title = dict.metaTitle;
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.setAttribute('content', dict.metaDesc);
  }

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (dict[key] !== undefined) el.textContent = dict[key];
  });

  // Strict zero-CJK rule on English view: show "ZH" in EN mode, "中文" in ZH mode
  const zhBtn = document.getElementById('lang-zh-btn');
  if (zhBtn) zhBtn.textContent = STATE.lang === 'zh' ? '中文' : 'ZH';

  document.querySelectorAll('[data-lang-block]').forEach((el) => {
    el.hidden = el.dataset.langBlock !== STATE.lang;
  });

  document.querySelectorAll('#lang-seg .seg-btn').forEach((btn) => {
    const active = btn.dataset.lang === STATE.lang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  buildPaletteRow();
  renderTheatreCaption(false);
  syncMediaForLang();

  window.requestAnimationFrame(() => {
    positionAllSegThumbs(true);
    positionNavSpy(true);
  });
}

function initAnalytics() {
  if (location.hostname === 'texline.dev' || location.hostname.endsWith('.texline.dev')) {
    const s = document.createElement('script');
    s.defer = true;
    s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.dataset.cfBeacon = '{"token":"07e2ea53ea644522b10c6917b1aea066"}';
    document.body.appendChild(s);
  }
}

function initControls() {
  document.querySelectorAll('#lang-seg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lang === 'zh' ? 'zh' : 'en';
      if (next !== STATE.lang) applyI18n(next);
    });
  });

  const themeBtn = document.getElementById('theme-toggle-btn');
  if (themeBtn) {
    themeBtn.addEventListener('click', (ev) => {
      const isDark = document.documentElement.classList.contains('theme-dark');
      transitionPalette(isDark ? 'light-classic' : 'dark-obsidian', ev);
    });
  }

  document.querySelectorAll('#theatre-seg .seg-btn').forEach((btn, idx) => {
    btn.addEventListener('click', () => selectTheatreScene(idx, { mode: 'refract' }));
  });
  const prevBtn = document.getElementById('theatre-prev');
  const nextBtn = document.getElementById('theatre-next');
  if (prevBtn) prevBtn.addEventListener('click', () => selectTheatreScene(STATE.sceneIdx - 1, { mode: 'deck' }));
  if (nextBtn) nextBtn.addEventListener('click', () => selectTheatreScene(STATE.sceneIdx + 1, { mode: 'deck' }));

  window.addEventListener('resize', () => {
    positionAllSegThumbs(true);
    positionNavSpy(true);
    ENGINES.spatialDeck?.refresh();
  });
}

function startSite() {
  document.documentElement.classList.add('interactive');
  ENGINES.motionLoop = createMotionLoop();
  initControls();
  initTheatre();
  initMotionEngine();
  applyI18n(detectInitialLang());
  window.requestAnimationFrame(() => {
    positionAllSegThumbs(true);
    positionNavSpy(true);
    ENGINES.spatialDeck?.refresh();
  });
  observeThemeOpticalStage();
  document.fonts?.ready.then(() => {
    positionAllSegThumbs(true);
    positionNavSpy(true);
  });
  const glass = document.querySelector('.glass-switcher') || document.querySelector('.glass-surface');
  if (glass) {
    const near = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      near.disconnect();
      import('./liquidGlass.js').then(module => {
        glassEffects = module;
        module.initLiquidGlass();
      }).catch(() => { /* CSS glass is already visible. */ });
      if (document.getElementById('theatre-stage')) {
        import('./opticalStage.js').then(module => { optics = module; }).catch(() => {});
      }
    });
    // The switches can peek into a short viewport before the demo is visible.
    near.observe(document.getElementById('theatre-stage') || glass);
  }
  initAnalytics();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSite, { once: true });
else startSite();
