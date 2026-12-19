import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function loadTsModule(relPath, extraStubs = {}) {
  const cache = new Map();
  const resolveFile = (fromFile, spec) => {
    const base = path.resolve(path.dirname(fromFile), spec);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  };
  const load = (absFile) => {
    if (cache.has(absFile)) return cache.get(absFile).exports;
    const src = fs.readFileSync(absFile, 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: absFile,
    });
    const mod = { exports: {} };
    cache.set(absFile, mod);
    const localReq = (spec) => {
      if (Object.prototype.hasOwnProperty.call(extraStubs, spec)) return extraStubs[spec];
      if (spec.startsWith('.')) {
        const resolved = resolveFile(absFile, spec);
        if (resolved) return load(resolved);
      }
      return require(spec);
    };
    vm.runInNewContext(out.outputText, { module: mod, exports: mod.exports, require: localReq, console, URL, Intl }, { filename: absFile });
    return mod.exports;
  };
  return load(path.join(ROOT, relPath));
}

// 1. Vector Onboarding Scenes: all 6 scenes in zh & en, zero periods, zero MP4/WebP, < 80 KB budget
{
  const scenesMod = loadTsModule('src/ui/onboardingScenes.ts');
  const ids = ['workspace', 'ai', 'sync', 'tables', 'beamer', 'focus'];
  for (const id of ids) {
    for (const lang of ['zh', 'en']) {
      const html = scenesMod.renderOnboardingSceneSvg(id, lang);
      assert.ok(html.includes('<svg') && html.includes('ob-svg-scene') && html.includes('viewBox="0 0 1120 630"'), `${id}/${lang} must emit valid 1120x630 vector SVG`);
      assert.ok(!html.includes('。'), `${id}/${lang} SVG must have zero Chinese periods`);
      assert.ok(!/\.mp4|\.webp|<video/i.test(html), `${id}/${lang} must contain zero raster/video references`);
    }
    const zh = scenesMod.renderOnboardingSceneSvg(id, 'zh');
    const en = scenesMod.renderOnboardingSceneSvg(id, 'en');
    assert.notEqual(zh, en, `${id} scene must dynamically localize between zh and en`);
    assert.ok(!/[\u4e00-\u9fff]/.test(en), `${id} en scene must not leak CJK text`);
  }

  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/ui/onboardingModal.ts'), 'utf8');
  assert.ok(!/\.mp4|_poster\.webp|<video/i.test(modalSrc), 'onboardingModal.ts must not reference legacy mp4/webp media');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/onboarding')), 'public/onboarding video directory must be deleted');
  assert.ok(!fs.existsSync(path.join(ROOT, 'apple/macOS/Onboarding')), 'apple/macOS/Onboarding video directory must be deleted');

  const scenesBytes = fs.statSync(path.join(ROOT, 'src/ui/onboardingScenes.ts')).size;
  assert.ok(scenesBytes < 80 * 1024, `onboardingScenes.ts must stay under 80 KB (got ${scenesBytes})`);
  console.log(`PASS [onboarding-vector] 6 scenes x 2 langs verified (${(scenesBytes / 1024).toFixed(1)} KB source, 0 MP4/WebP)`);
}

// 2. Real visual-bbox Fit Content layout math (zero blind 1.16x overshoot, centered on content midpoint)
{
  const pdfMod = loadTsModule('src/pdf/pdfViewer.ts', {
    'pdfjs-dist': { GlobalWorkerOptions: {} },
    'pdfjs-dist/build/pdf.worker.min.mjs?url': '/pdf.worker.min.mjs',
    './pdfOpticalStage': { PdfOpticalStage: class {} },
    './pdfLinkPreview': { PdfLinkHoverPopover: class {}, mountPdfLinkLayer: async () => {} },
  });
  const { computeFitContentLayout } = pdfMod;

  // Null bounds falls back safely to fitWidth (never blind 1.16x clipping!)
  const fallback = computeFitContentLayout(900, 595, 0.25, 2.8, null);
  assert.ok(Math.abs(fallback.scale - 900 / 595) < 1e-6, 'null bounds must fall back to safe fitWidth');
  assert.equal(fallback.centerRatio, 0.5);

  // Typical A4 paper with 72pt margins on both sides (content 72..523pt -> width 451pt)
  const typical = computeFitContentLayout(900, 595, 0.25, 2.8, { leftPt: 72, rightPt: 523, baseWidthPt: 595 });
  assert.ok(typical.scale > 900 / 595, 'typical margins should zoom in past fitWidth');
  assert.ok(typical.scale * (523 - 72) < 900, 'scaled content ink width must fit strictly inside viewport with breathing room');
  assert.ok(Math.abs(typical.centerRatio - 0.5) < 0.01, 'symmetric margins should center at 0.5');

  // Tight-margin document (e.g. wide table / geometry margin=15pt -> content 15..580pt = 95% width)
  const tight = computeFitContentLayout(900, 595, 0.25, 2.8, { leftPt: 15, rightPt: 580, baseWidthPt: 595 });
  assert.ok(Math.abs(tight.scale - 900 / 595) < 1e-6, 'tight-margin pages (>=94% width) must not clip');

  // Asymmetric two-sided book page (left margin 110pt, right margin 45pt -> content midpoint shifted right)
  const asym = computeFitContentLayout(800, 595, 0.25, 2.8, { leftPt: 110, rightPt: 550, baseWidthPt: 595 });
  assert.ok(asym.centerRatio > 0.54 && asym.centerRatio < 0.57, `asymmetric page midpoint expected ~0.555, got ${asym.centerRatio}`);
  assert.ok(asym.scale * (550 - 110) < 800, 'asymmetric page content width must stay strictly inside viewport');

  // Sparse cover / page-number-only page (< 22% width) must not zoom wildly
  const sparse = computeFitContentLayout(800, 595, 0.25, 2.8, { leftPt: 290, rightPt: 310, baseWidthPt: 595 });
  assert.ok(Math.abs(sparse.scale - 800 / 595) < 1e-6, 'sparse cover pages must not zoom wildly');

  console.log('PASS [pdf-fit-content] measured bbox scaling & asymmetric midpoint centering verified');
}

// 3. Toolbar button craft guard (compile stop spinner + monochrome dualPane active state)
{
  const iconsSrc = fs.readFileSync(path.join(ROOT, 'src/ui/icons.ts'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/theme.css'), 'utf8');
  assert.ok(iconsSrc.includes('compile-stop-arc') && iconsSrc.includes('dual-pane-fill'), 'icons.ts must define refined stop ring and dual-pane fill');
  assert.ok(!cssSrc.includes('background: rgba(37, 99, 235, 0.09); color: var(--accent-cool); border-radius: 8px;'), 'baby-blue boxed split button style must be removed');
  console.log('PASS [toolbar-craft] frameless compile spinner & monochrome dual-pane button verified');
}
