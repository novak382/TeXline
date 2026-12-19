import {
  analyzeManuscriptPreflight,
  PreflightCategory,
  PreflightInput,
  PreflightIssue,
  PreflightReport,
} from './preflightAnalyzer';
import { escHtml, mountModal, qs } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

export interface PreflightModalOptions {
  lang?: Lang;
  fileName: string;
  getDocVersion: () => number;
  getInput: () => Promise<PreflightInput>;
  onJumpToLine: (line: number) => void;
  onApplyFixes: (fixes: { from: number; to: number; replacement: string; expectedOriginal: string }[], expectedVersion: number) => boolean;
}

const CAT_LABELS_ZH: Record<PreflightCategory, string> = {
  ref: '引用',
  cite: '文献',
  env: '环境',
  math: '公式',
  typography: '排版',
  figure: '图片',
  log: '日志',
  draft: '草稿',
};

const CAT_LABELS_EN: Record<PreflightCategory, string> = {
  ref: 'Ref',
  cite: 'Cite',
  env: 'Env',
  math: 'Math',
  typography: 'Type',
  figure: 'Figure',
  log: 'Log',
  draft: 'Draft',
};

export function openPreflightModal(opts: PreflightModalOptions): void {
  const en = opts.lang === 'en';
  let report: PreflightReport | null = null;
  let scanVersion = -1;
  let scanning = false;
  let activeFilter: 'all' | 'error' | 'warning' | 'info' | 'todo' = 'all';

  const { box, close } = mountModal({
    boxStyle: 'width:820px;height:560px',
    html: `<div class="wb-header"><div style="display:flex;align-items:center;gap:10px;min-width:0"><strong class="wb-header-title">${en ? 'Manuscript Check' : '稿件检查'} · ${escHtml(opts.fileName)}</strong><span class="pf-readiness-badge" id="pf-readiness" hidden></span></div><div class="wb-toolbar"><button class="btn-subtle" id="pf-fix-all" style="display:none">${en ? 'Fix All' : '全部修复'}</button><button class="btn-subtle" id="pf-rerun">${en ? 'Re-check' : '重新检查'}</button></div></div>
      <div class="pf-stats-strip" id="pf-stats-strip"></div><div class="pf-filter-bar" id="pf-filter-bar"></div>
      <div class="workbench-body pf-issue-scroll" id="pf-body"></div>
      <div class="workbench-foot" style="justify-content:flex-end"><button class="btn-subtle" id="pf-close">${en ? 'Close' : '关闭'}</button></div>`,
  });

  const readinessEl = qs(box, '#pf-readiness');
  const statsEl = qs(box, '#pf-stats-strip');
  const filterEl = qs(box, '#pf-filter-bar');
  const bodyEl = qs(box, '#pf-body');
  const fixAllBtn = qs<HTMLButtonElement>(box, '#pf-fix-all');

  const jumpTo = (lineRaw: string | undefined) => {
    const ln = Math.max(1, parseInt(lineRaw || '1', 10) || 1);
    close();
    opts.onJumpToLine(ln);
  };

  const render = () => {
    if (!report) return;
    const { stats, issues, todos } = report;
    const errN = issues.filter((i) => i.severity === 'error').length;
    const warnN = issues.filter((i) => i.severity === 'warning').length;
    const infoN = issues.filter((i) => i.severity === 'info').length;
    const fixable = issues.filter((i) => Boolean(i.fix));
    fixAllBtn.style.display = fixable.length ? 'inline-flex' : 'none';
    fixAllBtn.textContent = en ? `Fix All (${fixable.length})` : `全部修复 (${fixable.length})`;

    readinessEl.hidden = false;
    readinessEl.className = `pf-readiness-badge ${errN > 0 ? 'is-blocked' : warnN > 0 ? 'is-warn' : 'is-ready'}`;
    readinessEl.textContent = errN > 0
      ? (en ? `${errN} ${errN === 1 ? 'error' : 'errors'}` : `${errN} 个错误`)
      : warnN > 0
        ? (en ? `${warnN} ${warnN === 1 ? 'warning' : 'warnings'}` : `${warnN} 个警告`)
        : (en ? 'No issues' : '无问题');

    const refTotal = stats.refs + stats.citations;
    const wordSummary = en
      ? `<strong>${stats.totalWords.toLocaleString()}</strong> words (${stats.cjkChars} CJK / ${stats.englishWords} EN)`
      : `<strong>${stats.totalWords.toLocaleString()}</strong> 字（${stats.cjkChars} 中 / ${stats.englishWords} 英）`;
    statsEl.innerHTML = [
      wordSummary,
      en ? `<strong>${stats.equations}</strong> display math` : `<strong>${stats.equations}</strong> 公式`,
      en ? `<strong>${stats.theorems}</strong> theorems` : `<strong>${stats.theorems}</strong> 定理`,
      en ? `<strong>${stats.figures}</strong> fig / <strong>${stats.tables}</strong> tab` : `<strong>${stats.figures}</strong> 图 / <strong>${stats.tables}</strong> 表`,
      en ? `<strong>${stats.labels}</strong> labels / <strong>${refTotal}</strong> refs` : `<strong>${stats.labels}</strong> 标签 / <strong>${refTotal}</strong> 引用`,
    ].map((item) => `<span class="pf-stat-item">${item}</span>`).join('');

    filterEl.innerHTML = (['all', 'error', 'warning', 'info', 'todo'] as const).map((id, i) => {
      const lbls = en
        ? [`All (${issues.length})`, `Errors (${errN})`, `Warnings (${warnN})`, `Info (${infoN})`, `TODO (${todos.length})`]
        : [`全部 (${issues.length})`, `错误 (${errN})`, `警告 (${warnN})`, `提示 (${infoN})`, `TODO (${todos.length})`];
      return `<button type="button" class="pf-filter-btn${activeFilter === id ? ' active' : ''}" data-f="${id}">${lbls[i]}</button>`;
    }).join('');
    filterEl.querySelectorAll<HTMLButtonElement>('.pf-filter-btn').forEach((b) => {
      b.onclick = () => { activeFilter = b.dataset.f as typeof activeFilter; render(); };
    });

    const catLabels = en ? CAT_LABELS_EN : CAT_LABELS_ZH;

    if (activeFilter === 'todo') {
      bodyEl.innerHTML = todos.length
        ? todos.map((td) => `<div class="pf-row is-clickable" data-line="${td.line}" tabindex="0"><span class="pf-sev is-todo">${escHtml(td.tag)}</span><div class="pf-row-main"><div class="pf-row-title">${escHtml(td.text)}</div></div><button type="button" class="btn-subtle pf-jump-btn" data-line="${td.line}">${en ? `Line ${td.line}` : `第 ${td.line} 行`}</button></div>`).join('')
        : `<div class="pf-empty">${en ? 'No TODOs' : '暂无 TODO'}</div>`;
    } else {
      const filtered: PreflightIssue[] = activeFilter === 'all' ? issues : issues.filter((i) => i.severity === activeFilter);
      const sevLbl: Record<string, string> = en ? { error: 'Error', warning: 'Warn', info: 'Info' } : { error: '错误', warning: '警告', info: '提示' };
      bodyEl.innerHTML = filtered.length
        ? filtered.map((it) => `<div class="pf-row is-clickable" data-line="${it.line}" tabindex="0"><span class="pf-sev is-${it.severity}">${sevLbl[it.severity]}</span><div class="pf-row-main"><div class="pf-row-title"><span class="pf-cat-pill" data-cat="${it.category}">${escHtml(catLabels[it.category] || it.category)}</span>${escHtml(it.title)}</div><div class="pf-row-detail">${escHtml(it.detail)}</div></div><div class="pf-row-actions">${it.fix ? `<button type="button" class="btn-subtle pf-fix-one" data-id="${escHtml(it.id)}">${escHtml(it.fix.label)}</button>` : ''}<button type="button" class="btn-subtle pf-jump-btn" data-line="${it.line}">${en ? `Line ${it.line}` : `第 ${it.line} 行`}</button></div></div>`).join('')
        : `<div class="pf-empty">${issues.length === 0 ? (en ? 'No issues found' : '未发现问题') : (en ? 'No issues in this category' : '当前分类无问题')}</div>`;
      bodyEl.querySelectorAll<HTMLButtonElement>('.pf-fix-one').forEach((b) => {
        b.onclick = (ev) => {
          ev.stopPropagation();
          if (scanning) return;
          const item = filtered.find((x) => x.id === b.dataset.id);
          if (!item?.fix) return;
          if (opts.getDocVersion() !== scanVersion) { void runScan(); return; }
          opts.onApplyFixes([{ from: item.fix.from, to: item.fix.to, replacement: item.fix.replacement, expectedOriginal: item.fix.expectedOriginal }], scanVersion);
          void runScan();
        };
      });
    }

    bodyEl.querySelectorAll<HTMLButtonElement>('.pf-jump-btn').forEach((b) => {
      b.onclick = (ev) => { ev.stopPropagation(); jumpTo(b.dataset.line); };
    });
    bodyEl.querySelectorAll<HTMLElement>('.pf-row.is-clickable').forEach((row) => {
      row.onclick = (ev) => {
        if ((ev.target as HTMLElement | null)?.closest('button')) return;
        jumpTo(row.dataset.line);
      };
      row.onkeydown = (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          jumpTo(row.dataset.line);
        }
      };
    });
  };

  const runScan = async () => {
    scanning = true;
    fixAllBtn.disabled = true;
    bodyEl.innerHTML = `<div class="pf-empty">${en ? 'Scanning…' : '正在扫描…'}</div>`;
    const startVer = opts.getDocVersion();
    const input = await opts.getInput();
    if (opts.getDocVersion() !== startVer) { scanning = false; void runScan(); return; }
    scanVersion = startVer;
    report = analyzeManuscriptPreflight(input);
    scanning = false;
    fixAllBtn.disabled = false;
    render();
  };

  fixAllBtn.onclick = () => {
    if (!report || scanning) return;
    if (opts.getDocVersion() !== scanVersion) { void runScan(); return; }
    const fixes = report.issues.map((i) => i.fix).filter((f): f is NonNullable<PreflightIssue['fix']> => Boolean(f)).sort((a, b) => a.from - b.from);
    const nonOverlap: { from: number; to: number; replacement: string; expectedOriginal: string }[] = [];
    let lastEnd = -1;
    for (const f of fixes) {
      if (f.from >= lastEnd && f.to > f.from) {
        nonOverlap.push({ from: f.from, to: f.to, replacement: f.replacement, expectedOriginal: f.expectedOriginal });
        lastEnd = f.to;
      }
    }
    if (nonOverlap.length) {
      opts.onApplyFixes(nonOverlap, scanVersion);
      void runScan();
    }
  };
  qs(box, '#pf-rerun').onclick = () => void runScan();
  qs(box, '#pf-close').onclick = close;
  void runScan();
}
