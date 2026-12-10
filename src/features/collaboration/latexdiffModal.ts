import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';

interface GitCommitItem { hash: string; shortHash: string; date: string; subject: string; }

export interface LatexDiffModalOptions {
  currentFilePath: string;
  preferredEngine: string;
  onOpenRevisionPdf: (pdfPath: string, title: string) => void;
}

export function openLatexDiffModal(opts: LatexDiffModalOptions): void {
  const fileName = opts.currentFilePath.split(/[\\/]/).pop() || opts.currentFilePath;
  const workDir = opts.currentFilePath.replace(/[\\/][^\\/]+$/, '');
  let sourceMode: 'git' | 'file' = 'git';
  let commits: GitCommitItem[] = [];
  let selectedRef = '', selectedOldPath = '';
  let lastResult: { pdfPath?: string; diffTexPath?: string; engine?: string; durationMs?: number } | null = null;
  let running = false;

  const modal = mountModal({
    boxStyle: 'width:680px;height:auto;max-height:520px',
    html: `
      <div class="wb-header">
        <strong class="wb-header-title" id="ld-dlg-title">文档对比 (latexdiff) · ${escHtml(fileName)}</strong>
        <div class="seg-control" role="tablist">
          <button type="button" id="ld-tab-git" class="active">Git 提交</button>
          <button type="button" id="ld-tab-file">本地文件</button>
        </div>
      </div>
      <div class="workbench-body" style="flex-direction:column;padding:16px;gap:12px;background:var(--bg-gallery)">
        <div id="ld-source-panel" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:8px"></div>
        <div class="ld-status-box" id="ld-status" style="display:none"></div>
      </div>
      <div class="workbench-foot">
        <div style="display:flex;gap:8px;align-items:center">
          <button class="btn-subtle" id="ld-export-pdf" style="display:none">另存 PDF…</button>
          <button class="btn-subtle" id="ld-export-tex" style="display:none">另存 .tex…</button>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="ld-close">关闭</button>
          <button class="btn-save" id="ld-run">生成对比 PDF</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'ld-dlg-title');

  const panelEl = qs(modal.box, '#ld-source-panel'), statusEl = qs(modal.box, '#ld-status');
  const runBtn = qs<HTMLButtonElement>(modal.box, '#ld-run');
  const exportPdfBtn = qs<HTMLButtonElement>(modal.box, '#ld-export-pdf');
  const exportTexBtn = qs<HTMLButtonElement>(modal.box, '#ld-export-tex');
  const tabGit = qs<HTMLButtonElement>(modal.box, '#ld-tab-git');
  const tabFile = qs<HTMLButtonElement>(modal.box, '#ld-tab-file');

  const renderPanel = () => {
    tabGit.classList.toggle('active', sourceMode === 'git');
    tabFile.classList.toggle('active', sourceMode === 'file');
    if (sourceMode === 'git') {
      if (!commits.length) {
        panelEl.innerHTML = `<div class="wb-section" style="padding:18px"><div style="font-size:13px;color:var(--ink-muted)">无 Git 提交记录</div></div>`;
        return;
      }
      panelEl.innerHTML = `<div class="wb-section" style="flex:1;min-height:0;padding:10px 12px"><div class="ld-commit-list" id="ld-commit-list">
        ${commits.map((c) => `<button type="button" class="ld-commit-row${selectedRef === c.hash ? ' selected' : ''}" data-ref="${escHtml(c.hash)}"><span class="ld-commit-hash">${escHtml(c.shortHash)}</span><span class="ld-commit-msg">${escHtml(c.subject)}</span><span class="ld-commit-date">${escHtml(c.date)}</span></button>`).join('')}
      </div></div>`;
      panelEl.querySelectorAll<HTMLButtonElement>('.ld-commit-row').forEach((b) => b.addEventListener('click', () => { selectedRef = b.dataset.ref || ''; renderPanel(); }));
    } else {
      panelEl.innerHTML = `<div class="wb-section" style="padding:16px;gap:10px"><div style="display:flex;gap:8px;align-items:center">
        <input class="settings-search" id="ld-old-path" readonly value="${escHtml(selectedOldPath)}" placeholder="选择旧版 .tex…" style="flex:1;background:#ffffff" />
        <button type="button" class="btn-subtle" id="ld-pick-old">选择…</button>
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
    statusEl.textContent = cp.ok ? `已导出${label}：${dst.path}` : `导出失败：${cp.error || ''}`;
  };

  tabGit.addEventListener('click', () => { sourceMode = 'git'; renderPanel(); });
  tabFile.addEventListener('click', () => { sourceMode = 'file'; renderPanel(); });
  exportPdfBtn.addEventListener('click', () => void exportFile(lastResult?.pdfPath, '-diff.pdf', '修订 PDF'));
  exportTexBtn.addEventListener('click', () => void exportFile(lastResult?.diffTexPath, '-diff.tex', ' diff.tex'));
  qs(modal.box, '#ld-close').addEventListener('click', modal.close);

  runBtn.addEventListener('click', async () => {
    if (running) return;
    if ((sourceMode === 'git' && !selectedRef) || (sourceMode === 'file' && !selectedOldPath)) {
      statusEl.style.display = 'block';
      statusEl.textContent = sourceMode === 'git' ? '请选择一个提交' : '请选择旧版 .tex 文件';
      return;
    }
    running = true; runBtn.disabled = true; runBtn.textContent = '正在生成…';
    statusEl.style.display = 'block'; statusEl.textContent = '正在生成修订 PDF…';
    try {
      const res = await bridge.invoke<{ ok: boolean; error?: string; pdfPath?: string; texPath?: string; diffTexPath?: string; engine?: string; durationMs?: number }>('tex.runLatexDiff', {
        workDir, newPath: opts.currentFilePath, oldPath: sourceMode === 'file' ? selectedOldPath : '', gitRef: sourceMode === 'git' ? selectedRef : '', engine: opts.preferredEngine,
      });
      if (!res.ok || !res.pdfPath) { statusEl.textContent = `生成失败：${(res.error || '未知错误').replace(/。+$/u, '')}`; return; }
      const texOut = res.diffTexPath || res.texPath || '';
      lastResult = { ...res, diffTexPath: texOut };
      statusEl.textContent = `已生成修订稿（${res.engine || 'TeX'} · ${((res.durationMs || 0) / 1000).toFixed(1)}s）`;
      exportPdfBtn.style.display = 'inline-flex';
      exportTexBtn.style.display = texOut ? 'inline-flex' : 'none';
      const baseLabel = sourceMode === 'git' ? selectedRef.slice(0, 7) : (selectedOldPath.split(/[\\/]/).pop() || 'old');
      opts.onOpenRevisionPdf(res.pdfPath, `[修订稿 vs ${baseLabel}] ${fileName.replace(/\.tex$/i, '.pdf')}`);
    } catch (e: unknown) {
      statusEl.textContent = `调用失败：${(e as { message?: string })?.message || e}`;
    } finally {
      running = false; runBtn.disabled = false; runBtn.textContent = '生成对比 PDF';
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
      } else sourceMode = 'file';
    } catch { sourceMode = 'file'; }
    renderPanel();
  })();
}
