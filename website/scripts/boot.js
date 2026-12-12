/* Shared markup for the module and legacy players. */
function renderThemeOptions(row, lang, selected, select) {
  if (!row) return;
  row.innerHTML = '';
  PALETTES.forEach(function (palette, i) {
    var chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'pal-chip';
    chip.setAttribute('data-palette', palette.id);
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(palette.id === selected));
    chip.tabIndex = palette.id === selected ? 0 : -1;
    var label = lang === 'zh' ? palette.nameZh : palette.nameEn;
    chip.title = label;
    chip.innerHTML = '<span class="pal-swatch" aria-hidden="true"></span><span class="pal-name"></span>';
    chip.firstChild.style.backgroundColor = palette.bg;
    chip.firstChild.style.color = palette.accent;
    chip.lastChild.textContent = label;
    chip.onclick = function (event) { select(palette, event); };
    chip.onkeydown = function (event) {
      var direction = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      var next = row.children[(i + direction + PALETTES.length) % PALETTES.length];
      next.focus();
      next.click();
    };
    row.appendChild(chip);
  });
}

(function () {
  'use strict';
  // Bound bitmap display sizes in physical pixels, including after a monitor change.
  var density;
  function fitMedia() {
    var next = window.devicePixelRatio || 1;
    if (density === next) return;
    density = next;
    var style = document.documentElement.style;
    style.setProperty('--video-limit', (1920 / density) + 'px');
    style.setProperty('--shot-limit', (2240 / density) + 'px');
    if (window.matchMedia) {
      var resolution = window.matchMedia('(resolution: ' + density + 'dppx)');
      if (resolution.addEventListener) resolution.addEventListener('change', fitMedia, { once: true });
    }
  }
  fitMedia();
  window.addEventListener('resize', fitMedia);
  var navOrigin = document.getElementById('nav-origin');
  if (navOrigin && window.IntersectionObserver) {
    new IntersectionObserver(function (entries) {
      document.documentElement.classList.toggle('at-top', entries[0].isIntersecting);
    }).observe(navOrigin);
  }
  var sample = document.getElementById('hero-cinema-shell');
  if (sample) {
    var review = sample.querySelector('.review-example');
    var replay = sample.querySelector('.review-replay');
    review.hidden = false;
    review.onclick = function (event) {
      var choice = event.target.getAttribute('data-choice');
      if (!choice) return;
      sample.setAttribute('data-review', choice);
      review.hidden = true;
      replay.hidden = false;
      replay.focus({ preventScroll: true });
    };
    replay.onclick = function () {
      sample.setAttribute('data-review', 'pending');
      replay.hidden = true;
      review.hidden = false;
      review.querySelector('button').focus({ preventScroll: true });
    };
  }
  var dialog = document.getElementById('demo-dialog');
  if (dialog) {
    var watch = document.getElementById('watch-demo');
    var film = dialog.querySelector('video');
    var close = dialog.querySelector('button');
    var modal = typeof dialog.showModal === 'function';
    if (modal) watch.setAttribute('aria-haspopup', 'dialog');
    watch.onclick = function (event) {
      var lang = document.documentElement.lang === 'zh-CN' ? 'zh' : 'en';
      var ext = film.canPlayType('video/mp4; codecs="avc1.42E01E"') ? '.mp4' : '.webm';
      watch.href = 'assets/media/demo_ai_' + lang + ext;
      if (!modal || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      close.setAttribute('aria-label', COPY[lang].closeDemo);
      dialog.showModal();
      document.documentElement.classList.add('watching-demo');
      if (typeof window.Event === 'function') document.dispatchEvent(new Event('texline:dialog-open'));
      var demos = document.querySelectorAll('video[data-chapter-video]');
      for (var i = 0; i < demos.length; i++) demos[i].pause();
      film.src = watch.href;
      var playback = film.play();
      if (playback && playback.catch) playback.catch(function () { /* Native controls remain available. */ });
    };
    close.onclick = function () { dialog.close(); };
    dialog.onclick = function (event) { if (event.target === dialog) dialog.close(); };
    dialog.addEventListener('close', function () {
      film.pause();
      film.removeAttribute('src');
      film.load();
      document.documentElement.classList.remove('watching-demo');
      watch.focus();
    });
  }
  // Compatibility depends only on browser APIs. Both players use the same full-size files.
  function compatibilityPlayer() {
    var workspace = document.getElementById('hero-cinema-shell');
    if (workspace) workspace.classList.add('in-view');
    var script = document.createElement('script');
    script.src = 'scripts/compat.js';
    document.head.appendChild(script);
  }
  var script = document.createElement('script');
  if (!('noModule' in script) || !window.IntersectionObserver || !window.ResizeObserver ||
      !window.AbortController || !window.matchMedia('(min-width: 0px)').addEventListener) {
    compatibilityPlayer();
    return;
  }
  script.type = 'module';
  script.src = 'scripts/site.js';
  script.onerror = compatibilityPlayer;
  document.head.appendChild(script);
}());
