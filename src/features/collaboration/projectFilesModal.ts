import { bridge, ProjectEntry } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';

export function openProjectFilesModal(opts: {
  docDir: string;
  currentFilePath: string;
  onOpenFile: (path: string) => void;
  onInsertInput: (relPath: string) => void;
  onSetRoot: (relPath: string) => void;
}): void {
  let entries: ProjectEntry[] = [];
  let selectedPath = opts.currentFilePath;

  const modal = mountModal({
    boxStyle: 'width:840px;height:580px',
    html: `
      <div class="wb-header">
        <strong class="wb-header-title" id="pf-dlg-title">项目文件</strong>
        <div class="seg-control" role="tablist" aria-label="模式">
          <button type="button" class="active" id="pf-t-files">文件</button>
          <button type="button" id="pf-t-search">跨文件查找</button>
        </div>
      </div>
      <div class="wb-split list-detail" id="pf-body"></div>
      <div class="workbench-foot">
        <span id="pf-status" style="font-size:12px;color:var(--ink-secondary)"></span>
        <button class="btn-subtle" id="pf-close">关闭</button>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'pf-dlg-title');
  const bodyEl = qs(modal.box, '#pf-body'), statusEl = qs(modal.box, '#pf-status');

  const refreshList = async () => {
    entries = opts.docDir && bridge.isNative
      ? (await bridge.invoke<ProjectEntry[]>('project.listFiles', { dir: opts.docDir }).catch(() => [])).filter((e) => !e.isDir)
      : [];
  };

  const renderFilesTab = async () => {
    await refreshList();
    bodyEl.innerHTML = `<div style="border-right:1px solid var(--border);overflow-y:auto;padding:8px;background:var(--bg-chrome)" id="pf-list"></div><div class="workbench-inspector" style="width:auto;border-left:0" id="pf-ops"></div>`;
    const listEl = qs(bodyEl, '#pf-list'), opsEl = qs(bodyEl, '#pf-ops');
    for (const e of entries) {
      const b = document.createElement('button');
      b.className = `sidebar-item${e.fullPath.toLowerCase() === selectedPath.toLowerCase() ? ' active' : ''}`;
      b.textContent = e.relPath;
      b.title = e.fullPath;
      b.addEventListener('click', () => { selectedPath = e.fullPath; void renderFilesTab(); });
      listEl.appendChild(b);
    }
    const sel = entries.find((e) => e.fullPath.toLowerCase() === selectedPath.toLowerCase()) || entries[0];
    const selRel = sel ? sel.relPath.replace(/\\/g, '/') : '';
    opsEl.innerHTML = `
      <div class="settings-group-title" style="margin-top:0">新建文件</div>
      <div style="display:flex;gap:8px"><input class="settings-search" id="pf-new-name" placeholder="sections/method.tex" /><button class="btn-save" id="pf-new-go">新建</button></div>
      ${sel ? `
        <div class="settings-group-title">${escHtml(selRel)}</div>
        <div style="display:flex;gap:8px"><input class="settings-search" id="pf-rename-to" value="${escHtml(selRel)}" /><button class="btn-save" id="pf-rename-go">重命名 / 移动</button></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
          <button class="btn-subtle" id="pf-open">打开</button><button class="btn-subtle" id="pf-insert-in">插入 \\input</button>
          <button class="btn-subtle" id="pf-set-root">设为主文件</button><button class="btn-subtle" id="pf-copy">创建副本</button>
          <button class="btn-subtle" id="pf-del" style="color:var(--accent-danger)">删除</button>
        </div>` : ''}`;

    qs(opsEl, '#pf-new-go').addEventListener('click', async () => {
      const rel = qs<HTMLInputElement>(opsEl, '#pf-new-name').value.trim();
      if (!rel || !opts.docDir) return;
      const full = `${opts.docDir}\\${rel.replace(/\//g, '\\')}`;
      const r = await bridge.invoke<{ ok: boolean; error?: string }>('file.create', { path: full, content: '% New TeX file\n' });
      statusEl.textContent = r.ok ? `已创建 ${rel}` : `创建失败：${r.error || ''}`;
      if (r.ok) { selectedPath = full; void renderFilesTab(); }
    });
    if (!sel) return;
    qs(opsEl, '#pf-open').addEventListener('click', () => { modal.close(); opts.onOpenFile(sel.fullPath); });
    qs(opsEl, '#pf-insert-in').addEventListener('click', () => { opts.onInsertInput(selRel.replace(/\.tex$/i, '')); modal.close(); });
    qs(opsEl, '#pf-set-root').addEventListener('click', () => { opts.onSetRoot(selRel); modal.close(); });
    qs(opsEl, '#pf-copy').addEventListener('click', async () => {
      const r = await bridge.invoke<{ ok: boolean; error?: string }>('file.copy', { srcPath: sel.fullPath, dstPath: sel.fullPath.replace(/(\.[^.]+)$/, '_copy$1') });
      statusEl.textContent = r.ok ? '已创建副本' : `复制失败：${r.error || ''}`;
      if (r.ok) void renderFilesTab();
    });
    qs(opsEl, '#pf-del').addEventListener('click', async () => {
      const r = await bridge.invoke<{ ok: boolean; error?: string }>('file.delete', { path: sel.fullPath });
      statusEl.textContent = r.ok ? `已删除 ${selRel}` : `删除失败：${r.error || ''}`;
      if (r.ok) { selectedPath = opts.currentFilePath; void renderFilesTab(); }
    });
    qs(opsEl, '#pf-rename-go').addEventListener('click', async () => {
      const nextRel = qs<HTMLInputElement>(opsEl, '#pf-rename-to').value.trim().replace(/\\/g, '/');
      if (!nextRel || nextRel === selRel) return;
      const newFull = `${opts.docDir}\\${nextRel.replace(/\//g, '\\')}`;
      const mv = await bridge.invoke<{ ok: boolean; error?: string }>('file.renameMove', { oldPath: sel.fullPath, newPath: newFull });
      if (!mv.ok) { statusEl.textContent = `移动失败：${mv.error || ''}`; return; }
      const oldNoExt = selRel.replace(/\.(tex|bib)$/i, ''), newNoExt = nextRel.replace(/\.(tex|bib)$/i, '');
      const refCmdRe = /\\(input|include|subfile|bibliography|addbibresource|includegraphics)(\[[^\]]*\])?\{([^}]+)\}/g;
      let updated = 0, skippedConflict = 0;
      for (const f of entries) {
        if (!f.fullPath.toLowerCase().endsWith('.tex')) continue;
        const tp = f.fullPath === sel.fullPath ? newFull : f.fullPath;
        const rd = await bridge.invoke<{ content: string; sha256?: string; hasBom?: boolean }>('file.read', { path: tp }).catch(() => null);
        if (!rd?.content) continue;
        const next = rd.content.replace(refCmdRe, (full, cmd: string, opt: string | undefined, arg: string) => {
          const parts = arg.split(',');
          let changed = false;
          const mapped = parts.map((raw) => {
            const trimmed = raw.trim();
            const lead = raw.slice(0, raw.indexOf(trimmed));
            const trail = raw.slice(raw.indexOf(trimmed) + trimmed.length);
            if (trimmed === selRel) { changed = true; return `${lead}${nextRel}${trail}`; }
            if (trimmed === oldNoExt) { changed = true; return `${lead}${newNoExt}${trail}`; }
            return raw;
          });
          return changed ? `\\${cmd}${opt || ''}{${mapped.join(',')}}` : full;
        });
        if (next !== rd.content) {
          const wr = await bridge.invoke<{ ok?: boolean; conflict?: boolean }>('file.write', {
            path: tp, content: next, expectedSha256: rd.sha256 || '', preserveBom: Boolean(rd.hasBom),
          }).catch(() => ({ ok: false, conflict: false }));
          if (wr?.ok) updated++; else skippedConflict++;
        }
      }
      statusEl.textContent = skippedConflict
        ? `已移动至 ${nextRel}，更新 ${updated} 个文件（${skippedConflict} 个因外部冲突跳过）`
        : `已移动至 ${nextRel}，并自动更新 ${updated} 个 .tex 文件中的引用`;
      selectedPath = newFull;
      void renderFilesTab();
    });
  };

  const renderSearchTab = async () => {
    await refreshList();
    bodyEl.innerHTML = `<div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:10px;min-height:0">
      <div style="display:flex;gap:8px">
        <input class="settings-search" id="ps-find" placeholder="查找…" /><input class="settings-search" id="ps-repl" placeholder="替换…" />
        <button class="btn-subtle" id="ps-preview">查找</button><button class="btn-save" id="ps-apply">全部替换</button>
      </div>
      <div id="ps-results" style="flex:1;overflow-y:auto;border:1px solid var(--border);border-radius:8px;padding:8px;background:#fafaf8;font-family:var(--editor-font);font-size:12px"></div>
    </div>`;
    const resEl = qs(bodyEl, '#ps-results');
    const runScan = async (apply: boolean) => {
      const needle = qs<HTMLInputElement>(bodyEl, '#ps-find').value, repl = qs<HTMLInputElement>(bodyEl, '#ps-repl').value;
      if (!needle) return;
      resEl.innerHTML = '';
      let hits = 0, changed = 0, conflicts = 0;
      for (const e of entries) {
        const rd = await bridge.invoke<{ content: string; sha256?: string; hasBom?: boolean }>('file.read', { path: e.fullPath }).catch(() => null);
        if (!rd?.content || !rd.content.includes(needle)) continue;
        let fileHits = 0;
        rd.content.split('\n').forEach((l, i) => {
          if (!l.includes(needle)) return;
          fileHits++; hits++;
          const row = document.createElement('div');
          row.style.cssText = 'padding:3px 6px;border-bottom:1px solid #efeee9;cursor:pointer';
          row.textContent = `${e.relPath}:${i + 1}: ${l.trim().slice(0, 120)}`;
          row.addEventListener('click', () => { modal.close(); opts.onOpenFile(e.fullPath); });
          resEl.appendChild(row);
        });
        if (apply && fileHits) {
          const wr = await bridge.invoke<{ ok?: boolean }>('file.write', {
            path: e.fullPath, content: rd.content.split(needle).join(repl), expectedSha256: rd.sha256 || '', preserveBom: Boolean(rd.hasBom),
          }).catch(() => ({ ok: false }));
          if (wr?.ok) changed++; else conflicts++;
        }
      }
      statusEl.textContent = apply
        ? (conflicts ? `已替换 ${hits} 处（${changed} 个文件，${conflicts} 个因冲突跳过）` : `已替换 ${hits} 处（${changed} 个文件）`)
        : `找到 ${hits} 处匹配`;
    };
    qs(bodyEl, '#ps-preview').addEventListener('click', () => void runScan(false));
    qs(bodyEl, '#ps-apply').addEventListener('click', () => void runScan(true));
  };

  const tFiles = qs(modal.box, '#pf-t-files'), tSearch = qs(modal.box, '#pf-t-search');
  tFiles.addEventListener('click', () => { tFiles.classList.add('active'); tSearch.classList.remove('active'); void renderFilesTab(); });
  tSearch.addEventListener('click', () => { tSearch.classList.add('active'); tFiles.classList.remove('active'); void renderSearchTab(); });
  qs(modal.box, '#pf-close').addEventListener('click', modal.close);
  void renderFilesTab();
}
