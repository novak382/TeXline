import { COPY, THEATRE_SCENES, PALETTES } from './i18n.js';
import { initLiquidGlass, refreshLiquidGlass } from './liquidGlass.js';
import {
  Spring1D,
  createMotionLoop,
  hexToRgb,
  rgbToCss,
  lerpOklab,
  createMagneticController,
  createGimbalController,
} from './springPhysics.js';
import {
  createHeroCausticField,
  createVideoRefractionBridge,
  createThemeOpticalLens,
} from './opticalStage.js';
import { createSpatialDeck, createVideoScrubber } from './spatialDeck.js';

const STATE = {
  lang: 'en',
  palette: 'light-classic',
  comparePalette: 'dark-obsidian',
  sceneIdx: 0,
  release: null,
  activeShot: 'a',
  activeNavId: null,
  splitActive: true,
  splitNorm: 0.34,
};

const ENGINES = {
  motionLoop: null,
  heroCaustic: null,
  heroGimbal: null,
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
  const saved = localStorage.getItem('texline_site_lang');
  if (saved === 'zh' || saved === 'en') return saved;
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

function preloadThemeShots(lang) {
  for (const p of PALETTES) {
    const pre = new Image();
    pre.decoding = 'async';
    pre.src = themeShotUrl(p.id, lang);
  }
}

function updateThemeShotFallback(paletteId, instant = false) {
  const shotA = document.getElementById('theme-shot-a');
  const shotB = document.getElementById('theme-shot-b');
  if (!shotA || !shotB) return;
  const nextSrc = themeShotUrl(paletteId, STATE.lang);
  const curEl = STATE.activeShot === 'a' ? shotA : shotB;
  const nextEl = STATE.activeShot === 'a' ? shotB : shotA;

  if (instant || curEl.getAttribute('src') === nextSrc) {
    curEl.src = nextSrc;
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
    btn.classList.toggle('selected', active);
    btn.setAttribute('aria-checked', String(active));
  });

  if (ENGINES.heroCaustic?.supported) {
    ENGINES.heroCaustic.setPalette({ bgHex: pal.bg, accentHex: pal.accent, isDark: pal.isDark });
  }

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

  window.requestAnimationFrame(() => refreshLiquidGlass());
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
  const row = document.getElementById('palette-row');
  if (!row) return;
  const zh = STATE.lang === 'zh';
  row.innerHTML = PALETTES.map(
    (p) => `
    <button type="button" class="pal-chip${STATE.palette === p.id ? ' selected' : ''}" data-palette="${p.id}" role="radio" aria-checked="${STATE.palette === p.id}">
      <span class="pal-swatch" style="background:${p.bg}">
        <span class="pal-swatch-rail" style="background:${p.chrome}"></span>
        <span class="pal-swatch-body">
          <span style="background:${p.accent};width:48%"></span>
          <span style="background:${p.ink};opacity:0.48;width:78%"></span>
          <span style="background:${p.ink};opacity:0.24;width:58%"></span>
        </span>
      </span>
      <span class="pal-meta">
        <span class="pal-name">${zh ? p.nameZh : p.nameEn}</span>
        <span class="pal-dot" aria-hidden="true"></span>
      </span>
    </button>
  `
  ).join('');
  row.querySelectorAll('.pal-chip').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      if (btn.dataset.palette !== STATE.palette) {
        transitionPalette(btn.dataset.palette, ev);
      }
    });
  });
}

function playVideoFresh(video) {
  if (!video) return;
  try {
    video.currentTime = 0;
  } catch {
    // ignore before metadata
  }
  const p = video.play();
  if (p && typeof p.catch === 'function') p.catch(() => {});
}

function syncMediaForLang() {
  const lang = STATE.lang;
  document.querySelectorAll('video[data-chapter-video]').forEach((vid) => {
    const key = vid.dataset.chapterVideo;
    const nextSrc = `assets/media/demo_${key}_${lang}.mp4`;
    const nextPoster = `assets/media/demo_${key}_${lang}_poster.webp`;
    if (vid.getAttribute('src') !== nextSrc) {
      const wasActive = !vid.closest('.theatre-slide') || Boolean(vid.closest('.theatre-slide.active'));
      vid.setAttribute('poster', nextPoster);
      vid.setAttribute('src', nextSrc);
      vid.load();
      if (wasActive && vid.dataset.inView === '1') {
        playVideoFresh(vid);
      }
    }
  });
  document.querySelectorAll('img[data-theme-gallery]').forEach((img) => {
    const pal = img.dataset.themeGallery;
    img.src = themeShotUrl(pal, lang);
  });
  updateThemeShotFallback(STATE.palette, true);
  if (ENGINES.themeLens?.supported) {
    void ENGINES.themeLens.setInitial(
      themeShotUrl(STATE.palette, lang),
      themeShotUrl(STATE.comparePalette, lang)
    );
  }
  preloadThemeShots(lang);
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

function syncTheatreActiveDom(nextIdx, restartMedia = true) {
  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  slides.forEach((s, i) => {
    const active = i === nextIdx;
    s.classList.toggle('active', active);
    const vid = s.querySelector('video');
    if (vid) {
      if (active && restartMedia) playVideoFresh(vid);
      else if (!active) vid.pause();
    }
  });

  document.querySelectorAll('#theatre-seg .seg-btn').forEach((b, i) => {
    const active = i === nextIdx;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  positionSegThumb(document.getElementById('theatre-seg'));
  renderTheatreCaption(true);
  ENGINES.scrubber?.syncNow();
}

function selectTheatreScene(nextIdx, { mode = 'deck', restartMedia = true } = {}) {
  const total = THEATRE_SCENES.length;
  const wrapped = ((nextIdx % total) + total) % total;
  const prevIdx = STATE.sceneIdx;
  if (wrapped === prevIdx && mode !== 'init') return;

  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  const fromVid = slides[prevIdx]?.querySelector('video') || null;
  const toVid = slides[wrapped]?.querySelector('video') || null;
  const dir = wrapped > prevIdx || (prevIdx === total - 1 && wrapped === 0) ? 1 : -1;

  STATE.sceneIdx = wrapped;

  if (mode === 'refract' && ENGINES.videoBridge?.supported && fromVid && toVid) {
    // Optical Snell glass refraction wave morph on direct tab jump
    if (toVid.preload === 'none') {
      toVid.preload = 'auto';
      toVid.load();
    }
    syncTheatreActiveDom(wrapped, restartMedia);
    ENGINES.spatialDeck?.goTo(wrapped, { instant: true, silent: true });
    void ENGINES.videoBridge.morph({
      fromVideo: fromVid,
      toVideo: toVid,
      fromPoster: fromVid.getAttribute('poster'),
      toPoster: toVid.getAttribute('poster'),
      direction: dir,
      durationMs: 660,
      isDark: document.documentElement.classList.contains('theme-dark'),
    });
    return;
  }

  ENGINES.videoBridge?.cancel();
  syncTheatreActiveDom(wrapped, restartMedia);
  if (ENGINES.spatialDeck && mode !== 'from-deck') {
    ENGINES.spatialDeck.goTo(wrapped, { instant: mode === 'init', silent: true });
  }
}

function initHeroStage() {
  const heroSection = document.getElementById('top');
  const causticCanvas = document.getElementById('hero-caustic-canvas');
  const heroShell = document.getElementById('hero-cinema-shell');
  const pal = getPaletteObj(STATE.palette);

  if (causticCanvas) {
    ENGINES.heroCaustic = createHeroCausticField(causticCanvas, {
      bgHex: pal.bg,
      accentHex: pal.accent,
      isDark: pal.isDark,
      intensityLight: 0.072,
      intensityDark: 0.125,
    });
  }

  if (heroShell && ENGINES.motionLoop) {
    ENGINES.heroGimbal = createGimbalController(heroShell, ENGINES.motionLoop, {
      maxPitch: 2.8,
      maxYaw: 3.8,
      stiffness: 165,
      damping: 24,
    });
  }

  if (heroSection && ENGINES.heroCaustic?.supported && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          ENGINES.heroCaustic.setActive(entry.isIntersecting);
        }
      },
      { rootMargin: '120px 0px' }
    );
    io.observe(heroSection);
  }
}

function initTheatre() {
  const stageEl = document.getElementById('theatre-stage');
  const slides = Array.from(document.querySelectorAll('.theatre-slide'));
  const refractCanvas = document.getElementById('theatre-refract-canvas');
  const trackEl = document.getElementById('theatre-progress-track');
  const fillEl = document.getElementById('theatre-progress-fill');
  const thumbEl = document.getElementById('theatre-progress-thumb');
  if (!stageEl || !slides.length || !ENGINES.motionLoop) return;

  if (refractCanvas) {
    ENGINES.videoBridge = createVideoRefractionBridge(refractCanvas);
  }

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
        selectTheatreScene(idx, { mode: 'from-deck', restartMedia: true });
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
    const r = stageEl.getBoundingClientRect();
    const vh = window.innerHeight || 900;
    if (r.top < vh * 0.72 && r.bottom > vh * 0.25) {
      ev.preventDefault();
      selectTheatreScene(STATE.sceneIdx + (ev.key === 'ArrowRight' ? 1 : -1), { mode: 'deck' });
    }
  });
}

function initThemeOpticalStage() {
  const shell = document.getElementById('theme-showcase-shell');
  const canvas = document.getElementById('theme-optical-canvas');
  const seam = document.getElementById('theme-split-seam');
  if (!shell || !canvas || !ENGINES.motionLoop) return;

  const lens = createThemeOpticalLens(canvas);
  ENGINES.themeLens = lens;
  if (!lens.supported) return;

  shell.classList.add('has-webgl', 'has-split');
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

  const moveToClientX = (clientX, immediate = false) => {
    const r = shell.getBoundingClientRect();
    if (!r.width) return;
    const norm = Math.max(0.05, Math.min(0.95, (clientX - r.left) / r.width));
    if (!STATE.splitActive) {
      STATE.splitActive = true;
      shell.classList.add('has-split');
    }
    if (immediate) {
      splitSpring.setTarget(norm);
      ENGINES.motionLoop.wake();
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
    moveToClientX(ev.clientX, true);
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
          lens.setActive(entry.isIntersecting);
          if (entry.isIntersecting) applySplitFrame();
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
  const focusFrame = document.getElementById('focus-frame');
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

  // Scroll-linked motion: progress bar, hero 3D lift + caustic scroll, Beat 3 OKLab atmosphere & chrome fade
  let scrollRaf = 0;
  const onScrollFrame = () => {
    scrollRaf = 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const y = window.scrollY || 0;
    if (progressBar) {
      progressBar.style.transform = `scaleX(${Math.min(1, y / maxScroll).toFixed(4)})`;
    }

    if (heroShell && !reduceMotion) {
      const rect = heroShell.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      const p = Math.max(0, Math.min(1, (vh * 0.92 - rect.top) / (vh * 0.72)));
      ENGINES.heroGimbal?.setScrollLift((1 - p) * 3.8, 0.968 + p * 0.032);
      ENGINES.heroCaustic?.setScroll(Math.min(1, y / Math.max(1, vh * 1.1)));
    }

    if (focusBand) {
      const fr = focusBand.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      const centerDist = Math.abs(fr.top + fr.height * 0.5 - vh * 0.5);
      const presence = Math.max(0, Math.min(1, 1 - centerDist / (vh * 0.78)));

      // Smooth OKLab warm-paper atmosphere breathing
      const pal = getPaletteObj(STATE.palette);
      const fromRgb = hexToRgb(pal.bg);
      const toRgb = hexToRgb(pal.isDark ? '#171411' : '#fcfaf6');
      const blended = lerpOklab(fromRgb, toRgb, Math.min(1, presence * 1.25));
      focusBand.style.setProperty('--focus-bg-live', rgbToCss(blended));

      if (focusFrame && !reduceMotion) {
        const sc = 0.974 + Math.min(1, presence * 1.15) * 0.026;
        focusFrame.style.setProperty('--focus-scale', sc.toFixed(4));
      }

      // True Focus Sanctuary: dissolve website navbar when #focus owns the viewport
      const inSanctuary = !reduceMotion && presence > 0.64 && fr.top < vh * 0.34 && fr.bottom > vh * 0.55;
      document.body.classList.toggle('in-focus-sanctuary', inSanctuary);
      if (!inSanctuary) document.body.classList.remove('focus-nav-peek');
    }
  };

  const requestScrollFrame = () => {
    if (!scrollRaf) scrollRaf = window.requestAnimationFrame(onScrollFrame);
  };
  window.addEventListener('scroll', requestScrollFrame, { passive: true });
  window.addEventListener('resize', requestScrollFrame, { passive: true });
  requestScrollFrame();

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

  // Smart video play/pause only while in viewport
  const videos = document.querySelectorAll('video[data-chapter-video]');
  if ('IntersectionObserver' in window) {
    const vo = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const vid = entry.target;
          vid.dataset.inView = entry.isIntersecting ? '1' : '0';
          const isSlide = Boolean(vid.closest('.theatre-slide'));
          const isActiveSlide = !isSlide || Boolean(vid.closest('.theatre-slide.active'));
          if (entry.isIntersecting && isActiveSlide) {
            const p = vid.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
            if (isSlide) ENGINES.scrubber?.setActive(true);
          } else {
            vid.pause();
            if (isSlide && isActiveSlide) ENGINES.scrubber?.setActive(false);
          }
        }
      },
      { threshold: 0.2 }
    );
    videos.forEach((v) => vo.observe(v));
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
  localStorage.setItem('texline_site_lang', STATE.lang);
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

async function hydrateData() {
  try {
    const rRes = await fetch('data/release.json').catch(() => null);
    if (rRes && rRes.ok) STATE.release = await rRes.json();
  } catch {
    // defaults remain valid
  }
  if (STATE.release) {
    document.querySelectorAll('[data-dl="installer"]').forEach((a) => {
      a.href = STATE.release.downloads.installer.url;
    });
    document.querySelectorAll('[data-dl="portable"]').forEach((a) => {
      a.href = STATE.release.downloads.portable.url;
    });
    const core = STATE.release.downloads?.coreBinary;
    if (core?.sha256) {
      document.querySelectorAll('[data-release-sha]').forEach((el) => {
        el.textContent = core.sha256;
      });
    }
    if (core?.size) {
      document.querySelectorAll('[data-release-size]').forEach((el) => {
        el.textContent = core.size;
      });
      const zhSize = core.size.replace(/\s*bytes\b/i, ' 字节');
      document.querySelectorAll('[data-release-size-zh]').forEach((el) => {
        el.textContent = zhSize;
      });
    }
  }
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
    btn.addEventListener('click', () => selectTheatreScene(idx, { mode: 'refract', restartMedia: true }));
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

document.addEventListener('DOMContentLoaded', () => {
  ENGINES.motionLoop = createMotionLoop();
  initControls();
  initHeroStage();
  initTheatre();
  initThemeOpticalStage();
  initMotionEngine();
  applyI18n(detectInitialLang());
  window.requestAnimationFrame(() => {
    positionAllSegThumbs(true);
    positionNavSpy(true);
    ENGINES.spatialDeck?.refresh();
  });
  initLiquidGlass();
  initAnalytics();
  void hydrateData();
});
