import { IS_MACOS } from '../bridge/platform';
import { nativeMode, selectNativeMode, type AppleMode } from './appearanceRuntime';
import { escHtml } from './dom';
import { Lang } from './i18n';
import { monoIcon } from './icons';
import type { WindowLayoutMode } from '../bridge/nativeBridge';

let activeOnboardingClose: (() => void) | null = null;

interface OnboardingStep {
  id: string;
  tabZh: string;
  tabEn: string;
  titleZh: string;
  titleEn: string;
  tone: 'cool' | 'ai' | 'sync' | 'craft' | 'cosmos' | 'warm' | 'setup';
  mediaStem?: string;
}

const STEPS: OnboardingStep[] = [
  {
    id: 'workspace',
    tabZh: '写作与预览',
    tabEn: 'Workspace',
    titleZh: (IS_MACOS ? '并排查看源码和 PDF，随时收起大纲' : '双窗独立，也能对称单窗'),
    titleEn: (IS_MACOS ? 'View source and PDF side by side, with or without the outline' : 'Dual windows, or twin pages'),
    tone: 'cool',
    mediaStem: 'demo_workspace',
  },
  {
    id: 'ai',
    tabZh: 'AI 助手',
    tabEn: 'AI Assistant',
    titleZh: 'AI 行内改稿，逐条审阅',
    titleEn: 'Inline AI edits, under your control',
    tone: 'ai',
    mediaStem: 'demo_ai',
  },
  {
    id: 'sync',
    tabZh: (IS_MACOS ? '外部改稿' : '云盘与协作'),
    tabEn: (IS_MACOS ? 'Changes' : 'Sync & Diff'),
    titleZh: (IS_MACOS ? '逐条核对外部改动，选择保留或还原' : '同步盘零污染，一键发布 PDF'),
    titleEn: (IS_MACOS ? 'Review external edits and keep or revert each change' : 'Clean cloud sync, one-key publish'),
    tone: 'sync',
    mediaStem: 'demo_sync',
  },
  {
    id: 'tables',
    tabZh: (IS_MACOS ? '表格' : '表格与多图'),
    tabEn: (IS_MACOS ? 'Tables' : 'Tables & Figures'),
    titleZh: (IS_MACOS ? '编辑单元格，将更改写回 LaTeX' : '表格与多图，所见即所得'),
    titleEn: (IS_MACOS ? 'Edit cells and apply the changes to LaTeX' : 'Visual tables and figures'),
    tone: 'craft',
    mediaStem: 'demo_tables',
  },
  {
    id: 'beamer',
    tabZh: '幻灯片',
    tabEn: 'Slides',
    titleZh: '按页编排 Beamer 幻灯片',
    titleEn: 'Slide-by-slide Beamer',
    tone: 'cosmos',
    mediaStem: 'demo_beamer',
  },
  {
    id: 'focus',
    tabZh: '专注与扩展',
    tabEn: 'Focus & More',
    titleZh: (IS_MACOS ? '按 ⇧⌘F 进入专注模式，扩展按需开启' : 'F11 专注写作，扩展按需开启'),
    titleEn: (IS_MACOS ? 'Press ⇧⌘F to focus and choose extensions in Settings' : 'F11 focus mode, extensions on demand'),
    tone: 'warm',
    mediaStem: 'demo_focus',
  },
  {
    id: 'setup',
    tabZh: '快速开始',
    tabEn: 'Get Started',
    titleZh: '',
    titleEn: '',
    tone: 'setup',
  },
];

export interface OnboardingModalOptions {
  lang: Lang;
  layoutMode: WindowLayoutMode;
  darkTheme: boolean;
  onChangeLang: (lang: Lang) => void;
  onSelectLayout?: (mode: WindowLayoutMode) => void | Promise<void>;
  onSelectDarkTheme?: (dark: boolean) => void;
  detectReadyTools?: () => Promise<string[]>;
  onComplete: () => void;
}

const CHECK_SVG = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2 4.9 8.6 9.6 3.5"/></svg>`;
const ARROW_SVG = `<svg class="ob-arrow" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h8"/><path d="M7.6 3.5 11.1 7l-3.5 3.5"/></svg>`;

function buildSetupStageHtml(en: boolean, layout: WindowLayoutMode, dark: boolean, tools: string[], appearance?: AppleMode): string {
  const dualActive = layout !== 'single';
  const readyLine = tools.length
    ? `<div class="ob-env-strip" id="ob-env-strip"><span class="ob-env-label">${en ? (IS_MACOS ? 'Ready on this Mac' : 'Ready on this PC') : '本机已就绪'}</span>${tools.map((t) => `<span class="ob-env-chip">${escHtml(t)}</span>`).join('')}</div>`
    : `<div class="ob-env-strip is-empty" id="ob-env-strip"></div>`;

  return `<div class="ob-setup-grid">
    <section class="ob-setup-col">
      <div class="ob-setup-heading">${en ? 'Window Layout' : '窗口布局'}</div>
      <div class="ob-choice-row">
        <button type="button" class="ob-choice-card${dualActive ? ' active' : ''}" data-ob-layout="dual" aria-pressed="${dualActive}">
          <span class="ob-choice-check">${CHECK_SVG}</span>
          <div class="ob-wire ob-wire-dual" aria-hidden="true">
            <div class="ob-w-win ob-w-ed"><i class="ob-w-bar"></i><i class="ob-w-ln w72"></i><i class="ob-w-ln w54 accent"></i><i class="ob-w-ln w80"></i><i class="ob-w-ln w42"></i></div>
            <div class="ob-w-win ob-w-pdf"><i class="ob-w-bar"></i><i class="ob-w-pg-t"></i><i class="ob-w-pg-l"></i><i class="ob-w-pg-eq"></i><i class="ob-w-pg-l short"></i></div>
          </div>
          <span class="ob-choice-name">${en ? 'Dual Windows' : '双窗独立'}</span>
        </button>
        <button type="button" class="ob-choice-card${!dualActive ? ' active' : ''}" data-ob-layout="single" aria-pressed="${!dualActive}">
          <span class="ob-choice-check">${CHECK_SVG}</span>
          <div class="ob-wire ob-wire-single" aria-hidden="true">
            <div class="ob-w-frame">
              <i class="ob-w-bar"></i>
              <div class="ob-w-split">
                <div class="ob-w-folio"><i class="ob-w-ln w72"></i><i class="ob-w-ln w54 accent"></i><i class="ob-w-ln w80"></i><i class="ob-w-ln w46"></i></div>
                <div class="ob-w-folio ob-w-folio-pdf"><i class="ob-w-pg-t"></i><i class="ob-w-pg-l"></i><i class="ob-w-pg-eq"></i><i class="ob-w-dock"></i></div>
              </div>
            </div>
          </div>
          <span class="ob-choice-name">${en ? 'Single Window' : '单窗分栏'}</span>
        </button>
      </div>
    </section>
    <section class="ob-setup-col">
      <div class="ob-setup-heading">${en ? 'Appearance' : '界面外观'}</div>
      ${appearance ? `<div class="ob-choice-row ob-apple-appearance">${(['system','light','dark'] as const).map(mode =>
        `<button type="button" class="ob-choice-card${appearance === mode ? ' active' : ''}" data-ob-theme="${mode}" aria-pressed="${appearance === mode}">
          <div class="ob-wire ob-wire-theme is-${mode}" aria-hidden="true"><div class="ob-t-sb"><i class="ob-t-item active"></i><i class="ob-t-item"></i></div>
          <div class="ob-t-ed"><i class="ob-w-ln w66"></i><i class="ob-w-ln w84 accent"></i></div></div>
          <span class="ob-choice-name">${mode === 'system' ? (en ? 'System' : '跟随系统') : mode === 'dark' ? (en ? 'Dark' : '深色') : (en ? 'Light' : '浅色')}</span>
        </button>`).join('')}</div>` : `<div class="ob-choice-row">
        <button type="button" class="ob-choice-card${!dark ? ' active' : ''}" data-ob-theme="light" aria-pressed="${!dark}">
          <span class="ob-choice-check">${CHECK_SVG}</span>
          <div class="ob-wire ob-wire-theme is-light" aria-hidden="true">
            <div class="ob-t-sb"><i class="ob-t-item active"></i><i class="ob-t-item"></i><i class="ob-t-item"></i></div>
            <div class="ob-t-ed"><i class="ob-w-ln w66"></i><i class="ob-w-ln w84 accent"></i><i class="ob-w-ln w54"></i><i class="ob-w-ln w76"></i></div>
          </div>
          <span class="ob-choice-name">${en ? 'Light' : '冷白极简'}</span>
        </button>
        <button type="button" class="ob-choice-card${dark ? ' active' : ''}" data-ob-theme="dark" aria-pressed="${dark}">
          <span class="ob-choice-check">${CHECK_SVG}</span>
          <div class="ob-wire ob-wire-theme is-dark" aria-hidden="true">
            <div class="ob-t-sb"><i class="ob-t-item active"></i><i class="ob-t-item"></i><i class="ob-t-item"></i></div>
            <div class="ob-t-ed"><i class="ob-w-ln w66"></i><i class="ob-w-ln w84 accent"></i><i class="ob-w-ln w54"></i><i class="ob-w-ln w76"></i></div>
          </div>
          <span class="ob-choice-name">${en ? 'Dark' : '冷调暗色'}</span>
        </button>
      </div>`}
    </section>
  </div>${readyLine}`;
}

export function openOnboardingModal(opts: OnboardingModalOptions): { close: () => void; setStep: (i: number) => void } {
  activeOnboardingClose?.();
  document.getElementById('onboarding-backdrop')?.remove();
  let lang: Lang = opts.lang;
  let layoutMode: WindowLayoutMode = opts.layoutMode === 'single' ? 'single' : 'dual';
  let darkTheme = Boolean(opts.darkTheme);
  let appearance = nativeMode();
  let readyTools: string[] = [];
  let stepIdx = 0;
  let closed = false;
  let copyTimer = 0;

  const backdrop = document.createElement('div');
  backdrop.id = 'onboarding-backdrop';
  backdrop.className = 'modal-backdrop visible ob-entering';
  backdrop.innerHTML = `<div class="workbench-box onboarding-box" role="dialog" aria-modal="true" aria-label="TeXline">
    <header class="ob-head">
      <div class="ob-tabs-track" id="ob-tabs-track">
        <div class="ob-tab-thumb" id="ob-tab-thumb" aria-hidden="true"></div>
        <div class="ob-tabs" id="ob-tabs" role="tablist"></div>
      </div>
      <div class="ob-head-right">
        <div class="ob-lang-seg" id="ob-lang-seg" role="group" aria-label="Language">
          <div class="ob-lang-thumb" id="ob-lang-thumb" aria-hidden="true"></div>
          <button type="button" class="ob-lang-btn" data-lang="zh">中文</button>
          <button type="button" class="ob-lang-btn" data-lang="en">EN</button>
        </div>
        <button type="button" class="tb-btn icon-only ob-close-btn" id="ob-close" aria-label="Close">${monoIcon('close')}</button>
      </div>
    </header>
    <div class="ob-stage" id="ob-stage" data-tone="cool">
      <div class="ob-media-layer active" id="ob-layer-a"><video class="ob-img active" id="ob-img-a" autoplay loop muted playsinline preload="auto"></video></div>
      <div class="ob-media-layer" id="ob-layer-b"><video class="ob-img" id="ob-img-b" autoplay loop muted playsinline preload="auto"></video></div>
      <div class="ob-setup-stage" id="ob-setup-stage" aria-hidden="true"></div>
    </div>
    <div class="ob-copy is-compact" id="ob-copy"><h2 class="ob-title" id="ob-title"></h2></div>
    <footer class="ob-foot">
      <button type="button" class="btn-subtle ob-skip" id="ob-skip"></button>
      <div class="ob-dots" id="ob-dots" aria-hidden="true"></div>
      <div class="ob-nav">
        <button type="button" class="btn-subtle" id="ob-back"></button>
        <button type="button" class="btn-primary" id="ob-next"><span id="ob-next-lbl"></span>${ARROW_SVG}</button>
      </div>
    </footer>
  </div>`;
  document.body.appendChild(backdrop);
  window.requestAnimationFrame(() => backdrop.classList.remove('ob-entering'));

  const $ = <T extends HTMLElement>(s: string) => backdrop.querySelector<T>(s)!;
  const tabsTrack = $('#ob-tabs-track');
  const tabThumb = $('#ob-tab-thumb');
  const tabsEl = $('#ob-tabs');
  const langSeg = $('#ob-lang-seg');
  const langThumb = $('#ob-lang-thumb');
  const stageEl = $('#ob-stage');
  const setupStageEl = $('#ob-setup-stage');
  const copyEl = $('#ob-copy');
  const titleEl = $('#ob-title');
  const skipBtn = $<HTMLButtonElement>('#ob-skip');
  const dotsEl = $('#ob-dots');
  const backBtn = $<HTMLButtonElement>('#ob-back');
  const nextBtn = $<HTMLButtonElement>('#ob-next');
  const nextLbl = $('#ob-next-lbl');
  const langBtns = Array.from(backdrop.querySelectorAll<HTMLButtonElement>('.ob-lang-btn'));

  let activeLayer = $('#ob-layer-a');
  let standbyLayer = $('#ob-layer-b');
  let activeVid = $<HTMLVideoElement>('#ob-img-a');
  let standbyVid = $<HTMLVideoElement>('#ob-img-b');

  const preloadMediaForLang = (l: Lang) => {
    for (const s of STEPS) {
      if (!s.mediaStem) continue;
      const pre = new Image();
      pre.decoding = 'async';
      pre.src = `./onboarding/${s.mediaStem}_${l}_poster.webp`;
    }
  };

  const loadVideo = (vid: HTMLVideoElement, stem: string, l: Lang) => {
    const src = `./onboarding/${stem}_${l}.mp4`;
    const poster = `./onboarding/${stem}_${l}_poster.webp`;
    vid.muted = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.poster = poster;
    // The standard portable ZIP includes full-size local posters only.
    if (document.documentElement.dataset.onboarding === 'posters') {
      vid.dataset.src = poster;
      return;
    }
    if (vid.dataset.src !== src) {
      vid.dataset.src = src;
      vid.src = src;
      vid.load();
    } else {
      try { vid.currentTime = 0; } catch { /* ignore */ }
    }
    const prefersReducedMotion = document.documentElement.classList.contains('reduce-motion')
      || Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    if (!prefersReducedMotion) {
      void vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  };

  const pauseVideo = (vid: HTMLVideoElement) => {
    try { vid.pause(); } catch { /* ignore */ }
  };

  const positionThumbs = (instant = false) => {
    const activeTab = tabsEl.querySelector<HTMLButtonElement>('.ob-tab-btn.active');
    if (activeTab) {
      if (instant) tabThumb.style.transition = 'none';
      const x = activeTab.offsetLeft;
      const w = activeTab.offsetWidth;
      tabThumb.style.width = `${w}px`;
      tabThumb.style.transform = `translate3d(${x}px, 0, 0)`;
      tabThumb.style.opacity = '1';
      if (instant) { void tabThumb.offsetWidth; tabThumb.style.transition = ''; }
      if (activeTab.scrollIntoView) activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const activeLang = langSeg.querySelector<HTMLButtonElement>('.ob-lang-btn.active');
    if (activeLang) {
      if (instant) langThumb.style.transition = 'none';
      langThumb.style.width = `${activeLang.offsetWidth}px`;
      langThumb.style.transform = `translate3d(${activeLang.offsetLeft}px, 0, 0)`;
      if (instant) { void langThumb.offsetWidth; langThumb.style.transition = ''; }
    }
  };

  const renderSetupStage = () => {
    const en = lang === 'en';
    setupStageEl.innerHTML = buildSetupStageHtml(en, layoutMode, darkTheme, readyTools, appearance);
    setupStageEl.querySelectorAll<HTMLButtonElement>('[data-ob-layout]').forEach((btn) => {
      btn.onclick = () => {
        const nextMode: WindowLayoutMode = btn.dataset.obLayout === 'single' ? 'single' : 'dual';
        if (nextMode === layoutMode) return;
        layoutMode = nextMode;
        renderSetupStage();
        void opts.onSelectLayout?.(nextMode);
      };
    });
    setupStageEl.querySelectorAll<HTMLButtonElement>('[data-ob-theme]').forEach((btn) => {
      btn.onclick = () => {
        if (appearance) {
          appearance = btn.dataset.obTheme as AppleMode;
          selectNativeMode(appearance);
          renderSetupStage();
          return;
        }
        const nextDark = btn.dataset.obTheme === 'dark';
        if (nextDark === darkTheme) return;
        darkTheme = nextDark;
        renderSetupStage();
        opts.onSelectDarkTheme?.(nextDark);
      };
    });
  };

  const buildTabsAndDots = () => {
    const en = lang === 'en';
    tabsEl.innerHTML = '';
    dotsEl.innerHTML = '';
    STEPS.forEach((step, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.className = `ob-tab-btn${i === stepIdx ? ' active' : ''}`;
      btn.setAttribute('aria-selected', String(i === stepIdx));
      btn.textContent = en ? step.tabEn : step.tabZh;
      btn.onclick = () => goTo(i);
      tabsEl.appendChild(btn);

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `ob-dot${i === stepIdx ? ' active' : ''}`;
      dot.setAttribute('aria-label', en ? step.tabEn : step.tabZh);
      dot.onclick = () => goTo(i);
      dotsEl.appendChild(dot);
    });
  };

  const syncTabsAndDots = (instant = false) => {
    const tabBtns = tabsEl.querySelectorAll<HTMLButtonElement>('.ob-tab-btn');
    const dotBtns = dotsEl.querySelectorAll<HTMLButtonElement>('.ob-dot');
    tabBtns.forEach((b, i) => { b.classList.toggle('active', i === stepIdx); b.setAttribute('aria-selected', String(i === stepIdx)); });
    dotBtns.forEach((d, i) => d.classList.toggle('active', i === stepIdx));
    langBtns.forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
    window.requestAnimationFrame(() => positionThumbs(instant));
  };

  const render = (instant = true, dir: 1 | -1 | 0 = 0) => {
    const step = STEPS[stepIdx];
    const en = lang === 'en';
    const isSetup = !step.mediaStem;
    const isLast = stepIdx === STEPS.length - 1;

    stageEl.dataset.tone = step.tone;
    stageEl.classList.toggle('is-warm', step.tone === 'warm');
    stageEl.classList.toggle('is-setup', isSetup);

    if (isSetup) {
      renderSetupStage();
      pauseVideo(activeVid);
      pauseVideo(standbyVid);
      activeLayer.classList.remove('active', 'enter-next', 'enter-prev', 'exit-next', 'exit-prev');
      standbyLayer.classList.remove('active', 'enter-next', 'enter-prev', 'exit-next', 'exit-prev');
      activeVid.classList.remove('active');
      standbyVid.classList.remove('active');
      setupStageEl.setAttribute('aria-hidden', 'false');
      setupStageEl.classList.remove('dir-next', 'dir-prev');
      if (!instant && dir !== 0) {
        setupStageEl.classList.add(dir > 0 ? 'dir-next' : 'dir-prev');
        void setupStageEl.offsetWidth;
      }
      setupStageEl.classList.add('visible');
    } else {
      setupStageEl.classList.remove('visible', 'dir-next', 'dir-prev');
      setupStageEl.setAttribute('aria-hidden', 'true');
      const stem = step.mediaStem!;

      if (instant || !activeVid.dataset.src) {
        pauseVideo(standbyVid);
        activeLayer.classList.remove('enter-next', 'enter-prev', 'exit-next', 'exit-prev');
        standbyLayer.classList.remove('active', 'enter-next', 'enter-prev', 'exit-next', 'exit-prev');
        loadVideo(activeVid, stem, lang);
        activeLayer.classList.add('active');
        activeVid.classList.add('active');
        standbyVid.classList.remove('active');
      } else {
        const enterCls = dir < 0 ? 'enter-prev' : 'enter-next';
        const exitCls = dir < 0 ? 'exit-prev' : 'exit-next';
        standbyLayer.classList.remove('active', 'enter-next', 'enter-prev', 'exit-next', 'exit-prev');
        loadVideo(standbyVid, stem, lang);
        standbyLayer.classList.add(enterCls);
        void standbyLayer.offsetWidth;
        standbyLayer.classList.remove(enterCls);
        standbyLayer.classList.add('active');
        standbyVid.classList.add('active');

        pauseVideo(activeVid);
        activeLayer.classList.remove('active', 'enter-next', 'enter-prev');
        activeLayer.classList.add(exitCls);
        activeVid.classList.remove('active');

        [activeLayer, standbyLayer] = [standbyLayer, activeLayer];
        [activeVid, standbyVid] = [standbyVid, activeVid];
      }
    }

    const titleTxt = en ? step.titleEn : step.titleZh;
    titleEl.textContent = titleTxt;
    copyEl.style.display = titleTxt ? '' : 'none';
    copyEl.classList.add('is-compact');
    if (!instant && titleTxt) {
      copyEl.classList.remove('ob-copy-anim');
      void copyEl.offsetWidth;
      copyEl.classList.add('ob-copy-anim');
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => copyEl.classList.remove('ob-copy-anim'), 320);
    }

    skipBtn.textContent = en ? 'Skip' : '跳过';
    backBtn.textContent = en ? 'Back' : '上一步';
    backBtn.style.visibility = stepIdx === 0 ? 'hidden' : 'visible';
    nextLbl.textContent = isLast ? (en ? 'Start Writing' : '开始写作') : (en ? 'Continue' : '下一步');
    nextBtn.classList.toggle('is-finish', isLast);
    syncTabsAndDots(instant);
  };

  const goTo = (nextIdx: number, instant = false) => {
    const clamped = Math.max(0, Math.min(STEPS.length - 1, nextIdx));
    if (clamped === stepIdx && !instant) return;
    const dir: 1 | -1 | 0 = clamped > stepIdx ? 1 : clamped < stepIdx ? -1 : 0;
    stepIdx = clamped;
    render(instant, dir);
  };

  const finish = (notifyComplete = true) => {
    if (closed) return;
    closed = true;
    if (activeOnboardingClose === cancelActive) activeOnboardingClose = null;
    pauseVideo(activeVid);
    pauseVideo(standbyVid);
    window.clearTimeout(copyTimer);
    window.removeEventListener('keydown', onKey, true);
    ro?.disconnect();
    backdrop.classList.add('ob-leaving');
    window.setTimeout(() => { backdrop.remove(); }, 180);
    if (notifyComplete) opts.onComplete();
  };
  const cancelActive = () => finish(false);
  activeOnboardingClose = cancelActive;

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); ev.stopPropagation(); if (stepIdx < STEPS.length - 1) goTo(stepIdx + 1); else finish(); }
    else if (ev.key === 'ArrowLeft' && stepIdx > 0) { ev.preventDefault(); ev.stopPropagation(); goTo(stepIdx - 1); }
    else if (ev.key === 'Enter' && !(ev.target instanceof HTMLButtonElement)) {
      ev.preventDefault(); ev.stopPropagation();
      if (stepIdx < STEPS.length - 1) goTo(stepIdx + 1);
      else finish();
    }
  };

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => positionThumbs(true)) : null;
  ro?.observe(tabsTrack);

  window.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) finish(); });
  $('#ob-close').onclick = () => finish();
  skipBtn.onclick = () => finish();
  backBtn.onclick = () => { if (stepIdx > 0) goTo(stepIdx - 1); };
  nextBtn.onclick = () => { if (stepIdx < STEPS.length - 1) goTo(stepIdx + 1); else finish(); };
  langBtns.forEach((b) => {
    b.onclick = () => {
      const nl: Lang = b.dataset.lang === 'en' ? 'en' : 'zh';
      if (nl !== lang) {
        lang = nl;
        opts.onChangeLang(nl);
        buildTabsAndDots();
        preloadMediaForLang(nl);
        render(true, 0);
      }
    };
  });

  buildTabsAndDots();
  preloadMediaForLang(lang);
  render(true, 0);

  if (opts.detectReadyTools) {
    void opts.detectReadyTools().then((tools) => {
      if (closed || !Array.isArray(tools) || !tools.length) return;
      readyTools = tools;
      if (stepIdx === STEPS.length - 1) renderSetupStage();
    }).catch(() => {});
  }

  return {
    close: () => finish(),
    setStep: (i: number) => goTo(i, true),
  };
}
