import { LocalAgentPanel, type ConnectionHost } from './localAgentPanel';
import { bridge, AgentStreamEvent, CliAgentInfo, CliModelOption, Diagnostic } from '../../bridge/nativeBridge';
import { type Lang, type MessageKey, tr } from '../../ui/i18n';
import { monoIcon } from '../../ui/icons';
import { escHtml } from '../../ui/dom';
import { loadKatex, renderKatexToStringSync } from '../../editor/mathPreview';
import { makeReviewId } from '../collaboration/reviewModel';
import { buildLatexAgentContext, formatAgentScopeLabel } from './agentContext';
import {
  type AgentHistoryMessage,
  type VerifiedAgentPatch,
  buildAgentSystemPrompt,
  buildAgentUserPrompt,
  buildDefaultProjectAgentsMdTemplate,
  buildPatchPreviewLines,
  extractVerifiedAgentEdits,
  renderAgentMarkdownHtml,
} from './agentProtocol';

export type AgentBackendId = 'codex' | 'claude' | 'gemini' | 'openai' | 'anthropic' | 'gemini_api' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama';

interface AgentChatEntry {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  rawOutput?: string;
  backendLabel?: string;
  docPath?: string;
  docGen?: number;
  docVersion?: number;
  scopeFrom?: number;
  scopeTo?: number;
  excerpt?: string;
  patches?: VerifiedAgentPatch[];
  rejectedCount?: number;
  sentToReview?: boolean;
}

export interface ProjectAgentsMdState {
  exists: boolean;
  content: string;
  path: string;
}

export interface AgentDrawerHost {
  connections: ConnectionHost;
  onStreaming: (busy: boolean) => void;
  getLang: () => Lang;
  getFileName: () => string;
  getDocPath: () => string;
  getDocGen: () => number;
  getDocVersion: () => number;
  getText: () => string;
  getSelection: () => { from: number; to: number };
  getDiagnostics: () => Diagnostic[];
  getBackendConfig: () => { backend: AgentBackendId; model: string; effort: string; serviceTier: '' | 'standard' | 'fast' | 'flex'; compatUrl: string; ollamaUrl: string };
  saveBackendConfig: (patch: { agentBackend?: AgentBackendId; agentModel?: string; agentEffort?: string; agentServiceTier?: 'standard' | 'fast' | 'flex'; agentCompatUrl?: string; agentOllamaUrl?: string }) => void;
  routePatchesToReview: (patches: VerifiedAgentPatch[], agentName: string) => Promise<boolean>;
  readProjectAgentsMd?: () => Promise<ProjectAgentsMdState>;
  createProjectAgentsMd?: (content: string) => Promise<{ ok: boolean; path?: string; existed?: boolean; error?: string }>;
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
const resolveActiveModel = (b: AgentBackendId, m: string) => { const trimmed = (m || '').trim(); return !trimmed || LEGACY_STALE_MODELS.has(trimmed) ? DEFAULT_MODELS[b] : trimmed; };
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
  private view: 'assist' | 'connect' | 'accounts' = 'assist';
  private clis: CliAgentInfo[] = [];
  private ollamaModels: string[] = [];
  private credStatuses: Record<string, boolean> = {};
  private entries: AgentChatEntry[] = [];
  private activeProjectKey = '';
  private historyByProject = new Map<string, AgentChatEntry[]>();
  private draftPrompt = '';
  private panel: LocalAgentPanel;
  private activeJobId: string | null = null;
  private activeEntryId: string | null = null;
  private activeJobProjectKey = '';
  private streamRaf = 0;
  private composing = false;
  private renderPending = false;
  private renderedProject = '';

  private readingPosition(): number | null {
    const feed = this.drawerEl.querySelector<HTMLElement>('#ag-feed');
    if (!feed || !feed.clientHeight || this.renderedProject !== this.activeProjectKey) return null;
    return feed.scrollHeight - feed.clientHeight - feed.scrollTop > 24 ? feed.scrollTop : null;
  }
  private refreshPromise: Promise<void> | null = null;
  private lastDiscoveredAt = 0;
  private expandedInstallCli: string | null = null;
  private unsubEvent: (() => void) | null = null;
  private agentsMd: ProjectAgentsMdState = { exists: false, content: '', path: '' };
  private agentsMdDocPath = '';
  private agentsMdByProject = new Map<string, ProjectAgentsMdState>();
  private agentsMdPending = new Map<string, Promise<ProjectAgentsMdState>>();
  private agentsMdGen = 0;

  private projectKeyFor(docPath: string): string {
    const clean = (docPath || '').trim();
    if (!clean) return '__untitled__';
    const dir = clean.replace(/[\\/][^\\/]+$/, '');
    const norm = (dir || clean).replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[a-zA-Z]:\//.test(norm) ? norm.toLowerCase() : norm;
  }

  private syncActiveProjectEntries(): string {
    const key = this.projectKeyFor(this.host.getDocPath());
    if (key !== this.activeProjectKey) {
      if (this.activeProjectKey) {
        this.historyByProject.set(this.activeProjectKey, this.entries);
        while (this.historyByProject.size > 16) {
          const oldest = this.historyByProject.keys().next().value;
          if (oldest !== undefined) this.historyByProject.delete(oldest);
          else break;
        }
      }
      this.activeProjectKey = key;
      this.entries = this.historyByProject.get(key) || [];
      this.agentsMd = this.agentsMdByProject.get(key) || { exists: false, content: '', path: '' };
      this.agentsMdDocPath = '';
    }
    return key;
  }

  private cancelPendingStreamRaf(): void {
    if (this.streamRaf) {
      window.cancelAnimationFrame(this.streamRaf);
      this.streamRaf = 0;
    }
  }

  constructor(container: HTMLElement, private host: AgentDrawerHost) {
    this.panel = new LocalAgentPanel(host.connections);
    this.drawerEl = document.createElement('aside');
    this.drawerEl.id = 'agent-drawer';
    this.drawerEl.className = 'side-drawer agent-drawer';
    this.drawerEl.setAttribute('role', 'region');
    this.drawerEl.setAttribute('aria-label', 'AI Agent');
    container.appendChild(this.drawerEl);
    this.unsubEvent = bridge.on('agent.event', (ev: AgentStreamEvent) => this.handleStreamEvent(ev));
  }

  public destroy(): void {
    this.unsubEvent?.();
    this.unsubEvent = null;
    this.close();
    this.drawerEl.remove();
  }

  public addPromptDraft(text: string): void {
    this.draftPrompt = this.draftPrompt ? this.draftPrompt + '\n\n' + text : text;
    this.open('assist');
    const input = this.drawerEl.querySelector<HTMLTextAreaElement>('#ag-prompt-in');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }

  public isVisible(): boolean { return this.visible; }

  public open(view?: 'assist' | 'connect' | 'accounts'): void {
    if (view) this.view = view;
    if (this.view === 'connect') this.panel.reset();
    this.visible = true;
    this.syncActiveProjectEntries();
    this.drawerEl.classList.add('visible');
    void loadKatex().then(() => { if (this.visible && this.entries.length) this.render(); }).catch(() => {});
    this.render();
    void this.refreshProjectAgentsMd();
    if (view === 'accounts' || !this.clis.length || Date.now() - this.lastDiscoveredAt > 15000) {
      void this.refreshConnections(view === 'accounts');
    }
  }

  public dismissMenu(): boolean {
    const menu = this.drawerEl.querySelector<HTMLElement>('#ag-options:popover-open');
    if (!menu) return false;
    menu.hidePopover();
    return true;
  }

  public close(): void {
    this.dismissMenu();
    this.visible = false;
    this.composing = this.renderPending = false;
    this.cancelPendingStreamRaf();
    this.drawerEl.classList.remove('visible');
  }
  public toggle(view?: 'assist' | 'connect' | 'accounts'): void { if (this.visible && (!view || this.view === view)) this.close(); else this.open(view); }

  public async refreshProjectAgentsMd(force = false): Promise<ProjectAgentsMdState> {
    const docPath = this.host.getDocPath();
    const key = this.syncActiveProjectEntries();
    if (!force && docPath === this.agentsMdDocPath && this.agentsMdByProject.has(key)) {
      this.agentsMd = this.agentsMdByProject.get(key)!;
      return this.agentsMd;
    }
    if (!force && this.agentsMdPending.has(key)) {
      return this.agentsMdPending.get(key)!;
    }
    if (!this.host.readProjectAgentsMd) {
      const empty: ProjectAgentsMdState = { exists: false, content: '', path: '' };
      this.agentsMd = empty;
      this.agentsMdByProject.set(key, empty);
      this.agentsMdDocPath = docPath;
      return empty;
    }
    const gen = ++this.agentsMdGen;
    const job = (async (): Promise<ProjectAgentsMdState> => {
      let next: ProjectAgentsMdState = { exists: false, content: '', path: '' };
      try {
        next = await this.host.readProjectAgentsMd!();
      } catch {
        next = { exists: false, content: '', path: '' };
      }
      // Only commit under this project key if the editor did not switch away before read returned.
      if (this.projectKeyFor(this.host.getDocPath()) === key && gen >= this.agentsMdGen) {
        const prev = this.agentsMdByProject.get(key);
        const changed = !prev || next.exists !== prev.exists || next.content !== prev.content || next.path !== prev.path;
        this.agentsMdByProject.set(key, next);
        while (this.agentsMdByProject.size > 16) {
          const oldest = this.agentsMdByProject.keys().next().value;
          if (oldest !== undefined && oldest !== key) this.agentsMdByProject.delete(oldest);
          else break;
        }
        this.agentsMd = next;
        this.agentsMdDocPath = this.host.getDocPath();
        if (changed && this.visible && this.view === 'assist') this.render();
        return next;
      }
      return this.agentsMdByProject.get(this.projectKeyFor(this.host.getDocPath())) || { exists: false, content: '', path: '' };
    })().finally(() => {
      if (this.agentsMdPending.get(key) === job) this.agentsMdPending.delete(key);
    });
    this.agentsMdPending.set(key, job);
    return job;
  }

  public async createProjectAgentsMd(): Promise<boolean> {
    const lang = this.host.getLang();
    if (!this.host.getDocPath()) {
      this.host.showToast(tr(lang, 'agent.agentsMdSaveFirst'));
      return false;
    }
    if (!this.host.createProjectAgentsMd) return false;
    const template = buildDefaultProjectAgentsMdTemplate(this.host.getFileName(), lang);
    const res = await this.host.createProjectAgentsMd(template).catch((e): { ok: boolean; path?: string; existed?: boolean; error?: string } => ({ ok: false, error: String(e) }));
    if (res?.existed) {
      this.host.showToast(tr(lang, 'agent.agentsMdExists'));
      await this.refreshProjectAgentsMd(true);
      return true;
    }
    if (!res?.ok) {
      this.host.showToast(res?.error || tr(lang, 'agent.agentsMdFailed'));
      return false;
    }
    this.host.showToast(tr(lang, 'agent.agentsMdCreated'));
    await this.refreshProjectAgentsMd(true);
    return true;
  }

  public resetSession(): void {
    this.cancelPendingStreamRaf();
    if (this.activeJobId) void bridge.invoke('agent.cancel', { jobId: this.activeJobId });
    this.activeJobId = null; this.host.onStreaming(false);
    this.activeEntryId = null;
    this.activeJobProjectKey = '';
    const key = this.syncActiveProjectEntries();
    this.entries = [];
    this.historyByProject.set(key, this.entries);
    this.draftPrompt = '';
    if (this.visible) this.render();
  }

  public getHistoryMessages(): AgentHistoryMessage[] {
    this.syncActiveProjectEntries();
    return this.entries
      .filter((e): e is AgentChatEntry & { role: 'user' | 'assistant' } =>
        (e.role === 'user' || e.role === 'assistant') && Boolean(e.text.trim()))
      .map((e) => ({ role: e.role, text: e.text }));
  }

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
    const jobId = this.activeJobId;
    const targetList = (this.activeJobProjectKey && this.activeJobProjectKey !== this.activeProjectKey)
      ? (this.historyByProject.get(this.activeJobProjectKey) || this.entries)
      : this.entries;
    const entry = targetList.find((e) => e.id === this.activeEntryId);
    if (!entry) return;
    if (ev.kind === 'delta' && ev.text) {
      entry.text += ev.text;
      if (!this.visible || this.view !== 'assist' || targetList !== this.entries) return;
      if (!this.streamRaf) {
        const expectedEntryId = entry.id;
        this.streamRaf = window.requestAnimationFrame(() => {
          this.streamRaf = 0;
          if (this.activeJobId !== jobId || this.activeEntryId !== expectedEntryId) return;
          const node = this.drawerEl.querySelector<HTMLElement>(`.ag-msg-streaming[data-stream-id="${expectedEntryId}"]`);
          if (node) {
            const follow = this.readingPosition() === null;
            node.textContent = entry.text;
            const feed = this.drawerEl.querySelector('#ag-feed');
            if (follow && feed) feed.scrollTop = feed.scrollHeight;
          }
        });
      }
      return;
    }
    this.cancelPendingStreamRaf();
    const lang = this.host.getLang();
    if (ev.kind === 'done') {
      const full = ev.text || entry.text;
      entry.rawOutput = full;
      const scope = this.resolveBoundExcerptRange(entry, this.host.getText());
      if (scope) {
        const parsed = extractVerifiedAgentEdits(full, this.host.getText(), scope.from, scope.to);
        entry.text = parsed.cleanExplanation || full;
        entry.patches = parsed.rejectedCount ? [] : parsed.patches;
        entry.rejectedCount = parsed.rejectedCount;
        if (parsed.rejectedCount) this.host.showToast(tr(lang, 'agent.targetExcerptChangedRe'));
      } else {
        entry.text = full.replace(/```texline-edits[\s\S]*?```/gi, '').trim() || full;
        entry.patches = [];
        entry.rejectedCount = 1;
        this.host.showToast(tr(lang, 'agent.targetDocumentOrExcerpt'));
      }
    } else if (ev.kind === 'error') {
      entry.role = 'error';
      entry.text = ev.error || 'Agent request failed';
      entry.patches = [];
    } else if (ev.kind === 'cancelled') {
      if (!entry.text.trim()) entry.text = tr(lang, 'agent.cancelled');
      entry.patches = [];
    } else {
      return;
    }
    this.activeJobId = null; this.host.onStreaming(false);
    this.activeEntryId = null;
    this.activeJobProjectKey = '';
    if (this.visible) this.render();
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
    if (this.host.getDocGen() !== entry.docGen || this.host.getDocPath() !== (entry.docPath ?? '') ||
        this.host.getDocVersion() !== entry.docVersion) return null;
    const from = entry.scopeFrom ?? 0, to = entry.scopeTo ?? liveText.length;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > liveText.length ||
        (entry.excerpt !== undefined && liveText.slice(from, to) !== entry.excerpt)) return null;
    return { from, to };
  }

  private async runPrompt(instruction: string): Promise<boolean> {
    const clean = instruction.trim();
    if (!clean || this.activeJobId) return false;
    const jobId = makeReviewId('job');
    this.activeJobId = jobId;
    const lang = this.host.getLang();
    const cfg = this.host.getBackendConfig();
    const startKey = this.syncActiveProjectEntries();
    const startDocGen = this.host.getDocGen();

    const freshAgentsMd = await this.refreshProjectAgentsMd(true);
    if (this.activeJobId !== jobId) return false;
    if (this.projectKeyFor(this.host.getDocPath()) !== startKey || this.host.getDocGen() !== startDocGen) {
      this.activeJobId = null; this.host.onStreaming(false);
      this.render();
      return false;
    }

    // Capture selection, document text, revision, and history atomically after the async AGENTS.md read.
    const sel = this.host.getSelection();
    const docText = this.host.getText();
    const docPath = this.host.getDocPath();
    const docGen = this.host.getDocGen();
    const docVersion = this.host.getDocVersion();
    const priorHistory = this.getHistoryMessages();
    const ctx = buildLatexAgentContext({
      fileName: this.host.getFileName(),
      docText,
      selFrom: sel.from,
      selTo: sel.to,
      diagnostics: this.host.getDiagnostics(),
    });
    const sysPrompt = buildAgentSystemPrompt({
      uiLang: lang,
      instruction: clean,
      projectAgentsMd: freshAgentsMd.exists ? freshAgentsMd.content : '',
    });
    const userPrompt = buildAgentUserPrompt(clean, ctx, priorHistory);
    const ctl = this.resolveActiveControls(cfg);
    const labelParts = [BACKEND_LABELS[cfg.backend] || cfg.backend];
    if (ctl.modelOpt?.name && ctl.modelOpt.name !== 'Auto') labelParts.push(ctl.modelOpt.name);
    if (ctl.effort) labelParts.push(formatEffort(ctl.effort, lang));
    if (ctl.tier === 'fast' && ctl.modelOpt?.serviceTiers?.length) labelParts.push('Fast');

    const bot: AgentChatEntry = {
      id: makeReviewId('a'),
      role: 'assistant',
      text: '',
      backendLabel: labelParts.join(' · '),
      docPath,
      docGen,
      docVersion,
      scopeFrom: ctx.scopeFrom,
      scopeTo: ctx.scopeTo,
      excerpt: ctx.excerpt,
    };
    this.entries.push({ id: makeReviewId('u'), role: 'user', text: clean }, bot);
    this.historyByProject.set(startKey, this.entries);
    this.activeEntryId = bot.id;
    this.host.onStreaming(true);
    this.activeJobProjectKey = startKey;
    if (this.draftPrompt.trim() === clean) this.draftPrompt = '';
    this.renderedProject = '';
    if (this.visible) this.render();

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
      this.cancelPendingStreamRaf();
      bot.role = 'error';
      bot.text = res?.error || tr(lang, 'agent.failedToStartAgent');
      if (this.activeJobId === jobId) {
        this.activeJobId = null; this.host.onStreaming(false);
        this.activeEntryId = null;
        this.activeJobProjectKey = '';
      }
      this.render();
      return false;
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

  private renderMiniDiffHtml(entry: AgentChatEntry, lang: Lang): string {
    const patches = entry.patches;
    if (!patches?.length) return '';
    const itemsHtml = patches.map((p) => {
      const preview = buildPatchPreviewLines(p, 8);
      const noteHtml = p.note ? `<div class="ag-diff-note">${escHtml(p.note)}</div>` : '';
      const linesHtml = preview.lines.map((ln) =>
        `<div class="ag-diff-line is-${ln.kind}"><span class="ag-diff-sign">${ln.kind === 'del' ? '−' : '+'}</span><span class="ag-diff-code">${escHtml(ln.text)}</span></div>`
      ).join('');
      const truncHtml = preview.omitted > 0
        ? `<div class="ag-diff-more">${escHtml(tr(lang, 'agent.diffTruncated', { count: preview.omitted }))}</div>`
        : '';
      return `<div class="ag-diff-hunk">${noteHtml}<div class="ag-diff-lines">${linesHtml}${truncHtml}</div></div>`;
    }).join('');

    const summaryText = patches.length === 1
      ? tr(lang, 'agent.diffSummaryOne')
      : tr(lang, 'agent.diffSummary', { count: patches.length });
    return `<div class="ag-patch-card">
      <div class="ag-patch-head">
        <span class="ag-patch-title">${escHtml(summaryText)}</span>
        <button type="button" class="ag-review-btn${entry.sentToReview ? ' is-sent' : ''}" data-apply-entry="${escHtml(entry.id)}" ${entry.sentToReview ? 'disabled' : ''}>${escHtml(tr(lang, entry.sentToReview ? 'agent.sentToReview' : 'agent.sendToReview'))}</button>
      </div>
      <div class="ag-diff-list">${itemsHtml}</div>
    </div>`;
  }

  public render(): void {
    // Account discovery and streamed replies must not destroy an active IME session.
    if (this.composing && this.view === 'assist') {
      this.renderPending = true;
      return;
    }
    this.composing = this.renderPending = false;
    this.syncActiveProjectEntries();
    const reading = this.readingPosition();
    this.renderedProject = this.activeProjectKey;
    const existingTa = this.drawerEl.querySelector<HTMLTextAreaElement>('#ag-prompt-in');
    const restoreFocus = Boolean(existingTa && document.activeElement === existingTa);
    const selStart = existingTa?.selectionStart || 0, selEnd = existingTa?.selectionEnd || 0;
    const lang = this.host.getLang(), cfg = this.host.getBackendConfig();

    const agentsMdChip = this.agentsMd.exists
      ? `<span class="ag-ctx-tag is-loaded" title="${escHtml(this.agentsMd.path)}">${escHtml(tr(lang, 'agent.agentsMdLoaded'))}</span>`
      : (this.host.createProjectAgentsMd && this.host.getDocPath()
        ? `<button type="button" class="ag-ctx-action" id="ag-create-agents-md">${escHtml(tr(lang, 'agent.agentsMdCreate'))}</button>`
        : '');

    const chat = escHtml(tr(lang, 'agent.chat'));
    const more = escHtml(tr(lang, 'menuMoreTitle'));
    const fresh = escHtml(tr(lang, 'agent.newChat'));
    const reopenMenu = this.drawerEl.querySelector('#ag-options:popover-open');
    this.drawerEl.setAttribute('aria-label', tr(lang, 'agent.aiAssistant'));
    this.drawerEl.innerHTML = `<header class="sd-head ag-head">
      <button type="button" class="tb-btn icon-only${this.view === 'assist' ? ' is-active' : ''}" id="ag-view-assist" title="${chat}" aria-label="${chat}"${this.view === 'assist' ? ' aria-current="page"' : ''}>${monoIcon('agent')}</button>
      <div class="sd-head-acts">
        <button type="button" class="tb-btn icon-only" id="ag-new-chat" title="${fresh}" aria-label="${fresh}"${this.activeJobId ? ' disabled' : ''}>${monoIcon('plus')}</button>
        <button type="button" class="tb-btn icon-only" id="ag-more" popovertarget="ag-options" title="${more}" aria-label="${more}">${monoIcon('more')}</button>
        <div id="ag-options" popover="auto">
          <button type="button" id="ag-view-connect"${this.view === 'connect' ? ' class="is-active" aria-current="page"' : ''}>${escHtml(tr(lang, 'agent.connectTab'))}</button>
          <button type="button" id="ag-view-acct"${this.view === 'accounts' ? ' class="is-active" aria-current="page"' : ''}>${escHtml(tr(lang, 'agent.models'))}</button>
          ${agentsMdChip}
        </div>
      </div>
    </header><div class="sd-body ag-body" id="ag-body"></div>`;
    const moreBtn = this.drawerEl.querySelector<HTMLElement>('#ag-more')!;
    const options = this.drawerEl.querySelector<HTMLElement>('#ag-options')!;
    const positionOptions = () => {
      const r = moreBtn.getBoundingClientRect();
      if (!r.width && !r.height) return;
      const top = Math.min(Math.max(8, r.bottom + 6), Math.max(8, window.innerHeight - 140));
      const right = Math.max(8, window.innerWidth - r.right);
      options.style.top = `${Math.round(top)}px`;
      options.style.right = `${Math.round(right)}px`;
      options.style.left = 'auto';
      options.style.bottom = 'auto';
    };
    options.addEventListener('beforetoggle', (ev) => {
      if ((ev as ToggleEvent).newState === 'open') positionOptions();
    });
    options.addEventListener('click', () => options.hidePopover(), true);
    if (reopenMenu) { positionOptions(); options.showPopover(); }
    this.drawerEl.querySelector('#ag-create-agents-md')?.addEventListener('click', () => void this.createProjectAgentsMd());
    this.drawerEl.querySelector<HTMLElement>('#ag-view-assist')!.onclick = () => { this.view = 'assist'; this.render(); };
    this.drawerEl.querySelector<HTMLElement>('#ag-view-connect')!.onclick = () => { this.panel.reset(); this.view = 'connect'; this.render(); };
    this.drawerEl.querySelector<HTMLElement>('#ag-view-acct')!.onclick = () => { this.view = 'accounts'; this.render(); void this.refreshConnections(true); };
    this.drawerEl.querySelector<HTMLElement>('#ag-new-chat')?.addEventListener('click', () => {
      this.view = 'assist';
      this.resetSession();
      this.drawerEl.querySelector<HTMLTextAreaElement>('#ag-prompt-in')?.focus();
    });

    const body = this.drawerEl.querySelector<HTMLElement>('#ag-body')!;
    if (this.view === 'connect') {
      body.classList.add('la-panel');
      this.panel.mount(body);
    } else if (this.view === 'accounts') this.renderAccountsView(body, lang, cfg);
    else {
      this.renderAssistView(body, lang, cfg, this.isBackendReady(cfg.backend), restoreFocus, selStart, selEnd);
      const feed = body.querySelector('#ag-feed');
      if (feed && this.entries.length) feed.scrollTop = reading ?? feed.scrollHeight;
    }
  }

  private renderAssistView(
    body: HTMLElement,
    lang: Lang,
    cfg: ReturnType<AgentDrawerHost['getBackendConfig']>,
    ready: boolean,
    restoreFocus: boolean,
    selStart: number,
    selEnd: number,
  ): void {
    const sel = this.host.getSelection();
    const ctx = buildLatexAgentContext({
      fileName: this.host.getFileName(),
      docText: this.host.getText(),
      selFrom: sel.from,
      selTo: sel.to,
      diagnostics: this.host.getDiagnostics(),
    });
    const diagChip = ctx.diagCount > 0 ? tr(lang, 'agent.diagnosticS', { diagCount: ctx.diagCount }) : '';

    const ctl = this.resolveActiveControls(cfg);
    const hasFast = Boolean(ctl.modelOpt?.serviceTiers?.some((t) => t.id === 'fast' || t.id === 'priority'));
    const ctrlBarHtml = ctl.models.length ? `<div class="ag-ctrl-bar">
      <select class="ag-mini-sel" id="ag-inline-model" title="${escHtml(tr(lang, 'agent.model'))}">${ctl.models.map((m) => `<option value="${escHtml(m.id)}" ${m.id === ctl.modelId ? 'selected' : ''}>${escHtml(m.name)}</option>`).join('')}</select>
      ${ctl.modelOpt?.efforts.length ? `<select class="ag-mini-sel" id="ag-inline-effort" title="${escHtml(tr(lang, 'agent.reasoningEffort'))}">${ctl.modelOpt.efforts.map((ef) => `<option value="${escHtml(ef)}" ${ef === ctl.effort ? 'selected' : ''}>${escHtml(formatEffort(ef, lang))}</option>`).join('')}</select>` : ''}
      ${hasFast ? `<button type="button" class="ag-mini-toggle${ctl.tier === 'fast' ? ' active' : ''}" id="ag-inline-tier" title="${escHtml(tr(lang, 'agent.speedTier'))}">${ctl.tier === 'fast' ? 'Fast' : escHtml(tr(lang, 'agent.normal'))}</button>` : ''}
    </div>` : '';

    const emptyHtml = `<div class="ag-quick-list" role="group" aria-label="${escHtml(tr(lang, 'agent.quickPrompts'))}">
      <button type="button" class="ag-quick-chip" data-q="fix">${escHtml(tr(lang, 'agent.fixError'))}</button>
      <button type="button" class="ag-quick-chip" data-q="polish">${escHtml(tr(lang, 'agent.polishProse'))}</button>
      <button type="button" class="ag-quick-chip" data-q="audit">${escHtml(tr(lang, 'agent.checkProof'))}</button>
      <button type="button" class="ag-quick-chip" data-q="draft">${escHtml(tr(lang, 'agent.tableEquation'))}</button>
    </div>`;

    const copyLbl = tr(lang, 'agent.copyCode');
    const feedHtml = this.entries.length === 0
      ? emptyHtml
      : this.entries.map((e) => {
          const streaming = e.id === this.activeEntryId && Boolean(this.activeJobId);
          if (e.role === 'user') {
            return `<div class="ag-turn role-user"><div class="ag-user-bubble">${escHtml(e.text)}</div></div>`;
          }
          if (e.role === 'error') {
            return `<div class="ag-turn role-error"><div class="ag-error-card">${escHtml(e.text)}</div></div>`;
          }
          const bodyContent = streaming
            ? `<div class="ag-msg-streaming" data-stream-id="${escHtml(e.id)}">${escHtml(e.text || '…')}</div>`
            : `<div class="ag-md" data-stream-id="${escHtml(e.id)}">${renderAgentMarkdownHtml(e.text, renderKatexToStringSync, copyLbl)}</div>`;
          const metaLine = streaming
            ? `<div class="ag-turn-meta"><span class="ag-turn-live">${escHtml(tr(lang, 'agent.working'))}</span></div>`
            : '';
          return `<article class="ag-turn role-assistant">${metaLine}${bodyContent}${this.renderMiniDiffHtml(e, lang)}</article>`;
        }).join('');

    body.innerHTML = `<div class="ag-feed" id="ag-feed">${feedHtml}</div>
    <div class="ag-composer">
      <div class="ag-composer-shell">
        <div class="ag-context-bar">
      <button type="button" class="ag-engine-btn" id="ag-switch-acct" title="${escHtml(tr(lang, 'agent.models'))}">
        <span class="ag-dot${ready ? ' is-ready' : ''}" aria-hidden="true"></span>
        <span>${escHtml(BACKEND_LABELS[cfg.backend])}</span>
      </button>
      <div class="ag-context-right">
        <span class="ag-scope-lbl">${escHtml(formatAgentScopeLabel(ctx, lang))}${escHtml(diagChip)}</span>
      </div>
    </div>
        <textarea id="ag-prompt-in" class="ag-prompt-ta" rows="2" placeholder="${escHtml(tr(lang, 'agent.askAi'))}"></textarea>
        <div class="ag-composer-bar">
          ${ctrlBarHtml}
          <div class="ag-composer-acts">
            ${this.activeJobId
              ? `<button type="button" class="btn-subtle sd-btn-sm" id="ag-stop">${escHtml(tr(lang, 'stopBtn'))}</button>`
              : `<button type="button" class="btn-primary sd-btn-sm" id="ag-send" title="${escHtml(tr(lang, 'agent.sendHint'))}" aria-label="${escHtml(tr(lang, 'agent.send'))}">${monoIcon('arrowUp')}</button>`}
          </div>
        </div>
      </div>
    </div>`;

    const ta = body.querySelector<HTMLTextAreaElement>('#ag-prompt-in')!;
    const autoGrow = () => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.max(44, Math.min(148, ta.scrollHeight))}px`;
    };
    ta.value = this.draftPrompt;
    autoGrow();
    ta.oninput = () => { this.draftPrompt = ta.value; autoGrow(); };
    ta.addEventListener('compositionstart', () => { this.composing = true; });
    ta.addEventListener('compositionend', () => {
      this.composing = false;
      this.draftPrompt = ta.value;
      if (this.renderPending) window.requestAnimationFrame(() => {
        if (this.visible && this.renderPending && !this.composing && ta.isConnected) this.render();
      });
    });
    if (restoreFocus) {
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(selStart, selEnd);
    }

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
    body.querySelector<HTMLElement>('#ag-stop')?.addEventListener('click', () => { if (this.activeJobId) void bridge.invoke('agent.cancel', { jobId: this.activeJobId }); });

    const sendNow = () => {
      const v = ta.value.trim();
      if (v && !this.activeJobId) void this.runPrompt(v);
    };
    body.querySelector<HTMLElement>('#ag-send')?.addEventListener('click', sendNow);
    ta.addEventListener('keydown', (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        sendNow();
      }
    });

    body.querySelectorAll<HTMLButtonElement>('[data-copy-code]').forEach((btn) => {
      btn.onclick = () => {
        const slot = btn.dataset.copyCode;
        const codeEl = btn.closest('.ag-code-block')?.querySelector<HTMLElement>('code')
          || body.querySelector<HTMLElement>(`[data-code-slot="${slot}"]`);
        const raw = codeEl?.textContent || '';
        if (!raw) return;
        void navigator.clipboard.writeText(raw).then(() => {
          btn.textContent = tr(lang, 'agent.copiedCode');
          window.setTimeout(() => { if (btn.isConnected) btn.textContent = tr(lang, 'agent.copyCode'); }, 1400);
        }).catch(() => {});
      };
    });

    const quick: Record<string, string> = {
      fix: tr(lang, 'agent.quickFixPrompt'),
      polish: tr(lang, 'agent.quickPolishPrompt'),
      audit: tr(lang, 'agent.quickAuditPrompt'),
      draft: tr(lang, 'agent.quickDraftPrompt'),
    };
    body.querySelectorAll<HTMLButtonElement>('[data-q]').forEach((b) => {
      b.onclick = () => { const q = quick[b.dataset.q || '']; if (q) void this.runPrompt(q); };
    });

    body.querySelectorAll<HTMLButtonElement>('[data-apply-entry]').forEach((b) => {
      b.onclick = async () => {
        const entry = this.entries.find((x) => x.id === b.dataset.applyEntry);
        if (!entry?.patches?.length || entry.sentToReview) return;
        const live = this.host.getText(), scope = this.resolveBoundExcerptRange(entry, live);
        if (!scope) { this.host.showToast(tr(lang, 'agent.originalDocumentOrExcerpt')); return; }
        const verified = entry.patches;
        if (entry.rejectedCount || verified.some(p => p.from < scope.from || p.to > scope.to || live.slice(p.from, p.to) !== p.oldText)) {
          this.host.showToast(tr(lang, 'agent.targetExcerptChangedRe'));
          return;
        }
        if (await this.host.routePatchesToReview(verified, entry.backendLabel || 'AI Agent')) {
          entry.sentToReview = true;
          this.render();
        }
      };
    });
  }

  private renderAccountsView(body: HTMLElement, lang: Lang, cfg: ReturnType<AgentDrawerHost['getBackendConfig']>): void {
    const cliMeta: ['codex' | 'claude' | 'gemini', string][] = [['codex', 'OpenAI Codex CLI'], ['claude', 'Claude Code CLI'], ['gemini', 'Gemini CLI']];
    const httpMeta: ['openai' | 'anthropic' | 'gemini_api' | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama', string, boolean][] = [
      ['openai', 'OpenAI', true], ['anthropic', 'Anthropic', true], ['gemini_api', 'Google Gemini', true],
      ['deepseek', 'DeepSeek', true], ['qwen', tr(lang, 'agent.qwenDashscope'), true],
      ['kimi', 'Kimi (Moonshot)', true], ['glm', tr(lang, 'agent.zhipuGlm'), true],
      ['openai_compat', tr(lang, 'agent.openaiCompatible'), true], ['ollama', 'Ollama', false],
    ];
    const stateText = (info?: CliAgentInfo) => !info?.installed
      ? tr(lang, 'agent.notInstalled')
      : info.authState === 'ready' ? tr(lang, 'agent.signedIn')
      : info.authState === 'signed_out' ? tr(lang, 'agent.signedOut')
      : tr(lang, 'agent.installed');
    const isHttp = !['codex', 'claude', 'gemini'].includes(cfg.backend), activeHttp = isHttp ? cfg.backend : 'openai', hasKey = Boolean(this.credStatuses[activeHttp]);

    body.innerHTML = `<section class="sd-section"><div class="sd-section-head"><div class="sd-section-title">${escHtml(tr(lang, 'agent.localCli'))}</div><button type="button" class="sd-link-btn" id="ag-refresh-cli">${Boolean(this.refreshPromise) ? escHtml(tr(lang, 'agent.checking')) : escHtml(tr(lang, 'agent.refresh'))}</button></div><div class="sd-list">${cliMeta.map(([id, name]) => {
      const info = this.clis.find((x) => x.id === id), sel = cfg.backend === id, showGuide = !info?.installed && this.expandedInstallCli === id;
      return `<div class="sd-card${sel ? ' active' : ''}"><div class="sd-card-top"><span class="sd-author">${escHtml(name)}</span><span class="sd-meta">${escHtml(stateText(info))}${info?.version ? ` · ${escHtml(info.version.slice(0, 24))}` : ''}</span></div>${info?.installed
        ? `<div class="sd-card-actions"><button type="button" class="sd-link-btn" data-cli-login="${id}">${escHtml(tr(lang, 'agent.signIn'))}</button>${info.executable ? `<button type="button" class="sd-link-btn is-accept" data-use-backend="${id}">${escHtml(sel ? tr(lang, 'agent.active') : tr(lang, 'agent.use'))}</button>` : ''}</div>`
        : `<div class="sd-card-actions"><button type="button" class="sd-link-btn" data-cli-install="${id}">${escHtml(showGuide ? tr(lang, 'agent.hide') : tr(lang, 'agent.install'))}</button></div>${showGuide ? `<div class="ag-cli-guide"><code class="ag-cli-cmd">${escHtml(CLI_INSTALL_CMDS[id])}</code><button type="button" class="sd-link-btn is-accept" data-cli-copy="${id}">${escHtml(tr(lang, 'ctxCopy'))}</button></div>` : ''}`}</div>`;
    }).join('')}</div></section>
      <section class="sd-section"><div class="sd-section-title">API</div><div class="sd-field-col">
        <label class="sd-field-lbl">${escHtml(tr(lang, 'agent.provider'))}</label>
        <select id="ag-http-prov" class="sd-input">${httpMeta.map(([id, name, nk]) => `<option value="${id}" ${activeHttp === id ? 'selected' : ''}>${escHtml(name)}${nk && this.credStatuses[id] ? escHtml(tr(lang, 'agent.saved')) : ''}</option>`).join('')}</select>
        <label class="sd-field-lbl">${escHtml(tr(lang, 'agent.model'))}</label>
        <input id="ag-http-model" list="ag-model-presets" class="sd-input" value="${escHtml(isHttp ? resolveActiveModel(activeHttp, cfg.model) : (activeHttp === 'ollama' && this.ollamaModels[0] ? this.ollamaModels[0] : DEFAULT_MODELS[activeHttp]))}" />
        <datalist id="ag-model-presets">${(activeHttp === 'ollama' && this.ollamaModels.length ? Array.from(new Set([...this.ollamaModels, ...(MODEL_PRESETS.ollama || [])])) : (MODEL_PRESETS[activeHttp] || [])).map((m) => `<option value="${escHtml(m)}"></option>`).join('')}</datalist>
        ${activeHttp === 'openai_compat' || activeHttp === 'ollama' ? `<label class="sd-field-lbl">${escHtml(tr(lang, 'agent.baseUrl'))}</label><input id="ag-http-url" class="sd-input" value="${escHtml(activeHttp === 'ollama' ? (cfg.ollamaUrl || 'http://127.0.0.1:11434') : (cfg.compatUrl || 'https://api.openai.com/v1'))}" />` : ''}
        ${activeHttp !== 'ollama' ? `<label class="sd-field-lbl">${escHtml(tr(lang, 'agent.apiKey'))}</label><input id="ag-http-key" type="password" class="sd-input" placeholder="${hasKey ? '••••••••' : 'sk-...'}" />` : ''}
        <div class="sd-bulk-row" style="margin-top:6px">${activeHttp !== 'ollama' && hasKey ? `<button type="button" class="btn-subtle sd-btn-sm" id="ag-del-key">${escHtml(tr(lang, 'agent.remove'))}</button>` : ''}<button type="button" class="btn-primary sd-btn-sm" id="ag-save-http">${escHtml(tr(lang, 'setSave'))}</button></div>
      </div></section>`;

    if (window.__TEXLINE_STORE__) body.querySelector<HTMLElement>('#ag-refresh-cli')!.closest('section')!.hidden = true;
    body.querySelector<HTMLElement>('#ag-refresh-cli')!.onclick = () => void this.refreshConnections(true);
    body.querySelectorAll<HTMLButtonElement>('[data-cli-install]').forEach((b) => {
      b.onclick = () => { const id = b.dataset.cliInstall!; this.expandedInstallCli = this.expandedInstallCli === id ? null : id; this.render(); };
    });
    body.querySelectorAll<HTMLButtonElement>('[data-cli-copy]').forEach((b) => {
      b.onclick = () => {
        const cmd = CLI_INSTALL_CMDS[b.dataset.cliCopy as 'codex' | 'claude' | 'gemini'];
        if (cmd) void navigator.clipboard.writeText(cmd).then(() => this.host.showToast(tr(lang, 'agent.installCommandCopied'))).catch(() => {});
      };
    });
    body.querySelectorAll<HTMLButtonElement>('[data-cli-login]').forEach((b) => {
      b.onclick = async () => {
        const r = await bridge.invoke<{ ok: boolean; error?: string }>('agent.openCliLogin', { cliId: b.dataset.cliLogin! }).catch((e) => ({ ok: false, error: String(e) }));
        this.host.showToast(r.ok ? tr(lang, 'agent.openedOfficialLoginWindow') : (r.error || 'Login launch failed'));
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
        this.view = 'assist';
        this.render();
      };
    });
    const provSel = body.querySelector<HTMLSelectElement>('#ag-http-prov')!;
    provSel.onchange = () => { const next = provSel.value as AgentBackendId; this.host.saveBackendConfig({ agentBackend: next, agentModel: DEFAULT_MODELS[next] }); this.render(); };
    body.querySelector<HTMLElement>('#ag-del-key')?.addEventListener('click', async () => {
      const r = await bridge.invoke<{ ok: boolean }>('agent.credDelete', { profileId: activeHttp }).catch(() => ({ ok: false }));
      if (!r?.ok) { this.host.showToast(tr(lang, 'agent.failedRemovingCredential')); return; }
      this.credStatuses[activeHttp] = false;
      this.host.showToast(tr(lang, 'agent.credentialRemoved'));
      this.render();
    });
    body.querySelector<HTMLElement>('#ag-save-http')!.onclick = async () => {
      const prov = provSel.value as AgentBackendId, model = body.querySelector<HTMLInputElement>('#ag-http-model')!.value.trim() || DEFAULT_MODELS[prov];
      const urlInp = body.querySelector<HTMLInputElement>('#ag-http-url'), keyInp = body.querySelector<HTMLInputElement>('#ag-http-key');
      const nextUrl = urlInp?.value.trim() || '', rawKey = keyInp?.value.trim() || '';
      if (prov === 'openai_compat' && nextUrl && nextUrl !== (cfg.compatUrl || '') && !rawKey && this.credStatuses.openai_compat) {
        await bridge.invoke('agent.credDelete', { profileId: 'openai_compat' }).catch(() => {});
        this.credStatuses.openai_compat = false;
      }
      if (rawKey) {
        const sr = await bridge.invoke<{ ok: boolean; error?: string }>('agent.credSet', { profileId: prov, secret: rawKey, origin: canonicalOrigin(prov, nextUrl || cfg.compatUrl || '') }).catch((e) => ({ ok: false, error: String(e) }));
        if (!sr.ok) { this.host.showToast(sr.error || 'Failed storing credential'); return; }
        this.credStatuses[prov] = true;
      }
      this.host.saveBackendConfig({ agentBackend: prov, agentModel: model, ...(prov === 'ollama' && urlInp ? { agentOllamaUrl: nextUrl } : {}), ...(prov === 'openai_compat' && urlInp ? { agentCompatUrl: nextUrl } : {}) });
      this.view = 'assist';
      this.render();
      this.host.showToast(tr(lang, 'agent.switchedTo', { v0: BACKEND_LABELS[prov] }));
    };
  }
}
