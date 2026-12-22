import { zhCN, type MessageKey } from './locales/zh-CN';
import { en } from './locales/en';

export type Lang = 'zh' | 'en';
export type LocaleId = 'zh-CN' | 'en';
export type { MessageKey };
export type I18nKey = MessageKey;

export interface LocaleDescriptor {
  readonly id: LocaleId;
  readonly lang: Lang;
  readonly label: string;
  readonly shortLabel: string;
  readonly messages: Readonly<Record<MessageKey, string>>;
}

export const LOCALE_REGISTRY: Readonly<Record<LocaleId, LocaleDescriptor>> = {
  'zh-CN': { id: 'zh-CN', lang: 'zh', label: '简体中文', shortLabel: '中文', messages: zhCN },
  en: { id: 'en', lang: 'en', label: 'English', shortLabel: 'EN', messages: en },
};

export const SUPPORTED_LOCALES: readonly LocaleDescriptor[] = Object.values(LOCALE_REGISTRY);

let activeLangFallback: Lang = 'zh';
const langListeners = new Set<(lang: Lang) => void>();

export function resolveLocaleId(lang?: Lang | LocaleId): LocaleId {
  if (lang === 'en') return 'en';
  if (lang === 'zh' || lang === 'zh-CN') return 'zh-CN';
  return getCurrentLang() === 'en' ? 'en' : 'zh-CN';
}

export function getCurrentLang(): Lang {
  if (typeof document !== 'undefined' && document.documentElement) {
    const attr = document.documentElement.lang;
    if (attr === 'en' || attr.startsWith('en-')) return 'en';
    if (attr === 'zh' || attr.startsWith('zh-')) return 'zh';
  }
  return activeLangFallback;
}

export function setCurrentLang(lang: Lang): void {
  const normalized: Lang = lang === 'en' ? 'en' : 'zh';
  activeLangFallback = normalized;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = normalized;
  }
  for (const cb of langListeners) {
    try { cb(normalized); } catch { /* ignore listener errors */ }
  }
}

export function onLangChange(listener: (lang: Lang) => void): () => void {
  langListeners.add(listener);
  return () => { langListeners.delete(listener); };
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), () => String(v));
  }
  return out;
}

export function t(
  key: MessageKey,
  vars?: Record<string, string | number>,
  langOverride?: Lang | LocaleId,
): string {
  const locale = LOCALE_REGISTRY[resolveLocaleId(langOverride)] ?? LOCALE_REGISTRY['zh-CN'];
  const raw = locale.messages[key] ?? zhCN[key] ?? key;
  return interpolate(raw, vars);
}

export function tr(
  lang: Lang,
  key: MessageKey,
  vars?: Record<string, string | number>,
): string {
  return t(key, vars, lang);
}

/**
 * Declaratively refreshes `[data-i18n]`, `[data-i18n-title]`, `[data-i18n-placeholder]`,
 * and `[data-i18n-aria]` attributes within a DOM subtree.
 */
export function applyI18nToDom(root: ParentNode, langOverride?: Lang | LocaleId): void {
  const loc = resolveLocaleId(langOverride);
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n as MessageKey | undefined;
    if (key && key in zhCN) el.textContent = t(key, undefined, loc);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const key = el.dataset.i18nTitle as MessageKey | undefined;
    if (key && key in zhCN) el.title = t(key, undefined, loc);
  });
  root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder as MessageKey | undefined;
    if (key && key in zhCN) el.placeholder = t(key, undefined, loc);
  });
  root.querySelectorAll<HTMLElement>('[data-i18n-aria]').forEach((el) => {
    const key = el.dataset.i18nAria as MessageKey | undefined;
    if (key && key in zhCN) el.setAttribute('aria-label', t(key, undefined, loc));
  });
}

const DIAG_HINTS: readonly [RegExp, MessageKey][] = [
  [/Missing \$ inserted/i, 'diagHintMissingDollar'],
  [/Undefined control sequence/i, 'diagHintUndefinedCmd'],
  [/Extra \}|Too many \}'s|Missing \} inserted/i, 'diagHintUnbalancedBraces'],
  [/Environment .* undefined/i, 'diagHintUndefinedEnv'],
  [/File `.*' not found/i, 'diagHintFileNotFound'],
  [/Citation .* undefined/i, 'diagHintUndefinedCite'],
  [/Reference .* undefined/i, 'diagHintUndefinedRef'],
  [/Overfull \\hbox/i, 'diagHintOverfullHbox'],
];

export function explainTexDiagnostic(message: string, lang?: Lang): string | null {
  const m = message || '';
  for (const [re, key] of DIAG_HINTS) {
    if (re.test(m)) return t(key, undefined, lang);
  }
  return null;
}
