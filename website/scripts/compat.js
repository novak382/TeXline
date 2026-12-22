/* Non-module browser controls. All media use the same source resolution. */
(function () {
  'use strict';

  var root = document.documentElement;
  var home = document.body.getAttribute('data-page') === 'home';

  var lang = 'en';
  var scene = 0;
  var palette = PALETTES[0];
  var compare = PALETTES[2];
  var split = 34;
  var activeVideo = null;

  var nativeProgress = window.CSS && CSS.supports('animation-timeline', 'scroll(root)');
  var scrollTimer = 0;
  var frame = 0;
  var byId = document.getElementById.bind(document);
  var all = function (selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); };
  var scenes = all('.theatre-slide');
  var tabs = all('#theatre-seg .seg-btn');
  var demos = all('video[data-chapter-video]');
  var gallery = all('[data-theme-gallery]');

  var focus = byId('focus-demo-video');
  var themeShell = byId('theme-showcase-shell');
  var seam = byId('theme-split-seam');
  var progressTrack = byId('theatre-progress-track');
  var progressFill = byId('theatre-progress-fill');
  var progressThumb = byId('theatre-progress-thumb');
  var navLinks = all('.nav-links a[href^="#"]');
  var sections = navLinks.map(function (link) { return byId(link.getAttribute('href').slice(1)); });
  var scrollProgress = byId('scroll-progress-bar');

  function setClass(el, name, active) {
    if (active) el.classList.add(name);
    else el.classList.remove(name);
  }

  function setAsset(el, attr, url) {
    if (el.getAttribute(attr) !== url) el.setAttribute(attr, url);
  }

  function chosenLang() {
    var query = window.location.search.match(/(?:[?&])lang=(zh|en)(?:&|$)/);
    if (query) return query[1];
    try { return localStorage.getItem('texline_site_lang') === 'zh' ? 'zh' : 'en'; }
    catch (error) { return 'en'; }
  }

  function demoPath(video) {
    return 'assets/media/demo_' + video.getAttribute('data-chapter-video') + '_' + lang;
  }

  function setPoster(video) {
    var path = demoPath(video) + '_poster';
    setAsset(video, 'poster', path + '.jpg?native=1');
  }

  function themePath(themeId) {
    return 'assets/media/theme_' + themeId + '_' + lang + '.jpg';
  }

  function hidePlayButton(video, hidden) {
    video.playButton.hidden = hidden;
  }

  function releaseVideo() {
    if (!activeVideo) return;
    var video = activeVideo;
    activeVideo = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    hidePlayButton(video, false);
  }

  function requestPlayback(video) {
    if (video === activeVideo || document.hidden) return;
    releaseVideo();
    setPoster(video);
    var mp4 = video.canPlayType('video/mp4; codecs="avc1.42E01E"');
    var suffix = mp4 ? '.mp4' : '.webm';
    var url = demoPath(video) + suffix;
    video.src = url;
    activeVideo = video;
    hidePlayButton(video, true);
    var failed = function () {
      if (activeVideo === video && video.getAttribute('src') === url) {
        releaseVideo();
      }
    };
    try {
      var result = video.play();
      if (result && result.catch) result.catch(failed);
    } catch (error) { failed(); }
  }

  function theatreVideo() {
    return scenes[scene] && scenes[scene].querySelector('video');
  }

  function updatePlaybackPosition() {
    if (!progressTrack) return;
    var video = theatreVideo();
    var ratio = video && isFinite(video.duration) && video.duration > 0 ? video.currentTime / video.duration : 0;
    var percent = Math.round(ratio * 100);
    progressFill.style.transform = 'scaleX(' + ratio + ')';
    progressThumb.style.left = percent + '%';
    progressTrack.setAttribute('aria-valuenow', String(percent));
  }

  function seek(ratio) {
    var video = theatreVideo();
    if (!video) return;
    if (!video.getAttribute('src')) {
      video.addEventListener('loadedmetadata', function seekWhenReady() {
        video.removeEventListener('loadedmetadata', seekWhenReady);
        if (video === theatreVideo() && video === activeVideo) seek(ratio);
      });
      requestPlayback(video);
      return;
    }
    if (isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Math.max(0, Math.min(1, ratio)) * video.duration;
      updatePlaybackPosition();
    }
  }

  function renderScene() {
    var item = THEATRE_SCENES[scene];
    byId('theatre-cap-title').textContent = lang === 'zh' ? item.titleZh : item.titleEn;
    byId('theatre-cap-body').textContent = lang === 'zh' ? item.bodyZh : item.bodyEn;
    byId('theatre-ambient').style.setProperty('--theatre-glow', item.glow);
    tabs.forEach(function (tab, index) {
      setClass(tab, 'active', scene === index);
      tab.setAttribute('aria-selected', String(scene === index));
      scenes[index].hidden = scene !== index;
      setClass(scenes[index], 'active', scene === index);
    });
    updatePlaybackPosition();
  }

  function selectScene(next) {
    next = (next + tabs.length) % tabs.length;
    if (next === scene) return;
    if (activeVideo === theatreVideo()) releaseVideo();
    scene = next;
    renderScene();
    var video = theatreVideo();
    setPoster(video);
    if (visibleFraction(video.getBoundingClientRect(), window.innerHeight) > 0.20) requestPlayback(video);
    scheduleViewport();
  }

  function renderPalette() {
    root.classList.add('compat-controls');
    setClass(root, 'theme-dark', palette.isDark);
    PALETTES.slice(1).forEach(function (item) {
      if (item.id !== 'dark-obsidian') setClass(root, 'palette-' + item.id, palette === item);
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', palette.bg);
    if (!themeShell) return;
    byId('themes-ambient').style.setProperty('--theme-glow', palette.glow);
    all('.pal-chip').forEach(function (chip) {
      var selected = chip.getAttribute('data-palette') === palette.id;
      chip.tabIndex = selected ? 0 : -1;
      chip.setAttribute('aria-checked', String(selected));
    });
    if (themeShell.getAttribute('data-loaded')) loadThemeShots();
  }

  function selectPalette(nextPalette) {
    if (palette === nextPalette) return;
    compare = palette;
    palette = nextPalette;
    renderPalette();
  }

  function loadThemeShots() {
    themeShell.setAttribute('data-loaded', 'true');
    setAsset(byId('theme-shot-a'), 'src', themePath(palette.id) + '?native=1');
    if (!seam.hidden) setAsset(byId('theme-shot-b'), 'src', themePath(compare.id) + '?native=1');
  }

  function renderPaletteButtons() {
    var row = byId('palette-row');
    if (!row) return;
    renderThemeOptions(row, lang, palette.id, selectPalette);
    renderPalette();
  }

  function updateSplit(value) {
    split = Math.max(5, Math.min(95, value));
    var pixels = themeShell.clientWidth * split / 100;
    byId('theme-shot-b').style.clip = 'rect(0px,' + pixels + 'px,2000px,0px)';
    seam.style.left = split + '%';
    seam.setAttribute('aria-valuenow', String(Math.round(split)));
  }

  function applyLanguage(next) {
    if (lang !== next) releaseVideo();
    lang = next;
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    try { localStorage.setItem('texline_site_lang', lang); } catch (error) {}
    var copy = COPY[lang];
    if (home) {
      document.title = copy.metaTitle;
      document.querySelector('meta[name="description"]').setAttribute('content', copy.metaDesc);
      renderScene();
    }
    all('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      if (copy[key] !== undefined) el.textContent = copy[key];
    });
    byId('lang-zh-btn').textContent = lang === 'zh' ? '中文' : 'ZH';
    all('[data-lang-block]').forEach(function (el) {
      el.hidden = el.getAttribute('data-lang-block') !== lang;
    });
    all('#lang-seg .seg-btn').forEach(function (button) {
      var active = button.getAttribute('data-lang') === lang;
      setClass(button, 'active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    gallery.forEach(function (image) {
      var url = themePath(image.getAttribute('data-theme-gallery'));
      setAsset(image.parentNode.querySelector('source'), 'srcset', url.replace(/\.jpg$/, '.webp'));
      setAsset(image, 'src', url);
    });
    demos.forEach(function (video) {
      if (video.getAttribute('poster')) setPoster(video);
      video.playButton.setAttribute('aria-label', lang === 'zh' ? '播放演示' : 'Play demo');
    });
    renderPaletteButtons();
    scheduleViewport();
  }

  function visibleFraction(rect, height) {
    return Math.max(0, Math.min(height, rect.bottom) - Math.max(0, rect.top)) / Math.min(height, rect.height || 1);
  }

  function updateViewport() {
    frame = 0;
    var height = window.innerHeight;
    var top = window.pageYOffset;
    var scrollHeight = document.documentElement.scrollHeight;
    var themeRect = themeShell.getBoundingClientRect();
    var theatre = theatreVideo();
    var demoPositions = [theatre, focus].map(function (video) { return video.getBoundingClientRect(); });
    var sectionPositions = sections.map(function (section) { return section.getBoundingClientRect(); });
    var navIndex = -1;
    sectionPositions.forEach(function (rect, index) {
      if (rect.top <= height * 0.45 && rect.bottom > height * 0.25) navIndex = index;
    });

    if (!nativeProgress) {
      var offset = Math.max(1, scrollHeight - height);
      scrollProgress.style.transform = 'scaleX(' + Math.min(1, top / offset) + ')';
    }
    navLinks.forEach(function (link, index) {
      if (link.classList.contains('active') !== (index === navIndex)) setClass(link, 'active', index === navIndex);
    });
    if (!themeShell.getAttribute('data-loaded') && themeRect.top < height + 180 && themeRect.bottom > -180) {
      loadThemeShots();
      updateSplit(split);
    }

    [theatre, focus].forEach(function (video, index) {
      var rect = demoPositions[index];
      if (rect.top < height + 140 && rect.bottom > -140 &&
          !video.getAttribute('poster')) setPoster(video);
    });
    // Keep playback continuous across brief scrolls.
    if (activeVideo) {
      var activeIndex = [theatre, focus].indexOf(activeVideo);
      if (!document.hidden && activeIndex >= 0 && visibleFraction(demoPositions[activeIndex], height) > 0.20) return;
      releaseVideo();
    }
    if (!document.hidden && !root.classList.contains('watching-demo') &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      var first = visibleFraction(demoPositions[0], height), second = visibleFraction(demoPositions[1], height);
      if (Math.max(first, second) > 0.20) requestPlayback(first >= second ? theatre : focus);
    }
  }

  function scheduleViewport() {
    if (home && !frame) frame = window.requestAnimationFrame(updateViewport);
  }

  function bindDrag(element, onStart, onMove, onEnd) {
    var pointer = Boolean(window.PointerEvent);
    var down = pointer ? 'pointerdown' : 'mousedown';
    var move = pointer ? 'pointermove' : 'mousemove';
    var up = pointer ? 'pointerup' : 'mouseup';
    var drag = null;
    element.addEventListener(down, function (event) {
      if (event.button !== 0 || event.isPrimary === false || drag) return;
      if (onStart(event) === false) return;
      drag = event;
      window.addEventListener(move, moving);
      window.addEventListener(up, end);
      if (pointer) window.addEventListener('pointercancel', end);
      window.addEventListener('blur', end);
    });
    function moving(event) {
      if (event.pointerId === drag.pointerId) onMove(event, drag);
    }
    function end(event) {
      if (event.type !== 'blur' && event.pointerId !== drag.pointerId) return;
      window.removeEventListener(move, moving);
      window.removeEventListener(up, end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      onEnd(event, drag);
      drag = null;
    }
  }

  all('#lang-seg .seg-btn').forEach(function (button) {
    button.onclick = function () { applyLanguage(button.getAttribute('data-lang')); };
  });
  byId('theme-toggle-btn').onclick = function () {
    selectPalette(palette.isDark ? PALETTES[0] : PALETTES[2]);
  };

  if (home) {
    themeShell.classList.add('has-split');
    demos.forEach(function (video) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'demo-play';
      button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l12 7-12 7z"/></svg>';
      button.onclick = function () { requestPlayback(video); };
      video.playButton = button;
      video.parentNode.appendChild(button);
      video.addEventListener('timeupdate', function () {
        if (video === theatreVideo()) updatePlaybackPosition();
      });
      video.addEventListener('error', function () {
        if (video === activeVideo) {
            releaseVideo();
        }
      });
    });
    tabs.forEach(function (tab, index) { tab.onclick = function () { selectScene(index); }; });
    byId('theatre-prev').onclick = function () { selectScene(scene - 1); };
    byId('theatre-next').onclick = function () { selectScene(scene + 1); };
    byId('theatre-seg').onkeydown = function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      selectScene(scene + (event.key === 'ArrowRight' ? 1 : -1));
      tabs[scene].focus();
    };
    bindDrag(byId('theatre-stage'), function (event) {
      return !progressTrack.contains(event.target) && !theatreVideo().playButton.contains(event.target);
    }, function () {}, function (event, start) {
      if (event.type === 'blur' || event.type === 'pointercancel') return;
      var delta = event.clientX - start.clientX;
      if (Math.abs(delta) > 42 && Math.abs(delta) > Math.abs(event.clientY - start.clientY)) {
        selectScene(scene + (delta < 0 ? 1 : -1));
      }
    });
    function seekFromPointer(event) {
      var rect = progressTrack.getBoundingClientRect();
      seek((event.clientX - rect.left) / rect.width);
    }
    bindDrag(progressTrack, seekFromPointer, function () {}, function (event, start) {
      if (event.type !== 'blur' && event.type !== 'pointercancel' && event.clientX !== start.clientX) seekFromPointer(event);
    });
    progressTrack.onkeydown = function (event) {
      if (!/^(ArrowLeft|ArrowRight|Home|End)$/.test(event.key)) return;
      event.preventDefault();
      var ratio = Number(progressTrack.getAttribute('aria-valuenow')) / 100;
      seek(event.key === 'Home' ? 0 : event.key === 'End' ? 1 : ratio + (event.key === 'ArrowRight' ? 0.05 : -0.05));
    };
    function splitFromPointer(event) {
      var rect = themeShell.getBoundingClientRect();
      updateSplit((event.clientX - rect.left) * 100 / rect.width);
    }
    bindDrag(themeShell, function (event) {
      if (seam.hidden) return false;
      splitFromPointer(event);
    }, splitFromPointer, function () {});
    themeShell.ondblclick = function () {
      seam.hidden = !seam.hidden;
      byId('theme-shot-b').hidden = seam.hidden;
      if (!seam.hidden) {
        loadThemeShots();
        updateSplit(34);
      }
    };
    seam.onkeydown = function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      updateSplit(split + (event.key === 'ArrowRight' ? 6 : -6));
    };
    byId('demo-dialog').addEventListener('close', function () {
      if (activeVideo && !document.hidden) {
        var video = activeVideo;
        var playback = video.play();
        if (playback && playback.catch) playback.catch(function () {
          if (activeVideo === video) releaseVideo();
        });
      }
    });
    if (window.IntersectionObserver) {
      var observer = new IntersectionObserver(scheduleViewport, { threshold: 0.20, rootMargin: '80px 0px' });
      demos.concat(sections, [themeShell]).forEach(function (el) { observer.observe(el); });
    }
    if (!window.IntersectionObserver || !nativeProgress) {
      window.addEventListener('scroll', function () {
        window.clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(scheduleViewport, 90);
      }, { passive: true });
    }
    window.addEventListener('resize', function () { updateSplit(split); scheduleViewport(); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) releaseVideo();
      else scheduleViewport();
    });
  }
  applyLanguage(chosenLang());
}());
