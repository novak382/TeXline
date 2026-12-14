/* global PALETTES */
(function () {
  'use strict';
  const $ = (q, root = document) => root.querySelector(q);
  const all = (q, root = document) => Array.from(root.querySelectorAll(q));
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const shots = all('[data-shot]');
  const snapshot = $('.snapshot');
  snapshot.innerHTML = $('.sheet').innerHTML;
  $('svg', snapshot).removeAttribute('id');

  const preview = $('.folio');
  const source = $('.source .code').cloneNode(true);
  preview.append(source);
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
    $('#theme-toggle-btn').setAttribute('aria-label', lang === 'zh' ? '切换外观' : 'Toggle theme');
    $('#lang-zh-btn').textContent = lang === 'zh' ? '中文' : 'ZH';
    all('[data-lang]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.lang === lang);
      btn.setAttribute('aria-pressed', String(btn.dataset.lang === lang));
    });
    if (!('IntersectionObserver' in window) || shots[0].hasAttribute('src')) shots.forEach(loadShot);
    selectTheme(current);
  }
  all('[data-lang]').forEach(btn => btn.onclick = () => language(btn.dataset.lang));
  $('#theme-toggle-btn').onclick = () => {
    const dark = root.classList.toggle('theme-dark');
    $('meta[name="theme-color"]').content = dark ? '#111317' : '#ffffff';
  };

  function loadShot(img) {
    const src = 'assets/media/demo_' + img.dataset.shot + '_' + lang + '_poster.webp';
    if (img.getAttribute('src') !== src) {
      img.onload = () => {
        if (img.parentElement.classList.contains('capture')) {
          img.parentElement.style.setProperty('--original', 'url("' + img.currentSrc + '")');
        }
      };
      img.onerror = () => { img.onerror = null; img.src = src.replace('.webp','.jpg'); };
      img.loading = 'eager';
      img.src = src;
      if (img.decode) img.decode().catch(() => {});
    }
  }

  function prepareFigures() {
    const plots = all('canvas.orbit');
    const numbers = all('.desk .freq');
    const first = plots[0];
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
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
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
    const gallery = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      gallery.disconnect();
      shots.forEach(loadShot);
    }, { rootMargin: '1300px 0px' });
    gallery.observe($('.strip'));
    const header = new IntersectionObserver(([entry]) => root.classList.toggle('at-top', entry.isIntersecting));
    header.observe($('#nav-origin'));
  } else {
    root.classList.remove('at-top');
  }
  if (location.hostname === 'texline.dev' || location.hostname.endsWith('.texline.dev')) {
    const s = document.createElement('script');
    s.defer = true;
    s.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    s.dataset.cfBeacon = '{"token":"07e2ea53ea644522b10c6917b1aea066"}';
    document.body.appendChild(s);
  }
}());
