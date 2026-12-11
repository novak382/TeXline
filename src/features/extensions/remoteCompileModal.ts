import { bridge, RemoteCompileConfig } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

export const DEFAULT_REMOTE_COMPILE: RemoteCompileConfig = {
  host: '',
  port: 22,
  remoteRoot: '',
  engine: 'xelatex',
  syncMode: 'shared-cloud',
};

export function openRemoteCompileModal(opts: {
  lang: Lang;
  config: RemoteCompileConfig;
  onSave: (next: RemoteCompileConfig) => void;
}): void {
  const en = opts.lang === 'en';
  const cfg: RemoteCompileConfig = { ...DEFAULT_REMOTE_COMPILE, ...(opts.config || {}) };

  const { body, footer, close } = createModalShell({
    title: en ? 'Remote SSH Compilation' : 'SSH 远程编译',
    width: 560,
    bodyHtml: `
      <div style="display:grid;grid-template-columns:1fr 96px;gap:8px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'SSH Host' : '主机'}</span>
          <input id="rc-host" class="settings-num" style="width:100%;text-align:left" value="${escHtml(cfg.host)}" placeholder="user@server or ssh-alias" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Port' : '端口'}</span>
          <input id="rc-port" type="number" min="1" max="65535" class="settings-num" style="width:100%;text-align:left" value="${cfg.port || 22}" />
        </label>
      </div>
      <label style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px">
        <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Remote Project Directory' : '远程项目目录'}</span>
        <input id="rc-root" class="settings-num" style="width:100%;text-align:left" value="${escHtml(cfg.remoteRoot)}" placeholder="~/papers/project" />
      </label>
      <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:8px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Engine' : '编译引擎'}</span>
          <select id="rc-engine" class="settings-select" style="width:100%">
            <option value="xelatex"${cfg.engine === 'xelatex' ? ' selected' : ''}>XeLaTeX</option>
            <option value="pdflatex"${cfg.engine === 'pdflatex' ? ' selected' : ''}>pdfLaTeX</option>
            <option value="lualatex"${cfg.engine === 'lualatex' ? ' selected' : ''}>LuaLaTeX</option>
            <option value="latexmk"${cfg.engine === 'latexmk' ? ' selected' : ''}>Latexmk</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Source Sync Mode' : '文件传输方式'}</span>
          <select id="rc-mode" class="settings-select" style="width:100%">
            <option value="shared-cloud"${cfg.syncMode === 'shared-cloud' ? ' selected' : ''}>${en ? 'Shared Cloud Folder' : '共享同步盘（免上传）'}</option>
            <option value="scp-upload"${cfg.syncMode === 'scp-upload' ? ' selected' : ''}>${en ? 'Upload via SCP' : 'SSH 上传源码编译'}</option>
          </select>
        </label>
      </div>
      <div id="rc-status" style="font-size:12px;color:var(--ink-secondary);min-height:18px;word-break:break-word"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" id="rc-test" style="margin-right:auto">${en ? 'Test Connection' : '测试连接'}</button>
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="rc-save">${en ? 'Save' : '保存'}</button>
    `,
  });

  const hostInp = body.querySelector<HTMLInputElement>('#rc-host')!;
  const portInp = body.querySelector<HTMLInputElement>('#rc-port')!;
  const rootInp = body.querySelector<HTMLInputElement>('#rc-root')!;
  const engSel = body.querySelector<HTMLSelectElement>('#rc-engine')!;
  const modeSel = body.querySelector<HTMLSelectElement>('#rc-mode')!;
  const statusEl = body.querySelector<HTMLElement>('#rc-status')!;
  const testBtn = footer.querySelector<HTMLButtonElement>('#rc-test')!;

  const readForm = (): RemoteCompileConfig => ({
    host: hostInp.value.trim(),
    port: Math.max(1, Math.min(65535, parseInt(portInp.value, 10) || 22)),
    remoteRoot: rootInp.value.trim(),
    engine: (engSel.value as RemoteCompileConfig['engine']) || 'xelatex',
    syncMode: modeSel.value === 'scp-upload' ? 'scp-upload' : 'shared-cloud',
  });

  testBtn.addEventListener('click', async () => {
    const next = readForm();
    if (!next.host || !next.remoteRoot) {
      statusEl.style.color = 'var(--accent-danger)';
      statusEl.textContent = en ? 'Enter host and remote directory first' : '请先填写主机与远程项目目录';
      return;
    }
    testBtn.disabled = true;
    statusEl.style.color = 'var(--ink-secondary)';
    statusEl.textContent = en ? 'Testing SSH connection…' : '正在测试 SSH 连接…';
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('tex.remoteTest', { ...next });
      if (r?.ok) {
        statusEl.style.color = 'var(--accent-cool)';
        statusEl.textContent = en ? 'Connection and remote engine verified' : '连接正常，远程引擎与目录可用';
      } else {
        statusEl.style.color = 'var(--accent-danger)';
        statusEl.textContent = (r?.error || (en ? 'Connection failed' : '连接失败')).replace(/\u3002+$/u, '');
      }
    } catch (e: unknown) {
      statusEl.style.color = 'var(--accent-danger)';
      statusEl.textContent = String((e as { message?: string })?.message || e).replace(/\u3002+$/u, '');
    } finally {
      testBtn.disabled = false;
    }
  });

  footer.querySelector('#rc-save')!.addEventListener('click', () => {
    opts.onSave(readForm());
    close();
  });
}
