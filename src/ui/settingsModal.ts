import { APP_VERSION, BUILD_ID } from '../core/appVersion';
import { getShortcutSheetEntries } from '../core/commandRegistry';
import {
  getTabResetPatch,
  SETTINGS_SCHEMA,
  type BooleanSettingField,
  type EnumSettingField,
  type NumberSettingField,
  type SettingKey,
  type SettingsSectionId,
} from '../core/settingsSchema';
import { AppSettings, DEFAULT_SETTINGS, EditorFontStyle, PdfFitMode, PdfPaperColor } from '../bridge/nativeBridge';
import { IS_IPADOS, IS_MACOS } from '../bridge/platform';
import { LocalAgentPanel, confirmAutoWrite, type ConnectionHost, type LocalAgentUiPreview } from '../features/agent/localAgentPanel';
export type { LocalAgentUiPreview, LocalAgentStatusPayload, LocalAgentTestResult } from '../features/agent/localAgentPanel';
import { EXTENSION_CATALOG, ExtensionCategory, isExtensionItemEnabled, setExtensionItemEnabled, MINIMAL_RESET_PATCH } from '../features/extensions/extensionCatalog';
import { monoIcon, renderShortcutKeycaps } from './icons';
import { Lang, tr } from './i18n';
import { nativeMode, selectNativeMode, type AppleMode } from './appearanceRuntime';
import { escHtml, selectSegment } from './dom';

export type SettingsTabId = 'general' | 'writing' | 'extensions' | 'pdf' | 'shortcuts' | 'compile' | 'aiLink' | 'advanced';

const TAB_KEYS: Record<SettingsTabId, Parameters<typeof tr>[1]> = {
  general: 'setTabGeneral', writing: 'setTabWriting', extensions: 'setTabExtensions',
  pdf: 'setTabPdf', aiLink: 'setTabAiLink', shortcuts: 'menus.tab', compile: 'setTabCompile', advanced: 'setTabAdvanced',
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
  private origAppearance?: AppleMode;
  private applied: AppSettings = { ...DEFAULT_SETTINGS };
  private numberTimer = 0;
  private panel: LocalAgentPanel;
  private sample = '';
  private agentChanged = false;

  constructor(
    private backdrop: HTMLElement,
    private onSave: (next: AppSettings, patch: Partial<AppSettings>) => void,
    private onClose: () => void,
    private onOpenSnippets?: () => void,
    private onConfigureExtension?: (extId: string) => void,
    private connections?: ConnectionHost,
    private getLivePaperSample?: () => string,
    private clearLocalVersions?: () => Promise<void>,
    private readonly trialAvailable = false,
  ) {
    this.panel = new LocalAgentPanel({
      getLang: () => this.lang,
      showToast: text => connections?.showToast(text),
      apply: async options => {
        this.agentChanged = true;
        return await connections?.apply(options) ?? null;
      },
      onStatus: status => {
        connections?.onStatus(status);
        const options = {localAgentEnabled: status.enabled, localAgentAllowAutoWrite: status.allowAutoWrite};
        if (!this.agentChanged) Object.assign(this.origDraft, options);
        Object.assign(this.applied, options);
        Object.assign(this.draft, options);
        this.updateFooter();
      },
    });
    this.mountFrame();
    this.backdrop.addEventListener('mousedown', (ev) => { if (ev.target === this.backdrop) this.close(); });
  }

  private get lang(): Lang { return this.draft.language === 'en' ? 'en' : 'zh'; }

  private updateFooter(): void {
    const changed = this.appearanceDraft !== this.origAppearance || JSON.stringify(this.draft) !== JSON.stringify(this.origDraft);
    const revert = this.backdrop.querySelector<HTMLButtonElement>('#settings-revert')!;
    revert.hidden = revert.disabled = !changed;
    this.backdrop.querySelector<HTMLButtonElement>('#settings-reset')!.hidden =
      !RESETTABLE_TABS.has(this.activeTab as Exclude<SettingsSectionId, 'internal'>);
  }

  private applyLive(debounce = false): void {
    window.clearTimeout(this.numberTimer);
    this.updateFooter();
    if (debounce) {
      this.numberTimer = window.setTimeout(() => this.applyLive(), 120);
      return;
    }
    const patch: Partial<AppSettings> = {};
    for (const k of Object.keys(this.draft) as (keyof AppSettings)[]) {
      if (JSON.stringify(this.applied[k]) !== JSON.stringify(this.draft[k])) Object.assign(patch, { [k]: this.draft[k] });
    }
    if (this.appearanceDraft && nativeMode() !== this.appearanceDraft) selectNativeMode(this.appearanceDraft);
    this.applied = structuredClone(this.draft);
    if ('localAgentEnabled' in patch || 'localAgentAllowAutoWrite' in patch) {
      void this.panel.change({
        localAgentEnabled: patch.localAgentEnabled, localAgentAllowAutoWrite: patch.localAgentAllowAutoWrite,
      });
      delete patch.localAgentEnabled;
      delete patch.localAgentAllowAutoWrite;
    }
    if (Object.keys(patch).length) this.onSave(structuredClone(this.draft), structuredClone(patch));
  }

  private revert(): void {
    if (!confirmAutoWrite(!!this.draft.localAgentAllowAutoWrite, !!this.origDraft.localAgentAllowAutoWrite, this.lang)) return;
    this.draft = structuredClone(this.origDraft);
    this.appearanceDraft = this.origAppearance;
    this.applyLive();
    this.mountFrame(); this.renderRail(); this.renderPage();
  }

  private mountFrame(): void {
    const l = this.lang;
    if (this.searchInput) {
      this.searchInput.placeholder = tr(l, 'setSearchPlaceholder');
      this.backdrop.querySelector('#settings-reset')!.textContent = tr(l, 'setReset');
      this.backdrop.querySelector('#settings-revert')!.textContent = tr(l, 'setRevert');
      this.backdrop.querySelector('#settings-done')!.textContent = tr(l, 'setDone');
      return;
    }
    this.backdrop.innerHTML = `<div class="settings-box">
      <div class="settings-search-wrap">${monoIcon('search')}<input class="settings-search" id="settings-search" placeholder="${tr(l, 'setSearchPlaceholder')}" autocomplete="off" spellcheck="false" /></div>
      <div class="settings-main"><nav class="settings-rail" id="settings-rail"></nav><div class="settings-page" id="settings-page"></div></div>
      <div class="settings-footer"><button class="btn-link-muted" id="settings-reset">${tr(l, 'setReset')}</button><div class="settings-footer-right"><button class="btn-link-muted" id="settings-revert" hidden disabled>${tr(l, 'setRevert')}</button><button class="btn-subtle" id="settings-done">${tr(l, 'setDone')}</button></div></div>
    </div>`;
    this.searchInput = this.backdrop.querySelector('#settings-search') as HTMLInputElement;
    this.railEl = this.backdrop.querySelector('#settings-rail')!;
    this.pageEl = this.backdrop.querySelector('#settings-page')!;
    this.backdrop.querySelector('#settings-done')!.addEventListener('click', () => this.close());
    this.backdrop.querySelector('#settings-revert')!.addEventListener('click', () => this.revert());
    this.backdrop.querySelector('#settings-reset')!.addEventListener('click', () => this.resetActiveTab());
    this.pageEl.addEventListener('animationend', e => {
      if (e.animationName === 'settingsPageIn') this.pageEl.classList.remove('tab-entering');
    });
    this.searchInput.addEventListener('input', () => {
      this.pageEl.classList.remove('tab-entering');
      this.renderPage();
      this.pageEl.scrollTop = 0;
    });
    this.backdrop.querySelector('.settings-box')!.addEventListener('keydown', (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.isComposing || ke.keyCode === 229) return;
      if (ke.key === 'Escape' || ((ke.ctrlKey || ke.metaKey) && ke.key.toLowerCase() === 's')) { ke.preventDefault(); ke.stopPropagation(); this.close(); }
    });
  }

  open(current: AppSettings, initialTab: SettingsTabId = 'general'): void {
    if (this.isOpen()) { this.setTab(initialTab); return; }
    this.panel.reset();
    this.agentChanged = false;
    this.draft = structuredClone({ ...current, authorName: current.authorName ?? '' });
    this.origDraft = structuredClone(this.draft);
    this.applied = structuredClone(this.draft);
    this.appearanceDraft = this.origAppearance = nativeMode();
    this.sample = this.getLivePaperSample?.() ?? '';
    this.activeTab = IS_IPADOS && initialTab === 'aiLink' ? 'general' : initialTab;
    this.searchInput.value = '';
    this.pageEl.classList.remove('tab-entering');
    this.mountFrame(); this.renderRail(); this.renderPage();
    this.pageEl.scrollTop = this.railEl.scrollTop = 0;
    this.backdrop.classList.add('visible');
    this.searchInput.focus();
  }
  close(): void {
    if (!this.isOpen()) return;
    this.applyLive();
    this.panel.reset();
    this.backdrop.classList.remove('visible');
    const menu = this.pageEl.querySelector('.menu-preferences');
    if (menu) window.setTimeout(() => { if (!this.isOpen()) menu.remove(); }, 200);
    this.onClose();
  }
  isOpen(): boolean { return this.backdrop.classList.contains('visible'); }
  setTab(tab: SettingsTabId): void {
    const next = IS_IPADOS && tab === 'aiLink' ? 'general' : tab;
    if (next === this.activeTab && !this.searchInput.value) return;
    this.activeTab = next;
    this.searchInput.value = '';
    selectSegment(this.railEl.querySelector(`[data-tab="${next}"]`));
    this.renderPage();
    this.pageEl.scrollTop = 0;
    this.pageEl.classList.add('tab-entering');
  }

  public setLocalAgentPreviewOverride(preview: LocalAgentUiPreview | null): void {
    this.panel.setPreview(preview);
  }

  private resetActiveTab(): void {
    if (RESETTABLE_TABS.has(this.activeTab as Exclude<SettingsSectionId, 'internal'>)) {
      Object.assign(this.draft, getTabResetPatch(this.activeTab as Exclude<SettingsSectionId, 'internal'>));
    }
    if (this.activeTab === 'general') {
      if (nativeMode()) this.appearanceDraft = 'system';
      else {
        this.draft.themePalette = DEFAULT_SETTINGS.themePalette;
        this.draft.darkTheme = DEFAULT_SETTINGS.darkTheme;
      }
      this.mountFrame(); this.renderRail();
    }
    this.applyLive(); this.renderPage();
  }

  private renderRail(): void {
    const l = this.lang;
    this.railEl.innerHTML = '';
    for (const id of Object.keys(TAB_KEYS) as SettingsTabId[]) {
      if (IS_IPADOS && id === 'aiLink') continue;
      const btn = document.createElement('button');
      btn.className = `settings-rail-btn${this.activeTab === id ? ' active' : ''}`;
      btn.innerHTML = `${monoIcon(id)}<span>${tr(l, TAB_KEYS[id])}</span>`;
      btn.dataset.tab = id;
      btn.addEventListener('click', () => this.setTab(id));
      this.railEl.appendChild(btn);
    }
  }

  private renderPage(): void {
    this.updateFooter();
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
      r.querySelector('input')!.addEventListener('change', (ev) => { onChange((ev.target as HTMLInputElement).checked); this.applyLive(); });
    });
    const selectRow = (card: HTMLElement, kw: string, label: string, width: number, val: string, opts: [string, string][], onChange: (v: string) => void) => row(card, kw, (r) => {
      r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${escHtml(label)}</span><select class="settings-select" style="width:${width}px">${opts.map(([v, t]) => `<option value="${escHtml(v)}">${escHtml(t)}</option>`).join('')}</select></div>`;
      const sel = r.querySelector('select') as HTMLSelectElement; sel.value = val;
      sel.addEventListener('change', () => { onChange(sel.value); this.applyLive(); });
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
            this.applyLive(true);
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
          if (this.draft.windowLayoutMode === 'single') this.draft.singleWindowPdfVisible = true;
          for (const card of r.querySelectorAll('.layout-card')) {
            card.classList.toggle('selected', card === btn);
            card.setAttribute('aria-checked', String(card === btn));
          }
          this.applyLive();
        }));
      });
      if (!appearance) {
        const palettes = SETTINGS_SCHEMA.themePalette.enum;
        const labels = ['themes.lightClassic', 'themes.darkObsidian', 'themes.nordFrost', 'themes.slateInk', 'themes.forestNight', 'themes.paperSepia'] as const;
        selectRow(base.card, 'theme appearance 主题 外观', tr(l, 'settings.appearance'), 180,
          this.draft.enabledExtensions?.appearanceThemes ? this.draft.themePalette : 'light-classic',
          palettes.map((id, i) => [id, tr(l, labels[i])]), v => {
            this.draft.themePalette = v as AppSettings['themePalette'];
            this.draft.darkTheme = !['light-classic', 'paper-sepia'].includes(v);
            this.draft.enabledExtensions = { ...this.draft.enabledExtensions, appearanceThemes: true };
          });
      }
      schemaToggle(base.card, 'reduceMotion');
      schemaToggle(base.card, 'autoDetectSlides');
      base.commit();

      const start = section(tr(l, 'setSecStartup'));
      row(start.card, SETTINGS_SCHEMA.startupAction.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, SETTINGS_SCHEMA.startupAction.labelKey)}</span><div class="seg-control" role="radiogroup">${SETTINGS_SCHEMA.startupAction.options.map((opt) =>
          `<button type="button" role="radio" aria-checked="${this.draft.startupAction === opt.value}" data-val="${opt.value}" class="${this.draft.startupAction === opt.value ? 'active' : ''}">${tr(l, opt.labelKey)}</button>`).join('')}</div></div>`;
        const options = r.querySelectorAll<HTMLButtonElement>('.seg-control button');
        options.forEach(b => b.addEventListener('click', () => {
          this.draft.startupAction = b.dataset.val as AppSettings['startupAction'];
          selectSegment(b);
          options.forEach(option => {
            option.setAttribute('aria-checked', String(option === b));
          });
          this.applyLive();
        }));
      });
      schemaToggle(start.card, 'openPdfOnStart');
      schemaToggle(start.card, 'rememberWorkspaceLayout');
      if (!IS_IPADOS) {
        schemaToggle(start.card, 'localTimeline');
        if (this.clearLocalVersions) row(start.card, tr(l, 'memory.clearAll'), r => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn-link-muted';
          let until = 0;
          const reset = () => { until = 0; button.textContent = tr(l, 'memory.clearAll'); };
          reset();
          button.onblur = reset;
          button.onclick = async () => {
            if (performance.now() >= until) {
              until = performance.now() + 4000;
              button.textContent = tr(l, 'memory.clearConfirm');
              window.setTimeout(() => { if (until && performance.now() >= until) reset(); }, 4050);
              return;
            }
            button.disabled = true;
            until = 0;
            try {
              await this.clearLocalVersions!();
              button.textContent = tr(l, 'memory.cleared');
            } catch { button.textContent = tr(l, 'memory.error'); }
            finally { button.disabled = false; }
          };
          r.append(button);
        });
      }
      schemaToggle(start.card, 'showRecentOnBlank');
      row(start.card, SETTINGS_SCHEMA.authorName.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, SETTINGS_SCHEMA.authorName.labelKey)}</span><input class="settings-num" style="width:190px;text-align:left" type="text" maxlength="${SETTINGS_SCHEMA.authorName.maxLength}" placeholder="${tr(l, 'beamer.author')}" value="${escHtml(this.draft.authorName || '')}" /></div>`;
        r.querySelector('input')!.addEventListener('input', (ev) => { this.draft.authorName = (ev.target as HTMLInputElement).value; this.applyLive(); });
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
        sel.addEventListener('change', () => { this.draft.editorFontFamily = sel.value as EditorFontStyle; this.updatePreviewSample(); this.applyLive(); });
        num.addEventListener('input', () => { const v = parseFloat(num.value); if (!Number.isNaN(v)) { this.draft.editorFontSize = Math.max(sizeSpec.min, Math.min(sizeSpec.max, v)); this.updatePreviewSample(); this.applyLive(true); } });
      });
      row(typo.card, lhSpec.keywords, (r) => {
        r.innerHTML = `<div class="settings-field-row"><span class="settings-field-label">${tr(l, lhSpec.labelKey)}</span><div class="settings-field-controls"><input class="settings-num" type="number" min="${Math.round(lhSpec.min * 100)}" max="${Math.round(lhSpec.max * 100)}" step="${Math.round(lhSpec.step * 100)}" value="${Math.round(this.draft.editorLineHeight * 100)}" /><span style="color:var(--ink-muted);font-size:12px">%</span></div></div>`;
        r.querySelector('input')!.addEventListener('input', (ev) => { const v = parseInt((ev.target as HTMLInputElement).value, 10); if (!Number.isNaN(v)) { this.draft.editorLineHeight = Math.max(lhSpec.min, Math.min(lhSpec.max, v / 100)); this.updatePreviewSample(); this.applyLive(true); } });
      });
      typo.commit();

      if (!q) {
        const prev = document.createElement('div'); prev.className = 'settings-preview'; prev.id = 'settings-live-preview';
        prev.innerHTML = `<div><span class="tl-tok-heading">\\section</span><span class="tl-tok-scaffold">{</span>${tr(l, 'settings.spectralConvergence')}<span class="tl-tok-scaffold">}</span></div><div style="margin-top:4px">${tr(l, 'settings.let')}<span class="tl-tok-delim">$</span>F(<span class="tl-tok-macro">\\theta</span>) <span class="tl-tok-macro">\\le</span> F<span class="tl-tok-scaffold">^</span>*<span class="tl-tok-delim">$</span>${tr(l, 'settings.see')}<span class="tl-tok-ref">\\ref</span><span class="tl-tok-scaffold">{</span>thm:main<span class="tl-tok-scaffold">}</span>${tr(l, 'settings.text')}</div>`;
        if (this.sample.trim()) {
          prev.replaceChildren();
          for (const line of this.sample.split('\n').slice(0, 3)) {
            const row = document.createElement('div');
            for (const part of line.slice(0, 140).split(/(\\[a-zA-Z]+|[{}$^_])/)) {
              if (!part) continue;
              const span = document.createElement('span');
              span.className = part.startsWith('\\') ? 'tl-tok-macro' : part === '$' ? 'tl-tok-delim' : '';
              span.textContent = part;
              row.append(span);
            }
            prev.append(row);
          }
        }
        this.pageEl.appendChild(prev); this.updatePreviewSample();
      }

      const def = section(tr(l, 'setSecDefaults'));
      schemaToggle(def.card, 'autoFoldPreamble');
      schemaToggle(def.card, 'showLineNumbers');
      schemaToggle(def.card, 'wordWrap');
      schemaToggle(def.card, 'autoHideStatusBar');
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
        if (item.id === 'statusAi') return false;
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
              this.applyLive();
              if (this.extFilter === 'enabled') this.renderPage();
            });
            r.querySelector<HTMLButtonElement>('[data-cfg]')?.addEventListener('click', () => {
              if (!isExtensionItemEnabled(this.draft, item)) setExtensionItemEnabled(this.draft, item, true);
              this.close();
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
            this.applyLive(); this.renderPage();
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
          card.querySelector('input')!.addEventListener('change', () => {
            this.draft.pdfPaperColor = id;
            grid.querySelector('.selected')?.classList.remove('selected');
            card.classList.add('selected');
            this.applyLive();
          });
          grid.appendChild(card);
        }
        pdfSec.card.appendChild(grid);
      }
      schemaSelect(pdfSec.card, 'pdfFitMode');
      pdfSec.commit();
    }

    if (showTab('shortcuts')) {
      const keywords = ['menus.customize', 'menus.context', 'menus.slides', 'menuInsert', 'menuEdit', 'menus.show'] as const;
      if (match(keywords.map(k => tr(l, k)).join(' '))) {
        const menus = section(tr(l, 'menus.customize')), host = document.createElement('div');
        menus.card.append(host);
        menus.commit();
        void import('./menuChoices').then(({ mountMenuPreferences }) => {
          if (!host.isConnected || !this.isOpen()) return;
          mountMenuPreferences(host, l, this.draft.menuVisibility, visibility => {
            this.draft.menuVisibility = visibility;
            this.applyLive();
          }, IS_IPADOS);
        });
      }
      const entries = getShortcutSheetEntries(IS_MACOS);
      const sc = section(tr(l, 'setTabShortcuts')), tbl = document.createElement('table'); tbl.className = 'shortcut-table';
      for (const item of entries) {
        const label = tr(l, item.labelKey); if (!match(`${label} ${item.shortcut}`)) continue;
        const trEl = document.createElement('tr'); trEl.innerHTML = `<td>${escHtml(label)}</td><td>${renderShortcutKeycaps(item.shortcut)}</td>`; tbl.appendChild(trEl);
      }
      if (tbl.rows.length) sc.card.appendChild(tbl);
      sc.commit();
    }

    if (showTab('compile')) {
      const compSec = section(tr(l, 'setSecCompile'));
      schemaSelect(compSec.card, 'preferredEngine');
      if (this.trialAvailable) schemaToggle(compSec.card, 'trialXeTeX');
      schemaSelect(compSec.card, 'autoCompileMode');
      schemaToggle(compSec.card, 'liveTexPreview');
      schemaToggle(compSec.card, 'autoHideOutput');
      compSec.commit();
    }

    if (showTab('aiLink') && !IS_IPADOS) {
      const root = document.createElement('div');
      root.className = 'la-panel';
      this.panel.mount(root, q);
      if (root.childElementCount || !q) this.pageEl.append(root);
    }

    if (showTab('advanced')) {
      const adv = section(tr(l, 'setSecAdvanced'));
      const rows: [string, string][] = [
        [tr(l, 'settings.aboutVersion'), tr(l, 'setAboutDesc', { version: [APP_VERSION,BUILD_ID].filter(Boolean).join(' · ') })],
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
