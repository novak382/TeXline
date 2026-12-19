import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';

interface DiagTool { name: string; found: boolean; path: string; version: string; }

export function openEnvDiagnosticsModal(): void {
  const modal = mountModal({
    boxStyle: 'width:680px;height:500px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="env-dlg-title">${L('环境诊断', 'Environment Diagnostics')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="env-pick-dir">${L('选择 TeX 目录…', 'Select TeX Folder…')}</button></div></div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px"><div id="env-list" class="wb-table-wrap"><div class="wb-empty">${L('正在检查…', 'Checking…')}</div></div></div>
      <div class="workbench-foot"><span id="env-bindir" style="font-size:12px;color:var(--ink-muted)"></span><button class="btn-subtle" id="env-close">${L('关闭', 'Close')}</button></div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'env-dlg-title');
  const listEl = qs(modal.box, '#env-list'), binEl = qs(modal.box, '#env-bindir');

  const render = (data: { binDir: string; tools: DiagTool[] }) => {
    if (!modal.backdrop.isConnected) return;
    binEl.textContent = data.binDir ? `${L('编译器目录：', 'TeX bin: ')}${data.binDir}` : L('未检测到 TeX 发行版目录', 'TeX distribution folder not detected');
    const tools = data.tools || [];
    if (!tools.length) { listEl.innerHTML = `<div class="wb-empty">${L('未返回可用工具诊断项', 'No diagnostic items returned')}</div>`; return; }
    listEl.innerHTML = `<table class="wb-table"><thead><tr><th style="width:120px">${L('工具', 'Tool')}</th><th style="width:86px">${L('状态', 'Status')}</th><th>${L('路径与版本', 'Path & Version')}</th></tr></thead><tbody>${tools.map((t) => `
      <tr>
        <td style="font-weight:500;font-family:var(--editor-font)">${escHtml(t.name)}</td>
        <td><span class="wb-badge ${t.found ? 'ok' : 'err'}">${t.found ? L('可用', 'Ready') : L('未找到', 'Missing')}</span></td>
        <td>
          <div style="font-family:var(--editor-font);font-size:11.6px;color:var(--ink-secondary);user-select:text;word-break:break-all">${escHtml(t.path || '—')}</div>
          ${t.version ? `<div style="font-size:11.3px;color:var(--ink-muted);margin-top:2px;user-select:text">${escHtml(t.version)}</div>` : ''}
        </td>
      </tr>`).join('')}</tbody></table>`;
  };

  bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.diagnoseEnv').then(render).catch((err) => {
    if (!modal.backdrop.isConnected) return;
    binEl.textContent = L('诊断失败', 'Check failed');
    listEl.innerHTML = `<div class="wb-empty" style="color:var(--accent-danger)">${L('无法读取本机环境信息：', 'Failed to read local environment: ')}${escHtml(String(err?.message || err || L('未知错误', 'Unknown error')))}</div>`;
  });

  qs(modal.box, '#env-pick-dir').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: L('选择 TeX 编译器 bin 目录', 'Select TeX bin Folder') }).catch(() => ({ path: '' }));
    if (!modal.backdrop.isConnected) return;
    if (picked?.path) {
      const updated = await bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.setBinDir', { dir: picked.path }).catch(() => null);
      if (!modal.backdrop.isConnected) return;
      if (updated) render(updated);
      else binEl.textContent = L('设置 TeX 目录失败', 'Failed to set TeX folder');
    }
  });
  qs(modal.box, '#env-close').addEventListener('click', modal.close);
}
