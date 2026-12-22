import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';

interface DiagTool { name: string; found: boolean; path: string; version: string; }

export function openEnvDiagnosticsModal(): void {
  const modal = mountModal({
    boxStyle: 'width:680px;height:500px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="env-dlg-title">${t('envDiag.environmentDiagnostics')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="env-pick-dir">${t('envDiag.selectTexFolder')}</button></div></div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px"><div id="env-list" class="wb-table-wrap"><div class="wb-empty">${t('envDiag.checking')}</div></div></div>
      <div class="workbench-foot"><span id="env-bindir" style="font-size:12px;color:var(--ink-muted)"></span><button class="btn-subtle" id="env-close">${t('diagClose')}</button></div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'env-dlg-title');
  const listEl = qs(modal.box, '#env-list'), binEl = qs(modal.box, '#env-bindir');

  const render = (data: { binDir: string; tools: DiagTool[] }) => {
    if (!modal.backdrop.isConnected) return;
    binEl.textContent = data.binDir ? `${t('envDiag.texBin')}${data.binDir}` : t('envDiag.texDistributionFolderNot');
    const tools = data.tools || [];
    if (!tools.length) { listEl.innerHTML = `<div class="wb-empty">${t('envDiag.noDiagnosticItemsReturned')}</div>`; return; }
    listEl.innerHTML = `<table class="wb-table"><thead><tr><th style="width:120px">${t('envDiag.tool')}</th><th style="width:86px">${t('envDiag.status')}</th><th>${t('envDiag.pathVersion')}</th></tr></thead><tbody>${tools.map((tool) => `
      <tr>
        <td style="font-weight:500;font-family:var(--editor-font)">${escHtml(tool.name)}</td>
        <td><span class="wb-badge ${tool.found ? 'ok' : 'err'}">${tool.found ? t('envDiag.ready') : t('envDiag.missing')}</span></td>
        <td>
          <div style="font-family:var(--editor-font);font-size:11.6px;color:var(--ink-secondary);user-select:text;word-break:break-all">${escHtml(tool.path || '—')}</div>
          ${tool.version ? `<div style="font-size:11.3px;color:var(--ink-muted);margin-top:2px;user-select:text">${escHtml(tool.version)}</div>` : ''}
        </td>
      </tr>`).join('')}</tbody></table>`;
  };

  bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.diagnoseEnv').then(render).catch((err) => {
    if (!modal.backdrop.isConnected) return;
    binEl.textContent = t('envDiag.checkFailed');
    listEl.innerHTML = `<div class="wb-empty" style="color:var(--accent-danger)">${t('envDiag.failedToReadLocal')}${escHtml(String(err?.message || err || t('envDiag.unknownError')))}</div>`;
  });

  qs(modal.box, '#env-pick-dir').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: t('envDiag.selectTexBinFolder') }).catch(() => ({ path: '' }));
    if (!modal.backdrop.isConnected) return;
    if (picked?.path) {
      const updated = await bridge.invoke<{ binDir: string; tools: DiagTool[] }>('tex.setBinDir', { dir: picked.path }).catch(() => null);
      if (!modal.backdrop.isConnected) return;
      if (updated) render(updated);
      else binEl.textContent = t('envDiag.failedToSetTex');
    }
  });
  qs(modal.box, '#env-close').addEventListener('click', modal.close);
}
