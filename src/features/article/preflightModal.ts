import { analyzeManuscriptPreflight, PreflightInput, PreflightIssue, PreflightReport } from './preflightAnalyzer';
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

export function openPreflightModal(opts: PreflightModalOptions): void {
  const en = opts.lang === 'en';
  let report: PreflightReport | null = null, scanVersion = -1, scanning = false;
  let activeFilter: 'all' | 'error' | 'warning' | 'info' | 'todo' = 'all';

  const { box, close } = mountModal({
    boxStyle: 'width:840px;height:590px',
    html: `<div class="wb-header"><div style="display:flex;align-items:center;gap:10px;min-width:0"><strong class="wb-header-title">${en ? 'Manuscript Check' : '稿件检查'} · ${escHtml(opts.fileName)}</strong><span class="pf-elapsed" id="pf-elapsed"></span></div><div class="wb-toolbar"><button class="btn-subtle" id="pf-fix-all" style="display:none">${en ? 'Fix All' : '全部修复'}</button><button class="btn-subtle" id="pf-rerun">${en ? 'Re-check' : '重新检查'}</button></div></div>
      <div class="pf-stats-strip" id="pf-stats-strip"></div><div class="pf-filter-bar" id="pf-filter-bar"></div>
      <div class="workbench-body pf-issue-scroll" id="pf-body"></div>
      <div class="workbench-foot" style="justify-content:flex-end"><button class="btn-subtle" id="pf-close">${en ? 'Close' : '关闭'}</button></div>`,
  });

  const elapsedEl = qs(box, '#pf-elapsed'), statsEl = qs(box, '#pf-stats-strip'), filterEl = qs(box, '#pf-filter-bar');
  const bodyEl = qs(box, '#pf-body'), fixAllBtn = qs<HTMLButtonElement>(box, '#pf-fix-all');

  const render = () => {
    if (!report) return;
    const { stats, issues, todos, elapsedMs } = report;
    elapsedEl.textContent = `${elapsedMs} ms`;
    const errN = issues.filter((i) => i.severity === 'error').length, warnN = issues.filter((i) => i.severity === 'warning').length, infoN = issues.filter((i) => i.severity === 'info').length;
    const fixable = issues.filter((i) => Boolean(i.fix));
    fixAllBtn.style.display = fixable.length ? 'inline-flex' : 'none';
    fixAllBtn.textContent = en ? `Fix All (${fixable.length})` : `全部修复 (${fixable.length})`;

    const refTotal = stats.refs + stats.citations;
    statsEl.innerHTML = [
      [stats.totalWords.toLocaleString(), en ? `Words (${stats.cjkChars} CJK / ${stats.englishWords} EN)` : `正文字词 (${stats.cjkChars} 中 / ${stats.englishWords} 英)`],
      [String(stats.equations), en ? 'Display Math' : '行间公式'],
      [String(stats.theorems), en ? 'Theorems' : '定理 / 引理'],
      [`${stats.figures} / ${stats.tables}`, en ? 'Figures / Tables' : '插图 / 表格'],
      [`${stats.labels} / ${refTotal}`, en ? 'Labels / Refs' : '标签 / 引用'],
    ].map(([v, l]) => `<div class="pf-stat-card"><span class="pf-stat-val">${v}</span><span class="pf-stat-lbl">${l}</span></div>`).join('');

    filterEl.innerHTML = (['all', 'error', 'warning', 'info', 'todo'] as const).map((id, i) => {
      const lbls = en
        ? [`All (${issues.length})`, `Errors (${errN})`, `Warnings (${warnN})`, `Info (${infoN})`, `TODO (${todos.length})`]
        : [`全部 (${issues.length})`, `错误 (${errN})`, `警告 (${warnN})`, `提示 (${infoN})`, `TODO (${todos.length})`];
      return `<button type="button" class="pf-filter-btn${activeFilter === id ? ' active' : ''}" data-f="${id}">${lbls[i]}</button>`;
    }).join('');
    filterEl.querySelectorAll<HTMLButtonElement>('.pf-filter-btn').forEach((b) => { b.onclick = () => { activeFilter = b.dataset.f as typeof activeFilter; render(); }; });

    if (activeFilter === 'todo') {
      bodyEl.innerHTML = todos.length
        ? todos.map((td) => `<div class="pf-row"><span class="pf-sev is-todo">${escHtml(td.tag)}</span><div class="pf-row-main"><div class="pf-row-title">${escHtml(td.text)}</div></div><button type="button" class="btn-subtle pf-jump-btn" data-line="${td.line}">${en ? `Line ${td.line}` : `第 ${td.line} 行`}</button></div>`).join('')
        : `<div class="pf-empty">${en ? 'No TODOs' : '暂无 TODO'}</div>`;
    } else {
      const filtered: PreflightIssue[] = activeFilter === 'all' ? issues : issues.filter((i) => i.severity === activeFilter);
      const sevLbl: Record<string, string> = en ? { error: 'Error', warning: 'Warn', info: 'Info' } : { error: '错误', warning: '警告', info: '提示' };
      bodyEl.innerHTML = filtered.length
        ? filtered.map((it) => `<div class="pf-row"><span class="pf-sev is-${it.severity}">${sevLbl[it.severity]}</span><div class="pf-row-main"><div class="pf-row-title">${escHtml(it.title)}</div><div class="pf-row-detail">${escHtml(it.detail)}</div></div><div class="pf-row-actions">${it.fix ? `<button type="button" class="btn-subtle pf-fix-one" data-id="${escHtml(it.id)}">${escHtml(it.fix.label)}</button>` : ''}<button type="button" class="btn-subtle pf-jump-btn" data-line="${it.line}">${en ? `Line ${it.line}` : `第 ${it.line} 行`}</button></div></div>`).join('')
        : `<div class="pf-empty">${issues.length === 0 ? (en ? 'No issues found' : '未发现问题') : (en ? 'No issues in this category' : '当前分类无问题')}</div>`;
      bodyEl.querySelectorAll<HTMLButtonElement>('.pf-fix-one').forEach((b) => {
        b.onclick = () => {
          if (scanning) return;
          const item = filtered.find((x) => x.id === b.dataset.id);
          if (!item?.fix) return;
          if (opts.getDocVersion() !== scanVersion) { void runScan(); return; }
          opts.onApplyFixes([{ from: item.fix.from, to: item.fix.to, replacement: item.fix.replacement, expectedOriginal: item.fix.expectedOriginal }], scanVersion);
          void runScan();
        };
      });
    }
    bodyEl.querySelectorAll<HTMLButtonElement>('.pf-jump-btn').forEach((b) => { b.onclick = () => { close(); opts.onJumpToLine(Number(b.dataset.line || '1')); }; });
  };

  const runScan = async () => {
    scanning = true; fixAllBtn.disabled = true; bodyEl.innerHTML = `<div class="pf-empty">${en ? 'Scanning…' : '正在扫描…'}</div>`;
    const startVer = opts.getDocVersion(), input = await opts.getInput();
    if (opts.getDocVersion() !== startVer) { scanning = false; void runScan(); return; }
    scanVersion = startVer; report = analyzeManuscriptPreflight(input); scanning = false; fixAllBtn.disabled = false; render();
  };

  fixAllBtn.onclick = () => {
    if (!report || scanning) return;
    if (opts.getDocVersion() !== scanVersion) { void runScan(); return; }
    const fixes = report.issues.map((i) => i.fix).filter((f): f is NonNullable<PreflightIssue['fix']> => Boolean(f)).sort((a, b) => a.from - b.from);
    const nonOverlap: { from: number; to: number; replacement: string; expectedOriginal: string }[] = [];
    let lastEnd = -1;
    for (const f of fixes) if (f.from >= lastEnd && f.to > f.from) { nonOverlap.push({ from: f.from, to: f.to, replacement: f.replacement, expectedOriginal: f.expectedOriginal }); lastEnd = f.to; }
    if (nonOverlap.length) { opts.onApplyFixes(nonOverlap, scanVersion); void runScan(); }
  };
  qs(box, '#pf-rerun').onclick = () => void runScan();
  qs(box, '#pf-close').onclick = close;
  void runScan();
}
