import { Lang } from './i18n';
import { monoIcon } from './icons';

const SLIDES: [string, string, string, string, string, string, string, boolean?][] = [
  ['beamer', 'Beamer', 'Beamer', '按页管理 Beamer 幻灯片', 'Manage Beamer decks slide by slide', '大纲排序、单页源码与右侧实时预览，支持逐步显示与讲者备注', 'Outline sorting, single-slide editing, overlays, and speaker notes.', false],
  ['visual', '表格与多图', 'Tables & Figures', '可视化编辑表格、多图与公式', 'Visual tables, figures, and equations', '直接解析已有环境，粘贴 Excel 生成三线表，应用后一步撤销', 'Parse existing blocks in place, paste spreadsheets to booktabs, undo in one step.', false],
  ['math', '双窗与同步', 'Dual Window', '源码与独立 PDF 双向定位', 'Bidirectional SyncTeX and vector loupe', "底部固定查阅定理，Ctrl+' 双向跳转，按住 Alt 使用 2.5× 放大镜", "Pin theorem excerpts below, sync with Ctrl+', and hold Alt for a 2.5× loupe.", false],
  ['focus', '专注模式', 'Focus Mode', '按 F11 进入无干扰写作', 'Distraction-free writing with F11', '收起全部侧栏与工具栏，仅保留单节或全文纸面', 'Clear every panel into a calm page with optional section isolation.', true],
  ['collab', '审阅与对比', 'Review & Diff', '外部更改感知与修订对比', 'Track changes and revision diffs', '逐块合并外部修改，内置行内审阅、历史快照与 latexdiff 对比', 'Review external updates hunk by hunk with inline suggestions and latexdiff.', false],
];
const HERO_STEM: Record<string, string> = { beamer: 'astro', visual: 'arch', math: 'math', focus: 'hum', collab: 'flow' };

export interface OnboardingModalOptions { lang: Lang; onChangeLang: (lang: Lang) => void; onComplete: () => void; }

export function openOnboardingModal(opts: OnboardingModalOptions): { close: () => void; setStep: (i: number) => void } {
  document.getElementById('onboarding-backdrop')?.remove();
  let lang: Lang = opts.lang, stepIdx = 0, closed = false;
  const backdrop = document.createElement('div');
  backdrop.id = 'onboarding-backdrop'; backdrop.className = 'modal-backdrop visible';
  backdrop.innerHTML = `<div class="workbench-box onboarding-box" role="dialog" aria-modal="true" aria-label="TeXline">
    <header class="ob-head"><div class="ob-tabs" id="ob-tabs" role="tablist"></div><div class="ob-head-right"><div class="ob-lang-seg" role="group" aria-label="Language"><button type="button" class="ob-lang-btn" data-lang="zh">中文</button><button type="button" class="ob-lang-btn" data-lang="en">EN</button></div><button type="button" class="tb-btn icon-only" id="ob-close" aria-label="Close">${monoIcon('close')}</button></div></header>
    <div class="ob-stage" id="ob-stage"><img class="ob-img active" id="ob-img-a" alt="" draggable="false" /><img class="ob-img" id="ob-img-b" alt="" draggable="false" /></div>
    <div class="ob-copy"><h2 class="ob-title" id="ob-title"></h2><p class="ob-body" id="ob-body"></p></div>
    <footer class="ob-foot"><button type="button" class="btn-subtle ob-skip" id="ob-skip"></button><div class="ob-dots" id="ob-dots" aria-hidden="true"></div><div class="ob-nav"><button type="button" class="btn-subtle" id="ob-back"></button><button type="button" class="btn-primary" id="ob-next"></button></div></footer>
  </div>`;
  document.body.appendChild(backdrop);

  const $ = <T extends HTMLElement>(s: string) => backdrop.querySelector<T>(s)!;
  const tabsEl = $('#ob-tabs'), stageEl = $('#ob-stage'), titleEl = $('#ob-title'), bodyEl = $('#ob-body');
  const skipBtn = $<HTMLButtonElement>('#ob-skip'), dotsEl = $('#ob-dots'), backBtn = $<HTMLButtonElement>('#ob-back'), nextBtn = $<HTMLButtonElement>('#ob-next');
  const langBtns = Array.from(backdrop.querySelectorAll<HTMLButtonElement>('.ob-lang-btn'));
  let activeImg = $<HTMLImageElement>('#ob-img-a'), standbyImg = $<HTMLImageElement>('#ob-img-b');

  const render = (instant = true) => {
    const [id, , , tZh, tEn, bZh, bEn, warm] = SLIDES[stepIdx], en = lang === 'en';
    const src = `./onboarding/hero_${HERO_STEM[id]}_${lang}.webp`;
    stageEl.classList.toggle('is-warm', Boolean(warm));
    if (instant || !activeImg.getAttribute('src')) { activeImg.src = src; activeImg.classList.add('active'); standbyImg.classList.remove('active'); }
    else if (activeImg.getAttribute('src') !== src) {
      standbyImg.src = src; standbyImg.classList.add('active'); activeImg.classList.remove('active');
      [activeImg, standbyImg] = [standbyImg, activeImg];
    }
    titleEl.textContent = en ? tEn : tZh; bodyEl.textContent = en ? bEn : bZh;
    skipBtn.textContent = en ? 'Skip' : '跳过'; backBtn.textContent = en ? 'Back' : '上一项';
    backBtn.style.visibility = stepIdx === 0 ? 'hidden' : 'visible';
    nextBtn.textContent = stepIdx === SLIDES.length - 1 ? (en ? 'Start Writing' : '开始写作') : (en ? 'Continue' : '下一项');
    langBtns.forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
    tabsEl.innerHTML = ''; dotsEl.innerHTML = '';
    SLIDES.forEach((item, i) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.role = 'tab'; btn.className = `ob-tab-btn${i === stepIdx ? ' active' : ''}`;
      btn.setAttribute('aria-selected', String(i === stepIdx)); btn.textContent = en ? item[2] : item[1];
      btn.onclick = () => { if (i !== stepIdx) { stepIdx = i; render(false); } };
      tabsEl.appendChild(btn);
      const dot = document.createElement('button');
      dot.type = 'button'; dot.className = `ob-dot${i === stepIdx ? ' active' : ''}`;
      dot.onclick = () => { if (i !== stepIdx) { stepIdx = i; render(false); } };
      dotsEl.appendChild(dot);
    });
  };

  const finish = () => { if (closed) return; closed = true; window.removeEventListener('keydown', onKey, true); backdrop.remove(); opts.onComplete(); };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); ev.stopPropagation(); if (stepIdx < SLIDES.length - 1) { stepIdx++; render(false); } else finish(); }
    else if (ev.key === 'ArrowLeft' && stepIdx > 0) { ev.preventDefault(); ev.stopPropagation(); stepIdx--; render(false); }
  };

  window.addEventListener('keydown', onKey, true);
  backdrop.addEventListener('mousedown', (ev) => { if (ev.target === backdrop) finish(); });
  $('#ob-close').onclick = finish; skipBtn.onclick = finish;
  backBtn.onclick = () => { if (stepIdx > 0) { stepIdx--; render(false); } };
  nextBtn.onclick = () => { if (stepIdx < SLIDES.length - 1) { stepIdx++; render(false); } else finish(); };
  langBtns.forEach((b) => { b.onclick = () => { const nl: Lang = b.dataset.lang === 'en' ? 'en' : 'zh'; if (nl !== lang) { lang = nl; opts.onChangeLang(nl); render(true); } }; });

  render(true);
  return { close: finish, setStep: (i: number) => { stepIdx = Math.max(0, Math.min(SLIDES.length - 1, i)); render(true); } };
}
