import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';

export interface GitCommitItem {
  hash: string;
  shortHash: string;
  date: string;
  relativeDate?: string;
  author?: string;
  subject: string;
}

export function parseGitCommitLog(stdout: string): GitCommitItem[] {
  if (!stdout || !stdout.trim()) return [];
  const out: GitCommitItem[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split('\t');
    const hash = (cols[0] || '').trim();
    if (!hash || seen.has(hash)) continue;
    seen.add(hash);
    if (cols.length >= 6) {
      out.push({
        hash,
        shortHash: (cols[1] || hash.slice(0, 7)).trim(),
        date: (cols[2] || '').trim(),
        relativeDate: (cols[3] || '').trim(),
        author: (cols[4] || '').trim(),
        subject: cols.slice(5).join('\t').trim(),
      });
    } else {
      out.push({
        hash,
        shortHash: (cols[1] || hash.slice(0, 7)).trim(),
        date: (cols[2] || '').trim(),
        subject: cols.slice(3).join('\t').trim(),
      });
    }
  }
  return out;
}

export function filterGitCommits(commits: readonly GitCommitItem[], query: string): GitCommitItem[] {
  const q = (query || '').trim().toLowerCase();
  if (!q) return commits.slice();
  return commits.filter((c) =>
    c.shortHash.toLowerCase().includes(q)
    || c.hash.toLowerCase().startsWith(q)
    || c.subject.toLowerCase().includes(q)
    || (c.author || '').toLowerCase().includes(q)
    || c.date.toLowerCase().includes(q),
  );
}

export interface LatexDiffModalOptions {
  currentFilePath: string;
  preferredEngine: string;
  isSyncDoc?: boolean;
  initialMode?: 'git' | 'file' | 'published';
  lastPublished?: { snapshotPath: string; publishedAt: number } | null;
  onPublishDiffPdf?: (diffPdfPath: string) => Promise<boolean>;
  onOpenRevisionPdf: (pdfPath: string, title: string) => void;
}

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/@~^-]{2,80}$/;

export function openLatexDiffModal(opts: LatexDiffModalOptions): void {
  const fileName = opts.currentFilePath.split(/[\\/]/).pop() || opts.currentFilePath;
  const workDir = opts.currentFilePath.replace(/[\\/][^\\/]+$/, '');
  const hasPublished = Boolean(opts.lastPublished?.snapshotPath);
  let sourceMode: 'git' | 'file' | 'published' = (opts.initialMode === 'published' && hasPublished) ? 'published' : (opts.initialMode === 'file' ? 'file' : 'git');
  let commits: GitCommitItem[] = [];
  let loadingCommits = true;
  let commitFilter = '';
  let loadSeq = 0;
  let selectedRef = '', selectedOldPath = '';
  let lastResult: { pdfPath?: string; diffTexPath?: string; engine?: string; durationMs?: number } | null = null;
  let running = false;

  const modal = mountModal({
    boxStyle: 'width:700px;height:auto;max-height:540px',
    html: `
      <div class="wb-header">
        <strong class="wb-header-title" id="ld-dlg-title">${t('latexdiff.compareRevisionsLatexdiff')} · ${escHtml(fileName)}</strong>
        <div class="seg-control" role="tablist">
          ${hasPublished ? `<button type="button" id="ld-tab-pub"${sourceMode === 'published' ? ' class="active"' : ''}>${t('latexdiff.lastPublished')}</button>` : ''}
          <button type="button" id="ld-tab-git"${sourceMode === 'git' ? ' class="active"' : ''}>${t('latexdiff.gitCommit')}</button>
          <button type="button" id="ld-tab-file"${sourceMode === 'file' ? ' class="active"' : ''}>${t('latexdiff.localFile')}</button>
        </div>
      </div>
      <div class="workbench-body" style="flex-direction:column;padding:16px;gap:12px;background:var(--bg-gallery)">
        <div id="ld-source-panel" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:8px"></div>
        <div class="ld-status-box" id="ld-status" style="display:none"></div>
      </div>
      <div class="workbench-foot">
        <div style="display:flex;gap:8px;align-items:center">
          <button class="btn-subtle" id="ld-pub-diff" style="display:none">${t('latexdiff.publishDiffPdf')}</button>
          <button class="btn-subtle" id="ld-export-pdf" style="display:none">${t('latexdiff.savePdf')}</button>
          <button class="btn-subtle" id="ld-export-tex" style="display:none">${t('latexdiff.saveTex')}</button>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="ld-close">${t('diagClose')}</button>
          <button class="btn-save" id="ld-run">${t('latexdiff.buildDiffPdf')}</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'ld-dlg-title');

  const panelEl = qs(modal.box, '#ld-source-panel'), statusEl = qs(modal.box, '#ld-status');
  const runBtn = qs<HTMLButtonElement>(modal.box, '#ld-run');
  const pubDiffBtn = qs<HTMLButtonElement>(modal.box, '#ld-pub-diff');
  const exportPdfBtn = qs<HTMLButtonElement>(modal.box, '#ld-export-pdf');
  const exportTexBtn = qs<HTMLButtonElement>(modal.box, '#ld-export-tex');
  const tabPub = modal.box.querySelector<HTMLButtonElement>('#ld-tab-pub');
  const tabGit = qs<HTMLButtonElement>(modal.box, '#ld-tab-git');
  const tabFile = qs<HTMLButtonElement>(modal.box, '#ld-tab-file');

  const runDiffBuild = async (overrideRef?: string) => {
    if (running) return;
    if (overrideRef) {
      sourceMode = 'git';
      selectedRef = overrideRef;
    }
    if ((sourceMode === 'git' && !selectedRef) || (sourceMode === 'file' && !selectedOldPath) || (sourceMode === 'published' && !opts.lastPublished?.snapshotPath)) {
      statusEl.style.display = 'block';
      statusEl.textContent = sourceMode === 'git' ? t('latexdiff.selectACommitFirst') : t('latexdiff.chooseAnOlderTex');
      return;
    }
    running = true; runBtn.disabled = true; runBtn.textContent = t('latexdiff.building');
    statusEl.style.display = 'block'; statusEl.textContent = t('latexdiff.buildingRevisionDiffPdf');
    try {
      const oldPath = sourceMode === 'published' ? (opts.lastPublished?.snapshotPath || '') : (sourceMode === 'file' ? selectedOldPath : '');
      const res = await bridge.invoke<{ ok: boolean; error?: string; pdfPath?: string; texPath?: string; diffTexPath?: string; engine?: string; durationMs?: number }>('tex.runLatexDiff', {
        workDir, newPath: opts.currentFilePath, oldPath, gitRef: sourceMode === 'git' ? selectedRef : '', engine: opts.preferredEngine, isolateCache: Boolean(opts.isSyncDoc),
      });
      if (!res.ok || !res.pdfPath) { statusEl.textContent = t('latexdiff.buildFailed', { error: (res.error || t('latexdiff.unknownError')).replace(/\u3002+$/u, '') }); return; }
      const texOut = res.diffTexPath || res.texPath || '';
      lastResult = { ...res, diffTexPath: texOut };
      statusEl.textContent = t('latexdiff.revisionBuiltS', { v0: res.engine || 'TeX', v1: ((res.durationMs || 0) / 1000).toFixed(1) });
      pubDiffBtn.style.display = (opts.isSyncDoc && opts.onPublishDiffPdf) ? 'inline-flex' : 'none';
      exportPdfBtn.style.display = 'inline-flex';
      exportTexBtn.style.display = texOut ? 'inline-flex' : 'none';
      const baseLabel = sourceMode === 'published' ? t('latexdiff.lastPublished') : (sourceMode === 'git' ? selectedRef.slice(0, 7) : (selectedOldPath.split(/[\\/]/).pop() || 'old'));
      opts.onOpenRevisionPdf(res.pdfPath, `[${t('latexdiff.diff')} vs ${baseLabel}] ${fileName.replace(/\.tex$/i, '.pdf')}`);
    } catch (e: unknown) {
      statusEl.textContent = t('latexdiff.error', { e: String((e as { message?: string })?.message || e) });
    } finally {
      running = false; runBtn.disabled = false; runBtn.textContent = t('latexdiff.buildDiffPdf');
    }
  };

  const renderCommitRows = () => {
    const listEl = panelEl.querySelector<HTMLElement>('#ld-commit-list');
    if (!listEl) return;
    const filtered = filterGitCommits(commits, commitFilter);
    const trimmedFilter = commitFilter.trim();
    if (!filtered.length) {
      if (trimmedFilter && SAFE_GIT_REF_RE.test(trimmedFilter)) {
        listEl.innerHTML = `<div class="ld-commit-row${selectedRef === trimmedFilter ? ' selected' : ''}" data-ref="${escHtml(trimmedFilter)}" role="button" tabindex="0">
          <span class="ld-commit-hash">${escHtml(trimmedFilter.slice(0, 12))}</span>
          <span class="ld-commit-msg">${t('latexdiff.diffAgainstRef', { v0: escHtml(trimmedFilter) })}</span>
          <button type="button" class="btn-subtle ld-commit-quick-btn" data-quick-ref="${escHtml(trimmedFilter)}">${t('review.diff')}</button>
        </div>`;
      } else {
        listEl.innerHTML = `<div style="padding:12px 6px;font-size:12.5px;color:var(--ink-muted)">${t('latexdiff.noMatchingCommits')}</div>`;
      }
    } else {
      listEl.innerHTML = filtered.map((c) => {
        const metaText = [c.author, c.relativeDate || c.date].filter(Boolean).join(' · ');
        return `<div class="ld-commit-row${selectedRef === c.hash ? ' selected' : ''}" data-ref="${escHtml(c.hash)}" role="button" tabindex="0">
          <span class="ld-commit-hash">${escHtml(c.shortHash)}</span>
          <span class="ld-commit-msg">${escHtml(c.subject || c.shortHash)}${metaText ? `<span class="ld-commit-meta">${escHtml(metaText)}</span>` : ''}</span>
          <span class="ld-commit-date">${escHtml(c.date)}</span>
          <button type="button" class="btn-subtle ld-commit-quick-btn" data-quick-ref="${escHtml(c.hash)}">${t('review.diff')}</button>
        </div>`;
      }).join('');
    }
    listEl.querySelectorAll<HTMLElement>('.ld-commit-row').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement | null)?.closest('.ld-commit-quick-btn')) return;
        selectedRef = row.dataset.ref || '';
        renderCommitRows();
      });
      row.addEventListener('dblclick', () => {
        const ref = row.dataset.ref || '';
        if (ref) void runDiffBuild(ref);
      });
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          const ref = row.dataset.ref || '';
          if (ref) { selectedRef = ref; renderCommitRows(); }
        }
      });
    });
    listEl.querySelectorAll<HTMLButtonElement>('.ld-commit-quick-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const ref = btn.dataset.quickRef || '';
        if (ref) {
          selectedRef = ref;
          renderCommitRows();
          void runDiffBuild(ref);
        }
      });
    });
  };

  const renderPanel = () => {
    tabPub?.classList.toggle('active', sourceMode === 'published');
    tabGit.classList.toggle('active', sourceMode === 'git');
    tabFile.classList.toggle('active', sourceMode === 'file');
    if (sourceMode === 'published' && opts.lastPublished) {
      const dt = opts.lastPublished.publishedAt ? new Date(opts.lastPublished.publishedAt).toLocaleString() : '';
      panelEl.innerHTML = `<div class="wb-section" style="padding:16px;gap:6px">
        <div style="font-size:13px;color:var(--ink-primary);font-weight:500">${t('latexdiff.lastPublishedSnapshot')}</div>
        <div style="font-size:12px;color:var(--ink-muted)">${dt ? `${t('latexdiff.published')}${escHtml(dt)}` : escHtml(opts.lastPublished.snapshotPath)}</div>
      </div>`;
      return;
    }
    if (sourceMode === 'git') {
      if (loadingCommits) {
        panelEl.innerHTML = `<div class="wb-section" style="padding:18px"><div style="font-size:13px;color:var(--ink-muted)">${t('latexdiff.loadingRecentGitCommits')}</div></div>`;
        return;
      }
      if (!commits.length) {
        panelEl.innerHTML = `<div class="wb-section" style="padding:18px;display:flex;align-items:center;justify-content:space-between;gap:10px">
          <div style="font-size:13px;color:var(--ink-muted)">${t('latexdiff.noGitCommitsFound')}</div>
          <button type="button" class="btn-subtle" id="ld-git-reload">${t('agent.refresh')}</button>
        </div>`;
        panelEl.querySelector('#ld-git-reload')?.addEventListener('click', () => void loadGitCommits(false));
        return;
      }
      panelEl.innerHTML = `<div class="wb-section" style="flex:1;min-height:0;padding:10px 12px;display:flex;flex-direction:column;gap:8px">
        <div class="ld-commit-filter-row" style="display:flex;gap:8px;align-items:center">
          <input class="settings-search" id="ld-commit-filter" value="${escHtml(commitFilter)}" placeholder="${t('latexdiff.filterCommitsByMessage')}" style="flex:1;height:28px" />
          <button type="button" class="btn-subtle" id="ld-git-reload" style="height:28px;padding:0 10px">${t('agent.refresh')}</button>
        </div>
        <div class="ld-commit-list" id="ld-commit-list"></div>
      </div>`;
      const filterInp = qs<HTMLInputElement>(panelEl, '#ld-commit-filter');
      filterInp.addEventListener('input', () => { commitFilter = filterInp.value; renderCommitRows(); });
      filterInp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          const hits = filterGitCommits(commits, commitFilter);
          if (hits.length === 1) { ev.preventDefault(); void runDiffBuild(hits[0].hash); }
        }
      });
      qs(panelEl, '#ld-git-reload').addEventListener('click', () => void loadGitCommits(false));
      renderCommitRows();
    } else {
      panelEl.innerHTML = `<div class="wb-section" style="padding:16px;gap:10px"><div style="display:flex;gap:8px;align-items:center">
        <input class="settings-search" id="ld-old-path" readonly value="${escHtml(selectedOldPath)}" placeholder="${t('latexdiff.chooseOlderTex')}" style="flex:1;background:#ffffff" />
        <button type="button" class="btn-subtle" id="ld-pick-old">${t('latexdiff.browse')}</button>
      </div></div>`;
      qs(panelEl, '#ld-pick-old').addEventListener('click', async () => {
        const r = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
        if (r?.path) { selectedOldPath = r.path; renderPanel(); }
      });
    }
  };

  const loadGitCommits = async (autoFallbackToFile: boolean) => {
    const mySeq = ++loadSeq;
    loadingCommits = true;
    renderPanel();
    const fmt = '--format=%H\t%h\t%cs\t%cr\t%an\t%s';
    try {
      let r = await bridge.invoke<{ ok: boolean; stdout: string }>('git.run', {
        workDir,
        args: ['log', '--follow', '-n', '30', fmt, '--', fileName],
      }).catch(() => ({ ok: false, stdout: '' }));
      if (mySeq !== loadSeq) return;
      let parsed = r.ok ? parseGitCommitLog(r.stdout || '') : [];
      if (!parsed.length) {
        r = await bridge.invoke<{ ok: boolean; stdout: string }>('git.run', {
          workDir,
          args: ['log', '-n', '25', fmt],
        }).catch(() => ({ ok: false, stdout: '' }));
        if (mySeq !== loadSeq) return;
        parsed = r.ok ? parseGitCommitLog(r.stdout || '') : [];
      }
      commits = parsed;
      if (commits.length && !commits.some((c) => c.hash === selectedRef)) {
        selectedRef = commits[0].hash;
      } else if (!commits.length && autoFallbackToFile && sourceMode === 'git') {
        sourceMode = 'file';
      }
    } catch {
      commits = [];
      if (autoFallbackToFile && sourceMode === 'git') sourceMode = 'file';
    } finally {
      if (mySeq === loadSeq) {
        loadingCommits = false;
        renderPanel();
      }
    }
  };

  const exportFile = async (srcPath: string | undefined, suffix: string, label: string) => {
    if (!srcPath) return;
    const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: fileName.replace(/\.tex$/i, suffix) }).catch(() => ({ path: '' }));
    if (!dst?.path) return;
    const cp = await bridge.invoke<{ ok: boolean; error?: string }>('file.exportCopy', { srcPath, dstPath: dst.path, overwrite: true });
    statusEl.textContent = cp.ok ? t('latexdiff.exported', { label, path: dst.path }) : t('latexdiff.exportFailed', { v0: cp.error || '' });
  };

  tabPub?.addEventListener('click', () => { sourceMode = 'published'; renderPanel(); });
  tabGit.addEventListener('click', () => { sourceMode = 'git'; renderPanel(); });
  tabFile.addEventListener('click', () => { sourceMode = 'file'; renderPanel(); });
  pubDiffBtn.addEventListener('click', async () => {
    if (!lastResult?.pdfPath || !opts.onPublishDiffPdf) return;
    const ok = await opts.onPublishDiffPdf(lastResult.pdfPath);
    if (ok) statusEl.textContent = t('latexdiff.publishedDiffPdfTo');
  });
  exportPdfBtn.addEventListener('click', () => void exportFile(lastResult?.pdfPath, '-diff.pdf', t('review.diffPdf')));
  exportTexBtn.addEventListener('click', () => void exportFile(lastResult?.diffTexPath, '-diff.tex', ' diff.tex'));
  qs(modal.box, '#ld-close').addEventListener('click', modal.close);
  runBtn.addEventListener('click', () => void runDiffBuild());

  void loadGitCommits(true);
}
