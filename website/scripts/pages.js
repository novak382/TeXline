(function () {
  'use strict';
  var root = document.documentElement;
  var copy = {
    en: { skip: 'Skip to content', footerOverview: 'Overview', footerRelease: 'Release', footerMedia: 'Credits' },
    zh: { skip: '跳至正文', footerOverview: '概览', footerRelease: '版本与校验', footerMedia: '素材来源' }
  };
  var theme = document.getElementById('theme-toggle-btn');
  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }
  function setLanguage(value) {
    var lang = value === 'zh' ? 'zh' : 'en';
    var zh = lang === 'zh';
    root.lang = zh ? 'zh-CN' : 'en';
    try {localStorage.setItem('texline_site_lang', lang);} catch (err) {}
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
    theme.setAttribute('aria-label',zh ? '切换外观' : 'Toggle theme');
    document.title = 'TeXline · ' + copy[lang][document.body.getAttribute('data-page') === 'media' ? 'footerMedia' : 'footerRelease'];
  }
  root.classList.add('compat-controls');
  var initial = location.search.match(/[?&]lang=(en|zh)(?:&|$)/);
  var saved;
  try { saved = localStorage.getItem('texline_site_lang'); } catch (err) {}
  setLanguage(initial ? initial[1] : saved);
  if (location.hash === '#pairing' && document.fonts) {
    document.fonts.ready.then(function () {
      var section = document.getElementById('pairing');
      if (!section || location.hash !== '#pairing') return;
      var offset = section.getBoundingClientRect().top;
      if (offset > 0 && offset < 210) section.scrollIntoView({behavior: 'instant'});
    });
  }
  each('[data-lang]', function (btn) { btn.onclick = function () { setLanguage(btn.getAttribute('data-lang')); }; });
  theme.onclick = function () {
    var dark = root.classList.toggle('theme-dark');
    document.querySelector('meta[name="theme-color"]').content = dark ? '#111317' : '#ffffff';
  };
}());
