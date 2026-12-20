import { APP_VERSION } from '../core/appVersion';
import {
  getTabResetPatch,
  SETTINGS_SCHEMA,
  type BooleanSettingField,
  type EnumSettingField,
  type NumberSettingField,
  type SettingKey,
  type SettingsSectionId,
} from '../core/settingsSchema';
import { AppSettings, bridge, DEFAULT_SETTINGS, EditorFontStyle, PdfFitMode, PdfPaperColor } from '../bridge/nativeBridge';
import { IS_IPADOS } from '../bridge/platform';
import {
  buildGenericMcpSnippet,
  inspectClientConfig,
  mergeClientConfig,
  removeClientConfig,
  type DetectedClientRaw,
  type LocalAgentClientId,
} from '../features/agent/localAgentClients';
import { EXTENSION_CATALOG, ExtensionCategory, isExtensionItemEnabled, setExtensionItemEnabled, MINIMAL_RESET_PATCH } from '../features/extensions/extensionCatalog';
import { monoIcon, renderShortcutKeycaps } from './icons';
import { Lang, tr } from './i18n';
import { nativeMode, selectNativeMode, type AppleMode } from './appearanceRuntime';
import { escHtml } from './dom';

export type SettingsTabId = 'general' | 'writing' | 'extensions' | 'pdf' | 'shortcuts' | 'compile' | 'aiLink' | 'advanced';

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

const CLIENT_ORDER: LocalAgentClientId[] = ['codex', 'claudeCode', 'claudeDesktop', 'cursor'];
const CLIENT_NAME_KEYS: Record<LocalAgentClientId, Parameters<typeof tr>[1]> = {
  codex: 'localAgent.clientCodex',
  claudeCode: 'localAgent.clientClaudeCode',
  claudeDesktop: 'localAgent.clientClaudeDesktop',
  cursor: 'localAgent.clientCursor',
};

const TAB_KEYS: Record<SettingsTabId, Parameters<typeof tr>[1]> = {
  general: 'setTabGeneral', writing: 'setTabWriting', extensions: 'setTabExtensions',
  pdf: 'setTabPdf', shortcuts: 'setTabShortcuts', compile: 'setTabCompile', aiLink: 'setTabAiLink', advanced: 'setTabAdvanced',
};
const RESETTABLE_TABS = new Set<Exclude<SettingsSectionId, 'internal'>>(['general', 'writing', 'extensions', 'pdf', 'compile', 'aiLink']);
const FONT_VARS: Record<EditorFontStyle, string> = {
  'editorial-sans': 'var(--font-editorial-sans)', 'editorial-serif': 'var(--font-editorial-serif)',
  'jetbrains-mono': 'var(--font-mono-jb)', consolas: 'var(--font-mono-consolas)', 'geist-mono': 'var(--font-mono-geist)',
};

export class SettingsModalController {
  private searchInput!: HTMLInputElement;
  private railEl!: HTMLElement;
  private pageEl!: HTMLElement;
  private activeTab: SettingsTabId = 'general';
  private extFilter: 'enabled' | 'all' | ExtensionCategory = 'all';
  private draft: AppSettings = { ...DEFAULT_SETTINGS };
  private appearanceDraft?: AppleMode;
  private origDraft: AppSettings = { ...DEFAULT_SETTINGS };
  private localAgentStatus: LocalAgentStatusPayload | null = null;
  private localAgentRawClients: DetectedClientRaw[] = [];
  private localAgentExePath = '';
  private localAgentLoaded = false;
  private localAgentBusy = false;
  private localAgentTestState: { kind: 'idle' | 'testing' | 'ok' | 'off' | 'fail'; ms?: number; reason?: string } = { kind: 'idle' };
  private localAgentCopied = false;
  private localAgentPreviewOverride: LocalAgentUiPreview | null = null;
  private modalOpenGen = 0;
  private localAgentDirtyKeys = new Set<'localAgentEnabled' | 'localAgentAllowAutoWrite'>();

  constructor(
    private backdrop: HTMLElement,
    private onSave: (next: AppSettings, patch: Partial<AppSettings>) => void,
    private onClose: () => void,
    private onOpenSnippets?: () => void,
    private onConfigureExtension?: (extId: string) => void,
    private onLocalAgentUpdated?: (patch: { localAgentEnabled?: boolean; localAgentAllowAutoWrite?: boolean }) => void,
    private onShowToast?: (msg: string) => void,
  ) {
    this.mountFrame();
    this.backdrop.addEventListener('mousedown', (ev) => { if (ev.target === this.backdrop) this.close(); });
  }

  private get lang(): Lang { return this.draft.language === 'en' ? 'en' : 'zh'; }

  private commitDraft(): void {
    const patch: Partial<AppSettings> = {};
    for (const k of Object.keys(this.draft) as (keyof AppSettings)[]) {
      const a = this.origDraft[k], b = this.draft[k];
      if (JSON.stringify(a) !== JSON.stringify(b)) (patch as any)[k] = b;
    }
    if (this.appearanceDraft) selectNativeMode(this.appearanceDraft);
    this.onSave({ ...this.draft, enabledExtensions: { ...(this.draft.enabledExtensions || {}) } }, patch);
    this.close();
  }

  private mountFrame(): void {
    const l = this.lang;
    this.backdrop.innerHTML = `<div class="settings-box">
      <div class="settings-search-wrap">${monoIcon('search')}<input class="settings-search" id="settings-search" placeholder="${tr(l, 'setSearchPlaceholder')}" autocomplete="off" spellcheck="false" /></div>
      <div class="settings-main"><nav class="settings-rail" id="settings-rail"></nav><div class="settings-page" id="settings-page"></div></div>
      <div class="settings-footer"><button class="btn-link-muted" id="settings-reset">${tr(l, 'setReset')}</button><div class="settings-footer-right"><button class="btn-subtle" id="settings-cancel">${tr(l, 'setCancel')}</button><button class="btn-save" id="settings-save">${tr(l, 'setSave')}</button></div></div>
    </div>`;
    this.searchInput = this.backdrop.querySelector('#settings-search') as HTMLInputElement;
    this.railEl = this.backdrop.querySelector('#settings-rail')!;
    this.pageEl = this.backdrop.querySelector('#settings-page')!;
    this.backdrop.querySelector('#settings-cancel')!.addEventListener('click', () => this.close());
    this.backdrop.querySelector('#settings-save')!.addEventListener('click', () => this.commitDraft());
    this.backdrop.querySelector('#settings-reset')!.addEventListener('click', () => this.resetActiveTab());
    this.searchInput.addEventListener('input', () => this.renderPage());
    this.backdrop.querySelector('.settings-box')!.addEventListener('keydown', (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if ((ke.ctrlKey || ke.metaKey) && ke.key.toLowerCase() === 's') { ke.preventDefault(); ke.stopPropagation(); this.commitDraft(); }
    });
  }

  open(current: AppSettings, initialTab: SettingsTabId = 'general'): void {
    this.modalOpenGen++;
    this.localAgentDirtyKeys.clear();
    this.draft = { ...current, enabledExtensions: { ...(current.enabledExtensions || {}) } };
    this.appearanceDraft = undefined;
    this.origDraft = { ...current, enabledExtensions: { ...(current.enabledExtensions || {}) } };
    this.activeTab = IS_IPADOS && initialTab === 'aiLink' ? 'general' : initialTab;
    if (!this.localAgentPreviewOverride) {
      this.localAgentLoaded = false;
      this.localAgentTestState = { kind: 'idle' };
      this.localAgentCopied = false;
    }
    this.mountFrame(); this.renderRail(); this.renderPage();
    this.backdrop.classList.add('visible');
    if (this.activeTab === 'aiLink') void this.refreshLocalAgentState();
  }
  close(): void { this.modalOpenGen++; this.backdrop.classList.remove('visible'); this.onClose(); }
  isOpen(): boolean { return this.backdrop.classList.contains('visible'); }
  setTab(tab: SettingsTabId): void {
    this.activeTab = IS_IPADOS && tab === 'aiLink' ? 'general' : tab;
    this.renderRail(); this.renderPage();
    if (this.activeTab === 'aiLink' && !this.localAgentLoaded) void this.refreshLocalAgentState();
  }

  public setLocalAgentPreviewOverride(preview: LocalAgentUiPreview | null): void {
    this.localAgentPreviewOverride = preview;
    this.localAgentDirtyKeys.clear();
    if (preview) {
      this.localAgentStatus = { ...preview.status };
      this.localAgentRawClients = preview.clients.map((c) => ({ ...c }));
      this.localAgentExePath = preview.status.exePath || '';
      this.localAgentTestState = preview.testState ? { ...preview.testState } : { kind: 'idle' };
      this.draft.localAgentEnabled = preview.status.enabled;
      this.origDraft.localAgentEnabled = preview.status.enabled;
      this.draft.localAgentAllowAutoWrite = preview.status.allowAutoWrite;
      this.origDraft.localAgentAllowAutoWrite = preview.status.allowAutoWrite;
      this.localAgentLoaded = true;
    } else {
      this.localAgentLoaded = false;
      this.localAgentTestState = { kind: 'idle' };
    }
    if (this.isOpen()) this.renderPage();
  }

  private async refreshLocalAgentState(): Promise<void> {
    if (this.localAgentPreviewOverride) {
      this.setLocalAgentPreviewOverride(this.localAgentPreviewOverride);
      return;
    }
    if (!bridge.isNative || IS_IPADOS || (window as any).__TEXLINE_STORE__) {
      this.localAgentLoaded = true;
      return;
    }
    const snapGen = this.modalOpenGen;
    try {
      const [statusRes, detectRes] = await Promise.all([
        bridge.invoke<LocalAgentStatusPayload>('localAgent.status').catch(() => null),
        bridge.invoke<{ exePath?: string; clients?: DetectedClientRaw[] }>('localAgent.detectClients').catch(() => null),
      ]);
      if (snapGen !== this.modalOpenGen || this.localAgentPreviewOverride) return;
      if (statusRes && typeof statusRes === 'object') {
        this.localAgentStatus = statusRes;
        this.origDraft.localAgentEnabled = Boolean(statusRes.enabled);
        this.origDraft.localAgentAllowAutoWrite = Boolean(statusRes.allowAutoWrite);
        if (!this.localAgentDirtyKeys.has('localAgentEnabled')) {
          this.draft.localAgentEnabled = Boolean(statusRes.enabled);
        }
        if (!this.localAgentDirtyKeys.has('localAgentAllowAutoWrite')) {
          this.draft.localAgentAllowAutoWrite = Boolean(statusRes.allowAutoWrite);
        }
      }
      const rawClients = Array.isArray(detectRes?.clients) ? detectRes!.clients : [];
      this.localAgentRawClients = rawClients;
      this.localAgentExePath = detectRes?.exePath || statusRes?.exePath || '';
      this.localAgentLoaded = true;
      if (this.isOpen() && (this.activeTab === 'aiLink' || this.searchInput.value.trim())) {
        this.renderPage();
      }
    } catch {
      if (snapGen === this.modalOpenGen) this.localAgentLoaded = true;
    }
  }

  private resetActiveTab(): void {
    if (RESETTABLE_TABS.has(this.activeTab as Exclude<SettingsSectionId, 'internal'>)) {
      Object.assign(this.draft, getTabResetPatch(this.activeTab as Exclude<SettingsSectionId, 'internal'>));
    }
    if (this.activeTab === 'aiLink') {
      this.localAgentDirtyKeys.add('localAgentEnabled');
      this.localAgentDirtyKeys.add('localAgentAllowAutoWrite');
    }
    if (this.activeTab === 'general') { if (nativeMode()) this.appearanceDraft = 'system'; this.mountFrame(); this.renderRail(); }
    this.renderPage();
  }

  private renderRail(): void {
    const l = this.lang;
    this.railEl.innerHTML = '';
    for (const id of Object.keys(TAB_KEYS) as SettingsTabId[]) {
      if (IS_IPADOS && id === 'aiLink') continue;
      const btn = document.createElement('button');
      btn.className = `settings-rail-btn${this.activeTab === id ? ' active' : ''}`;
      btn.innerHTML = `${monoIcon(id)}<span>${tr(l, TAB_KEYS[id])}</span>`;
      btn.addEventListener('click', () => {
        this.activeTab = id;
        this.searchInput.value = '';
        this.renderRail();
        this.renderPage();
        if (id === 'aiLink' && !this.localAgentLoaded) void this.refreshLocalAgentState();
      });
      this.railEl.appendChild(btn);
    }
  }

  private renderPage(): void {
    const l = this.lang, q = this.searchInput.value.trim().toLowerCase();
    this.pageEl.innerHTML = '';
    this.pageEl.classList.toggle('is-ailink', !q && this.activeTab === 'aiLink');
    const match = (kw: string) => !q || kw.toLowerCase().includes(q);
    const showTab = (tab: SettingsTabId) => q.length > 0 || this.activeTab === tab;

    const section = (title: string | null) => {
      const sec = document.createElement('div'); sec.className = 'settings-section';
      if (title) { const h = document.createElement('div'); h.className = 'settings-group-title'; h.textContent = title; sec.appendChild(h); }
      const card = document.createElement('div'); card.className = 'settings-card'; sec.appendChild(card);
      return { card, commit: () => { if (card.childElementCount > 0) this.pageEl.appendChild(sec); } };
    };
    const row = (card: HTMLElement, kw: string, build: (r: HTMLElement) => void) => {
      if (!match(kw)) return;
      const r = document.createElement('div'); r.className = 'settings-card-row'; build(r); card.appendChild(r);
    };
    const toggle = (card: HTMLElement, label: string, checked: boolean, onChange: (v: boolean) => void) => row(card, label, (r) => {
      r.innerHTML = `<label class="toggle-row"><span>${escHtml(label)}</span><input type="checkbox" ${checked ? 'checked' : ''} /></label>`;
      r.querySelector('input')!.addEventListener('change', (ev) => onChange((ev.target as HTMLInputElement).checked));
    });
    const selectRow = (card: HTMLElement, kw: string, label: string, width: number, val: string, opts: [string, string][], onChange: (v: string) => void) => row(card, kw, (r) => {
      r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${escHtml(label)}</span><select class="settings-select" style="width:${width}px">${opts.map(([v, t]) => `<option value="${escHtml(v)}">${escHtml(t)}</option>`).join('')}</select></div>`;
      const sel = r.querySelector('select') as HTMLSelectElement; sel.value = val;
      sel.addEventListener('change', () => onChange(sel.value));
    });
    const schemaToggle = <K extends SettingKey>(card: HTMLElement, key: K, afterChange?: (v: boolean) => void) => {
      const spec = SETTINGS_SCHEMA[key] as BooleanSettingField;
      const label = spec.labelKey ? tr(l, spec.labelKey) : String(key);
      toggle(card, label, Boolean(this.draft[key]), (v) => {
        (this.draft as Record<string, unknown>)[key] = v;
        afterChange?.(v);
      });
    };
    const schemaSelect = <K extends SettingKey>(card: HTMLElement, key: K, afterChange?: (v: string) => void) => {
      const spec = SETTINGS_SCHEMA[key] as EnumSettingField;
      const label = spec.labelKey ? tr(l, spec.labelKey) : String(key);
      const opts: [string, string][] = (spec.options || []).map((o) => [o.value, o.labelKey ? tr(l, o.labelKey) : (o.label || o.value)]);
      const curVal = String(this.draft[key] ?? spec.default);
      selectRow(card, `${label} ${spec.keywords || ''}`, label, spec.selectWidth || 200, curVal, opts, (v) => {
        (this.draft as Record<string, unknown>)[key] = v;
        afterChange?.(v);
      });
    };
    const schemaNumber = <K extends SettingKey>(card: HTMLElement, key: K, afterChange?: (v: number) => void) => {
      const spec = SETTINGS_SCHEMA[key] as NumberSettingField;
      const label = spec.labelKey ? tr(l, spec.labelKey) : String(key);
      row(card, `${label} ${spec.keywords || ''}`, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${escHtml(label)}</span><input class="settings-num" type="number" min="${spec.min}" max="${spec.max}" step="${spec.step ?? 1}" value="${Number(this.draft[key] ?? spec.default)}" /></div>`;
        r.querySelector('input')!.addEventListener('input', (ev) => {
          const raw = spec.integer ? parseInt((ev.target as HTMLInputElement).value, 10) : parseFloat((ev.target as HTMLInputElement).value);
          if (!Number.isNaN(raw)) {
            const clamped = Math.max(spec.min, Math.min(spec.max, raw));
            (this.draft as Record<string, unknown>)[key] = spec.integer ? Math.round(clamped) : clamped;
            afterChange?.(clamped);
          }
        });
      });
    };

    if (showTab('general')) {
      const base = section(tr(l, 'setSecUiBehavior'));
      const appearance = nativeMode();
      if (appearance) {
        selectRow(base.card, '界面外观 跟随系统 浅色 深色 theme appearance system light dark',
          tr(l, 'settings.appearance'), 180, this.appearanceDraft ?? appearance,
          [['system', tr(l, 'settings.system')], ['light', tr(l, 'settings.light')], ['dark', tr(l, 'settings.dark')]],
          (v) => { this.appearanceDraft = v as AppleMode; });
      }
      schemaSelect(base.card, 'language', () => {
        this.mountFrame(); this.renderRail(); this.renderPage();
      });
      row(base.card, '窗口布局 双窗 单窗 分栏 window layout dual single split', (r) => {
        const cur = this.draft.windowLayoutMode || 'dual';
        const dualSvg = `<svg viewBox="0 0 120 54" fill="none" aria-hidden="true">
          <rect x="8" y="8" width="48" height="38" rx="4.5" fill="var(--bg-canvas)" stroke="var(--border-strong)" stroke-width="1"/>
          <path d="M14 17h18M14 23h28M14 29h24M14 35h16" stroke="var(--ink-muted)" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
          <rect x="64" y="8" width="48" height="38" rx="4.5" fill="var(--bg-pdf-desk)" stroke="var(--border-strong)" stroke-width="1"/>
          <rect x="75" y="13" width="26" height="28" rx="2" fill="var(--bg-canvas)" stroke="var(--border)" stroke-width="0.9"/>
          <path d="M80 20h16M80 25h14M80 30h11" stroke="var(--accent-cool)" stroke-opacity="0.55" stroke-width="1.4" stroke-linecap="round"/>
        </svg>`;
        const singleSvg = `<svg viewBox="0 0 120 54" fill="none" aria-hidden="true">
          <rect x="10" y="7" width="100" height="40" rx="6" fill="var(--bg-pdf-desk)" stroke="var(--border-strong)" stroke-width="1"/>
          <circle cx="17" cy="12" r="1.4" fill="var(--ink-muted)" fill-opacity="0.4"/>
          <rect x="23" y="10.8" width="16" height="2.4" rx="1.2" fill="var(--ink-muted)" fill-opacity="0.32"/>
          <rect x="93" y="10.5" width="11" height="3" rx="1.5" fill="var(--accent-cool)" fill-opacity="0.55"/>
          <rect x="15" y="17" width="42.5" height="25.5" rx="4" fill="var(--bg-canvas)" stroke="var(--border)" stroke-width="0.75"/>
          <path d="M21 23h16M21 28.5h25M21 34h20" stroke="var(--ink-muted)" stroke-opacity="0.52" stroke-width="1.45" stroke-linecap="round"/>
          <rect x="62.5" y="17" width="42.5" height="25.5" rx="4" fill="var(--bg-canvas)" stroke="var(--border)" stroke-width="0.75"/>
          <path d="M68.5 23.5h21M68.5 28.5h26M68.5 33.5h17" stroke="var(--accent-cool)" stroke-opacity="0.55" stroke-width="1.35" stroke-linecap="round"/>
        </svg>`;
        r.innerHTML = `<div class="layout-picker-row">
          <span class="settings-field-label">${tr(l, 'setWindowLayout')}</span>
          <div class="layout-picker-grid" role="radiogroup">
            <button type="button" class="layout-card${cur === 'dual' ? ' selected' : ''}" data-layout="dual" role="radio" aria-checked="${cur === 'dual'}">
              <div class="layout-card-thumb">${dualSvg}</div>
              <span class="layout-card-name">${tr(l, 'setLayoutDual')}</span>
            </button>
            <button type="button" class="layout-card${cur === 'single' ? ' selected' : ''}" data-layout="single" role="radio" aria-checked="${cur === 'single'}">
              <div class="layout-card-thumb">${singleSvg}</div>
              <span class="layout-card-name">${tr(l, 'setLayoutSingle')}</span>
            </button>
          </div>
        </div>`;
        r.querySelectorAll<HTMLButtonElement>('.layout-card').forEach((btn) => btn.addEventListener('click', () => {
          this.draft.windowLayoutMode = (btn.dataset.layout === 'single' ? 'single' : 'dual');
          this.renderPage();
        }));
      });
      schemaToggle(base.card, 'reduceMotion');
      schemaToggle(base.card, 'autoDetectSlides');
      base.commit();

      const start = section(tr(l, 'setSecStartup'));
      row(start.card, SETTINGS_SCHEMA.startupAction.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, SETTINGS_SCHEMA.startupAction.labelKey)}</span><div class="seg-control" role="radiogroup">${SETTINGS_SCHEMA.startupAction.options.map((opt) =>
          `<button type="button" data-val="${opt.value}" class="${this.draft.startupAction === opt.value ? 'active' : ''}">${tr(l, opt.labelKey)}</button>`).join('')}</div></div>`;
        r.querySelectorAll<HTMLButtonElement>('.seg-control button').forEach((b) => b.addEventListener('click', () => { this.draft.startupAction = b.dataset.val as AppSettings['startupAction']; this.renderPage(); }));
      });
      schemaToggle(start.card, 'openPdfOnStart');
      schemaToggle(start.card, 'rememberWorkspaceLayout');
      schemaToggle(start.card, 'showRecentOnBlank');
      row(start.card, SETTINGS_SCHEMA.authorName.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, SETTINGS_SCHEMA.authorName.labelKey)}</span><input class="settings-num" style="width:190px;text-align:left" type="text" maxlength="${SETTINGS_SCHEMA.authorName.maxLength}" placeholder="${tr(l, 'beamer.author')}" value="${escHtml(this.draft.authorName || '')}" /></div>`;
        r.querySelector('input')!.addEventListener('input', (ev) => { this.draft.authorName = (ev.target as HTMLInputElement).value; });
      });
      start.commit();
    }

    if (showTab('writing')) {
      const typo = section(tr(l, 'setSecTypo'));
      const fontSpec = SETTINGS_SCHEMA.editorFontFamily;
      const sizeSpec = SETTINGS_SCHEMA.editorFontSize;
      const lhSpec = SETTINGS_SCHEMA.editorLineHeight;
      row(typo.card, fontSpec.keywords, (r) => {
        const fontOptsHtml = fontSpec.options.map((o) => `<option value="${o.value}">${tr(l, o.labelKey)}</option>`).join('');
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, fontSpec.labelKey)}</span><div class="settings-field-controls"><select class="settings-select" style="width:214px">${fontOptsHtml}</select><input class="settings-num" type="number" min="${sizeSpec.min}" max="${sizeSpec.max}" step="${sizeSpec.step}" value="${this.draft.editorFontSize}" title="px" /></div></div>`;
        const sel = r.querySelector('select') as HTMLSelectElement, num = r.querySelector('input') as HTMLInputElement;
        sel.value = this.draft.editorFontFamily;
        sel.addEventListener('change', () => { this.draft.editorFontFamily = sel.value as EditorFontStyle; this.updatePreviewSample(); });
        num.addEventListener('input', () => { const v = parseFloat(num.value); if (!Number.isNaN(v)) { this.draft.editorFontSize = Math.max(sizeSpec.min, Math.min(sizeSpec.max, v)); this.updatePreviewSample(); } });
      });
      row(typo.card, lhSpec.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, lhSpec.labelKey)}</span><div class="settings-field-controls"><input class="settings-num" type="number" min="${Math.round(lhSpec.min * 100)}" max="${Math.round(lhSpec.max * 100)}" step="${Math.round(lhSpec.step * 100)}" value="${Math.round(this.draft.editorLineHeight * 100)}" /><span style="color:var(--ink-muted);font-size:12px">%</span></div></div>`;
        r.querySelector('input')!.addEventListener('input', (ev) => { const v = parseInt((ev.target as HTMLInputElement).value, 10); if (!Number.isNaN(v)) { this.draft.editorLineHeight = Math.max(lhSpec.min, Math.min(lhSpec.max, v / 100)); this.updatePreviewSample(); } });
      });
      typo.commit();

      if (!q) {
        const prev = document.createElement('div'); prev.className = 'settings-preview'; prev.id = 'settings-live-preview';
        prev.innerHTML = `<div><span class="tl-tok-heading">\\section</span><span class="tl-tok-scaffold">{</span>${tr(l, 'settings.spectralConvergence')}<span class="tl-tok-scaffold">}</span></div><div style="margin-top:4px">${tr(l, 'settings.let')}<span class="tl-tok-delim">$</span>F(<span class="tl-tok-macro">\\theta</span>) <span class="tl-tok-macro">\\le</span> F<span class="tl-tok-scaffold">^</span>*<span class="tl-tok-delim">$</span>${tr(l, 'settings.see')}<span class="tl-tok-ref">\\ref</span><span class="tl-tok-scaffold">{</span>thm:main<span class="tl-tok-scaffold">}</span>${tr(l, 'settings.text')}</div>`;
        this.pageEl.appendChild(prev); this.updatePreviewSample();
      }

      const def = section(tr(l, 'setSecDefaults'));
      schemaToggle(def.card, 'autoFoldPreamble');
      schemaToggle(def.card, 'showLineNumbers');
      schemaToggle(def.card, 'wordWrap');
      if (!q) {
        const det = document.createElement('details'); det.className = 'settings-details'; det.style.borderTop = '1px solid var(--border)';
        det.innerHTML = `<summary>${tr(l, 'setIndentSection')}</summary><div class="settings-details-inner"></div>`;
        const inner = det.querySelector('.settings-details-inner') as HTMLElement;
        schemaToggle(inner, 'autoIndent');
        schemaNumber(inner, 'indentWidth');
        def.card.appendChild(det);
      } else {
        schemaToggle(def.card, 'autoIndent');
        schemaNumber(def.card, 'indentWidth');
      }
      def.commit();

      const exp = section(tr(l, 'setSecWritingExp'));
      schemaToggle(exp.card, 'mathPreviewEnabled');
      schemaToggle(exp.card, 'autoWrapBrackets');
      schemaToggle(exp.card, 'highlightCurrentLine');
      schemaToggle(exp.card, 'focusShowLineNumbers');
      schemaToggle(exp.card, 'focusPaperWarm');
      schemaToggle(exp.card, 'spotlightEnabled');
      schemaToggle(exp.card, 'typewriterMode');
      exp.commit();

      const comp = section(tr(l, 'setSecCompletion'));
      schemaSelect(comp.card, 'completionMode');
      if (this.onOpenSnippets) row(comp.card, '片段 snippet', (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, 'setManageSnippets')}</span><button class="btn-subtle" type="button" id="st-open-snips">${tr(l, 'setManageSnippets')}</button></div>`;
        r.querySelector('#st-open-snips')!.addEventListener('click', () => { this.close(); this.onOpenSnippets!(); });
      });
      comp.commit();
    }

    if (showTab('extensions')) {
      const en = l === 'en';
      if (!q) {
        const pills = document.createElement('div');
        pills.className = 'ext-cat-pills';
        const cats: ['all' | 'enabled' | ExtensionCategory, string][] = [
          ['all', tr(en ? 'en' : 'zh', 'beamer.all')],
          ['enabled', tr(en ? 'en' : 'zh', 'settings.enabled')],
          ['writing', tr(en ? 'en' : 'zh', 'settings.writing')],
          ['project', tr(en ? 'en' : 'zh', 'settings.project')],
          ['pdf', 'PDF'],
          ['tools', tr(en ? 'en' : 'zh', 'settings.tools')],
        ];
        for (const [cid, lbl] of cats) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = `ext-cat-pill${this.extFilter === cid ? ' active' : ''}`;
          b.textContent = lbl;
          b.addEventListener('click', () => { this.extFilter = cid; this.renderPage(); });
          pills.appendChild(b);
        }
        this.pageEl.appendChild(pills);
      }

      const extSec = section(q ? tr(l, 'setTabExtensions') : null);
      const visibleItems = EXTENSION_CATALOG.filter((item) => {
        if (q) return match(`${tr('zh', item.nameKey)} ${tr('en', item.nameKey)} ${item.keywords}`);
        if (this.extFilter === 'enabled') return isExtensionItemEnabled(this.draft, item);
        if (this.extFilter === 'all') return true;
        return item.category === this.extFilter;
      });

      if (!visibleItems.length && !q) {
        const em = document.createElement('div');
        em.className = 'ext-empty-card';
        em.innerHTML = `<span>${tr(en ? 'en' : 'zh', 'settings.noExtensionsEnabled')}</span><button type="button" class="btn-subtle" id="ext-browse-all">${tr(en ? 'en' : 'zh', 'settings.browseAll')}</button>`;
        em.querySelector('#ext-browse-all')!.addEventListener('click', () => { this.extFilter = 'all'; this.renderPage(); });
        extSec.card.appendChild(em);
      } else {
        for (const item of visibleItems) {
          const on = isExtensionItemEnabled(this.draft, item);
          const label = tr(l, item.nameKey);
          row(extSec.card, `${tr('zh', item.nameKey)} ${tr('en', item.nameKey)} ${item.keywords}`, (r) => {
            r.innerHTML = `<div class="ext-row-head"><span class="ext-row-title">${escHtml(label)}</span><div class="ext-row-actions">${item.hasConfig ? `<button type="button" class="btn-subtle" style="height:24px;padding:0 9px;font-size:11.6px" data-cfg="${escHtml(item.id)}">${tr(en ? 'en' : 'zh', 'settings.configure')}</button>` : ''}<label class="toggle-row" style="width:auto;gap:0"><input type="checkbox" class="ext-toggle-inp" ${on ? 'checked' : ''} /></label></div></div>`;
            const chk = r.querySelector<HTMLInputElement>('.ext-toggle-inp')!;
            chk.addEventListener('change', () => {
              setExtensionItemEnabled(this.draft, item, chk.checked);
              if (this.extFilter === 'enabled') this.renderPage();
            });
            r.querySelector<HTMLButtonElement>('[data-cfg]')?.addEventListener('click', () => {
              if (!isExtensionItemEnabled(this.draft, item)) setExtensionItemEnabled(this.draft, item, true);
              this.commitDraft();
              this.onConfigureExtension?.(item.id);
            });
          });
        }
      }
      extSec.commit();

      if (!q) {
        const minSec = section(null);
        row(minSec.card, 'minimal reset 精简 默认', (r) => {
          r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(en ? 'en' : 'zh', 'settings.minimalistDefaults')}</span><button type="button" class="btn-subtle" id="ext-reset-minimal">${tr(en ? 'en' : 'zh', 'settings.applyMinimalDefaults')}</button></div>`;
          r.querySelector('#ext-reset-minimal')!.addEventListener('click', () => {
            Object.assign(this.draft, MINIMAL_RESET_PATCH, { enabledExtensions: {} });
            this.renderPage();
          });
        });
        minSec.commit();
      }
    }

    if (showTab('pdf')) {
      const pdfSec = section(tr(l, 'setSecPdfPaper'));
      const swatches: [PdfPaperColor, Parameters<typeof tr>[1], string, boolean?][] = [
        ['white', 'setPdfWhite', '#ffffff'], ['warm', 'setPdfWarm', '#fcf8ee'], ['cool', 'setPdfCool', '#eef1f5'],
        ['sage', 'setPdfSage', '#e2f0e2'], ['night', 'setPdfNight', '#171b24', true],
      ];
      if (match('PDF paper 纸张 纯白 微暖 浅灰 护眼 夜间 night invert')) {
        const grid = document.createElement('div'); grid.className = 'paper-swatch-grid is-five'; grid.setAttribute('role', 'radiogroup');
        for (const [id, k, bg, dark] of swatches) {
          const card = document.createElement('label');
          card.className = `paper-swatch-card${this.draft.pdfPaperColor === id ? ' selected' : ''}${dark ? ' is-dark-chip' : ''}`;
          card.innerHTML = `<input type="radio" name="pdfPaperColor" value="${id}" ${this.draft.pdfPaperColor === id ? 'checked' : ''} /><span class="paper-swatch-chip" style="background:${bg}"></span><span class="paper-swatch-name">${tr(l, k)}</span>`;
          card.querySelector('input')!.addEventListener('change', () => { this.draft.pdfPaperColor = id; this.renderPage(); });
          grid.appendChild(card);
        }
        pdfSec.card.appendChild(grid);
      }
      schemaSelect(pdfSec.card, 'pdfFitMode');
      pdfSec.commit();
    }

    if (showTab('shortcuts')) {
      const pairs: [Parameters<typeof tr>[1], string][] = [
        ['menuCompile', 'Ctrl+T'], ['menuOpenPdf', 'Ctrl+Shift+P'], ['menuForwardSync', "Ctrl+'"], ['menuQuickSwitch', 'Ctrl+P'],
        ['menuNextTab', 'Ctrl+Tab'], ['menuCloseTab', 'Ctrl+W'], ['menuCommandPalette', 'Ctrl+K'], ['menuFormatDoc', 'Shift+Alt+F'],
        ['menuGotoDef', 'F12'], ['menuFocusMode', 'F11'], ['menuBeamerMode', 'Ctrl+Alt+B'], ['menuSidebar', 'Ctrl+Shift+O'],
        ['menuFindReplace', 'Ctrl+F'], ['menuToggleMathMode', 'Ctrl+Shift+M'], ['menuDelimGrow', 'Alt+]'], ['menuDelimShrink', 'Alt+['],
        ['menuPreflight', 'Ctrl+Shift+L'], ['menuToggleComment', 'Ctrl+/'], ['menuMoveUp', 'Alt+↑'], ['menuMoveDown', 'Alt+↓'],
        ['menuDupDown', 'Shift+Alt+↓'], ['menuDelLine', 'Ctrl+Shift+K'], ['menuSettings', 'Ctrl+,'],
      ];
      const sc = section(tr(l, 'setTabShortcuts')), tbl = document.createElement('table'); tbl.className = 'shortcut-table';
      for (const [k, key] of pairs) {
        const label = tr(l, k); if (!match(`${label} ${key}`)) continue;
        const trEl = document.createElement('tr'); trEl.innerHTML = `<td>${escHtml(label)}</td><td>${renderShortcutKeycaps(key)}</td>`; tbl.appendChild(trEl);
      }
      if (tbl.rows.length) sc.card.appendChild(tbl);
      sc.commit();
    }

    if (showTab('compile')) {
      const compSec = section(tr(l, 'setSecCompile'));
      schemaSelect(compSec.card, 'preferredEngine');
      schemaSelect(compSec.card, 'autoCompileMode');
      schemaToggle(compSec.card, 'liveTexPreview');
      schemaToggle(compSec.card, 'autoHideOutput');
      compSec.commit();
    }

    if (showTab('aiLink') && !IS_IPADOS) {
      if (!this.localAgentLoaded && !this.localAgentPreviewOverride && bridge.isNative && !(window as any).__TEXLINE_STORE__) {
        void this.refreshLocalAgentState();
      }
      if ((window as any).__TEXLINE_STORE__) {
        const storeSec = section(tr(l, 'setTabAiLink'));
        row(storeSec.card, 'ai agent mcp local linkage 联动', (r) => {
          r.innerHTML = `<span class="la-status-text">${escHtml(tr(l, 'localAgent.unsupportedStore'))}</span>`;
        });
        storeSec.commit();
      } else {
        const status = this.localAgentStatus;
        const enabled = Boolean(this.draft.localAgentEnabled);
        const allowAutoWrite = Boolean(this.draft.localAgentAllowAutoWrite);
        const liveEnabled = Boolean(status?.enabled);
        const running = Boolean(status?.running && (status?.port || 0) > 0);
        const hasPendingControlChange = this.localAgentLoaded && !this.localAgentPreviewOverride && enabled !== liveEnabled;
        const exePath = this.localAgentExePath || status?.exePath || '';

        const ctrlSec = section(tr(l, 'localAgent.secControl'));
        const laRow = (card: HTMLElement, kw: string, build: (r: HTMLElement) => void) => {
          row(card, kw, (r) => { r.classList.add('la-row'); build(r); });
        };
        laRow(ctrlSec.card, `ai agent mcp local 联动 ${tr(l, 'localAgent.enable')}`, (r) => {
          r.innerHTML = `<label class="toggle-row"><span>${escHtml(tr(l, 'localAgent.enable'))}</span><input type="checkbox" ${enabled ? 'checked' : ''} /></label>`;
          r.querySelector('input')!.addEventListener('change', (ev) => {
            const nextVal = (ev.target as HTMLInputElement).checked;
            this.draft.localAgentEnabled = nextVal;
            this.localAgentDirtyKeys.add('localAgentEnabled');
            this.localAgentTestState = { kind: 'idle' };
            this.renderPage();
          });
        });

        laRow(ctrlSec.card, `ai agent write 自动写盘 覆盖 ${tr(l, 'localAgent.allowAutoWrite')}`, (r) => {
          r.innerHTML = `<label class="toggle-row${!enabled ? ' is-disabled' : ''}"><span>${escHtml(tr(l, 'localAgent.allowAutoWrite'))}</span><input type="checkbox" ${allowAutoWrite ? 'checked' : ''} ${!enabled ? 'disabled' : ''} /></label>`;
          r.querySelector('input')!.addEventListener('change', (ev) => {
            const nextVal = (ev.target as HTMLInputElement).checked;
            this.draft.localAgentAllowAutoWrite = nextVal;
            this.localAgentDirtyKeys.add('localAgentAllowAutoWrite');
            this.renderPage();
          });
        });

        laRow(ctrlSec.card, `mcp test connection check 自检 测试连接 ${tr(l, 'localAgent.connCheck')}`, (r) => {
          let stText = hasPendingControlChange
            ? tr(l, 'localAgent.pendingSave')
            : running
              ? tr(l, 'localAgent.statusRunning', { port: String(status!.port) })
              : tr(l, 'localAgent.statusStopped');
          let stClass = !hasPendingControlChange && running ? 'la-status-text is-mono' : 'la-status-text';
          const ts = this.localAgentTestState;
          if (!hasPendingControlChange) {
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
          const testDisabled = !enabled || hasPendingControlChange || (!running && !this.localAgentPreviewOverride) || ts.kind === 'testing';
          r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(tr(l, 'localAgent.connCheck'))}</span><div class="la-row-right"><span class="${stClass}">${escHtml(stText)}</span><button type="button" class="la-action-btn" id="la-test-btn"${testDisabled ? ' disabled' : ''}>${escHtml(tr(l, 'localAgent.testBtn'))}</button></div></div>`;
          r.querySelector<HTMLButtonElement>('#la-test-btn')!.addEventListener('click', async () => {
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
            if (this.isOpen()) this.renderPage();
          });
        });
        ctrlSec.commit();

        const clientSec = section(tr(l, 'localAgent.secClients'));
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

          if (info.state === 'connected') {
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

          laRow(clientSec.card, `mcp client ${cid} ${name} 接入 配置`, (r) => {
            r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(name)}</span><div class="la-row-right"><span class="${statusCls}">${escHtml(statusLabel)}</span><button type="button" class="${btnCls}" data-la-client="${cid}"${action === 'none' || !clientReady ? ' disabled' : ''}>${escHtml(btnLabel)}</button></div></div>`;
            const btn = r.querySelector<HTMLButtonElement>('[data-la-client]')!;
            if (action === 'none' || !clientReady) return;
            btn.addEventListener('click', async () => {
              if (this.localAgentBusy) return;
              if (this.localAgentPreviewOverride || !bridge.isNative) return;
              this.localAgentBusy = true;
              this.renderPage();
              try {
                const mutation = action === 'connect'
                  ? mergeClientConfig(raw.format, raw.content || '', exePath)
                  : removeClientConfig(raw.format, raw.content || '');
                if (!mutation.ok) {
                  this.onShowToast?.(tr(l, 'localAgent.writeFailed', { reason: mutation.error || '' }));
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
                  this.onShowToast?.(tr(l, action === 'connect' ? 'localAgent.connectedToast' : 'localAgent.removedToast', { name }));
                  await this.refreshLocalAgentState();
                } else {
                  this.onShowToast?.(tr(l, 'localAgent.writeFailed', { reason: wr?.error || '' }));
                  await this.refreshLocalAgentState();
                }
              } finally {
                this.localAgentBusy = false;
                if (this.isOpen()) this.renderPage();
              }
            });
          });
        }

        laRow(clientSec.card, `mcp generic antigravity json snippet 复制配置 ${tr(l, 'localAgent.clientGeneric')}`, (r) => {
          const btnText = this.localAgentCopied ? tr(l, 'localAgent.copied') : tr(l, 'localAgent.btnCopy');
          r.innerHTML = `<div class="la-client-row"><span class="settings-field-label">${escHtml(tr(l, 'localAgent.clientGeneric'))}</span><div class="la-row-right"><button type="button" class="la-action-btn" id="la-copy-mcp">${escHtml(btnText)}</button></div></div>`;
          r.querySelector<HTMLButtonElement>('#la-copy-mcp')!.addEventListener('click', async () => {
            const snippet = buildGenericMcpSnippet(exePath);
            try { await navigator.clipboard.writeText(snippet); } catch {}
            this.localAgentCopied = true;
            this.renderPage();
            window.setTimeout(() => {
              this.localAgentCopied = false;
              if (this.isOpen() && this.activeTab === 'aiLink') this.renderPage();
            }, 1500);
          });
        });
        clientSec.commit();

        const cliSec = section(tr(l, 'localAgent.secCli'));
        laRow(cliSec.card, `cli path command line texline 命令行 ${tr(l, 'localAgent.enableCli')}`, (r) => {
          const cliOn = Boolean(status?.cliPathEnabled);
          r.innerHTML = `<label class="toggle-row"><span>${escHtml(tr(l, 'localAgent.enableCli'))}</span><input type="checkbox" ${cliOn ? 'checked' : ''} /></label>`;
          const inp = r.querySelector('input')!;
          inp.addEventListener('change', async () => {
            const nextVal = inp.checked;
            if (this.localAgentPreviewOverride) {
              if (this.localAgentStatus) this.localAgentStatus.cliPathEnabled = nextVal;
              return;
            }
            if (!bridge.isNative) return;
            const res = await bridge.invoke<{ ok: boolean; cliPathEnabled?: boolean; error?: string }>('localAgent.setCliPath', { enabled: nextVal })
              .catch((e: any) => ({ ok: false, cliPathEnabled: !nextVal, error: String(e?.message || e || 'RPC error') }));
            if (res?.ok) {
              if (this.localAgentStatus) this.localAgentStatus.cliPathEnabled = Boolean(res.cliPathEnabled ?? nextVal);
              this.onShowToast?.(tr(l, 'localAgent.cliUpdated'));
            } else {
              inp.checked = !nextVal;
              this.onShowToast?.(tr(l, 'localAgent.cliFailed', { reason: res?.error || '' }));
            }
          });
        });
        cliSec.commit();
      }
    }

    if (showTab('advanced')) {
      const adv = section(tr(l, 'setSecAdvanced'));
      const rows: [string, string][] = [
        [tr(l, 'settings.aboutVersion'), tr(l, 'setAboutDesc', { version: APP_VERSION })],
        [tr(l, 'settings.aboutBuildCache'), '.texline-cache'],
        [tr(l, 'settings.aboutSettingsFile'), '.webview2-data\\settings.json'],
      ];
      for (const [k, v] of rows) row(adv.card, `${k} ${v}`, (r) => {
        r.innerHTML = `<div class="settings-field-row" style="align-items:baseline"><span class="settings-field-label" style="flex:0 0 88px;color:var(--ink-secondary)">${escHtml(k)}</span><span style="font-size:12.4px;color:var(--ink-primary);text-align:right;font-family:var(--editor-font)">${escHtml(v)}</span></div>`;
      });
      adv.commit();
    }
    if (q && this.pageEl.childElementCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'settings-empty';
      empty.textContent = tr(l, 'settings.noMatchingSettings');
      this.pageEl.appendChild(empty);
    }
  }

  private updatePreviewSample(): void {
    const prev = this.pageEl.querySelector<HTMLElement>('#settings-live-preview');
    if (!prev) return;
    prev.classList.remove('editor-hybrid');
    prev.style.fontFamily = FONT_VARS[this.draft.editorFontFamily] || 'var(--font-mono-geist)';
    prev.style.fontSize = `${this.draft.editorFontSize}px`;
    prev.style.lineHeight = String(this.draft.editorLineHeight);
  }
}
