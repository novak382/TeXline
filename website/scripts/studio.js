/* global PALETTES, createShowcase */
(function () {
  'use strict';
  const $ = (q, root = document) => root.querySelector(q);
  const all = (q, root = document) => Array.from(root.querySelectorAll(q));
  const root = document.documentElement;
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
    preview.append(sourceCode.cloneNode(true));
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

  // Ruled surfaces. Each family of curves is painted once, then moved as a unit.
  function weave(container) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox','0 0 1440 500');
    svg.setAttribute('preserveAspectRatio','none');
    const id = 'daylight';
    const colors = ['#4b28f6','#1264ff','#06c2fe','#8380ff','#3949ff','#b237ff','#ff82ae'];
    const stops = colors.map((c,i) => '<stop offset="'+i/6+'" stop-color="'+c+'"/>').join('');
    svg.innerHTML = '<defs><linearGradient id="'+id+'" gradientUnits="userSpaceOnUse" x2="1440">'+stops+'</linearGradient></defs>';
    for (let i=0; i<=48; i+=2) {
      const t = i/48;
      const line = document.createElementNS(ns, 'path');
      const d = [-10,55+340*t, 230,525-535*t, 420,130+355*t, 720,415, 995,560-355*t, 1270,-125+560*t, 1450,330-265*t];
      line.setAttribute('d','M'+d.slice(0,2).join(' ')+' C'+d.slice(2).map(Math.round).join(' '));
      line.setAttribute('stroke-width', i%12 === 0 ? 1.65 : .85);
      line.setAttribute('opacity', i%12 === 0 ? .9 : .28 + .38*t);
      svg.append(line);
    }
    svg.setAttribute('stroke', 'url(#'+id+')');
    svg.setAttribute('fill','none');
    container.append(svg);
  }

  // Sample one continuous trip through the editor, then trace the plotted equation.
  // The compositor interpolates the samples. There is no per-frame JS or scroll handler.
  function linkPanes(desk) {
    const panes = $('.panes', desk);
    const trail = document.createElement('div');
    trail.className = 'signal';
    trail.setAttribute('aria-hidden', 'true');
    panes.append(trail);
    const spark = trail.appendChild(document.createElement('i'));
    function stop() {
      spark.getAnimations?.().forEach(a => a.cancel());
    }
    function trace() {
      stop();
      if (reduced.matches || !spark.animate || document.hidden) return;
      const origin = panes.getBoundingClientRect();
      if (origin.bottom < 0 || origin.top > innerHeight) return;
      const start = $('.variable .freq', desk).getBoundingClientRect();
      const eq = $('.math .freq', desk).getBoundingClientRect();
      const graph = $('.plot', desk).getBoundingClientRect();
      const revised = desk.classList.contains('revised');
      const ratio = revised ? 5 : 3;
      const frames = [];
      const point = (x, y, offset) => frames.push({
        x: x-origin.x, y: y-origin.y, offset,
        opacity: Math.min(1, offset * 24, (1-offset) * 15)
      });
      function arc(x, y, u, v, from, to) {
        for (let i=0; i<12; i++) {
          const t=i/12;
          point(x+(u-x)*t, y+(v-y)*t*t*(3-2*t), from+(to-from)*t);
        }
      }
      arc(start.right, start.bottom, eq.right, eq.bottom, 0, .26);
      arc(eq.right, eq.bottom, graph.left+.007*graph.width, graph.top+.5*graph.height, .26, .41);
      const samples = 16*ratio;
      for (let i=0; i<=samples; i++) {
        const t = Math.PI*(1-i/samples);
        point(graph.x+graph.width*(.5+.493*Math.cos(t)), graph.y+graph.height*(.5-.482*Math.sin(ratio*t)), .41+.59*i/samples);
      }
      // Align the streak with the local tangent, even at the crests.
      let angle = 0;
      const tangents = frames.map(({x,y,offset,opacity}, i) => {
        const prev = frames[Math.max(i-1,0)], next = frames[Math.min(i+1,frames.length-1)];
        const turn = Math.atan2(next.y-prev.y,next.x-prev.x)-angle;
        angle += Math.atan2(Math.sin(turn), Math.cos(turn));
        return {offset, opacity, transform:'translate3d('+x+'px,'+y+'px,0) rotate('+angle+'rad)'};
      });
      spark.animate(tangents, {duration:1900});
    }
    if (!reduced.matches && !location.hash) document.fonts.ready.then(() => {
      if (desk.dataset.scene === 'source') trace();
    });
    if (reduced.addEventListener) reduced.addEventListener('change', stop);
    window.addEventListener('resize', stop);
    return name => name === 'idle' ? stop() : trace();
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
  weave($('.sky'));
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

  if (location.hostname === 'texline.dev' || location.hostname.endsWith('.texline.dev')) {
    const s = document.createElement('script');
    s.defer = true;
    s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.dataset.cfBeacon = '{"token":"07e2ea53ea644522b10c6917b1aea066"}';
    document.body.appendChild(s);
  }
}());
