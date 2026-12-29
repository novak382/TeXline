/**
 * Single Source of Truth for all TeXline application settings (62 entries).
 *
 * Derives:
 *  - `AppSettings` TypeScript interface (exact required/optional fidelity)
 *  - `DEFAULT_SETTINGS` canonical defaults
 *  - `sanitizeSettings(raw)` runtime validator/clamping fallback for corrupted settings.json
 *  - `getTabResetPatch(tab)` per-tab reset defaults for SettingsModal
 *  - `SETTINGS_BY_KEY` metadata for declarative Settings UI rendering
 */
import type { MessageKey } from '../ui/locales/zh-CN';

export type PdfPaperColor = 'white' | 'warm' | 'cool' | 'sage' | 'night';
export type PdfFitMode = 'fitContent' | 'fitWidth' | 'fitPage' | 'actual';
export type WindowLayoutMode = 'dual' | 'single';
export type AutoCompileMode = 'manual' | 'onSave' | 'onPause';
export type EditorFontStyle = 'editorial-sans' | 'editorial-serif' | 'geist-mono' | 'jetbrains-mono' | 'consolas';
export type ThemePaletteId = 'light-classic' | 'dark-obsidian' | 'nord-frost' | 'slate-ink' | 'forest-night' | 'paper-sepia';
export type AgentBackendSetting =
  | 'codex' | 'claude' | 'gemini' | 'openai' | 'anthropic' | 'gemini_api'
  | 'deepseek' | 'qwen' | 'kimi' | 'glm' | 'openai_compat' | 'ollama';
export type AgentServiceTierSetting = 'standard' | 'fast' | 'flex';
export type StartupAction = 'blank' | 'template' | 'open';
export type CompletionMode = 'off' | 'manual' | 'auto';
export type SidebarTabId = 'sections' | 'theorems' | 'files' | 'labels';
export type PreferredEngine = 'auto' | 'xelatex' | 'pdflatex' | 'lualatex' | 'latexmk';
export type SettingsSectionId = 'general' | 'writing' | 'extensions' | 'pdf' | 'compile' | 'aiLink' | 'internal';

export interface SyncProjectPolicy {
  mode: 'local-only' | 'auto-writeback';
  includeSynctex?: boolean;
  followSyncPdf?: boolean;
}

export interface RemoteCompileConfig {
  host: string;
  port: number;
  remoteRoot: string;
  engine: 'xelatex' | 'pdflatex' | 'lualatex' | 'latexmk';
  syncMode: 'shared-cloud' | 'scp-upload';
}

export interface CustomCommandSpec {
  id: string;
  name: string;
  executable: string;
  args: string[];
  scope: 'file' | 'selection' | 'document';
  replaceOutput?: boolean;
}

export interface SettingEnumOption<V extends string = string> {
  readonly value: V;
  readonly labelKey?: MessageKey;
  readonly label?: string;
}

interface SettingFieldBase {
  readonly labelKey?: MessageKey;
  readonly descKey?: MessageKey;
  readonly keywords?: string;
  readonly section: SettingsSectionId;
  readonly resetTabs?: readonly Exclude<SettingsSectionId, 'internal'>[];
  readonly affectsNativeChrome?: boolean;
  readonly optional?: boolean;
}

export interface BooleanSettingField extends SettingFieldBase {
  readonly type: 'boolean';
  readonly default: boolean;
}

export interface NumberSettingField extends SettingFieldBase {
  readonly type: 'number';
  readonly default: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly integer?: boolean;
}

export interface StringSettingField extends SettingFieldBase {
  readonly type: 'string';
  readonly default: string;
  readonly maxLength: number;
}

export interface EnumSettingField<T extends readonly string[] = readonly string[]> extends SettingFieldBase {
  readonly type: 'enum';
  readonly enum: T;
  readonly default: T[number];
  readonly options?: readonly SettingEnumOption<T[number]>[];
  readonly selectWidth?: number;
}

export interface StringArraySettingField extends SettingFieldBase {
  readonly type: 'stringArray';
  readonly default: readonly string[];
  readonly maxItems: number;
}

export interface BoolRecordSettingField extends SettingFieldBase {
  readonly type: 'boolRecord';
  readonly default: Readonly<Record<string, boolean>>;
}

export interface CustomCommandsSettingField extends SettingFieldBase {
  readonly type: 'customCommands';
  readonly default: readonly CustomCommandSpec[];
}

export interface SyncPoliciesSettingField extends SettingFieldBase {
  readonly type: 'syncPolicies';
  readonly default: Readonly<Record<string, SyncProjectPolicy>>;
}

export interface RemoteCompileSettingField extends SettingFieldBase {
  readonly type: 'remoteCompile';
  readonly default: Readonly<RemoteCompileConfig>;
}

export type SettingFieldSpec =
  | BooleanSettingField
  | NumberSettingField
  | StringSettingField
  | EnumSettingField
  | StringArraySettingField
  | BoolRecordSettingField
  | CustomCommandsSettingField
  | SyncPoliciesSettingField
  | RemoteCompileSettingField;

const AGENT_BACKENDS = [
  'codex', 'claude', 'gemini', 'openai', 'anthropic', 'gemini_api',
  'deepseek', 'qwen', 'kimi', 'glm', 'openai_compat', 'ollama',
] as const satisfies readonly AgentBackendSetting[];

const AGENT_TIERS = ['standard', 'fast', 'flex'] as const satisfies readonly AgentServiceTierSetting[];
const LANGUAGES = ['zh', 'en'] as const;
const THEME_PALETTES = ['light-classic', 'dark-obsidian', 'nord-frost', 'slate-ink', 'forest-night', 'paper-sepia'] as const satisfies readonly ThemePaletteId[];
const STARTUP_ACTIONS = ['blank', 'template', 'open'] as const satisfies readonly StartupAction[];
const EDITOR_FONTS = ['editorial-sans', 'editorial-serif', 'geist-mono', 'jetbrains-mono', 'consolas'] as const satisfies readonly EditorFontStyle[];
const COMPLETION_MODES = ['off', 'manual', 'auto'] as const satisfies readonly CompletionMode[];
const PDF_PAPERS = ['white', 'warm', 'cool', 'sage', 'night'] as const satisfies readonly PdfPaperColor[];
const PDF_FITS = ['fitContent', 'fitWidth', 'fitPage', 'actual'] as const satisfies readonly PdfFitMode[];
const WINDOW_LAYOUTS = ['dual', 'single'] as const satisfies readonly WindowLayoutMode[];
const SIDEBAR_TABS = ['sections', 'theorems', 'files', 'labels'] as const satisfies readonly SidebarTabId[];
const PREFERRED_ENGINES = ['auto', 'xelatex', 'pdflatex', 'lualatex', 'latexmk'] as const satisfies readonly PreferredEngine[];
const AUTO_COMPILE_MODES = ['manual', 'onSave', 'onPause'] as const satisfies readonly AutoCompileMode[];

export const SETTINGS_SCHEMA = {
  settingsSchemaVersion: {
    type: 'number', default: 4, min: 1, max: 99, integer: true, optional: true, section: 'internal',
  },
  onboardingCompleted: {
    type: 'boolean', default: false, optional: true, section: 'internal',
  },
  authorName: {
    type: 'string', default: '', maxLength: 48, optional: true, section: 'general',
    labelKey: 'settings.authorName', keywords: '作者 署名 协作 author name collaborator',
  },
  agentBackend: {
    type: 'enum', enum: AGENT_BACKENDS, default: 'codex', optional: true, section: 'internal',
  },
  agentModel: {
    type: 'string', default: '', maxLength: 128, optional: true, section: 'internal',
  },
  agentEffort: {
    type: 'string', default: '', maxLength: 32, optional: true, section: 'internal',
  },
  agentServiceTier: {
    type: 'enum', enum: AGENT_TIERS, default: 'standard', optional: true, section: 'internal',
  },
  agentCompatUrl: {
    type: 'string', default: '', maxLength: 512, optional: true, section: 'internal',
  },
  agentOllamaUrl: {
    type: 'string', default: '', maxLength: 512, optional: true, section: 'internal',
  },
  language: {
    type: 'enum', enum: LANGUAGES, default: 'zh', section: 'general', resetTabs: ['general'],
    labelKey: 'setLanguage', keywords: '语言 Language 简体中文 English', selectWidth: 180,
    options: [{ value: 'zh', label: '简体中文' }, { value: 'en', label: 'English' }],
    affectsNativeChrome: true,
  },
  reduceMotion: {
    type: 'boolean', default: false, section: 'general', resetTabs: ['general'],
    labelKey: 'setReduceMotion',
  },
  darkTheme: {
    type: 'boolean', default: false, section: 'extensions', resetTabs: ['extensions'],
    affectsNativeChrome: true,
  },
  themePalette: {
    type: 'enum', enum: THEME_PALETTES, default: 'light-classic', section: 'extensions',
    affectsNativeChrome: true,
  },
  customCss: {
    type: 'string', default: '', maxLength: 65536, section: 'internal',
  },
  autoDetectSlides: {
    type: 'boolean', default: true, section: 'general', resetTabs: ['general', 'extensions'],
    labelKey: 'setAutoSlides',
  },
  startupAction: {
    type: 'enum', enum: STARTUP_ACTIONS, default: 'blank', section: 'general', resetTabs: ['general'],
    labelKey: 'setStartupAction', keywords: '启动时 startup 空白文稿 选择模板 打开文件 blank template open',
    options: [
      { value: 'blank', labelKey: 'setStartBlank' },
      { value: 'template', labelKey: 'setStartTemplate' },
      { value: 'open', labelKey: 'setStartOpen' },
    ],
  },
  openPdfOnStart: {
    type: 'boolean', default: false, section: 'general', resetTabs: ['general'],
    labelKey: 'setOpenPdfStart',
  },
  showRecentOnBlank: {
    type: 'boolean', default: true, section: 'general', resetTabs: ['general'],
    labelKey: 'setShowRecentBlank',
  },
  recentFiles: {
    type: 'stringArray', default: [], maxItems: 40, section: 'internal',
  },
  editorFontFamily: {
    type: 'enum', enum: EDITOR_FONTS, default: 'geist-mono', section: 'writing', resetTabs: ['writing'],
    labelKey: 'setFontAndSize', keywords: '字体 font Geist Mono JetBrains Consolas Editorial 手稿 混排 衬线 无衬线',
    options: [
      { value: 'geist-mono', labelKey: 'setFontGeistMono' },
      { value: 'jetbrains-mono', labelKey: 'setFontJetBrains' },
      { value: 'consolas', labelKey: 'setFontConsolas' },
      { value: 'editorial-sans', labelKey: 'setFontEditorialSans' },
      { value: 'editorial-serif', labelKey: 'setFontEditorialSerif' },
    ],
  },
  editorFontSize: {
    type: 'number', default: 14, min: 11, max: 22, step: 0.5, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setFontAndSize',
  },
  editorLineHeight: {
    type: 'number', default: 1.65, min: 1.2, max: 2.1, step: 0.02, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setLineHeight', keywords: '行距 line height',
  },
  showLineNumbers: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'menuLineNumbers',
  },
  wordWrap: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'menuWordWrap',
  },
  autoIndent: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setAutoIndent',
  },
  indentWidth: {
    type: 'number', default: 2, min: 2, max: 8, step: 1, integer: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setIndentWidth', keywords: '缩进宽度 indent',
  },
  highlightCurrentLine: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setHighlightLine',
  },
  focusShowLineNumbers: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setFocusLineNum',
  },
  focusPaperWarm: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setFocusWarm', affectsNativeChrome: true,
  },
  focusMaxWidth: {
    type: 'number', default: 760, min: 540, max: 1200, step: 20, integer: true, section: 'writing',
  },
  spotlightEnabled: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setFocusSpotlight',
  },
  typewriterMode: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing'],
    labelKey: 'menuTypewriter',
  },
  autoWrapBrackets: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setAutoWrap',
  },
  mathPreviewEnabled: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing', 'extensions'],
    labelKey: 'setInflowMath',
  },
  contextChipsEnabled: {
    type: 'boolean', default: false, section: 'extensions', resetTabs: ['extensions'],
  },
  editorHoverPeekEnabled: {
    type: 'boolean', default: true, section: 'extensions', resetTabs: ['extensions'],
  },
  pdfHoverPreviewEnabled: {
    type: 'boolean', default: true, section: 'extensions', resetTabs: ['extensions'],
  },
  texlabEnabled: {
    type: 'boolean', default: false, section: 'extensions', resetTabs: ['extensions'],
  },
  autoHideStatusBar: {
    type: 'boolean', default: true, section: 'writing', resetTabs: ['writing'], labelKey: 'setAutoHideStatusBar',
  },
  showStatusReview: {
    type: 'boolean', default: false, section: 'extensions', resetTabs: ['extensions'],
  },
  showStatusAi: {
    type: 'boolean', default: true, section: 'extensions', resetTabs: ['extensions'],
  },
  liveMathMode: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing'],
  },
  autoFoldPreamble: {
    type: 'boolean', default: false, section: 'writing', resetTabs: ['writing'],
    labelKey: 'setAutoFoldPreamble',
  },
  completionMode: {
    type: 'enum', enum: COMPLETION_MODES, default: 'off', section: 'writing', resetTabs: ['writing'],
    labelKey: 'setCompletionMode', keywords: '补全 completion off manual auto', selectWidth: 206,
    options: [
      { value: 'off', labelKey: 'setCompOff' },
      { value: 'manual', labelKey: 'setCompManual' },
      { value: 'auto', labelKey: 'setCompAuto' },
    ],
  },
  pdfPaperColor: {
    type: 'enum', enum: PDF_PAPERS, default: 'white', section: 'pdf', resetTabs: ['pdf'],
    labelKey: 'setSecPdfPaper', keywords: 'PDF paper 纸张 纯白 微暖 浅灰 护眼 夜间 night invert',
  },
  pdfFitMode: {
    type: 'enum', enum: PDF_FITS, default: 'fitWidth', section: 'pdf', resetTabs: ['pdf'],
    labelKey: 'setPdfFit', keywords: '缩放 fit width page actual', selectWidth: 190,
    options: [
      { value: 'fitWidth', labelKey: 'setFitWidth' },
      { value: 'fitContent', labelKey: 'setFitContent' },
      { value: 'fitPage', labelKey: 'setFitPage' },
      { value: 'actual', labelKey: 'setFitActual' },
    ],
  },
  windowLayoutMode: {
    type: 'enum', enum: WINDOW_LAYOUTS, default: 'dual', section: 'general',
    labelKey: 'setWindowLayout', keywords: '窗口布局 双窗 单窗 分栏 window layout dual single split',
  },
  singleWindowSplitRatio: {
    type: 'number', default: 0.50, min: 0.2, max: 0.8, step: 0.01, section: 'internal',
  },
  singleWindowPdfVisible: {
    type: 'boolean', default: true, section: 'internal',
  },
  showOutline: {
    type: 'boolean', default: true, section: 'internal',
  },
  sidebarTab: {
    type: 'enum', enum: SIDEBAR_TABS, default: 'sections', section: 'internal',
  },
  preferredEngine: {
    type: 'enum', enum: PREFERRED_ENGINES, default: 'auto', section: 'compile', resetTabs: ['compile'],
    labelKey: 'setDefaultEngine', keywords: 'engine XeLaTeX pdfLaTeX LuaLaTeX Latexmk', selectWidth: 236,
    options: [
      { value: 'auto', labelKey: 'engineAuto' },
      { value: 'xelatex', label: 'XeLaTeX' },
      { value: 'pdflatex', label: 'pdfLaTeX' },
      { value: 'lualatex', label: 'LuaLaTeX' },
      { value: 'latexmk', label: 'Latexmk' },
    ],
  },
  trialXeTeX: {
    type: 'boolean', default: false, section: 'compile', resetTabs: ['compile'],
    labelKey: 'trialXeTeX', keywords: 'TeXline Engine XeLaTeX pdfLaTeX',
  },
  autoCompileMode: {
    type: 'enum', enum: AUTO_COMPILE_MODES, default: 'manual', section: 'compile', resetTabs: ['compile'],
    labelKey: 'setAutoCompileMode', keywords: 'auto compile 自动编译 保存 停顿 manual onSave onPause', selectWidth: 236,
    options: [
      { value: 'manual', labelKey: 'setAutoCompManual' },
      { value: 'onSave', labelKey: 'setAutoCompSave' },
      { value: 'onPause', labelKey: 'setAutoCompPause' },
    ],
  },
  liveTexPreview: {
    type: 'boolean', default: true, section: 'compile', resetTabs: ['compile'],
    labelKey: 'liveTexPreview',
  },
  localTimeline: {
    type: 'boolean', default: true, section: 'general', resetTabs: ['general'],
    labelKey: 'setLocalTimeline',
  },
  rememberWorkspaceLayout: {
    type: 'boolean', default: true, section: 'general', resetTabs: ['general'],
    labelKey: 'setRememberLayout',
  },
  autoHideOutput: {
    type: 'boolean', default: true, section: 'compile', resetTabs: ['compile'],
    labelKey: 'setAutoHideLog',
  },
  enabledExtensions: {
    type: 'boolRecord', default: {}, section: 'extensions', resetTabs: ['extensions'],
  },
  menuVisibility: {
    type: 'boolRecord', default: {}, section: 'internal',
  },
  customCommands: {
    type: 'customCommands', default: [], section: 'internal',
  },
  syncCustomDirs: {
    type: 'stringArray', default: [], maxItems: 32, optional: true, section: 'internal',
  },
  syncProjectPolicies: {
    type: 'syncPolicies', default: {}, optional: true, section: 'internal',
  },
  syncIncludeSynctexDefault: {
    type: 'boolean', default: false, optional: true, section: 'internal',
  },
  remoteCompileConfig: {
    type: 'remoteCompile',
    default: { host: '', port: 22, remoteRoot: '', engine: 'xelatex', syncMode: 'shared-cloud' },
    optional: true,
    section: 'internal',
  },
  localAgentEnabled: {
    type: 'boolean', default: false, optional: true, section: 'aiLink', resetTabs: ['aiLink'],
    labelKey: 'localAgent.enable',
  },
  localAgentAllowAutoWrite: {
    type: 'boolean', default: false, optional: true, section: 'aiLink', resetTabs: ['aiLink'],
    labelKey: 'localAgent.allowAutoWrite',
  },
} as const satisfies Record<string, SettingFieldSpec>;

export type SettingsSchema = typeof SETTINGS_SCHEMA;
export type SettingKey = keyof SettingsSchema;

type InferFieldValue<F> =
  F extends { type: 'boolean' } ? boolean :
  F extends { type: 'number' } ? number :
  F extends { type: 'string' } ? string :
  F extends { type: 'enum'; enum: readonly (infer E)[] } ? E :
  F extends { type: 'stringArray' } ? string[] :
  F extends { type: 'boolRecord' } ? Record<string, boolean> :
  F extends { type: 'customCommands' } ? CustomCommandSpec[] :
  F extends { type: 'syncPolicies' } ? Record<string, SyncProjectPolicy> :
  F extends { type: 'remoteCompile' } ? RemoteCompileConfig :
  never;

type OptionalSettingKeys = {
  [K in SettingKey]: SettingsSchema[K] extends { optional: true } ? K : never;
}[SettingKey];

type RequiredSettingKeys = Exclude<SettingKey, OptionalSettingKeys>;

/** Derived directly from SETTINGS_SCHEMA — never duplicate fields by hand. */
export type AppSettings =
  { [K in RequiredSettingKeys]: InferFieldValue<SettingsSchema[K]> } &
  { [K in OptionalSettingKeys]?: InferFieldValue<SettingsSchema[K]> };

/** Optional keys omitted from DEFAULT_SETTINGS unless explicitly provided by user. */
const OMIT_FROM_DEFAULT_KEYS = new Set<SettingKey>([
  'authorName',
  'agentBackend',
  'agentModel',
  'agentEffort',
  'agentServiceTier',
  'agentCompatUrl',
  'agentOllamaUrl',
]);

function cloneDefaultValue(spec: SettingFieldSpec): unknown {
  switch (spec.type) {
    case 'stringArray':
      return [...spec.default];
    case 'boolRecord':
      return { ...spec.default };
    case 'customCommands':
      return spec.default.map((c) => ({ ...c, args: [...c.args] }));
    case 'syncPolicies':
      return {};
    case 'remoteCompile':
      return { ...spec.default };
    default:
      return spec.default;
  }
}

export function buildDefaultSettings(): AppSettings {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(SETTINGS_SCHEMA) as SettingKey[]) {
    if (OMIT_FROM_DEFAULT_KEYS.has(key)) continue;
    out[key] = cloneDefaultValue(SETTINGS_SCHEMA[key]);
  }
  return out as AppSettings;
}

export const DEFAULT_SETTINGS: AppSettings = buildDefaultSettings();

export const SETTINGS_KEYS: readonly SettingKey[] = Object.keys(SETTINGS_SCHEMA) as SettingKey[];

export const NATIVE_CHROME_SETTING_KEYS: readonly SettingKey[] = SETTINGS_KEYS.filter(
  (k) => Boolean((SETTINGS_SCHEMA[k] as SettingFieldSpec).affectsNativeChrome),
);

function sanitizeCustomCommands(raw: unknown): CustomCommandSpec[] {
  if (!Array.isArray(raw)) return [];
  const validScopes = new Set(['file', 'selection', 'document']);
  const out: CustomCommandSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim().slice(0, 64) : '';
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 120) : '';
    const executable = typeof rec.executable === 'string' ? rec.executable.trim().slice(0, 512) : '';
    if (!id || !name || !executable) continue;
    const args = Array.isArray(rec.args)
      ? rec.args.filter((a): a is string => typeof a === 'string').slice(0, 32).map((a) => a.slice(0, 512))
      : [];
    const scope = typeof rec.scope === 'string' && validScopes.has(rec.scope)
      ? (rec.scope as CustomCommandSpec['scope'])
      : 'file';
    const cmd: CustomCommandSpec = { id, name, executable, args, scope };
    if (typeof rec.replaceOutput === 'boolean') cmd.replaceOutput = rec.replaceOutput;
    out.push(cmd);
    if (out.length >= 64) break;
  }
  return out;
}

function sanitizeSyncPolicies(raw: unknown): Record<string, SyncProjectPolicy> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, SyncProjectPolicy> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const mode = rec.mode === 'auto-writeback' ? 'auto-writeback' : 'local-only';
    const pol: SyncProjectPolicy = { mode };
    if (typeof rec.includeSynctex === 'boolean') pol.includeSynctex = rec.includeSynctex;
    if (typeof rec.followSyncPdf === 'boolean') pol.followSyncPdf = rec.followSyncPdf;
    out[k] = pol;
    if (++count >= 256) break;
  }
  return out;
}

function sanitizeRemoteCompileConfig(raw: unknown, fallback: Readonly<RemoteCompileConfig>): RemoteCompileConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback };
  const rec = raw as Record<string, unknown>;
  const validEngines = new Set(['xelatex', 'pdflatex', 'lualatex', 'latexmk']);
  const portRaw = typeof rec.port === 'number' && Number.isFinite(rec.port) ? Math.round(rec.port) : fallback.port;
  return {
    host: typeof rec.host === 'string' ? rec.host.slice(0, 256) : fallback.host,
    port: Math.max(1, Math.min(65535, portRaw)),
    remoteRoot: typeof rec.remoteRoot === 'string' ? rec.remoteRoot.slice(0, 512) : fallback.remoteRoot,
    engine: typeof rec.engine === 'string' && validEngines.has(rec.engine)
      ? (rec.engine as RemoteCompileConfig['engine'])
      : fallback.engine,
    syncMode: rec.syncMode === 'scp-upload' ? 'scp-upload' : 'shared-cloud',
  };
}

/**
 * Runtime cleaner for untrusted / partially corrupted `settings.json` payloads.
 * Always returns a complete, range-clamped, type-safe `AppSettings` object without throwing.
 */
export function sanitizeSettings(raw: unknown): AppSettings {
  const src: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};

  for (const key of SETTINGS_KEYS) {
    const spec = SETTINGS_SCHEMA[key] as SettingFieldSpec;
    const hasVal = Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined && src[key] !== null;
    if (!hasVal && OMIT_FROM_DEFAULT_KEYS.has(key)) {
      continue;
    }
    const val = src[key];
    switch (spec.type) {
      case 'boolean':
        out[key] = typeof val === 'boolean' ? val : spec.default;
        break;
      case 'number': {
        if (typeof val === 'number' && Number.isFinite(val)) {
          let n = Math.max(spec.min, Math.min(spec.max, val));
          if (spec.integer) n = Math.round(n);
          out[key] = n;
        } else {
          out[key] = spec.default;
        }
        break;
      }
      case 'string':
        out[key] = typeof val === 'string' ? val.slice(0, spec.maxLength) : spec.default;
        break;
      case 'enum':
        if (typeof val === 'string' && (spec.enum as readonly string[]).includes(val)) {
          out[key] = val;
        } else if (!OMIT_FROM_DEFAULT_KEYS.has(key)) {
          out[key] = spec.default;
        }
        break;
      case 'stringArray':
        out[key] = Array.isArray(val)
          ? val.filter((s): s is string => typeof s === 'string' && s.length > 0).slice(0, spec.maxItems)
          : [...spec.default];
        break;
      case 'boolRecord': {
        const rec: Record<string, boolean> = {};
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          let n = 0;
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            if (key === 'menuVisibility' && !/^(?:context|edit|insert|slides):[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(k)) continue;
            if (typeof v === 'boolean') {
              rec[k] = v;
              if (++n >= (key === 'menuVisibility' ? 512 : 128)) break;
            }
          }
        }
        out[key] = rec;
        break;
      }
      case 'customCommands':
        out[key] = sanitizeCustomCommands(val);
        break;
      case 'syncPolicies':
        out[key] = sanitizeSyncPolicies(val);
        break;
      case 'remoteCompile':
        out[key] = sanitizeRemoteCompileConfig(val, spec.default);
        break;
    }
  }
  return out as AppSettings;
}

export function getTabResetPatch(tab: Exclude<SettingsSectionId, 'internal'>): Partial<AppSettings> {
  const patch: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    const spec = SETTINGS_SCHEMA[key] as SettingFieldSpec;
    if (spec.resetTabs && spec.resetTabs.includes(tab)) {
      patch[key] = cloneDefaultValue(spec);
    }
  }
  return patch as Partial<AppSettings>;
}
