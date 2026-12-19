/* global PALETTES */
(function () {
  'use strict';
  const $ = (q, root = document) => root.querySelector(q);
  const all = (q, root = document) => Array.from(root.querySelectorAll(q));
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const shots = all('[data-shot]');
  const stages = all('.shot-stage');
  const snapshot = $('.snapshot');
  if (snapshot && $('.sheet')) {
    snapshot.innerHTML = $('.sheet').innerHTML;
    const snapSvg = $('svg', snapshot);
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

  let activeStage = null;
  function videoExt(video) {
    return video.canPlayType('video/mp4; codecs="avc1.42E01E"') ? '.mp4' : '.webm';
  }
  function updateToggleLabel(stage, playing) {
    const btn = $('.shot-toggle', stage);
    if (!btn) return;
    btn.setAttribute('aria-pressed', String(playing));
    btn.setAttribute(
      'aria-label',
      lang === 'zh'
        ? (playing ? '暂停预览' : '播放预览')
        : (playing ? 'Pause preview' : 'Play preview')
    );
  }
  function pauseStage(stage) {
    if (!stage) return;
    const video = $('video.shot-video', stage);
    if (video) video.pause();
    stage.classList.remove('is-playing');
    updateToggleLabel(stage, false);
    if (activeStage === stage) activeStage = null;
  }
  function playStage(stage) {
    const video = $('video.shot-video', stage);
    if (!video) return;
    if (activeStage && activeStage !== stage) pauseStage(activeStage);
    const id = video.dataset.video;
    const primaryExt = videoExt(video);
    const wanted = 'assets/media/demo_' + id + '_' + lang + primaryExt;
    const altExt = primaryExt === '.mp4' ? '.webm' : '.mp4';
    video.onerror = () => {
      const currentSrc = video.getAttribute('src') || '';
      const fallbackUrl = 'assets/media/demo_' + id + '_' + lang + altExt;
      if (currentSrc !== fallbackUrl) {
        video.onerror = () => pauseStage(stage);
        video.src = fallbackUrl;
        const retry = video.play();
        if (retry && typeof retry.catch === 'function') retry.catch(() => pauseStage(stage));
      } else {
        pauseStage(stage);
      }
    };
    if (video.getAttribute('src') !== wanted) {
      video.src = wanted;
    }
    stage.classList.add('is-playing');
    activeStage = stage;
    updateToggleLabel(stage, true);
    const p = video.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => pauseStage(stage));
    }
  }
  stages.forEach(stage => {
    const toggle = $('.shot-toggle', stage);
    const onToggle = event => {
      event.stopPropagation();
      if (stage.classList.contains('is-playing')) pauseStage(stage);
      else playStage(stage);
    };
    if (toggle) toggle.addEventListener('click', onToggle);
    stage.addEventListener('click', () => {
      if (stage.classList.contains('is-playing')) pauseStage(stage);
      else playStage(stage);
    });
  });

  function syncOriginal(img) {
    if (img.parentElement && img.parentElement.classList.contains('capture')) {
      const resolved = img.currentSrc || img.src;
      if (resolved) img.parentElement.style.setProperty('--original', 'url("' + resolved + '")');
    }
  }
  function loadShot(img) {
    const src = 'assets/media/demo_' + img.dataset.shot + '_' + lang + '_poster.webp';
    const stage = img.closest('.shot-stage');
    const video = stage ? $('video.shot-video', stage) : null;
    if (video && video.getAttribute('poster') !== src) {
      video.setAttribute('poster', src);
    }
    if (img.getAttribute('src') !== src) {
      img.onload = () => syncOriginal(img);
      img.onerror = () => {
        img.onerror = null;
        img.src = src.replace('.webp', '.jpg');
      };
      img.src = src;
      if (img.decode) img.decode().catch(() => {});
    } else if (img.complete && img.naturalWidth > 0) {
      syncOriginal(img);
    } else {
      img.onload = () => syncOriginal(img);
    }
    if (stage && stage.classList.contains('is-playing') && video) {
      const wanted = 'assets/media/demo_' + video.dataset.video + '_' + lang + videoExt(video);
      if (video.getAttribute('src') !== wanted) {
        video.src = wanted;
        const p = video.play();
        if (p && typeof p.catch === 'function') p.catch(() => pauseStage(stage));
      }
    }
  }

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
    document.title = lang === 'zh' ? 'TeXline — AI 时代的 LaTeX 编辑器' : 'TeXline — A LaTeX editor for the AI era';
    captions.forEach(el => el.textContent = el.dataset[lang]);
    labels.forEach(el => el.setAttribute('aria-label', lang === 'zh' ? el.dataset.labelZh : el.dataset.labelEn));
    if (themeBtn) themeBtn.setAttribute('aria-label', lang === 'zh' ? '切换外观' : 'Toggle theme');
    $('#lang-zh-btn').textContent = lang === 'zh' ? '中文' : 'ZH';
    all('[data-lang]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lang === lang);
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
    });
    stages.forEach(stage => updateToggleLabel(stage, stage.classList.contains('is-playing')));
    shots.forEach(loadShot);
    selectTheme(current);
  }
  all('[data-lang]').forEach(btn => btn.onclick = () => language(btn.dataset.lang));

  function prepareFigures() {
    const plots = all('canvas.orbit');
    const numbers = all('.desk .freq');
    const first = plots[0];
    if (!first) return;
    let before;
    const setRatio = value => numbers.forEach(el => el.textContent = value);
    function fallback() {
      if (before) before.remove();
      setRatio('5');
      plots.forEach(canvas => {
        const img = document.createElement('img');
        img.className = 'orbit';
        img.alt = canvas.getAttribute('aria-label') || '';
        img.src = 'assets/media/orbit/ratio-five.webp';
        canvas.replaceWith(img);
      });
    }
    if (!window.Worker || !window.OffscreenCanvas) return fallback();
    try {
      const worker = new Worker('scripts/orbit.js');
      worker.onerror = fallback;
      worker.onmessage = ({ data: { ratio, bitmap } }) => {
        if (ratio === 3) {
          before = document.createElement('canvas');
          before.width = bitmap.width;
          before.height = bitmap.height;
          before.setAttribute('aria-hidden', 'true');
          before.getContext('2d').drawImage(bitmap, 0, 0);
          first.before(before);
          setRatio('3');
        } else {
          for (const canvas of plots) {
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          }
          if (before) {
            setTimeout(() => {
              setRatio('5');
              before.classList.add('applied');
              setTimeout(() => before.remove(), 400);
            }, reduced.matches ? 0 : 1300);
          }
        }
        bitmap.close();
      };
      worker.postMessage({ width: first.width, animate: !reduced.matches && !location.hash });
    } catch (err) {
      fallback();
    }
  }

  language(initial || lang);
  prepareFigures();

  if ('IntersectionObserver' in window) {
    const header = new IntersectionObserver(([entry]) => root.classList.toggle('at-top', entry.isIntersecting));
    header.observe($('#nav-origin'));

    const stageObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting && entry.target.classList.contains('is-playing')) {
          pauseStage(entry.target);
        }
      }
    }, { threshold: 0.12 });
    stages.forEach(stage => stageObserver.observe(stage));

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
  } else {
    root.classList.remove('at-top');
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && activeStage) pauseStage(activeStage);
  });
  if (typeof reduced.addEventListener === 'function') {
    reduced.addEventListener('change', () => {
      if (reduced.matches) {
        if (activeStage) pauseStage(activeStage);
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
