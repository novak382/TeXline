#!/usr/bin/env node
/**
 * TeXline v2.1 Website (texline.dev) Static QA & Invariant Suite
 *
 * Verifies:
 * 1. Valid JSON in website/vercel.json & website/data/release.json
 * 2. Vercel bandwidth guard: all /downloads/* installer links have explicit HTTP 302
 *    redirects to GitHub Releases CDN (and no large binaries live under website/downloads/)
 * 3. Every local asset URL across HTML, CSS, and active JS resolves on disk inside website/
 * 4. Zero broken internal #anchors or cross-page .html#anchor links
 * 5. Valid HTML structure, balanced CSS syntax, and valid active JS syntax
 * 6. English sentence-case consistency ("Point to cite", etc.), zero CJK characters in EN
 *    blocks, and zero Chinese periods (。) in UI buttons/nav/headings/captions/labels
 * 7. Multi-device (Windows + macOS + iPad + iPhone reader) & v2.1 story integrity
 * 8. Vector gallery, IntersectionObserver pause-offscreen, and full
 *    prefers-reduced-motion coverage
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_DIR = path.join(ROOT, 'website');

const HTML_FILES = ['index.html', 'release.html', 'media.html'];
const CSS_FILES = ['styles/site.css', 'styles/studio.css'];
const ACTIVE_JS_FILES = ['scripts/i18n.js', 'scripts/showcase.js', 'scripts/studio.js', 'scripts/pages.js', 'scripts/orbit.js', 'scripts/table-core.js', 'scripts/atlas.js', 'scripts/paper-map.js', 'scripts/map-papers.js'];

const htmlMap = new Map(
  HTML_FILES.map((name) => [name, fs.readFileSync(path.join(SITE_DIR, name), 'utf8')])
);
const cssMap = new Map(
  CSS_FILES.map((name) => [name, fs.readFileSync(path.join(SITE_DIR, name), 'utf8')])
);
const jsMap = new Map(
  ACTIVE_JS_FILES.map((name) => [name, fs.readFileSync(path.join(SITE_DIR, name), 'utf8')])
);

const CJK_RE = /[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/g;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

function stripCssCommentsAndStrings(css) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];
    if (quote) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) throw new Error(`Unclosed CSS comment at offset ${i}`);
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  if (quote) throw new Error(`Unclosed CSS string (${quote})`);
  return out;
}

function assertBalancedCss(label, css) {
  const clean = stripCssCommentsAndStrings(css);
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === '{') braces++;
    else if (c === '}') { braces--; assert.ok(braces >= 0, `${label}: unexpected '}' at ${i}`); }
    else if (c === '(') parens++;
    else if (c === ')') { parens--; assert.ok(parens >= 0, `${label}: unexpected ')' at ${i}`); }
    else if (c === '[') brackets++;
    else if (c === ']') { brackets--; assert.ok(brackets >= 0, `${label}: unexpected ']' at ${i}`); }
  }
  assert.equal(braces, 0, `${label}: unbalanced braces (${braces})`);
  assert.equal(parens, 0, `${label}: unbalanced parens (${parens})`);
  assert.equal(brackets, 0, `${label}: unbalanced brackets (${brackets})`);
}

function stripZhLangBlocks(html) {
  const lines = html.split(/\r?\n/);
  const out = [];
  let inZh = false;
  let depth = 0;
  let blockTag = '';
  for (const line of lines) {
    if (!inZh) {
      const startMatch = line.match(/<(div|section|p)\b[^>]*\bdata-lang-block="zh"[^>]*>/i);
      if (startMatch) {
        blockTag = startMatch[1].toLowerCase();
        const openRe = new RegExp(`<${blockTag}\\b`, 'gi');
        const closeRe = new RegExp(`</${blockTag}>`, 'gi');
        const opens = (line.match(openRe) || []).length;
        const closes = (line.match(closeRe) || []).length;
        if (opens > closes) {
          inZh = true;
          depth = opens - closes;
        }
        continue;
      }
      out.push(line);
    } else {
      const openRe = new RegExp(`<${blockTag}\\b`, 'gi');
      const closeRe = new RegExp(`</${blockTag}>`, 'gi');
      depth += (line.match(openRe) || []).length - (line.match(closeRe) || []).length;
      if (depth <= 0) {
        inZh = false;
        depth = 0;
        blockTag = '';
      }
    }
  }
  return out.join('\n');
}

function collectIds(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    assert.ok(!ids.has(m[1]), `Duplicate id="${m[1]}"`);
    ids.add(m[1]);
  }
  return ids;
}

console.log('Running TeXline v2.1 Website Static QA Suite...');

// 1. Valid JSON & Vercel Bandwidth Protection
const vercelJson = JSON.parse(fs.readFileSync(path.join(SITE_DIR, 'vercel.json'), 'utf8'));
const releaseJson = JSON.parse(fs.readFileSync(path.join(SITE_DIR, 'data/release.json'), 'utf8'));

test('website/vercel.json is valid JSON with cleanUrls, headers, and 302 GitHub CDN redirects', () => {
  assert.equal(vercelJson.cleanUrls, true);
  assert.equal(vercelJson.trailingSlash, false);
  assert.ok(Array.isArray(vercelJson.headers) && vercelJson.headers.length >= 3);
  assert.ok(Array.isArray(vercelJson.redirects) && vercelJson.redirects.length >= 4);

  for (const rule of vercelJson.redirects) {
    assert.equal(typeof rule.source, 'string');
    assert.equal(typeof rule.destination, 'string');
    assert.equal(rule.statusCode, 302, `Redirect ${rule.source} must use statusCode 302`);
    assert.equal(
      Object.prototype.hasOwnProperty.call(rule, 'permanent'),
      false,
      `Redirect ${rule.source} must not combine permanent with statusCode`
    );
    assert.ok(
      rule.destination.startsWith('https://github.com/novak382/TeXline/releases'),
      `Redirect ${rule.source} must point to GitHub Releases`
    );
  }

  const catchAll = vercelJson.redirects.find((r) => r.source === '/downloads/:path*');
  assert.ok(catchAll, 'Missing /downloads/:path* catch-all 302 redirect');
  assert.equal(catchAll.destination, 'https://github.com/novak382/TeXline/releases');
});

test('Every /downloads/* installer URL in HTML & release.json redirects (302) to exact GitHub Release asset', () => {
  const redirectBySource = new Map(vercelJson.redirects.map((r) => [r.source, r]));
  const downloads = vercelJson.redirects.filter(r => r.source.startsWith('/downloads/'));
  assert.equal(downloads.at(-1)?.source, '/downloads/:path*', 'Place the wildcard after every exact download route');
  for (const rule of downloads) {
    assert.equal(rule.statusCode, 302);
    assert.ok(!('permanent' in rule));
  }
  const referencedDownloads = new Set();

  for (const [name, html] of htmlMap) {
    for (const m of html.matchAll(/\bhref="(\/downloads\/[^"]+)"/g)) {
      referencedDownloads.add(m[1]);
    }
    assert.ok(name.endsWith('.html'));
  }
  for (const key of ['windows', 'mac', 'macIntel', 'remote']) {
    const entry = releaseJson.downloads[key];
    assert.ok(entry, `Missing release.json downloads.${key}`);
    assert.ok(entry.url.startsWith('/downloads/'), `downloads.${key}.url must start with /downloads/`);
    assert.ok(
      entry.githubUrl && entry.githubUrl.startsWith('https://github.com/novak382/TeXline/releases/download/'),
      `downloads.${key}.githubUrl must be a GitHub Releases CDN download URL`
    );
    referencedDownloads.add(entry.url);

    const rule = redirectBySource.get(entry.url);
    assert.ok(rule, `Missing vercel.json redirect for ${entry.url}`);
    assert.equal(rule.statusCode, 302);
    assert.equal(rule.destination, entry.githubUrl, `vercel.json redirect mismatch for ${entry.url}`);
  }

  for (const dlPath of referencedDownloads) {
    const rule = redirectBySource.get(dlPath);
    assert.ok(rule, `Unredirected download path in HTML: ${dlPath}`);
    assert.equal(rule.statusCode, 302);
    const filename = path.posix.basename(dlPath);
    assert.ok(
      rule.destination.startsWith('https://github.com/novak382/TeXline/releases/download/') &&
        rule.destination.endsWith('/' + filename),
      `Redirect destination for ${dlPath} must end with /${filename}`
    );
  }

  const localDownloadsDir = path.join(SITE_DIR, 'downloads');
  assert.equal(
    fs.existsSync(localDownloadsDir),
    false,
    'website/downloads/ must not host binary files in Vercel deployment'
  );
});

// 2. Local asset URL resolution on disk
test('All local asset URLs in HTML, CSS, and dynamic JS templates exist on disk inside website/', () => {
  const missing = [];
  const checkFile = (relPath, origin) => {
    const clean = relPath.split(/[?#]/)[0];
    if (!clean) return;
    const abs = path.resolve(SITE_DIR, clean);
    if (!abs.startsWith(SITE_DIR) || !fs.existsSync(abs)) {
      missing.push(`${origin} -> ${relPath}`);
    }
  };

  for (const [name, html] of htmlMap) {
    for (const m of html.matchAll(/\b(?:src|href|poster|srcset)="([^"]+)"/g)) {
      const val = m[1].trim();
      if (
        val.startsWith('#') ||
        val.startsWith('mailto:') ||
        val.startsWith('/downloads/') ||
        val === './'
      ) {
        continue;
      }
      if (val.startsWith('https://texline.dev/')) {
        const sub = val.slice('https://texline.dev/'.length);
        if (sub && !['release', 'media'].includes(sub)) {
          checkFile(sub, `${name} (absolute texline.dev)`);
        }
        continue;
      }
      if (/^https?:\/\//i.test(val)) continue;
      checkFile(val, name);
    }
    for (const m of html.matchAll(/\bproperty="og:image"\s+content="https:\/\/texline\.dev\/([^"]+)"/g)) {
      checkFile(m[1], `${name} (og:image)`);
    }
  }

  for (const [cssName, css] of cssMap) {
    const baseDir = path.dirname(path.join(SITE_DIR, cssName));
    for (const m of css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      const val = m[1].trim();
      if (/^(?:data:|https?:|#)/i.test(val)) continue;
      const abs = path.resolve(baseDir, val.split(/[?#]/)[0]);
      if (!fs.existsSync(abs)) missing.push(`${cssName} -> ${val}`);
    }
  }

  checkFile('scripts/showcase.js', 'home vector gallery');

  // Dynamic theme gallery images referenced in media.html & pages.js
  const mediaHtml = htmlMap.get('media.html');
  const themeIds = [...mediaHtml.matchAll(/\bdata-theme-gallery="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(themeIds.length, 6, 'Expected 6 theme gallery cards in media.html');
  for (const id of themeIds) {
    for (const lang of ['en', 'zh']) {
      for (const ext of ['.webp', '.jpg']) {
        checkFile(`assets/media/theme_${id}_${lang}${ext}`, `dynamic theme (${id}/${lang})`);
      }
    }
  }

  // Keep validating the previous renderer's assets for cached clients.
  checkFile('scripts/orbit.js', 'studio.js Worker');
  checkFile('assets/media/orbit/ratio-five.webp', 'studio.js fallback');

  assert.deepEqual(missing, [], `Missing local website assets:\n  ${missing.join('\n  ')}`);
});

// 3. Zero broken internal anchors & cross-page links
test('Zero broken internal anchors (#id) or cross-page html#id links', () => {
  const idsByPage = new Map();
  for (const [name, html] of htmlMap) {
    idsByPage.set(name, collectIds(html));
  }

  for (const [name, html] of htmlMap) {
    for (const m of html.matchAll(/\bhref="([^"]+)"/g)) {
      const href = m[1];
      if (/^https?:\/\//i.test(href) || href.startsWith('/downloads/') || href === './') continue;
      if (href.startsWith('#')) {
        const id = href.slice(1);
        assert.ok(idsByPage.get(name).has(id), `${name}: broken same-page anchor #${id}`);
      } else if (href.includes('.html')) {
        const [targetPage, hash] = href.split('#');
        assert.ok(idsByPage.has(targetPage), `${name}: broken internal page link ${href}`);
        if (hash) {
          assert.ok(idsByPage.get(targetPage).has(hash), `${name}: broken cross-page anchor ${href}`);
        }
      }
    }
  }
});

// 4. Valid HTML structure, balanced CSS & valid JS syntax
test('Valid HTML structure (doctype, balanced containers, zero raw unescaped &) across all pages', () => {
  const pairedTags = ['html', 'head', 'body', 'header', 'nav', 'main', 'footer', 'section', 'article', 'figure', 'div', 'ol', 'ul', 'li', 'a', 'button', 'svg', 'video', 'picture'];

  for (const [name, html] of htmlMap) {
    assert.ok(/^<!doctype html>/i.test(html.trimStart()), `${name}: missing <!doctype html>`);

    const rawAmp = [...html.matchAll(/&(?!amp;|lt;|gt;|quot;|apos;|nbsp;|emsp;|ensp;|#\d+;|#x[0-9a-fA-F]+;)[a-zA-Z0-9\s]/g)];
    assert.equal(rawAmp.length, 0, `${name}: found raw unescaped '&' (${rawAmp.length})`);

    // Strip HTML comments before counting tags
    const stripped = html.replace(/<!--[\s\S]*?-->/g, '');
    for (const tag of pairedTags) {
      const opens = (stripped.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) || []).length;
      const closes = (stripped.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
      assert.equal(opens, closes, `${name}: unbalanced <${tag}> (open=${opens}, close=${closes})`);
    }
  }
});

test('Balanced CSS syntax in site.css & studio.css, and valid JS syntax in all active scripts', () => {
  for (const [name, css] of cssMap) {
    assertBalancedCss(name, css);
  }
  for (const [name, src] of jsMap) {
    new vm.Script(src, { filename: name });
  }
});

// 5. Product/brand consistency, zero CJK leak in EN, zero 。 in UI chrome
test('English sentence-case consistency ("Point to cite") and zero .kbd-cap bloat', () => {
  const indexHtml = htmlMap.get('index.html');
  assert.equal(indexHtml.includes('Point to Cite'), false, 'Found inconsistent Title Case "Point to Cite"');
  assert.ok(indexHtml.includes('>Point to cite</h2>'), 'Expected sentence-case "Point to cite" heading');

  const releaseHtml = htmlMap.get('release.html');
  assert.equal(releaseHtml.includes('>GitHub Release</a>'), false, 'Inconsistent "GitHub Release" capitalization');

  const mediaHtml = htmlMap.get('media.html');
  assert.equal(mediaHtml.includes('Sample Document &amp; Image Attributions'), false, 'Inconsistent Title Case in media.html');
  assert.equal(mediaHtml.includes('TeXline 2.0</title>'), false, 'Stale "TeXline 2.0" title in media.html');

  for (const [name, content] of [...htmlMap, ...cssMap]) {
    assert.equal(content.includes('kbd-cap'), false, `${name}: plastic .kbd-cap is forbidden`);
  }
});

test('Zero Chinese / CJK characters leak into English experience', () => {
  for (const [name, html] of htmlMap) {
    // Remove ZH-only data attributes and data-lang-block="zh" subtrees
    let enOnly = stripZhLangBlocks(html);
    enOnly = enOnly.replace(/\sdata-(?:label-)?zh="[^"]*"/g, '');
    const hits = enOnly.match(CJK_RE) || [];
    assert.equal(
      hits.length,
      0,
      `${name}: CJK characters leaked into EN HTML: ${hits.map((c) => `U+${c.charCodeAt(0).toString(16).toUpperCase()}`).join(', ')}`
    );
  }
});

test('Zero Chinese periods (。) in UI buttons, nav, headings, badges, captions, and JS UI strings', () => {
  const violations = [];

  for (const [name, html] of htmlMap) {
    for (const m of html.matchAll(/\bdata-(?:label-)?zh="([^"]*)"/g)) {
      if (m[1].includes('。')) violations.push(`${name} data-zh: ${m[1]}`);
    }
    for (const tag of ['nav', 'button', 'h1', 'h2', 'h3', 'figcaption', 'small']) {
      for (const m of html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))) {
        const text = m[1].replace(/<[^>]+>/g, '').trim();
        if (text.includes('。')) violations.push(`${name} <${tag}>: ${text}`);
      }
    }
  }

  for (const jsName of ['scripts/i18n.js', 'scripts/pages.js', 'scripts/studio.js']) {
    const src = jsMap.get(jsName);
    if (src.includes('。')) violations.push(`${jsName} contains Chinese period 。`);
  }

  assert.deepEqual(violations, [], `Chinese periods found in UI chrome:\n  ${violations.join('\n  ')}`);
});

// 6. Multi-Device (Windows + macOS + iPad + iPhone) & v2.1 Story
test('Multi-device ecosystem (Windows + macOS + iPad + iPhone reader) & v2.1 highlights are cohesive and accurate', () => {
  const indexHtml = htmlMap.get('index.html');
  const releaseHtml = htmlMap.get('release.html');

  // Hero 4-device bar
  assert.ok(indexHtml.includes('>Windows</a>') && indexHtml.includes('>macOS</a>') && indexHtml.includes('>iPad</a>') && indexHtml.includes('>iPhone</a>'));

  // #devices multi-device visual trio: desktop .received + iPad .tablet + iPhone .phone
  assert.ok(indexHtml.includes('class="received"'), 'Missing desktop .received in #devices');
  assert.ok(indexHtml.includes('class="tablet"'), 'Missing iPad .tablet in #devices');
  assert.ok(indexHtml.includes('class="phone"'), 'Missing iPhone .phone reader showcase in #devices');
  assert.ok(indexHtml.includes('class="phone-sheet"') && indexHtml.includes('class="phone-page"'));

  // v2.1 subtle visual highlight in hero (no 3-column text feature-grid bloat on landing page)
  assert.ok(indexHtml.includes('class="ghost-num"'), 'Missing live ghost equation number in hero source');
  assert.equal(indexHtml.includes('v21-notes'), false, 'Landing page should not include 3-column .v21-notes feature-grid bloat');

  // release.html keeps verified 2.0.1 checksums matching data/release.json
  assert.ok(releaseHtml.includes(releaseJson.downloads.windows.sha256), 'Windows SHA-256 mismatch in release.html');
  assert.ok(releaseHtml.includes(releaseJson.downloads.mac.sha256), 'macOS SHA-256 mismatch in release.html');
  assert.ok(releaseHtml.includes(releaseJson.downloads.macIntel.sha256), 'Intel SHA-256 mismatch');
  assert.ok(releaseHtml.includes(releaseJson.downloads.remote.sha256), 'iOS SHA-256 mismatch in release.html');
  assert.ok(releaseHtml.includes('iOS or iPadOS 17'), 'release.html should specify iOS or iPadOS 17');
  assert.ok(releaseHtml.includes('id="v21-highlights"'), 'release.html should include v2.1 highlights section');
});

// 7. Performance, Video Lazy-Loading & Reduced-Motion Parity
test('MCP walkthrough precedes writing and devices, with local vector artwork', () => {
  const html = htmlMap.get('index.html');
  const css = cssMap.get('styles/studio.css');
  const story = html.slice(html.indexOf('id="mcp"'), html.indexOf('id="writing"'));
  assert.ok(story.includes('id="story"') && story.includes('id="proof"'));
  assert.ok(html.indexOf('id="devices"') > html.indexOf('id="writing"'));
  assert.equal(/<(?:video|canvas|iframe)\b/.test(story), false);
  for (const step of ['source', 'pdf', 'undo']) {
    assert.ok(story.includes('data-step="' + step + '"'));
    assert.ok(story.includes('data-note="' + step + '"'));
  }
  assert.ok(story.includes('data-note="idle"'));
  assert.equal((story.match(/class="line-anchor"/g) || []).length, 2);
  assert.match(css, /\.source \.line-anchor\s*\{[^}]*width:16px/);
  assert.match(css, /\.print-equation \.line-anchor\s*\{[^}]*width:12px/);
  const comparison = story.slice(story.indexOf('class="compare-sheet"'));
  assert.match(comparison, /input type="range"/);
  for (const ratio of [3, 5]) assert.ok(comparison.includes('href="#curve' + ratio + '"'));
  assert.match(css, /\.pin\s*\{position:sticky/);
  assert.match(css, /prefers-reduced-motion:reduce\)\s*\{\s*\.pin\s*\{position:relative/);
  for (const ratio of [3, 5]) assert.ok(html.includes('id="curve' + ratio + '"'));
  assert.ok(html.includes('src="assets/integral.svg"'));
});

test('One vector stage, four scenes, no raster or video playback on the homepage', () => {
  const html = htmlMap.get('index.html');
  const gallery = html.slice(html.indexOf('<div class="showcase">'), html.indexOf('<section class="focus"'));
  assert.deepEqual([...gallery.matchAll(/data-scene-id="(\w+)"/g)].map(m=>m[1]), ['tables','beamer','sync','workspace']);
  assert.equal((gallery.match(/class="scene-art"/g) || []).length, 1);
  assert.ok(!/<video\b|demo_.*\.(mp4|webm)/i.test(html));
  const art = jsMap.get('scripts/showcase.js');
  assert.ok(!/<(?:video|canvas|foreignObject)\b|data:image|assets\/media|(?:href|src)=["\x27][^"\x27]*\.(?:webp|png|jpe?g|gif)\b/i.test(gallery + art));
  assert.equal((art.match(/<image\b/g) || []).length, 1);
  assert.ok(art.includes('<image id="layout-page"'));
  assert.match(art, /const paperFile=cn\?'assets\/layout-zh\.svg':'assets\/layout-en\.svg'/);
  const layout = art.slice(art.indexOf('function workspace()'),art.indexOf('function sync()'));
  assert.ok(layout.includes('layoutSource(true)') && layout.includes('layoutSource(false)'));
  assert.ok(layout.includes('href="#layout-page"') && !layout.includes('formula,13'));
  for (const lang of ['en','zh']) {
    const filename = 'assets/layout-' + lang + '.svg';
    assert.ok(art.includes(filename));
    const sheet = fs.readFileSync(path.join(SITE_DIR, filename), 'utf8');
    assert.match(sheet, /dvisvgm/);
    assert.match(sheet, /<path\b/);
    assert.ok(!/<(?:image|script|text|foreignObject)\b|data:image/i.test(sheet));
  }
  assert.ok(art.includes('.animate(') && !art.includes('requestAnimationFrame'));
  const js = jsMap.get('scripts/studio.js');
  assert.ok(js.includes('stageObserver.observe(stage)') && js.includes('track.pause()'));
  assert.ok(js.includes('visibilitychange') && js.includes('prefers-reduced-motion: reduce'));
  assert.ok(js.includes('track.cancel()') && js.includes('tracks[0].onfinish'));
});

test('Both site.css and studio.css provide complete prefers-reduced-motion: reduce coverage', () => {
  const siteCss = cssMap.get('styles/site.css');
  const studioCss = cssMap.get('styles/studio.css');

  assert.ok(siteCss.includes('@media (prefers-reduced-motion: reduce)'), 'site.css missing reduced-motion media query');
  assert.ok(siteCss.includes('animation-iteration-count: 1 !important'), 'site.css missing animation-iteration-count guard');
  assert.ok(siteCss.includes('scroll-behavior: auto !important'), 'site.css missing scroll-behavior: auto guard');

  assert.ok(studioCss.includes('prefers-reduced-motion:reduce') || studioCss.includes('prefers-reduced-motion: reduce'), 'studio.css missing reduced-motion block');
  assert.ok(studioCss.includes('#ink path'), 'studio.css must guard #ink path stroke animation under reduced motion');
  assert.ok(studioCss.includes('.folio .ghost-num {display:none}'), 'Focus mode .folio must hide .ghost-num');
});

test('Paper Map pairs wide and narrow views and keeps source edits local', () => {
  const html = htmlMap.get('index.html');
  assert.ok(html.indexOf('id="paper-map"') < html.indexOf('id="mcp"'));
  const assets = [...html.matchAll(/(?:srcset|src)="(assets\/map\/[^"]+\.png)"/g)].map(m => m[1]);
  assert.equal(new Set(assets).size, 11);
  for (const asset of assets) assert.ok(fs.statSync(path.join(SITE_DIR,asset)).size > 1000);
  assert.ok(html.includes('\\\\[4pt]') && html.includes('\\begin{table*}[t]'));
  const context = {};
  vm.runInNewContext(jsMap.get('scripts/table-core.js'), context);
  const { parseTableSource, patchTableSource, canEditTable } = context.TeXlineTable;
  const raw = html.split('id="table-code">')[1].split('</code>')[0].replaceAll('&amp;', '&');
  const model = parseTableSource(raw);
  assert.ok(canEditTable(model));
  assert.equal(model.rows[0].cells[1].colspan, 2);
  assert.equal(patchTableSource(model, []).latex, raw);
  const changes = [ [model.rows[2].cells[1], '82.6'], [model.rows[3].cells[2], '85.7'] ]
    .map(([{from,to},insert]) => ({from,to,insert}));
  assert.equal(patchTableSource(model, changes).latex, raw.replace('81.2','82.6').replace('84.9','85.7'));
  assert.equal(patchTableSource(model, [{...changes[0], insert:'X & Y'}]), null);
  assert.ok(!canEditTable(parseTableSource(raw + raw)));
  assert.ok(jsMap.get('scripts/atlas.js').includes('patchTableSource(model, edits)'));
  assert.ok(html.includes('class="map-stage"') && html.includes('<template id="map-stills">'));
  assert.ok(html.includes('scripts/paper-map.js') && html.includes('styles/paper-map.css'));
  const map = jsMap.get('scripts/paper-map.js');
  for (const key of ['thm:weyl','lem:minmax','lem:rayleigh','def:matrix','def:norm'])
    assert.ok(map.includes(key), key);
  assert.ok(!/setInterval\(|fetch\(|XMLHttpRequest/.test(map));
  assert.ok(Buffer.byteLength(map) < 48000);
  assert.equal((html.match(/data-subject="/g)||[]).length,3);
  assert.ok(!html.includes('src="scripts/map-papers.js"'));
  const examples=jsMap.get('scripts/map-papers.js');
  assert.ok(Buffer.byteLength(examples)<12000);
  for (const key of ['fig:canopy','tab:sites','fig:biomass','garden.bib','yuan','things','leisure'])
    assert.ok(examples.includes(key), key);
  for (const name of ['plot0','plot1','biomass']) {
    const bytes=fs.statSync(path.join(SITE_DIR,'assets/map/'+name+'.webp')).size;
    assert.ok(bytes>1000 && bytes<40000);
  }
});

console.log(`\nAll ${passed} TeXline v2.1 website QA tests PASSED.`);
