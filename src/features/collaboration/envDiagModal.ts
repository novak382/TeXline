import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';

interface DiagTool { name: string; found: boolean; path: string; version: string; }

export function openEnvDiagnosticsModal(): void {
  const modal = mountModal({
    boxStyle: 'width:680px;height:500px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="env-dlg-title">环境诊断</strong><div class="wb-toolbar"><button class="btn-subtle" id="env-pick-dir">选择 TeX 目录…</button></div></div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px"><div id="env-list" class="wb-table-wrap"><div class="wb-empty">正在检查…</div></div></div>
      <div class="workbench-foot"><span id="env-bindir" style="font-size:12px;color:var(--ink-muted)"></span><button class="btn-subtle" id="env-close">关闭</button></div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'env-dlg-title');
  const listEl = qs(modal.box, '#env-list'), binEl = qs(modal.box, '#env-bindir');

  const render = (data: { binDir: string; tools: DiagTool[] }) => {
    binEl.textContent = data.binDir ? `编译器目录：${data.binDir}` : '未检测到 TeX 发行版目录';
    const tools = data.tools || [];
    if (!tools.length) { listEl.innerHTML = `<div class="wb-empty">未返回可用工具诊断项</div>`; return; }
    listEl.innerHTML = `<table class="wb-table"><thead><tr><th style="width:120px">工具</th><th style="width:76px">状态</th><th>路径与版本</th></tr></thead><tbody>${tools.map((t) => `
      <tr>
        <td style="font-weight:500;font-family:var(--editor-font)">${escHtml(t.name)}</td>
        <td><span class="wb-badge ${t.found ? 'ok' : 'err'}">${t.found ? '可用' : '未找到'}</span></td>
        <td>
          <div style="font-family:var(--editor-font);font-size:11.6px;color:var(--ink-secondary);user-select:text;word-break:break-all">${escHtml(t.path || '—')}</div>
          ${t.version ? `<div style="font-size:11.3px;color:var(--ink-muted);margin-top:2px;user-select:text">${escHtml(t.version)}</div>` : ''}
        </td>
      </tr>`).join('')}</tbody></table>`;
  };

  bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.diagnoseEnv').then(render).catch((err) => {
    binEl.textContent = '诊断失败';
    listEl.innerHTML = `<div class="wb-empty" style="color:var(--accent-danger)">无法读取本机环境信息：${escHtml(String(err?.message || err || '未知错误'))}</div>`;
  });

  qs(modal.box, '#env-pick-dir').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: '选择 TeX 编译器 bin 目录' }).catch(() => ({ path: '' }));
    if (picked?.path) {
      const updated = await bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.setBinDir', { dir: picked.path }).catch(() => null);
      if (updated) render(updated);
    }
  });
  qs(modal.box, '#env-close').addEventListener('click', modal.close);
}
