import { bridge } from '../../bridge/nativeBridge';
import { IS_IPADOS } from '../../bridge/platform';
import { tr, type Lang } from '../../ui/i18n';
import { escHtml } from '../../ui/dom';
import {
  buildGenericMcpSnippet,
  inspectClientConfig,
  mergeClientConfig,
  removeClientConfig,
  type DetectedClientRaw,
  type LocalAgentClientId,
} from './localAgentClients';

export interface LocalAgentStatusPayload {
  enabled: boolean;
  allowAutoWrite: boolean;
  running: boolean;
  port: number;
  exePath: string;
  discoveryPath?: string;
  cliPathEnabled: boolean;
  cliShimPath?: string;
  platform?: string;
  workspaceDir?: string;
  paused?: boolean;
  controlEpoch?: number;
  error?: string;
}

export interface LocalAgentTestResult {
  ok: boolean;
  latencyMs?: number;
  connected?: boolean;
  toolCount?: number;
  error?: string;
}

export interface LocalAgentUiPreview {
  status: LocalAgentStatusPayload;
  clients: DetectedClientRaw[];
  testState?: { kind: 'idle' | 'testing' | 'ok' | 'off' | 'fail'; ms?: number; reason?: string };
}

const CLIENT_ORDER: LocalAgentClientId[] = ['codex', 'claudeCode', 'claudeDesktop', 'cursor', 'antigravity'];
const CLIENT_NAME_KEYS: Record<LocalAgentClientId, Parameters<typeof tr>[1]> = {
  codex: 'localAgent.clientCodex',
  claudeCode: 'localAgent.clientClaudeCode',
  claudeDesktop: 'localAgent.clientClaudeDesktop',
  cursor: 'localAgent.clientCursor',
  antigravity: 'localAgent.clientAntigravity',
};

export type AgentOptions = { localAgentEnabled?: boolean; localAgentAllowAutoWrite?: boolean };
export interface ConnectionHost {
  getLang: () => Lang;
  onStatus: (status: LocalAgentStatusPayload) => void;
  apply: (options: AgentOptions) => Promise<LocalAgentStatusPayload | null>;
  showToast: (text: string) => void;
}

const isDesktopLocalAgentTransport = () =>
  Boolean(bridge.isNative) &&
  (bridge.transport === 'webview2' || bridge.transport === 'webkit' || bridge.transport === undefined);

export function confirmAutoWrite(current: boolean, next: boolean, lang: Lang): boolean {
  return !next || current || window.confirm(tr(lang, 'localAgent.confirm'));
}

export class LocalAgentPanel {
  private localAgentStatus: LocalAgentStatusPayload | null = null;
  private localAgentRawClients: DetectedClientRaw[] = [];
  private localAgentExePath = '';
  private localAgentLoaded = false;
  private localAgentBusy = false;
  private localAgentTestState: { kind: 'idle' | 'testing' | 'ok' | 'off' | 'fail'; ms?: number; reason?: string } = { kind: 'idle' };
  private localAgentCopied = false;
  private localAgentPreviewOverride: LocalAgentUiPreview | null = null;
  private modalOpenGen = 0;
  private detecting: number | null = null;

  private root?: HTMLElement;
  private expanded = false;
  private filter = '';
  private updating = false;
  private queued?: AgentOptions;

  constructor(private host: ConnectionHost) {}

  setPreview(preview: LocalAgentUiPreview | null): void {
    this.localAgentPreviewOverride = preview;
    this.localAgentStatus = preview?.status ?? null;
    this.localAgentRawClients = preview?.clients ?? [];
    this.localAgentLoaded = !!preview;
    this.localAgentTestState = preview?.testState ?? { kind: 'idle' };
    this.renderPage();
  }

  reset(): void {
    ++this.modalOpenGen;
    this.root = undefined;
    this.localAgentStatus = this.localAgentPreviewOverride?.status ?? null;
    this.localAgentRawClients = this.localAgentPreviewOverride?.clients ?? [];
    this.localAgentExePath = this.localAgentStatus?.exePath ?? '';
    this.expanded = false;
    this.localAgentLoaded = !!this.localAgentPreviewOverride;
    this.localAgentTestState = this.localAgentPreviewOverride?.testState ?? { kind: 'idle' };
    this.localAgentCopied = false;
  }

  mount(root: HTMLElement, filter = ''): void {
    if (this.root) {
      const previous = this.root.querySelector('details');
      if (previous && !this.filter) this.expanded = previous.open;
    }
    this.root = root;
    this.filter = filter;
    this.renderPage();
    if (!this.localAgentLoaded && this.detecting !== this.modalOpenGen) void this.refreshLocalAgentState();
  }

  async change(options: AgentOptions): Promise<void> {
    if (this.localAgentPreviewOverride) return;
    if (this.updating) {
      this.queued = { ...this.queued, ...options };
      return;
    }
    this.updating = true;
    ++this.modalOpenGen;
    this.localAgentTestState = { kind: 'idle' };
    this.renderPage();
    try {
      const result = await this.host.apply(options);
      if (result) {
        this.localAgentStatus = result;
        this.host.onStatus(result);
      }
    } finally {
      this.updating = false;
      if (this.queued) {
        const pending = this.queued;
        this.queued = undefined;
        return this.change(pending);
      }
      await this.refreshLocalAgentState();
      this.renderPage();
    }
  }

  private async refreshLocalAgentState(): Promise<void> {
    if (this.localAgentPreviewOverride || this.updating || !this.root) return;
    if (!isDesktopLocalAgentTransport() || IS_IPADOS || (window as any).__TEXLINE_STORE__) {
      this.localAgentLoaded = true;
      return;
    }
    const snapGen = ++this.modalOpenGen;
    this.detecting = snapGen;
    try {
      const [statusRes, detectRes] = await Promise.all([
        bridge.invoke<LocalAgentStatusPayload>('localAgent.status').catch(() => null),
        bridge.invoke<{ exePath?: string; clients?: DetectedClientRaw[] }>('localAgent.detectClients').catch(() => null),
      ]);
      if (snapGen !== this.modalOpenGen || this.localAgentPreviewOverride) return;
      if (statusRes) {
        this.localAgentStatus = statusRes;
        this.host.onStatus(statusRes);
      }
      const rawClients = Array.isArray(detectRes?.clients) ? detectRes!.clients : [];
      this.localAgentRawClients = rawClients;
      this.localAgentExePath = detectRes?.exePath || statusRes?.exePath || '';
      this.localAgentLoaded = true;
      this.renderPage();
    } catch {
      if (snapGen === this.modalOpenGen) this.localAgentLoaded = true;
    } finally {
      if (this.detecting === snapGen) this.detecting = null;
    }
  }

  private renderPage(): void {
    if (!this.root) return;
    const l = this.host.getLang();
    const root = this.root;
    const current = root.querySelector('details');
    if (current && !this.filter) this.expanded = current.open;
    root.replaceChildren();
    if ((window as any).__TEXLINE_STORE__) {
      root.textContent = tr(l, 'localAgent.unsupportedStore');
      return;
    }
    const status = this.localAgentStatus;
    const enabled = Boolean(status?.enabled);
    const allowAutoWrite = Boolean(status?.allowAutoWrite);
    const running = Boolean(status?.running && status.port > 0);
    const exePath = this.localAgentExePath || status?.exePath || '';
    const front = document.createElement('div');
    front.className = 'settings-card';
    const checking = !this.localAgentLoaded && !this.localAgentPreviewOverride && isDesktopLocalAgentTransport() && !IS_IPADOS;
    if (checking) front.setAttribute('aria-busy', 'true');
    const details = document.createElement('details');
    details.className = 'settings-details la-advanced';
    const summary = document.createElement('summary');
    summary.textContent = tr(l, 'localAgent.advanced');
    details.append(summary);
    details.open = this.expanded || !!this.filter;
    details.ontoggle = () => { if (details.isConnected && !this.filter) this.expanded = details.open; };
    const extra = document.createElement('div');
    extra.className = 'settings-card';
    details.append(extra);
    const laRow = (parent: HTMLElement, kw: string, build: (r: HTMLElement) => void) => {
      if (this.filter && !kw.toLowerCase().includes(this.filter)) return;
      const r = document.createElement('div');
      r.className = 'settings-card-row la-row';
      build(r);
      parent.append(r);
    };
    const toggle = (parent: HTMLElement, key: 'localAgent.enable' | 'localAgent.allowAutoWrite', value: boolean, update: (v: boolean) => void) => {
      laRow(parent, 'ai agent mcp ' + tr(l, key), r => {
        const label = document.createElement('label');
        label.className = 'toggle-row';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = value;
        input.disabled = !status || this.updating || (key === 'localAgent.allowAutoWrite' && !enabled);
        input.onchange = () => {
          const next = input.checked;
          input.checked = value;
          if (key === 'localAgent.allowAutoWrite' && !confirmAutoWrite(value, next, l)) return;
          update(next);
        };
        label.append(tr(l, key), input);
        r.append(label);
      });
    };
    toggle(front, 'localAgent.enable', enabled, next => void this.change({
      localAgentEnabled: next,
    }));
    const byId = new Map<LocalAgentClientId, DetectedClientRaw>();
    for (const c of this.localAgentRawClients) byId.set(c.id, c);
    const canMutateClients = this.localAgentLoaded && Boolean(exePath) && !this.localAgentBusy;

    for (const cid of CLIENT_ORDER) {
      const rawFromNative = byId.get(cid);
      const raw: DetectedClientRaw = rawFromNative || {
        id: cid,
        format: cid === 'codex' ? 'toml' : 'json',
        configPath: '',
        installed: false,
        configExists: false,
        status: 'absent',
        sha256: '',
        content: '',
      };
      const info = inspectClientConfig(raw, exePath);
      const name = tr(l, CLIENT_NAME_KEYS[cid]);
      let statusLabel = info.installed ? tr(l, 'localAgent.stateDisconnected') : tr(l, 'localAgent.stateNotInstalled');
      let statusCls = 'la-status-text';
      let btnLabel = tr(l, 'localAgent.btnConnect');
      let btnCls = info.installed ? 'la-action-btn is-accent' : 'la-action-btn';
      let action: 'connect' | 'remove' | 'none' = 'connect';

      if (checking) {
        statusLabel = tr(l, 'localAgent.testing');
        action = 'none';
      } else if (info.state === 'connected') {
        statusLabel = tr(l, 'localAgent.stateConnected');
        statusCls = 'la-status-text is-ok';
        btnLabel = tr(l, 'localAgent.btnRemove');
        btnCls = 'la-action-btn is-remove';
        action = 'remove';
      } else if (info.state === 'stale') {
        statusLabel = tr(l, 'localAgent.stateStale');
        statusCls = 'la-status-text is-warn';
        btnLabel = tr(l, 'localAgent.btnUpdatePath');
        btnCls = 'la-action-btn is-accent';
        action = 'connect';
      } else if (info.state === 'invalid') {
        statusLabel = tr(l, 'localAgent.stateInvalid');
        statusCls = 'la-status-text is-warn';
        btnLabel = tr(l, 'localAgent.btnConnect');
        btnCls = 'la-action-btn';
        action = 'none';
      }
      const clientReady = canMutateClients && Boolean(rawFromNative) && (info.status === 'absent' || info.status === 'loaded');

      laRow(front, `mcp client ${cid} ${name} 接入 配置`, (r) => {
        r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(name)}</span><div class="la-row-right"><span class="${statusCls}">${escHtml(statusLabel)}</span><button type="button" class="${btnCls}" data-la-client="${cid}"${action === 'none' || !clientReady ? ' disabled' : ''}>${escHtml(btnLabel)}</button></div></div>`;
        const btn = r.querySelector<HTMLButtonElement>('[data-la-client]')!;
        if (action === 'none' || !clientReady) return;
        btn.addEventListener('click', async () => {
          if (this.localAgentBusy) return;
          if (this.localAgentPreviewOverride || !isDesktopLocalAgentTransport()) return;
          this.localAgentBusy = true;
          this.renderPage();
          try {
            const mutation = action === 'connect'
              ? mergeClientConfig(raw.format, raw.content || '', exePath)
              : removeClientConfig(raw.format, raw.content || '');
            if (!mutation.ok) {
              this.host.showToast(tr(l, 'localAgent.writeFailed', { reason: mutation.error || '' }));
              return;
            }
            const casGuard = info.status === 'absent'
              ? { expectAbsent: true }
              : { expectedSha256: info.sha256 };
            const wr = await bridge.invoke<{ ok: boolean; error?: string }>('localAgent.writeClientConfig', {
              clientId: cid,
              content: mutation.content,
              ...casGuard,
            }).catch((e: any) => ({ ok: false, error: String(e?.message || e || 'RPC error') }));
            if (wr?.ok) {
              if (action === 'connect' && !this.localAgentStatus?.enabled) {
                await this.change({ localAgentEnabled: true });
              } else {
                await this.refreshLocalAgentState();
              }
              this.host.showToast(tr(l, action === 'connect' ? 'localAgent.connectedToast' : 'localAgent.removedToast', { name }));
            } else {
              this.host.showToast(tr(l, 'localAgent.writeFailed', { reason: wr?.error || '' }));
              await this.refreshLocalAgentState();
            }
          } finally {
            this.localAgentBusy = false;
            if (this.root?.isConnected) this.renderPage();
          }
        });
      });
    }
    toggle(extra, 'localAgent.allowAutoWrite', allowAutoWrite, next => void this.change({
      localAgentAllowAutoWrite: next,
    }));
    laRow(extra, `mcp test connection check 自检 测试连接 ${tr(l, 'localAgent.connCheck')}`, (r) => {
      let stText = running
        ? tr(l, 'localAgent.statusRunning', { port: String(status!.port) })
        : tr(l, 'localAgent.statusStopped');
      let stClass = !this.updating && running ? 'la-status-text is-mono' : 'la-status-text';
      const ts = this.localAgentTestState;
      if (!this.updating) {
        if (ts.kind === 'testing') {
          stText = tr(l, 'localAgent.testing');
          stClass = 'la-status-text';
        } else if (ts.kind === 'ok') {
          stText = tr(l, 'localAgent.testOk', { ms: String(ts.ms ?? 0) });
          stClass = 'la-status-text is-ok';
        } else if (ts.kind === 'off') {
          stText = tr(l, 'localAgent.testOff');
          stClass = 'la-status-text';
        } else if (ts.kind === 'fail') {
          stText = tr(l, 'localAgent.testFail', { reason: ts.reason || '' });
          stClass = 'la-status-text is-warn';
        }
      }
      const testDisabled = !enabled || this.updating || (!running && !this.localAgentPreviewOverride) || ts.kind === 'testing';
      r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(tr(l, 'localAgent.connCheck'))}</span><div class="la-row-right"><span class="${stClass}">${escHtml(stText)}</span><button type="button" class="la-action-btn" data-la-test${testDisabled ? ' disabled' : ''}>${escHtml(tr(l, 'localAgent.testBtn'))}</button></div></div>`;
      r.querySelector<HTMLButtonElement>('[data-la-test]')!.addEventListener('click', async () => {
        if (testDisabled) return;
        if (this.localAgentPreviewOverride) {
          this.localAgentTestState = { kind: 'ok', ms: 38 };
          this.renderPage();
          return;
        }
        const snapGen = this.modalOpenGen;
        this.localAgentTestState = { kind: 'testing' };
        this.renderPage();
        const res = await bridge.invoke<LocalAgentTestResult>('localAgent.testMcp').catch((e: any): LocalAgentTestResult => ({
          ok: false,
          connected: false,
          error: String(e?.message || e || 'RPC error'),
        }));
        if (snapGen !== this.modalOpenGen) return;
        if (res?.ok && res?.connected) {
          this.localAgentTestState = { kind: 'ok', ms: Math.max(1, Math.round(res.latencyMs ?? 0)) };
        } else if (!this.localAgentStatus?.enabled) {
          this.localAgentTestState = { kind: 'off' };
        } else {
          this.localAgentTestState = { kind: 'fail', reason: (res?.error || 'MCP error').slice(0, 64) };
        }
        if (this.root?.isConnected) this.renderPage();
      });
    });
    laRow(extra, `mcp generic json snippet 复制配置 ${tr(l, 'localAgent.clientGeneric')}`, (r) => {
      const btnText = this.localAgentCopied ? tr(l, 'localAgent.copied') : tr(l, 'localAgent.btnCopy');
      r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(tr(l, 'localAgent.clientGeneric'))}</span><div class="la-row-right"><button type="button" class="la-action-btn" data-la-copy>${escHtml(btnText)}</button></div></div>`;
      r.querySelector<HTMLButtonElement>('[data-la-copy]')!.addEventListener('click', async () => {
        const snippet = buildGenericMcpSnippet(exePath);
        try { await navigator.clipboard.writeText(snippet); } catch { return; }
        this.localAgentCopied = true;
        this.renderPage();
        window.setTimeout(() => {
          this.localAgentCopied = false;
          if (this.root?.isConnected) this.renderPage();
        }, 1500);
      });
    });
    laRow(extra, `cli path command line texline 命令行 ${tr(l, 'localAgent.enableCli')}`, (r) => {
      const cliOn = Boolean(status?.cliPathEnabled);
      r.innerHTML = `<label class="toggle-row"><span>${escHtml(tr(l, 'localAgent.enableCli'))}</span><input type="checkbox" ${cliOn ? 'checked' : ''} /></label>`;
      const inp = r.querySelector('input')!;
      inp.disabled = !status;
      inp.addEventListener('change', async () => {
        const nextVal = inp.checked;
        if (this.localAgentPreviewOverride) {
          if (this.localAgentStatus) this.localAgentStatus.cliPathEnabled = nextVal;
          return;
        }
        if (!isDesktopLocalAgentTransport()) return;
        inp.disabled = true;
        const res = await bridge.invoke<{ ok: boolean; cliPathEnabled?: boolean; error?: string }>('localAgent.setCliPath', { enabled: nextVal })
          .catch((e: any) => ({ ok: false, cliPathEnabled: !nextVal, error: String(e?.message || e || 'RPC error') }));
        inp.disabled = false;
        if (res?.ok) {
          if (this.localAgentStatus) this.localAgentStatus.cliPathEnabled = Boolean(res.cliPathEnabled ?? nextVal);
          this.host.showToast(tr(l, 'localAgent.cliUpdated'));
        } else {
          inp.checked = !nextVal;
          this.host.showToast(tr(l, 'localAgent.cliFailed', { reason: res?.error || '' }));
        }
      });
    });
    if (front.childElementCount) root.append(front);
    if (extra.childElementCount) root.append(details);
  }
}
