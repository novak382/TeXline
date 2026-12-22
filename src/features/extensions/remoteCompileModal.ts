import { bridge, RemoteCompileConfig } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, tr } from '../../ui/i18n';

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
    title: tr(en ? 'en' : 'zh', 'ssh.remoteSshCompilation'),
    width: 560,
    bodyHtml: `
      <div style="display:grid;grid-template-columns:1fr 96px;gap:8px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'ssh.sshHost')}</span>
          <input id="rc-host" class="settings-num" style="width:100%;text-align:left" value="${escHtml(cfg.host)}" placeholder="user@server or ssh-alias" />
        </label>
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'ssh.port')}</span>
          <input id="rc-port" type="number" min="1" max="65535" class="settings-num" style="width:100%;text-align:left" value="${cfg.port || 22}" />
        </label>
      </div>
      <label style="display:flex;flex-direction:column;gap:4px;margin-bottom:10px">
        <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'ssh.remoteProjectDirectory')}</span>
        <input id="rc-root" class="settings-num" style="width:100%;text-align:left" value="${escHtml(cfg.remoteRoot)}" placeholder="~/papers/project" />
      </label>
      <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:8px;margin-bottom:10px">
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'ssh.engine')}</span>
          <select id="rc-engine" class="settings-select" style="width:100%">
            <option value="xelatex"${cfg.engine === 'xelatex' ? ' selected' : ''}>XeLaTeX</option>
            <option value="pdflatex"${cfg.engine === 'pdflatex' ? ' selected' : ''}>pdfLaTeX</option>
            <option value="lualatex"${cfg.engine === 'lualatex' ? ' selected' : ''}>LuaLaTeX</option>
            <option value="latexmk"${cfg.engine === 'latexmk' ? ' selected' : ''}>Latexmk</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:4px">
          <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'ssh.sourceSyncMode')}</span>
          <select id="rc-mode" class="settings-select" style="width:100%">
            <option value="shared-cloud"${cfg.syncMode === 'shared-cloud' ? ' selected' : ''}>${tr(en ? 'en' : 'zh', 'ssh.sharedCloudFolder')}</option>
            <option value="scp-upload"${cfg.syncMode === 'scp-upload' ? ' selected' : ''}>${tr(en ? 'en' : 'zh', 'ssh.uploadViaScp')}</option>
          </select>
        </label>
      </div>
      <div id="rc-status" style="font-size:12px;color:var(--ink-secondary);min-height:18px;word-break:break-word"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" id="rc-test" style="margin-right:auto">${tr(en ? 'en' : 'zh', 'ssh.testConnection')}</button>
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="rc-save">${tr(en ? 'en' : 'zh', 'menuSave')}</button>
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
      statusEl.textContent = tr(en ? 'en' : 'zh', 'ssh.enterHostAndRemote');
      return;
    }
    testBtn.disabled = true;
    statusEl.style.color = 'var(--ink-secondary)';
    statusEl.textContent = tr(en ? 'en' : 'zh', 'ssh.testingSshConnection');
    try {
      const r = await bridge.invoke<{ ok?: boolean; error?: string }>('tex.remoteTest', { ...next });
      if (r?.ok) {
        statusEl.style.color = 'var(--accent-cool)';
        statusEl.textContent = tr(en ? 'en' : 'zh', 'ssh.connectionAndRemoteEngine');
      } else {
        statusEl.style.color = 'var(--accent-danger)';
        statusEl.textContent = (r?.error || (tr(en ? 'en' : 'zh', 'ssh.connectionFailed'))).replace(/\u3002+$/u, '');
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
