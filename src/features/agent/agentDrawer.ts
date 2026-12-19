import { bridge, AgentStreamEvent, CliAgentInfo, CliModelOption, Diagnostic } from '../../bridge/nativeBridge';
import { type Lang, type MessageKey, tr } from '../../ui/i18n';
import { monoIcon } from '../../ui/icons';
import { escHtml } from '../../ui/dom';
import { makeReviewId } from '../collaboration/reviewModel';
import { buildLatexAgentContext, formatAgentScopeLabel } from './agentContext';
import { VerifiedAgentPatch, buildAgentSystemPrompt, buildAgentUserPrompt, extractVerifiedAgentEdits } from './agentProtocol';

export type AgentBackendId = 'codex' | 'claude' | 'gemini' | 'openai' | 'anthropic' | 'gemini_api' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama';
interface AgentChatEntry {
  id: string; role: 'user' | 'assistant' | 'error'; text: string; rawOutput?: string; backendLabel?: string;
  docPath?: string; docGen?: number; docVersion?: number; scopeFrom?: number; scopeTo?: number;
  excerpt?: string; patches?: VerifiedAgentPatch[]; rejectedCount?: number; sentToReview?: boolean;
}
export interface AgentDrawerHost {
  getLang: () => Lang; getFileName: () => string; getDocPath: () => string; getDocGen: () => number; getDocVersion: () => number;
  getText: () => string; getSelection: () => { from: number; to: number }; getDiagnostics: () => Diagnostic[];
  getBackendConfig: () => { backend: AgentBackendId; model: string; effort: string; serviceTier: '' | 'standard' | 'fast' | 'flex'; compatUrl: string; ollamaUrl: string };
  saveBackendConfig: (patch: { agentBackend?: AgentBackendId; agentModel?: string; agentEffort?: string; agentServiceTier?: 'standard' | 'fast' | 'flex'; agentCompatUrl?: string; agentOllamaUrl?: string }) => void;
  routePatchesToReview: (patches: VerifiedAgentPatch[], agentName: string) => Promise<boolean>;
  showToast: (msg: string) => void;
}

const DEFAULT_MODELS: Record<AgentBackendId, string> = {
  codex: '', claude: '', gemini: '',
  openai: 'gpt-6.2-sol', anthropic: 'claude-sonnet-5-5', gemini_api: 'gemini-4-carbon',
  deepseek: 'deepseek-chat', qwen: 'qwen-max', kimi: 'kimi-k3.1-pro', glm: 'glm-5.4',
  openai_compat: 'gpt-6.2-sol', ollama: 'qwen3:14b',
};
const MODEL_PRESETS: Record<AgentBackendId, string[]> = {
  codex: [], claude: [], gemini: [],
  openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna'],
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
  gemini_api: ['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-neon', 'gemini-3.8-flash'],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  qwen: ['qwen-max', 'qwen4-max', 'qwen3.8-max', 'qwen-plus', 'qwen3.8-flash'],
  kimi: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
  glm: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash', 'glm-4.7'],
  openai_compat: ['gpt-6.2-sol', 'deepseek-chat', 'qwen-max', 'claude-sonnet-5-5'],
  ollama: ['qwen3:14b', 'qwen3:32b', 'deepseek-r1:14b', 'llama4:scout'],
};
const CLI_INSTALL_CMDS: Record<'codex' | 'claude' | 'gemini', string> = {
  codex: 'npm i -g @openai/codex',
  claude: 'npm i -g @anthropic-ai/claude-code',
  gemini: 'npm i -g @google/gemini-cli',
};
const LEGACY_STALE_MODELS = new Set(['gpt-4.1', 'gpt-4o-mini', 'claude-sonnet-4-20250514', 'gemini-2.5-pro', 'qwen2.5:14b']);
const BACKEND_LABELS: Record<AgentBackendId, string> = {
  codex: 'Codex CLI', claude: 'Claude Code', gemini: 'Gemini CLI',
  openai: 'OpenAI', anthropic: 'Anthropic', gemini_api: 'Google Gemini',
  deepseek: 'DeepSeek', qwen: 'Qwen', kimi: 'Kimi', glm: 'GLM',
  openai_compat: 'OpenAI Compatible', ollama: 'Ollama (Local)',
};
const EFFORT_LABEL_KEYS: Record<string, MessageKey> = {
  low: 'agent.effortLow', medium: 'agent.effortMedium', high: 'agent.effortHigh',
  xhigh: 'agent.effortXhigh', max: 'agent.effortMax', ultra: 'agent.effortUltra',
};
const formatEffort = (e: string, lang: Lang) => (EFFORT_LABEL_KEYS[e] ? tr(lang, EFFORT_LABEL_KEYS[e]) : e);
const resolveActiveModel = (b: AgentBackendId, m: string) => { const t = (m || '').trim(); return !t || LEGACY_STALE_MODELS.has(t) ? DEFAULT_MODELS[b] : t; };
const canonicalOrigin = (p: AgentBackendId, compat: string) =>
  p === 'openai' ? 'https://api.openai.com/v1'
  : p === 'anthropic' ? 'https://api.anthropic.com'
  : p === 'gemini_api' ? 'https://generativelanguage.googleapis.com'
  : p === 'deepseek' ? 'https://api.deepseek.com/v1'
  : p === 'qwen' ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  : p === 'kimi' ? 'https://api.moonshot.cn/v1'
  : p === 'glm' ? 'https://open.bigmodel.cn/api/paas/v4'
  : p === 'openai_compat' ? compat.trim() : '';

export class AgentDrawerController {
  private drawerEl: HTMLElement;
  private visible = false;
  private view: 'assist' | 'accounts' = 'assist';
  private clis: CliAgentInfo[] = [];
  private ollamaModels: string[] = [];
  private credStatuses: Record<string, boolean> = {};
  private entries: AgentChatEntry[] = [];
  private draftPrompt = '';
  private activeJobId: string | null = null;
  private activeEntryId: string | null = null;
  private streamRaf = 0;
  private refreshPromise: Promise<void> | null = null;
  private lastDiscoveredAt = 0;
  private expandedInstallCli: string | null = null;
  private unsubEvent: (() => void) | null = null;

  constructor(container: HTMLElement, private host: AgentDrawerHost) {
    this.drawerEl = document.createElement('aside');
    this.drawerEl.id = 'agent-drawer'; this.drawerEl.className = 'side-drawer agent-drawer';
    this.drawerEl.setAttribute('role', 'region'); this.drawerEl.setAttribute('aria-label', 'AI Agent');
    container.appendChild(this.drawerEl);
    this.unsubEvent = bridge.on('agent.event', (ev: AgentStreamEvent) => this.handleStreamEvent(ev));
  }

  public destroy(): void { this.unsubEvent?.(); this.unsubEvent = null; }
  public isVisible(): boolean { return this.visible; }
  public open(view?: 'assist' | 'accounts'): void {
    if (view) this.view = view;
    this.visible = true;
    this.drawerEl.classList.add('visible');
    this.render();
    if (view === 'accounts' || !this.clis.length || Date.now() - this.lastDiscoveredAt > 15000) void this.refreshConnections(view === 'accounts');
  }
  public close(): void { this.visible = false; this.drawerEl.classList.remove('visible'); }
  public toggle(view?: 'assist' | 'accounts'): void { if (this.visible && (!view || this.view === view)) this.close(); else this.open(view); }

  public refreshConnections(force = false): Promise<void> {
    if (!bridge.isNative) return Promise.resolve();
    if (this.refreshPromise) return this.refreshPromise;
    if (!force && this.clis.length && Date.now() - this.lastDiscoveredAt < 8000) return Promise.resolve();
    this.refreshPromise = (async () => {
      try {
        const [cliRes, credRes] = await Promise.all([
          bridge.invoke<{ clis: CliAgentInfo[]; ollamaModels?: string[] }>('agent.discoverClis').catch(() => ({ clis: [], ollamaModels: [] })),
          bridge.invoke<{ statuses: Record<string, boolean> }>('agent.credStatus', { profileIds: ['openai', 'anthropic', 'gemini_api', 'deepseek', 'qwen', 'kimi', 'glm', 'openai_compat'] }).catch(() => ({ statuses: {} })),
        ]);
        this.clis = cliRes?.clis || [];
        this.ollamaModels = cliRes?.ollamaModels || [];
        this.credStatuses = credRes?.statuses || {};
        this.lastDiscoveredAt = Date.now();
        const cfg = this.host.getBackendConfig();
        const isCli = cfg.backend === 'codex' || cfg.backend === 'claude' || cfg.backend === 'gemini';
        if (isCli && !cfg.model && !this.isBackendReady(cfg.backend)) {
          const readyCli = this.clis.find((c) => c.installed && c.authState === 'ready') || this.clis.find((c) => c.installed);
          if (readyCli && readyCli.id !== cfg.backend) {
            const cap = readyCli.capabilities;
            this.host.saveBackendConfig({
              agentBackend: readyCli.id,
              agentModel: cap?.defaultModel || cap?.models?.[0]?.id || '',
              agentEffort: cap?.defaultEffort || '',
              agentServiceTier: cap?.defaultServiceTier === 'fast' ? 'fast' : 'standard',
            });
          } else if (!readyCli && this.ollamaModels.length > 0) {
            this.host.saveBackendConfig({ agentBackend: 'ollama', agentModel: this.ollamaModels[0], agentEffort: '', agentServiceTier: 'standard' });
          }
        }
      } finally { this.refreshPromise = null; if (this.visible) this.render(); }
    })();
    return this.refreshPromise;
  }

  private handleStreamEvent(ev: AgentStreamEvent): void {
    if (!ev || ev.jobId !== this.activeJobId) return;
    if (ev.kind === 'started') return;
    const entry = this.entries.find((e) => e.id === this.activeEntryId); if (!entry) return;
    if (ev.kind === 'delta' && ev.text) {
      entry.text += ev.text;
      if (!this.streamRaf) this.streamRaf = window.requestAnimationFrame(() => {
        this.streamRaf = 0;
        const pre = this.drawerEl.querySelector<HTMLElement>(`[data-stream-id="${entry.id}"]`);
        if (pre) { pre.textContent = entry.text; const feed = this.drawerEl.querySelector('#ag-feed'); if (feed) feed.scrollTop = feed.scrollHeight; }
      });
      return;
    }
    const en = this.host.getLang() === 'en';
    if (ev.kind === 'done') {
      const full = ev.text || entry.text; entry.rawOutput = full;
      const scope = this.resolveBoundExcerptRange(entry, this.host.getText());
      if (scope) {
        const parsed = extractVerifiedAgentEdits(full, this.host.getText(), scope.from, scope.to);
        entry.text = parsed.cleanExplanation || full; entry.patches = parsed.patches; entry.rejectedCount = parsed.rejectedCount;
      } else {
        entry.text = full.replace(/```texline-edits[\s\S]*?```/gi, '').trim() || full; entry.patches = []; entry.rejectedCount = 1;
        this.host.showToast(tr(en ? 'en' : 'zh', 'agent.targetDocumentOrExcerpt'));
      }
    } else if (ev.kind === 'error') { entry.role = 'error'; entry.text = ev.error || 'Agent request failed'; entry.patches = []; }
    else if (ev.kind === 'cancelled') { if (!entry.text.trim()) entry.text = tr(en ? 'en' : 'zh', 'agent.cancelled'); entry.patches = []; }
    else return;
    this.activeJobId = null; this.activeEntryId = null; this.render();
    if (ev.kind === 'done') {
      const cfg = this.host.getBackendConfig(), info = this.clis.find((c) => c.id === cfg.backend);
      if (info && !info.capabilities?.fromPlanCache) void this.refreshConnections(true);
    }
  }

  private resolveActiveControls(cfg: ReturnType<AgentDrawerHost['getBackendConfig']>): {
    models: CliModelOption[]; modelId: string; modelOpt: CliModelOption | null; effort: string; tier: 'standard' | 'fast';
  } {
    const isCli = cfg.backend === 'codex' || cfg.backend === 'claude' || cfg.backend === 'gemini';
    let models: CliModelOption[] = [];
    let defModel = '', defEffort = '', defTier: 'standard' | 'fast' = 'standard';
    if (isCli) {
      const cap = this.clis.find((c) => c.id === cfg.backend)?.capabilities;
      models = cap?.models || [];
      defModel = cap?.defaultModel || models[0]?.id || '';
      defEffort = cap?.defaultEffort || '';
      defTier = cap?.defaultServiceTier === 'fast' ? 'fast' : 'standard';
    } else {
      const list = cfg.backend === 'ollama' && this.ollamaModels.length ? this.ollamaModels : (MODEL_PRESETS[cfg.backend] || []);
      const effs = cfg.backend === 'openai' ? ['low', 'medium', 'high', 'xhigh'] : [];
      models = list.map((id) => ({ id, name: id, defaultEffort: effs.length ? 'medium' : '', efforts: effs, serviceTiers: [] }));
      defModel = resolveActiveModel(cfg.backend, cfg.model) || models[0]?.id || '';
      if (defModel && !models.some((m) => m.id === defModel)) models = [{ id: defModel, name: defModel, defaultEffort: effs.length ? 'medium' : '', efforts: effs, serviceTiers: [] }, ...models];
    }
    const rawM = (cfg.model || '').trim();
    const modelOpt = models.find((m) => m.id === rawM) || models.find((m) => m.id === defModel) || models[0] || null;
    const modelId = modelOpt ? modelOpt.id : rawM;
    const effs = modelOpt?.efforts || [];
    const effort = effs.length ? (effs.includes(cfg.effort) ? cfg.effort : (effs.includes(defEffort) ? defEffort : (modelOpt?.defaultEffort && effs.includes(modelOpt.defaultEffort) ? modelOpt.defaultEffort : effs[0]))) : '';
    const hasFast = Boolean(modelOpt?.serviceTiers?.some((t) => t.id === 'fast' || t.id === 'priority'));
    const tier: 'standard' | 'fast' = hasFast ? ((cfg.serviceTier === 'fast' || (!cfg.serviceTier && defTier === 'fast')) ? 'fast' : 'standard') : 'standard';
    return { models, modelId, modelOpt, effort, tier };
  }

  private resolveBoundExcerptRange(entry: AgentChatEntry, liveText: string): { from: number; to: number } | null {
    if (this.host.getDocGen() !== entry.docGen || this.host.getDocPath() !== (entry.docPath ?? '')) return null;
    if (this.host.getDocVersion() === entry.docVersion) return { from: entry.scopeFrom ?? 0, to: entry.scopeTo ?? liveText.length };
    if (!entry.excerpt) return null;
    const first = liveText.indexOf(entry.excerpt);
    return first >= 0 && liveText.indexOf(entry.excerpt, first + 1) === -1 ? { from: first, to: first + entry.excerpt.length } : null;
  }

  private async runPrompt(instruction: string): Promise<boolean> {
    const clean = instruction.trim(); if (!clean || this.activeJobId) return false;
    const en = this.host.getLang() === 'en', cfg = this.host.getBackendConfig(), sel = this.host.getSelection();
    const ctx = buildLatexAgentContext({ fileName: this.host.getFileName(), docText: this.host.getText(), selFrom: sel.from, selTo: sel.to, diagnostics: this.host.getDiagnostics() });
    const sysPrompt = buildAgentSystemPrompt(this.host.getLang()), userPrompt = buildAgentUserPrompt(clean, ctx), jobId = makeReviewId('job');
    const ctl = this.resolveActiveControls(cfg);
    const labelParts = [BACKEND_LABELS[cfg.backend] || cfg.backend];
    if (ctl.modelOpt?.name && ctl.modelOpt.name !== 'Auto') labelParts.push(ctl.modelOpt.name);
    if (ctl.effort) labelParts.push(formatEffort(ctl.effort, en ? 'en' : 'zh'));
    if (ctl.tier === 'fast' && ctl.modelOpt?.serviceTiers?.length) labelParts.push('Fast');
    const bot: AgentChatEntry = {
      id: makeReviewId('a'), role: 'assistant', text: '', backendLabel: labelParts.join(' · '),
      docPath: this.host.getDocPath(), docGen: this.host.getDocGen(), docVersion: this.host.getDocVersion(),
      scopeFrom: ctx.scopeFrom, scopeTo: ctx.scopeTo, excerpt: ctx.excerpt,
    };
    this.entries.push({ id: makeReviewId('u'), role: 'user', text: clean }, bot);
    this.activeJobId = jobId; this.activeEntryId = bot.id; this.draftPrompt = ''; this.render();

    const isCli = cfg.backend === 'codex' || cfg.backend === 'claude' || cfg.backend === 'gemini';
    const res = await (isCli
      ? bridge.invoke<{ ok: boolean; error?: string }>('agent.runCli', {
          jobId, cliId: cfg.backend, prompt: `${sysPrompt}\n\n${userPrompt}`,
          model: ctl.modelId, reasoningEffort: ctl.effort, serviceTier: ctl.modelOpt?.serviceTiers?.length ? ctl.tier : '',
        })
      : bridge.invoke<{ ok: boolean; error?: string }>('agent.runHttp', {
          jobId, provider: cfg.backend, profileId: cfg.backend, baseUrl: cfg.backend === 'ollama' ? cfg.ollamaUrl : cfg.compatUrl,
          model: ctl.modelId || resolveActiveModel(cfg.backend, cfg.model), systemPrompt: sysPrompt, userPrompt,
          temperature: 0.2, maxTokens: 4096, reasoningEffort: ctl.effort,
        })
    ).catch((e) => ({ ok: false, error: String(e) }));
    if (!res?.ok) {
      bot.role = 'error'; bot.text = res?.error || (tr(en ? 'en' : 'zh', 'agent.failedToStartAgent'));
      this.activeJobId = null; this.activeEntryId = null; this.render(); return false;
    }
    return true;
  }

  private isBackendReady(id: AgentBackendId): boolean {
    if (id === 'codex' || id === 'claude' || id === 'gemini') {
      const info = this.clis.find((c) => c.id === id);
      return Boolean(info?.installed && info.executable && (info.authState === 'ready' || info.authState === 'unknown'));
    }
    return id === 'ollama' || Boolean(this.credStatuses[id]);
  }

  public render(): void {
    const existingTa = this.drawerEl.querySelector<HTMLTextAreaElement>('#ag-prompt-in');
    const restoreFocus = Boolean(existingTa && document.activeElement === existingTa);
    const selStart = existingTa?.selectionStart || 0, selEnd = existingTa?.selectionEnd || 0;
    const en = this.host.getLang() === 'en', cfg = this.host.getBackendConfig();

    this.drawerEl.innerHTML = `<header class="sd-head"><div class="sd-title">${tr(en ? 'en' : 'zh', 'agent.aiAssistant')}</div><div class="sd-head-acts"><button type="button" class="sd-pill${this.view === 'assist' ? ' active' : ''}" id="ag-view-assist">${tr(en ? 'en' : 'zh', 'agent.chat')}</button><button type="button" class="sd-pill${this.view === 'accounts' ? ' active' : ''}" id="ag-view-acct">${tr(en ? 'en' : 'zh', 'agent.models')}</button><button type="button" class="tb-btn icon-only" id="ag-close" aria-label="${tr(en ? 'en' : 'zh', 'diagClose')}">${monoIcon('close')}</button></div></header><div class="sd-body ag-body" id="ag-body"></div>`;
    this.drawerEl.querySelector<HTMLElement>('#ag-close')!.onclick = () => this.close();
    this.drawerEl.querySelector<HTMLElement>('#ag-view-assist')!.onclick = () => { this.view = 'assist'; this.render(); };
    this.drawerEl.querySelector<HTMLElement>('#ag-view-acct')!.onclick = () => { this.view = 'accounts'; this.render(); void this.refreshConnections(true); };

    const body = this.drawerEl.querySelector<HTMLElement>('#ag-body')!;
    if (this.view === 'accounts') this.renderAccountsView(body, en, cfg);
    else this.renderAssistView(body, en, cfg, this.isBackendReady(cfg.backend), restoreFocus, selStart, selEnd);
  }

  private renderAssistView(body: HTMLElement, en: boolean, cfg: ReturnType<AgentDrawerHost['getBackendConfig']>, ready: boolean, restoreFocus: boolean, selStart: number, selEnd: number): void {
    const sel = this.host.getSelection();
    const ctx = buildLatexAgentContext({ fileName: this.host.getFileName(), docText: this.host.getText(), selFrom: sel.from, selTo: sel.to, diagnostics: this.host.getDiagnostics() });
    const diagChip = ctx.diagCount > 0 ? (tr(en ? 'en' : 'zh', 'agent.diagnosticS', { diagCount: ctx.diagCount })) : '';

    const ctl = this.resolveActiveControls(cfg);
    const hasFast = Boolean(ctl.modelOpt?.serviceTiers?.some((t) => t.id === 'fast' || t.id === 'priority'));
    const ctrlBarHtml = ctl.models.length ? `<div class="ag-ctrl-bar">
      <select class="ag-mini-sel" id="ag-inline-model" title="${tr(en ? 'en' : 'zh', 'agent.model')}">${ctl.models.map((m) => `<option value="${escHtml(m.id)}" ${m.id === ctl.modelId ? 'selected' : ''}>${escHtml(m.name)}</option>`).join('')}</select>
      ${ctl.modelOpt?.efforts.length ? `<select class="ag-mini-sel" id="ag-inline-effort" title="${tr(en ? 'en' : 'zh', 'agent.reasoningEffort')}">${ctl.modelOpt.efforts.map((ef) => `<option value="${escHtml(ef)}" ${ef === ctl.effort ? 'selected' : ''}>${escHtml(formatEffort(ef, en ? 'en' : 'zh'))}</option>`).join('')}</select>` : ''}
      ${hasFast ? `<button type="button" class="ag-mini-toggle${ctl.tier === 'fast' ? ' active' : ''}" id="ag-inline-tier" title="${tr(en ? 'en' : 'zh', 'agent.speedTier')}">${ctl.tier === 'fast' ? 'Fast' : (tr(en ? 'en' : 'zh', 'agent.normal'))}</button>` : ''}
    </div>` : '';

    body.innerHTML = `<div class="ag-status-strip"><button type="button" class="ag-engine-chip" id="ag-switch-acct"><span>${escHtml(BACKEND_LABELS[cfg.backend])}</span><span class="ag-state-lbl">${ready ? (tr(en ? 'en' : 'zh', 'agent.connected')) : (tr(en ? 'en' : 'zh', 'agent.signIn'))}</span></button><div class="ag-strip-right"><span class="sd-meta">${escHtml(formatAgentScopeLabel(ctx, en ? 'en' : 'zh'))}${escHtml(diagChip)}</span>${this.entries.length ? `<button type="button" class="sd-link-btn" id="ag-clear">${tr(en ? 'en' : 'zh', 'agent.clear')}</button>` : ''}</div></div>
      <div class="ag-quick-grid"><button type="button" class="ag-quick-btn" data-q="fix">${tr(en ? 'en' : 'zh', 'agent.fixError')}</button><button type="button" class="ag-quick-btn" data-q="polish">${tr(en ? 'en' : 'zh', 'agent.polishProse')}</button><button type="button" class="ag-quick-btn" data-q="audit">${tr(en ? 'en' : 'zh', 'agent.checkProof')}</button><button type="button" class="ag-quick-btn" data-q="draft">${tr(en ? 'en' : 'zh', 'agent.tableEquation')}</button></div>
      <div class="ag-feed" id="ag-feed">${this.entries.map((e) => {
        const streaming = e.id === this.activeEntryId && Boolean(this.activeJobId), pc = e.patches?.length || 0;
        return `<div class="ag-msg role-${e.role}">${e.backendLabel ? `<div class="sd-meta" style="margin-bottom:4px">${escHtml(e.backendLabel)}${streaming ? (tr(en ? 'en' : 'zh', 'agent.working')) : ''}</div>` : ''}<div class="ag-msg-text" data-stream-id="${escHtml(e.id)}">${escHtml(e.text || (streaming ? '…' : ''))}</div>${pc ? `<div class="ag-patch-card"><div class="ag-patch-head"><span>${tr(en ? 'en' : 'zh', 'agent.editS', { pc })}</span><button type="button" class="btn-primary sd-btn-sm" data-apply-entry="${escHtml(e.id)}" ${e.sentToReview ? 'disabled' : ''}>${e.sentToReview ? (tr(en ? 'en' : 'zh', 'agent.added')) : (tr(en ? 'en' : 'zh', 'agent.review'))}</button></div></div>` : ''}</div>`;
      }).join('')}</div>
      <div class="ag-composer"><div class="ag-composer-shell"><textarea id="ag-prompt-in" class="ag-prompt-ta" rows="2" placeholder="${tr(en ? 'en' : 'zh', 'agent.askAi')}"></textarea><div class="ag-composer-bar">${ctrlBarHtml}<div class="ag-composer-acts">${this.activeJobId ? `<button type="button" class="btn-subtle sd-btn-sm" id="ag-stop">${tr(en ? 'en' : 'zh', 'stopBtn')}</button>` : `<button type="button" class="btn-primary sd-btn-sm" id="ag-send">${tr(en ? 'en' : 'zh', 'agent.send')}</button>`}</div></div></div></div>`;

    const ta = body.querySelector<HTMLTextAreaElement>('#ag-prompt-in')!;
    ta.value = this.draftPrompt; ta.oninput = () => { this.draftPrompt = ta.value; };
    if (restoreFocus) { ta.focus(); try { ta.setSelectionRange(selStart, selEnd); } catch {} }
    const feed = body.querySelector('#ag-feed'); if (feed) feed.scrollTop = feed.scrollHeight;

    body.querySelector<HTMLSelectElement>('#ag-inline-model')?.addEventListener('change', (ev) => {
      const nextM = (ev.target as HTMLSelectElement).value;
      const opt = ctl.models.find((m) => m.id === nextM);
      const nextEff = opt?.efforts.length ? (opt.efforts.includes(ctl.effort) ? ctl.effort : (opt.defaultEffort || opt.efforts[0])) : '';
      const nextTier: 'standard' | 'fast' = opt?.serviceTiers?.some((t) => t.id === 'fast' || t.id === 'priority') ? ctl.tier : 'standard';
      this.host.saveBackendConfig({ agentModel: nextM, agentEffort: nextEff, agentServiceTier: nextTier });
      this.render();
    });
    body.querySelector<HTMLSelectElement>('#ag-inline-effort')?.addEventListener('change', (ev) => {
      this.host.saveBackendConfig({ agentEffort: (ev.target as HTMLSelectElement).value });
      this.render();
    });
    body.querySelector<HTMLButtonElement>('#ag-inline-tier')?.addEventListener('click', () => {
      this.host.saveBackendConfig({ agentServiceTier: ctl.tier === 'fast' ? 'standard' : 'fast' });
      this.render();
    });

    body.querySelector<HTMLElement>('#ag-switch-acct')!.onclick = () => { this.view = 'accounts'; this.render(); void this.refreshConnections(); };
    body.querySelector<HTMLElement>('#ag-clear')?.addEventListener('click', () => { if (this.activeJobId) void bridge.invoke('agent.cancel', { jobId: this.activeJobId }); this.activeJobId = this.activeEntryId = null; this.entries = []; this.draftPrompt = ''; this.render(); });
    body.querySelector<HTMLElement>('#ag-stop')?.addEventListener('click', () => { if (this.activeJobId) void bridge.invoke('agent.cancel', { jobId: this.activeJobId }); });
    const sendNow = () => { const v = ta.value.trim(); if (v && !this.activeJobId) void this.runPrompt(v); };
    body.querySelector<HTMLElement>('#ag-send')?.addEventListener('click', sendNow);
    ta.addEventListener('keydown', (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); sendNow(); } });

    const lang: Lang = en ? 'en' : 'zh';
    const quick: Record<string, string> = {
      fix: tr(lang, 'agent.quickFixPrompt'),
      polish: tr(lang, 'agent.quickPolishPrompt'),
      audit: tr(lang, 'agent.quickAuditPrompt'),
      draft: tr(lang, 'agent.quickDraftPrompt'),
    };
    body.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => { b.onclick = () => { const q = quick[b.dataset.q || '']; if (q) void this.runPrompt(q); }; });
    body.querySelectorAll<HTMLButtonElement>('[data-apply-entry]').forEach((b) => {
      b.onclick = async () => {
        const entry = this.entries.find((x) => x.id === b.dataset.applyEntry);
        if (!entry?.patches?.length || entry.sentToReview) return;
        const live = this.host.getText(), scope = this.resolveBoundExcerptRange(entry, live);
        if (!scope) { this.host.showToast(tr(en ? 'en' : 'zh', 'agent.originalDocumentOrExcerpt')); return; }
        const verified = entry.rawOutput ? extractVerifiedAgentEdits(entry.rawOutput, live, scope.from, scope.to).patches : entry.patches.filter((p) => live.slice(p.from, p.to) === p.oldText);
        if (!verified.length) { this.host.showToast(tr(en ? 'en' : 'zh', 'agent.targetExcerptChangedRe')); return; }
        if (await this.host.routePatchesToReview(verified, entry.backendLabel || 'AI Agent')) { entry.sentToReview = true; this.render(); }
      };
    });
  }

  private renderAccountsView(body: HTMLElement, en: boolean, cfg: ReturnType<AgentDrawerHost['getBackendConfig']>): void {
    const cliMeta: ['codex' | 'claude' | 'gemini', string][] = [['codex', 'OpenAI Codex CLI'], ['claude', 'Claude Code CLI'], ['gemini', 'Gemini CLI']];
    const httpMeta: ['openai' | 'anthropic' | 'gemini_api' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama', string, boolean][] = [
      ['openai', 'OpenAI', true], ['anthropic', 'Anthropic', true], ['gemini_api', 'Google Gemini', true],
      ['deepseek', 'DeepSeek', true], ['qwen', tr(en ? 'en' : 'zh', 'agent.qwenDashscope'), true],
      ['kimi', 'Kimi (Moonshot)', true], ['glm', tr(en ? 'en' : 'zh', 'agent.zhipuGlm'), true],
      ['openai_compat', tr(en ? 'en' : 'zh', 'agent.openaiCompatible'), true], ['ollama', 'Ollama', false],
    ];
    const stateText = (info?: CliAgentInfo) => !info?.installed ? (tr(en ? 'en' : 'zh', 'agent.notInstalled')) : info.authState === 'ready' ? (tr(en ? 'en' : 'zh', 'agent.signedIn')) : info.authState === 'signed_out' ? (tr(en ? 'en' : 'zh', 'agent.signedOut')) : (tr(en ? 'en' : 'zh', 'agent.installed'));
    const isHttp = !['codex', 'claude', 'gemini'].includes(cfg.backend), activeHttp = isHttp ? cfg.backend : 'openai', hasKey = Boolean(this.credStatuses[activeHttp]);

    body.innerHTML = `<section class="sd-section"><div class="sd-section-head"><div class="sd-section-title">${tr(en ? 'en' : 'zh', 'agent.localCli')}</div><button type="button" class="sd-link-btn" id="ag-refresh-cli">${Boolean(this.refreshPromise) ? (tr(en ? 'en' : 'zh', 'agent.checking')) : (tr(en ? 'en' : 'zh', 'agent.refresh'))}</button></div><div class="sd-list">${cliMeta.map(([id, name]) => {
      const info = this.clis.find((x) => x.id === id), sel = cfg.backend === id, showGuide = !info?.installed && this.expandedInstallCli === id;
      return `<div class="sd-card${sel ? ' active' : ''}"><div class="sd-card-top"><span class="sd-author">${name}</span><span class="sd-meta">${escHtml(stateText(info))}${info?.version ? ` · ${escHtml(info.version.slice(0, 24))}` : ''}</span></div>${info?.installed
        ? `<div class="sd-card-actions"><button type="button" class="sd-link-btn" data-cli-login="${id}">${tr(en ? 'en' : 'zh', 'agent.signIn')}</button>${info.executable ? `<button type="button" class="sd-link-btn is-accept" data-use-backend="${id}">${sel ? (tr(en ? 'en' : 'zh', 'agent.active')) : (tr(en ? 'en' : 'zh', 'agent.use'))}</button>` : ''}</div>`
        : `<div class="sd-card-actions"><button type="button" class="sd-link-btn" data-cli-install="${id}">${showGuide ? (tr(en ? 'en' : 'zh', 'agent.hide')) : (tr(en ? 'en' : 'zh', 'agent.install'))}</button></div>${showGuide ? `<div class="ag-cli-guide"><code class="ag-cli-cmd">${escHtml(CLI_INSTALL_CMDS[id])}</code><button type="button" class="sd-link-btn is-accept" data-cli-copy="${id}">${tr(en ? 'en' : 'zh', 'ctxCopy')}</button></div>` : ''}`}</div>`;
    }).join('')}</div></section>
      <section class="sd-section"><div class="sd-section-title">API</div><div class="sd-field-col">
        <label class="sd-field-lbl">${tr(en ? 'en' : 'zh', 'agent.provider')}</label>
        <select id="ag-http-prov" class="sd-input">${httpMeta.map(([id, name, nk]) => `<option value="${id}" ${activeHttp === id ? 'selected' : ''}>${name}${nk && this.credStatuses[id] ? (tr(en ? 'en' : 'zh', 'agent.saved')) : ''}</option>`).join('')}</select>
        <label class="sd-field-lbl">${tr(en ? 'en' : 'zh', 'agent.model')}</label>
        <input id="ag-http-model" list="ag-model-presets" class="sd-input" value="${escHtml(isHttp ? resolveActiveModel(activeHttp, cfg.model) : (activeHttp === 'ollama' && this.ollamaModels[0] ? this.ollamaModels[0] : DEFAULT_MODELS[activeHttp]))}" />
        <datalist id="ag-model-presets">${(activeHttp === 'ollama' && this.ollamaModels.length ? Array.from(new Set([...this.ollamaModels, ...(MODEL_PRESETS.ollama || [])])) : (MODEL_PRESETS[activeHttp] || [])).map((m) => `<option value="${escHtml(m)}"></option>`).join('')}</datalist>
        ${activeHttp === 'openai_compat' || activeHttp === 'ollama' ? `<label class="sd-field-lbl">${tr(en ? 'en' : 'zh', 'agent.baseUrl')}</label><input id="ag-http-url" class="sd-input" value="${escHtml(activeHttp === 'ollama' ? (cfg.ollamaUrl || 'http://127.0.0.1:11434') : (cfg.compatUrl || 'https://api.openai.com/v1'))}" />` : ''}
        ${activeHttp !== 'ollama' ? `<label class="sd-field-lbl">${tr(en ? 'en' : 'zh', 'agent.apiKey')}</label><input id="ag-http-key" type="password" class="sd-input" placeholder="${hasKey ? '••••••••' : 'sk-...'}" />` : ''}
        <div class="sd-bulk-row" style="margin-top:6px">${activeHttp !== 'ollama' && hasKey ? `<button type="button" class="btn-subtle sd-btn-sm" id="ag-del-key">${tr(en ? 'en' : 'zh', 'agent.remove')}</button>` : ''}<button type="button" class="btn-primary sd-btn-sm" id="ag-save-http">${tr(en ? 'en' : 'zh', 'menuSave')}</button></div>
      </div></section>`;

    if (window.__TEXLINE_STORE__) body.querySelector<HTMLElement>('#ag-refresh-cli')!.closest('section')!.hidden = true;
    body.querySelector<HTMLElement>('#ag-refresh-cli')!.onclick = () => void this.refreshConnections(true);
    body.querySelectorAll<HTMLButtonElement>('[data-cli-install]').forEach((b) => {
      b.onclick = () => { const id = b.dataset.cliInstall!; this.expandedInstallCli = this.expandedInstallCli === id ? null : id; this.render(); };
    });
    body.querySelectorAll<HTMLButtonElement>('[data-cli-copy]').forEach((b) => {
      b.onclick = () => {
        const cmd = CLI_INSTALL_CMDS[b.dataset.cliCopy as 'codex' | 'claude' | 'gemini'];
        if (cmd) void navigator.clipboard.writeText(cmd).then(() => this.host.showToast(tr(en ? 'en' : 'zh', 'agent.installCommandCopied'))).catch(() => {});
      };
    });
    body.querySelectorAll<HTMLButtonElement>('[data-cli-login]').forEach((b) => {
      b.onclick = async () => {
        const r = await bridge.invoke<{ ok: boolean; error?: string }>('agent.openCliLogin', { cliId: b.dataset.cliLogin! }).catch((e) => ({ ok: false, error: String(e) }));
        this.host.showToast(r.ok ? (tr(en ? 'en' : 'zh', 'agent.openedOfficialLoginWindow')) : (r.error || 'Login launch failed'));
      };
    });
    body.querySelectorAll<HTMLButtonElement>('[data-use-backend]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.useBackend as AgentBackendId;
        const cap = this.clis.find((c) => c.id === id)?.capabilities;
        this.host.saveBackendConfig({
          agentBackend: id,
          agentModel: cap?.defaultModel || cap?.models?.[0]?.id || '',
          agentEffort: cap?.defaultEffort || '',
          agentServiceTier: cap?.defaultServiceTier === 'fast' ? 'fast' : 'standard',
        });
        this.view = 'assist'; this.render();
      };
    });
    const provSel = body.querySelector<HTMLSelectElement>('#ag-http-prov')!;
    provSel.onchange = () => { const next = provSel.value as AgentBackendId; this.host.saveBackendConfig({ agentBackend: next, agentModel: DEFAULT_MODELS[next] }); this.render(); };
    body.querySelector<HTMLElement>('#ag-del-key')?.addEventListener('click', async () => {
      const r = await bridge.invoke<{ ok: boolean }>('agent.credDelete', { profileId: activeHttp }).catch(() => ({ ok: false }));
      if (!r?.ok) { this.host.showToast(tr(en ? 'en' : 'zh', 'agent.failedRemovingCredential')); return; }
      this.credStatuses[activeHttp] = false; this.host.showToast(tr(en ? 'en' : 'zh', 'agent.credentialRemoved')); this.render();
    });
    body.querySelector<HTMLElement>('#ag-save-http')!.onclick = async () => {
      const prov = provSel.value as AgentBackendId, model = body.querySelector<HTMLInputElement>('#ag-http-model')!.value.trim() || DEFAULT_MODELS[prov];
      const urlInp = body.querySelector<HTMLInputElement>('#ag-http-url'), keyInp = body.querySelector<HTMLInputElement>('#ag-http-key');
      const nextUrl = urlInp?.value.trim() || '', rawKey = keyInp?.value.trim() || '';
      if (prov === 'openai_compat' && nextUrl && nextUrl !== (cfg.compatUrl || '') && !rawKey && this.credStatuses.openai_compat) {
        await bridge.invoke('agent.credDelete', { profileId: 'openai_compat' }).catch(() => {}); this.credStatuses.openai_compat = false;
      }
      if (rawKey) {
        const sr = await bridge.invoke<{ ok: boolean; error?: string }>('agent.credSet', { profileId: prov, secret: rawKey, origin: canonicalOrigin(prov, nextUrl || cfg.compatUrl || '') }).catch((e) => ({ ok: false, error: String(e) }));
        if (!sr.ok) { this.host.showToast(sr.error || 'Failed storing credential'); return; }
        this.credStatuses[prov] = true;
      }
      this.host.saveBackendConfig({ agentBackend: prov, agentModel: model, ...(prov === 'ollama' && urlInp ? { agentOllamaUrl: nextUrl } : {}), ...(prov === 'openai_compat' && urlInp ? { agentCompatUrl: nextUrl } : {}) });
      this.view = 'assist'; this.render();
      this.host.showToast(tr(en ? 'en' : 'zh', 'agent.switchedTo', { v0: BACKEND_LABELS[prov] }));
    };
  }
}
