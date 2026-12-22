import {
  analyzeManuscriptPreflight,
  PreflightCategory,
  PreflightInput,
  PreflightIssue,
  PreflightReport,
} from './preflightAnalyzer';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { type Lang, type MessageKey, tr } from '../../ui/i18n';

export interface PreflightModalOptions {
  lang?: Lang;
  fileName: string;
  getDocVersion: () => number;
  getInput: () => Promise<PreflightInput>;
  onJumpToLine: (line: number) => void;
  onApplyFixes: (fixes: { from: number; to: number; replacement: string; expectedOriginal: string }[], expectedVersion: number) => boolean;
}

const CAT_LABEL_KEYS: Record<PreflightCategory, MessageKey> = {
  ref: 'preflight.catRef',
  cite: 'preflight.catCite',
  env: 'preflight.catEnv',
  math: 'preflight.catMath',
  typography: 'preflight.catTypography',
  figure: 'preflight.catFigure',
  log: 'preflight.catLog',
  draft: 'preflight.catDraft',
};

export function openPreflightModal(opts: PreflightModalOptions): void {
  const en = opts.lang === 'en';
  let report: PreflightReport | null = null;
  let scanVersion = -1;
  let scanning = false;
  let activeFilter: 'all' | 'error' | 'warning' | 'info' | 'todo' = 'all';

  const { box, close } = mountModal({
    boxStyle: 'width:820px;height:560px',
    html: `<div class="wb-header"><div style="display:flex;align-items:center;gap:10px;min-width:0"><strong class="wb-header-title">${tr(en ? 'en' : 'zh', 'preflight.manuscriptCheck')} · ${escHtml(opts.fileName)}</strong><span class="pf-readiness-badge" id="pf-readiness" hidden></span></div><div class="wb-toolbar"><button class="btn-subtle" id="pf-fix-all" style="display:none">${tr(en ? 'en' : 'zh', 'preflight.fixAll')}</button><button class="btn-subtle" id="pf-rerun">${tr(en ? 'en' : 'zh', 'preflight.reCheck')}</button></div></div>
      <div class="pf-stats-strip" id="pf-stats-strip"></div><div class="pf-filter-bar" id="pf-filter-bar"></div>
      <div class="workbench-body pf-issue-scroll" id="pf-body"></div>
      <div class="workbench-foot" style="justify-content:flex-end"><button class="btn-subtle" id="pf-close">${tr(en ? 'en' : 'zh', 'diagClose')}</button></div>`,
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
    fixAllBtn.textContent = tr(en ? 'en' : 'zh', 'preflight.fixAll2', { count: fixable.length });

    readinessEl.hidden = false;
    readinessEl.className = `pf-readiness-badge ${errN > 0 ? 'is-blocked' : warnN > 0 ? 'is-warn' : 'is-ready'}`;
    const lang: Lang = en ? 'en' : 'zh';
    readinessEl.textContent = errN > 0
      ? tr(lang, errN === 1 ? 'preflight.badgeErrOne' : 'preflight.badgeErrMany', { count: errN })
      : warnN > 0
        ? tr(lang, warnN === 1 ? 'preflight.badgeWarnOne' : 'preflight.badgeWarnMany', { count: warnN })
        : tr(lang, 'preflight.noIssues');

    const refTotal = stats.refs + stats.citations;
    const wordSummary = tr(en ? 'en' : 'zh', 'preflight.strongStrongWordsCjk', { v0: stats.totalWords.toLocaleString(), cjkChars: stats.cjkChars, englishWords: stats.englishWords });
    statsEl.innerHTML = [
      wordSummary,
      tr(en ? 'en' : 'zh', 'preflight.strongStrongDisplayMath', { equations: stats.equations }),
      tr(en ? 'en' : 'zh', 'preflight.strongStrongTheorems', { theorems: stats.theorems }),
      tr(en ? 'en' : 'zh', 'preflight.strongStrongFigStrong', { figures: stats.figures, tables: stats.tables }),
      tr(en ? 'en' : 'zh', 'preflight.strongStrongLabelsStrong', { labels: stats.labels, refTotal }),
    ].map((item) => `<span class="pf-stat-item">${item}</span>`).join('');

    const filterLabels = [
      tr(lang, 'preflight.filterAll', { count: issues.length }),
      tr(lang, 'preflight.filterErrors', { count: errN }),
      tr(lang, 'preflight.filterWarnings', { count: warnN }),
      tr(lang, 'preflight.filterInfo', { count: infoN }),
      tr(lang, 'preflight.filterTodo', { count: todos.length }),
    ];
    filterEl.innerHTML = (['all', 'error', 'warning', 'info', 'todo'] as const).map((id, i) =>
      `<button type="button" class="pf-filter-btn${activeFilter === id ? ' active' : ''}" data-f="${id}">${filterLabels[i]}</button>`).join('');
    filterEl.querySelectorAll<HTMLButtonElement>('.pf-filter-btn').forEach((b) => {
      b.onclick = () => { activeFilter = b.dataset.f as typeof activeFilter; render(); };
    });

    if (activeFilter === 'todo') {
      bodyEl.innerHTML = todos.length
        ? todos.map((td) => `<div class="pf-row is-clickable" data-line="${td.line}" tabindex="0"><span class="pf-sev is-todo">${escHtml(td.tag)}</span><div class="pf-row-main"><div class="pf-row-title">${escHtml(td.text)}</div></div><button type="button" class="btn-subtle pf-jump-btn" data-line="${td.line}">${tr(lang, 'preflight.line', { line: td.line })}</button></div>`).join('')
        : `<div class="pf-empty">${tr(lang, 'preflight.noTodos')}</div>`;
    } else {
      const filtered: PreflightIssue[] = activeFilter === 'all' ? issues : issues.filter((i) => i.severity === activeFilter);
      const sevLbl: Record<string, string> = {
        error: tr(lang, 'preflight.sevError'),
        warning: tr(lang, 'preflight.sevWarning'),
        info: tr(lang, 'preflight.sevInfo'),
      };
      bodyEl.innerHTML = filtered.length
        ? filtered.map((it) => `<div class="pf-row is-clickable" data-line="${it.line}" tabindex="0"><span class="pf-sev is-${it.severity}">${sevLbl[it.severity]}</span><div class="pf-row-main"><div class="pf-row-title"><span class="pf-cat-pill" data-cat="${it.category}">${escHtml(CAT_LABEL_KEYS[it.category] ? tr(lang, CAT_LABEL_KEYS[it.category]) : it.category)}</span>${escHtml(it.title)}</div><div class="pf-row-detail">${escHtml(it.detail)}</div></div><div class="pf-row-actions">${it.fix ? `<button type="button" class="btn-subtle pf-fix-one" data-id="${escHtml(it.id)}">${escHtml(it.fix.label)}</button>` : ''}<button type="button" class="btn-subtle pf-jump-btn" data-line="${it.line}">${tr(lang, 'preflight.line', { line: it.line })}</button></div></div>`).join('')
        : `<div class="pf-empty">${issues.length === 0 ? tr(lang, 'preflight.noIssuesFound') : tr(lang, 'preflight.noIssuesInThis')}</div>`;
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
    bodyEl.innerHTML = `<div class="pf-empty">${tr(en ? 'en' : 'zh', 'preflight.scanning')}</div>`;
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
