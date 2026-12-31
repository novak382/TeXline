/* global PALETTES, createShowcase */
(function () {
  'use strict';
  const $ = (q, root = document) => root.querySelector(q);
  const all = (q, root = document) => Array.from(root.querySelectorAll(q));
  const root = document.documentElement;
  // Static before/after example. No typing animation, model call or document upload.
  const pair = $('#collaboration');
  if (pair) {
    const edit = $('.folio-edit', pair), trace = $('.folio-trace', pair);
    const ref = $('.folio-sheet a', pair), eq = $('#gap-eq', pair);
    const toggleTrace = (show) => {
      trace.setAttribute('aria-expanded', String(show));
      ref.setAttribute('aria-expanded', String(show));
      trace.children[0].hidden = show;
      trace.children[1].hidden = !show;
      eq.hidden = !show;
    };
    edit.onclick = () => {
      const applied = edit.getAttribute('aria-pressed') !== 'true';
      edit.setAttribute('aria-pressed', String(applied));
      all('.draft', pair).forEach(node => node.hidden = applied);
      all('.edited', pair).forEach(node => node.hidden = !applied);
      toggleTrace(false);
    };
    ref.onclick = trace.onclick = event => {
      event.preventDefault();
      toggleTrace(eq.hidden);
    };
    pair.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !eq.hidden) {
        event.preventDefault();
        toggleTrace(false);
      }
    });
  }

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const snapshot = $('.snapshot');
  if (snapshot && $('.sheet')) {
    snapshot.innerHTML = $('.sheet').innerHTML;
    const snapSvg = $('#ink', snapshot);
    if (snapSvg) snapSvg.removeAttribute('id');
  }

  const preview = $('.folio');
  const sourceCode = $('.source .code');
  if (preview && sourceCode) {
    const copy = sourceCode.cloneNode(true);
    const example = $('.variable', copy);
    for (const attr of ['tabindex','role','aria-label','data-label-zh']) example.removeAttribute(attr);
    preview.append(copy);
  }
  const palette = $('.tones');
  let current = 1;
  const swatches = PALETTES.map((theme, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.style.setProperty('--chip', theme.bg);
    button.onclick = () => selectTheme(index);
    palette.append(button);
    return button;
  });
  function selectTheme(index) {
    current = index;
    const theme = PALETTES[index];
    preview.style.setProperty('--scene', theme.bg);
    preview.style.setProperty('--ink', theme.ink);
    preview.style.setProperty('--code-blue', theme.accent);
    preview.style.setProperty('--code-teal', theme.isDark ? '#8cd6ba' : '#10736d');
    swatches.forEach((button, i) => {
      button.setAttribute('aria-pressed', String(i === current));
      button.setAttribute('aria-label', lang === 'zh' ? PALETTES[i].nameZh : PALETTES[i].nameEn);
    });
    $('.theme-name').textContent = swatches[index].getAttribute('aria-label');
  }
  palette.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const next = (swatches.indexOf(event.target) + (event.key === 'ArrowRight' ? 1 : -1) + swatches.length) % swatches.length;
    event.preventDefault();
    selectTheme(next);
    swatches[next].focus({ preventScroll: true });
  });

  const themeBtn = $('#theme-toggle-btn');
  function applyDark(dark, persist) {
    root.classList.toggle('theme-dark', dark);
    const night = $('#night-map');
    if (night) night.media = dark ? 'all' : 'not all';
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#111317' : '#ffffff';
    if (themeBtn) themeBtn.setAttribute('aria-pressed', String(dark));
    if (persist) {
      try { localStorage.setItem('texline_site_theme', dark ? 'dark' : 'light'); } catch (err) {}
    }
  }
  let savedTheme = null;
  try { savedTheme = localStorage.getItem('texline_site_theme'); } catch (err) {}
  applyDark(savedTheme === 'dark', false);
  if (themeBtn) {
    themeBtn.onclick = () => applyDark(!root.classList.contains('theme-dark'), true);
  }

  const choices = all('.showcase-nav button');
  const stage = $('.shot-stage');
  const toggle = $('.shot-toggle', stage);
  const art = $('.scene-art', stage);
  let currentScene = 0;
  let tracks = [];
  let visible = false;
  let pausedByUser = false;
  let playing = false;

  function playback(on) {
    playing = on && !document.hidden && tracks.length > 0;
    for (const track of tracks) playing ? track.play() : track.pause();
    stage.classList.toggle('is-playing', playing);
    toggle.setAttribute('aria-pressed', String(playing));
    toggle.setAttribute('aria-label', lang === 'zh'
      ? (playing ? '暂停预览' : '播放预览') : (playing ? 'Pause preview' : 'Play preview'));
  }
  function showScene(index, autoplay) {
    for (const track of tracks) {
      track.onfinish = null;
      track.cancel();
    }
    currentScene = index;
    choices.forEach((btn,i) => btn.setAttribute('aria-pressed', String(i === index)));
    tracks = createShowcase(art, choices[index].dataset.sceneId, lang);
    tracks[0].onfinish = () => {
      if (visible && playing && !document.hidden && !reduced.matches) {
        showScene((index + 1) % choices.length, true);
      } else playback(false);
    };
    if (reduced.matches && !autoplay) {
      // A still frame should show the result even before Play is pressed.
      for (const track of tracks) track.currentTime = track.effect.getComputedTiming().endTime * .74;
    }
    playback(autoplay);
  }
  function resumePreview() {
    playback(visible && !document.hidden && !pausedByUser && !reduced.matches);
  }
  choices.forEach((button,index) => {
    button.onclick = () => {
      pausedByUser = false;
      showScene(index, true);
    };
  });
  stage.onclick = () => {
    pausedByUser = playing;
    if (!tracks.length) showScene(currentScene, true);
    else playback(!playing);
  };

  const captions = all('[data-zh]');
  const labels = all('[data-label-zh]');
  captions.forEach(el => el.dataset.en = el.textContent);
  labels.forEach(el => el.dataset.labelEn = el.getAttribute('aria-label'));
  const initial = new URLSearchParams(location.search).get('lang');
  let lang = 'en';
  try { lang = localStorage.getItem('texline_site_lang') || lang; } catch (err) {}
  function language(value) {
    lang = value === 'zh' ? 'zh' : 'en';
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    try { localStorage.setItem('texline_site_lang', lang); } catch (err) {}
    document.title = lang === 'zh' ? 'TeXline — 专为论文写作打造的 LaTeX 编辑器' : 'TeXline — A LaTeX editor for research';
    captions.forEach(el => el.textContent = el.dataset[lang]);
    labels.forEach(el => el.setAttribute('aria-label', lang === 'zh' ? el.dataset.labelZh : el.dataset.labelEn));
    if (themeBtn) themeBtn.setAttribute('aria-label', lang === 'zh' ? '切换外观' : 'Toggle theme');
    $('#lang-zh-btn').textContent = lang === 'zh' ? '中文' : 'ZH';
    all('[data-lang]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lang === lang);
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
    });
    if (tracks.length) showScene(currentScene, playing);
    else playback(false);
    selectTheme(current);
  }
  all('[data-lang]').forEach(btn => btn.onclick = () => language(btn.dataset.lang));

  // Cubic Hermite segments follow the same parametric curves as the TikZ sample.
  // Each ratio lives in one SVG definition shared by the editor and devices.
  function plot(ratio) {
    const step = Math.PI / (ratio * 6);
    const group = $('#curve' + ratio);
    for (let phase = -24; phase <= 24; phase += 3) {
      const phi = phase * Math.PI / 180;
      const point = (t, offset) => [
        500 + 493 * (Math.cos(t) - offset * Math.sin(t)),
        250 - 241 * (Math.sin(ratio*t + phi) + offset * ratio * Math.cos(ratio*t + phi))
      ].map(n => n.toFixed(1)).join(',');
      let d = 'M' + point(0, 0);
      for (let i = 1; i <= 12 * ratio; i++) {
        const t = i * step;
        d += 'C' + point(t-step, step/3) + ' ' + point(t, -step/3) + ' ' + point(t, 0);
      }
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      group.append(path);
    }
  }

  // Mirror the editor's SyncTeX relay (src/ui/syncOptics.ts).
  function linkPanes(desk) {
    const panes = $('.panes', desk);
    const source = $('.variable', desk);
    const pdf = $('.math', desk);
    const from = $('.line-anchor', source);
    const to = $('.line-anchor', pdf);
    let animations = [];
    function stop() {
      animations.forEach(a => a.cancel());
      animations = [];
      $('.sync-optics', panes)?.remove();
    }
    function trace(direction) {
      stop();
      if (direction === 'idle' || document.hidden) return;
      const back = direction === 'inverse' || direction === 'undo';
      const still = reduced.matches;
      const duration = back ? 680 : 1200;
      const mark = (el,rest,linked) => {
        const transform = scale => 'scaleX(' + scale + ')';
        const frames = still ? [{transform:transform(linked)}, {transform:transform(linked)}]
          : (back ? [[0,linked],[.58,linked],[1,rest]]
                  : [[0,rest],[160/1200,linked],[1040/1200,linked],[1,rest]])
            .map(([offset,k]) => ({offset, transform:transform(k), easing:'cubic-bezier(.45,0,.55,1)'}));
        animations.push(el.animate(frames,{duration}));
      };
      mark(from,1,.25);
      mark(to,0,1);
      if (still) return;
      const root = panes.getBoundingClientRect();
      const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
      const left = $('.source',desk).getBoundingClientRect();
      const right = $('.paper',desk).getBoundingClientRect();
      const target = $('.print-equation',pdf).getBoundingClientRect();
      const overlay = document.createElement('div');
      overlay.className = 'sync-optics';
      overlay.setAttribute('aria-hidden','true');
      function beam(kind,x1,x2,y) {
        const track = document.createElement('div');
        track.className = 'optical-track optical-' + kind;
        Object.assign(track.style, {left:Math.min(x1,x2)-root.left+'px',top:y-root.top-5+'px',
          width:Math.abs(x2-x1)+'px',transform:x2<x1?'scaleX(-1)':'none'});
        track.innerHTML = '<div class="optical-ray"></div>';
        overlay.append(track);
      }
      const split = right.left >= left.right;
      beam(back?'entry':'launch',back?left.right:a.left+4,back?a.left+4:left.right,a.top);
      beam(back?'launch':'entry',back?b.right:right.left,back?right.left:b.right,b.top);
      if (!back) beam('sweep',target.left,target.right,b.top);
      if (split) {
        const relay = document.createElement('div');
        relay.className = 'optical-prism';
        relay.style.top = (back?b:a).top-root.top-23+'px';
        relay.style.setProperty('--travel-y', (back?a.top-b.top:b.top-a.top)+'px');
        overlay.append(relay);
      }
      panes.append(overlay);
      animations[0].onfinish = () => overlay.remove();
    }
    for (const el of [source,pdf]) {
      el.onclick = () => trace(el === source ? 'forward' : 'inverse');
      el.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          el.click();
        }
      };
    }
    if (!location.hash && !reduced.matches) document.fonts.ready.then(() => {
      if (desk.dataset.scene === 'source') trace('forward');
    });
    reduced.addEventListener?.('change', stop);
    window.addEventListener('resize',stop);
    return trace;
  }

  function prepareDemo() {
    const desk = $('#story');
    const light = linkPanes(desk);
    const steps = all('[data-step]');
    const pin = $('.pin');
    const frequencies = all('.freq', desk);
    const notes = all('[data-note]');
    const undo = $('[data-step="undo"]');
    function scene(name) {
      if (name !== 'idle') {
        const ratio = name === 'pdf' ? '5' : '3';
        frequencies.forEach(el => el.textContent = ratio);
        desk.classList.toggle('revised', name === 'pdf');
      }
      const restoreFocus = name === 'undo' && document.activeElement === undo;
      undo.disabled = name !== 'pdf' && name !== 'idle';
      desk.dataset.scene = name;
      if (restoreFocus) $('[data-replay]').focus({ preventScroll: true });
      steps.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.step === name)));
      notes.forEach(el => el.hidden = el.dataset.note !== name);
      light(name);
    }
    steps.forEach(btn => btn.onclick = () => scene(btn.dataset.step));
    $('[data-replay]').onclick = () => {
      scene('source');
      steps[0].focus({ preventScroll: true });
    };
    function yieldDemo() {
      if (desk.dataset.scene !== 'pdf') return;
      const focused = document.activeElement === $('.pilot');
      scene('idle');
      if (focused) steps[0].focus({ preventScroll: true });
    }
    $('.pilot').onclick = yieldDemo;
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const rect = pin.getBoundingClientRect();
      if (rect.bottom > 100 && rect.top < innerHeight && $('.cover').getBoundingClientRect().top > innerHeight/2) yieldDemo();
    });
  }

  language(initial || lang);
  const split = $('.compare-sheet input');
  function compare() {
    split.parentElement.style.setProperty('--split', split.value + '%');
  }
  split.addEventListener('input', compare);
  compare();
  plot(3);
  plot(5);
  prepareDemo();

  if ('IntersectionObserver' in window) {
    const near = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      near.disconnect();
      if (!tracks.length) showScene(currentScene, false);
      resumePreview();
    }, { rootMargin: '520px' });
    near.observe(stage);
    const stageObserver = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting && entry.intersectionRatio >= .18;
      resumePreview();
    }, { threshold: [0, .18] });
    stageObserver.observe(stage);

    if (!reduced.matches && !location.hash) {
      root.classList.add('has-reveal');
      const revealObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('revealed');
          revealObserver.unobserve(entry.target);
        }
      }, { threshold: 0.01, rootMargin: '0px 0px 80px 0px' });
      all('[data-reveal]').forEach(el => revealObserver.observe(el));

      const devices = $('#devices');
      if (devices) {
        const inkObserver = new IntersectionObserver(([entry]) => {
          if (!entry.isIntersecting) return;
          devices.classList.add('in-view');
          inkObserver.disconnect();
        }, { threshold: 0.15 });
        inkObserver.observe(devices);
      }
    } else {
      const devices = $('#devices');
      if (devices) devices.classList.add('in-view');
    }
  }

  else showScene(0, false);
  document.addEventListener('visibilitychange', resumePreview);
  if (typeof reduced.addEventListener === 'function') {
    reduced.addEventListener('change', () => {
      resumePreview();
      if (reduced.matches) {
        all('[data-reveal]').forEach(el => el.classList.add('revealed'));
        const devices = $('#devices');
        if (devices) devices.classList.add('in-view');
      }
    });
  }
}());
