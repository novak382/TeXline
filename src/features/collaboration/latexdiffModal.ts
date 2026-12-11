import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

interface GitCommitItem { hash: string; shortHash: string; date: string; subject: string; }

export interface LatexDiffModalOptions {
  currentFilePath: string;
  preferredEngine: string;
  isSyncDoc?: boolean;
  initialMode?: 'git' | 'file' | 'published';
  lastPublished?: { snapshotPath: string; publishedAt: number } | null;
  onPublishDiffPdf?: (diffPdfPath: string) => Promise<boolean>;
  onOpenRevisionPdf: (pdfPath: string, title: string) => void;
}

export function openLatexDiffModal(opts: LatexDiffModalOptions): void {
  const fileName = opts.currentFilePath.split(/[\\/]/).pop() || opts.currentFilePath;
  const workDir = opts.currentFilePath.replace(/[\\/][^\\/]+$/, '');
  const hasPublished = Boolean(opts.lastPublished?.snapshotPath);
  let sourceMode: 'git' | 'file' | 'published' = (opts.initialMode === 'published' && hasPublished) ? 'published' : (opts.initialMode === 'file' ? 'file' : 'git');
  let commits: GitCommitItem[] = [];
  let selectedRef = '', selectedOldPath = '';
  let lastResult: { pdfPath?: string; diffTexPath?: string; engine?: string; durationMs?: number } | null = null;
  let running = false;

  const modal = mountModal({
    boxStyle: 'width:680px;height:auto;max-height:520px',
    html: `
      <div class="wb-header">
        <strong class="wb-header-title" id="ld-dlg-title">${L('文档对比 (latexdiff)', 'Compare Revisions (latexdiff)')} · ${escHtml(fileName)}</strong>
        <div class="seg-control" role="tablist">
          ${hasPublished ? `<button type="button" id="ld-tab-pub"${sourceMode === 'published' ? ' class="active"' : ''}>${L('上次发布', 'Last Published')}</button>` : ''}
          <button type="button" id="ld-tab-git"${sourceMode === 'git' ? ' class="active"' : ''}>${L('Git 提交', 'Git Commit')}</button>
          <button type="button" id="ld-tab-file"${sourceMode === 'file' ? ' class="active"' : ''}>${L('本地文件', 'Local File')}</button>
        </div>
      </div>
      <div class="workbench-body" style="flex-direction:column;padding:16px;gap:12px;background:var(--bg-gallery)">
        <div id="ld-source-panel" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:8px"></div>
        <div class="ld-status-box" id="ld-status" style="display:none"></div>
      </div>
      <div class="workbench-foot">
        <div style="display:flex;gap:8px;align-items:center">
          <button class="btn-subtle" id="ld-pub-diff" style="display:none">${L('发布修订稿到同步目录', 'Publish Diff PDF')}</button>
          <button class="btn-subtle" id="ld-export-pdf" style="display:none">${L('另存 PDF…', 'Save PDF…')}</button>
          <button class="btn-subtle" id="ld-export-tex" style="display:none">${L('另存 .tex…', 'Save .tex…')}</button>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="ld-close">${L('关闭', 'Close')}</button>
          <button class="btn-save" id="ld-run">${L('生成对比 PDF', 'Build Diff PDF')}</button>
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

  const renderPanel = () => {
    tabPub?.classList.toggle('active', sourceMode === 'published');
    tabGit.classList.toggle('active', sourceMode === 'git');
    tabFile.classList.toggle('active', sourceMode === 'file');
    if (sourceMode === 'published' && opts.lastPublished) {
      const dt = opts.lastPublished.publishedAt ? new Date(opts.lastPublished.publishedAt).toLocaleString() : '';
      panelEl.innerHTML = `<div class="wb-section" style="padding:16px;gap:6px">
        <div style="font-size:13px;color:var(--ink-primary);font-weight:500">${L('上次发布到同步目录的快照', 'Last published snapshot')}</div>
        <div style="font-size:12px;color:var(--ink-muted)">${dt ? `${L('发布时间：', 'Published: ')}${escHtml(dt)}` : escHtml(opts.lastPublished.snapshotPath)}</div>
      </div>`;
      return;
    }
    if (sourceMode === 'git') {
      if (!commits.length) {
        panelEl.innerHTML = `<div class="wb-section" style="padding:18px"><div style="font-size:13px;color:var(--ink-muted)">${L('无 Git 提交记录', 'No Git commits found')}</div></div>`;
        return;
      }
      panelEl.innerHTML = `<div class="wb-section" style="flex:1;min-height:0;padding:10px 12px"><div class="ld-commit-list" id="ld-commit-list">
        ${commits.map((c) => `<button type="button" class="ld-commit-row${selectedRef === c.hash ? ' selected' : ''}" data-ref="${escHtml(c.hash)}"><span class="ld-commit-hash">${escHtml(c.shortHash)}</span><span class="ld-commit-msg">${escHtml(c.subject)}</span><span class="ld-commit-date">${escHtml(c.date)}</span></button>`).join('')}
      </div></div>`;
      panelEl.querySelectorAll<HTMLButtonElement>('.ld-commit-row').forEach((b) => b.addEventListener('click', () => { selectedRef = b.dataset.ref || ''; renderPanel(); }));
    } else {
      panelEl.innerHTML = `<div class="wb-section" style="padding:16px;gap:10px"><div style="display:flex;gap:8px;align-items:center">
        <input class="settings-search" id="ld-old-path" readonly value="${escHtml(selectedOldPath)}" placeholder="${L('选择旧版 .tex…', 'Choose older .tex…')}" style="flex:1;background:#ffffff" />
        <button type="button" class="btn-subtle" id="ld-pick-old">${L('选择…', 'Browse…')}</button>
      </div></div>`;
      qs(panelEl, '#ld-pick-old').addEventListener('click', async () => {
        const r = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
        if (r?.path) { selectedOldPath = r.path; renderPanel(); }
      });
    }
  };

  const exportFile = async (srcPath: string | undefined, suffix: string, label: string) => {
    if (!srcPath) return;
    const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: fileName.replace(/\.tex$/i, suffix) }).catch(() => ({ path: '' }));
    if (!dst?.path) return;
    const cp = await bridge.invoke<{ ok: boolean; error?: string }>('file.exportCopy', { srcPath, dstPath: dst.path, overwrite: true });
    statusEl.textContent = cp.ok ? L(`已导出${label}：${dst.path}`, `Exported ${label}: ${dst.path}`) : L(`导出失败：${cp.error || ''}`, `Export failed: ${cp.error || ''}`);
  };

  tabPub?.addEventListener('click', () => { sourceMode = 'published'; renderPanel(); });
  tabGit.addEventListener('click', () => { sourceMode = 'git'; renderPanel(); });
  tabFile.addEventListener('click', () => { sourceMode = 'file'; renderPanel(); });
  pubDiffBtn.addEventListener('click', async () => {
    if (!lastResult?.pdfPath || !opts.onPublishDiffPdf) return;
    const ok = await opts.onPublishDiffPdf(lastResult.pdfPath);
    if (ok) statusEl.textContent = L('已将修订稿 PDF 发布到同步目录', 'Published diff PDF to sync folder');
  });
  exportPdfBtn.addEventListener('click', () => void exportFile(lastResult?.pdfPath, '-diff.pdf', L('修订 PDF', 'Diff PDF')));
  exportTexBtn.addEventListener('click', () => void exportFile(lastResult?.diffTexPath, '-diff.tex', ' diff.tex'));
  qs(modal.box, '#ld-close').addEventListener('click', modal.close);

  runBtn.addEventListener('click', async () => {
    if (running) return;
    if ((sourceMode === 'git' && !selectedRef) || (sourceMode === 'file' && !selectedOldPath) || (sourceMode === 'published' && !opts.lastPublished?.snapshotPath)) {
      statusEl.style.display = 'block';
      statusEl.textContent = sourceMode === 'git' ? L('请选择一个提交', 'Select a commit first') : L('请选择旧版 .tex 文件', 'Choose an older .tex file');
      return;
    }
    running = true; runBtn.disabled = true; runBtn.textContent = L('正在生成…', 'Building…');
    statusEl.style.display = 'block'; statusEl.textContent = L('正在生成修订 PDF…', 'Building revision diff PDF…');
    try {
      const oldPath = sourceMode === 'published' ? (opts.lastPublished?.snapshotPath || '') : (sourceMode === 'file' ? selectedOldPath : '');
      const res = await bridge.invoke<{ ok: boolean; error?: string; pdfPath?: string; texPath?: string; diffTexPath?: string; engine?: string; durationMs?: number }>('tex.runLatexDiff', {
        workDir, newPath: opts.currentFilePath, oldPath, gitRef: sourceMode === 'git' ? selectedRef : '', engine: opts.preferredEngine, isolateCache: Boolean(opts.isSyncDoc),
      });
      if (!res.ok || !res.pdfPath) { statusEl.textContent = L(`生成失败：${(res.error || '未知错误').replace(/\u3002+$/u, '')}`, `Failed: ${(res.error || 'Unknown error').replace(/\u3002+$/u, '')}`); return; }
      const texOut = res.diffTexPath || res.texPath || '';
      lastResult = { ...res, diffTexPath: texOut };
      statusEl.textContent = L(`已生成修订稿（${res.engine || 'TeX'} · ${((res.durationMs || 0) / 1000).toFixed(1)}s）`, `Revision built (${res.engine || 'TeX'} · ${((res.durationMs || 0) / 1000).toFixed(1)}s)`);
      pubDiffBtn.style.display = (opts.isSyncDoc && opts.onPublishDiffPdf) ? 'inline-flex' : 'none';
      exportPdfBtn.style.display = 'inline-flex';
      exportTexBtn.style.display = texOut ? 'inline-flex' : 'none';
      const baseLabel = sourceMode === 'published' ? L('上次发布', 'Last Published') : (sourceMode === 'git' ? selectedRef.slice(0, 7) : (selectedOldPath.split(/[\\/]/).pop() || 'old'));
      opts.onOpenRevisionPdf(res.pdfPath, `[${L('修订稿', 'Diff')} vs ${baseLabel}] ${fileName.replace(/\.tex$/i, '.pdf')}`);
    } catch (e: unknown) {
      statusEl.textContent = L(`调用失败：${(e as { message?: string })?.message || e}`, `Error: ${(e as { message?: string })?.message || e}`);
    } finally {
      running = false; runBtn.disabled = false; runBtn.textContent = L('生成对比 PDF', 'Build Diff PDF');
    }
  });

  void (async () => {
    try {
      const r = await bridge.invoke<{ ok: boolean; stdout: string }>('git.run', { workDir, args: ['log', '-n', '20', '--format=%H\t%h\t%cs\t%s', '--', fileName] });
      if (r.ok && r.stdout.trim()) {
        commits = r.stdout.trim().split('\n').map((line) => {
          const [hash = '', shortHash = '', date = '', ...rest] = line.split('\t');
          return { hash, shortHash, date, subject: rest.join('\t') };
        }).filter((c) => c.hash);
        if (commits.length) selectedRef = commits[0].hash;
      } else if (sourceMode === 'git') sourceMode = 'file';
    } catch { if (sourceMode === 'git') sourceMode = 'file'; }
    renderPanel();
  })();
}
