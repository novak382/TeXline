(function () {
  'use strict';
  var root = document.documentElement;
  var copy = {
    en: {
      skip: 'Skip to content',
      footerOverview: 'Overview',
      footerRelease: 'Release & SHA-256',
      footerMedia: 'Credits',
      navLabel: 'Main navigation',
      langLabel: 'Language',
      themeLabel: 'Toggle theme'
    },
    zh: {
      skip: '跳至正文',
      footerOverview: '概览',
      footerRelease: '版本与校验',
      footerMedia: '素材来源',
      navLabel: '主导航',
      langLabel: '语言',
      themeLabel: '切换外观'
    }
  };
  var theme = document.getElementById('theme-toggle-btn');
  var nav = document.querySelector('nav.nav-pill');
  var langSeg = document.getElementById('lang-seg');
  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }
  function applyTheme(dark, persist) {
    root.classList.toggle('theme-dark', dark);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#111317' : '#ffffff';
    if (theme) theme.setAttribute('aria-pressed', String(dark));
    if (persist) {
      try { localStorage.setItem('texline_site_theme', dark ? 'dark' : 'light'); } catch (err) {}
    }
  }
  function setLanguage(value) {
    var lang = value === 'zh' ? 'zh' : 'en';
    var zh = lang === 'zh';
    root.lang = zh ? 'zh-CN' : 'en';
    try { localStorage.setItem('texline_site_lang', lang); } catch (err) {}
    each('[data-lang-block]', function (el) { el.hidden = el.getAttribute('data-lang-block') !== lang; });
    each('[data-i18n]', function (el) { el.textContent = copy[lang][el.getAttribute('data-i18n')]; });
    each('[data-lang]', function (el) {
      var active = el.getAttribute('data-lang') === lang;
      el.classList.toggle('active', active);
      el.setAttribute('aria-pressed', String(active));
    });
    each('[data-theme-gallery]', function (img) {
      var id = img.getAttribute('data-theme-gallery');
      var entry = PALETTES.find(function (item) { return item.id === id; });
      if (entry) {
        img.alt = zh ? entry.nameZh : entry.nameEn;
        img.closest('article').querySelector('h3').textContent = img.alt;
      }
      var name = 'assets/media/theme_' + id + '_' + lang;
      img.parentNode.querySelector('source').srcset = name + '.webp';
      img.src = name + '.jpg';
    });
    document.getElementById('lang-zh-btn').textContent = zh ? '中文' : 'ZH';
    if (theme) theme.setAttribute('aria-label', copy[lang].themeLabel);
    if (nav) nav.setAttribute('aria-label', copy[lang].navLabel);
    if (langSeg) langSeg.setAttribute('aria-label', copy[lang].langLabel);
    document.title = 'TeXline · ' + copy[lang][document.body.getAttribute('data-page') === 'media' ? 'footerMedia' : 'footerRelease'];
  }
  root.classList.add('compat-controls');
  var savedTheme;
  try { savedTheme = localStorage.getItem('texline_site_theme'); } catch (err) {}
  applyTheme(savedTheme === 'dark', false);
  var initial = location.search.match(/[?&]lang=(en|zh)(?:&|$)/);
  var saved;
  try { saved = localStorage.getItem('texline_site_lang'); } catch (err) {}
  setLanguage(initial ? initial[1] : saved);
  if (location.hash === '#pairing' && document.fonts) {
    document.fonts.ready.then(function () {
      var section = document.getElementById('pairing');
      if (!section || location.hash !== '#pairing') return;
      var offset = section.getBoundingClientRect().top;
      if (offset > 0 && offset < 210) section.scrollIntoView({ behavior: 'instant' });
    });
  }
  each('[data-lang]', function (btn) { btn.onclick = function () { setLanguage(btn.getAttribute('data-lang')); }; });
  if (theme) {
    theme.onclick = function () { applyTheme(!root.classList.contains('theme-dark'), true); };
  }
}());
