import type { AppSettings, ThemePaletteId } from '../bridge/nativeBridge';
import themesManifest from './themes.json';

export const THEME_PALETTE_IDS: readonly ThemePaletteId[] = themesManifest.palettes.map(
  (p) => p.id as ThemePaletteId,
);

const DARK_PALETTES = new Set<ThemePaletteId>(
  themesManifest.palettes.filter((p) => p.isDark).map((p) => p.id as ThemePaletteId),
);
const CUSTOM_CSS_STYLE_ID = 'texline-custom-css';
const MAX_CUSTOM_CSS_CHARS = 65536;

export function isDarkPalette(id: ThemePaletteId | string | undefined): boolean {
  return DARK_PALETTES.has((id || 'light-classic') as ThemePaletteId);
}

export function sanitizeCustomCss(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .slice(0, MAX_CUSTOM_CSS_CHARS)
    .replace(/@import\b[^;{}]*(?:;|$)/gi, '/* @import blocked */')
    .replace(/url\s*\(\s*['"]?\s*(?:https?:|\/\/)[^)]*\)/gi, 'none');
}

export function resolveEffectivePalette(settings: Pick<AppSettings, 'enabledExtensions' | 'themePalette' | 'darkTheme'>): {
  active: boolean;
  palette: ThemePaletteId;
  isDark: boolean;
} {
  const active = Boolean(settings.enabledExtensions?.appearanceThemes);
  if (!active) return { active: false, palette: 'light-classic', isDark: false };
  const raw = settings.themePalette as ThemePaletteId | undefined;
  const palette: ThemePaletteId = raw && THEME_PALETTE_IDS.includes(raw)
    ? raw
    : (settings.darkTheme ? 'dark-obsidian' : 'light-classic');
  return { active: true, palette, isDark: isDarkPalette(palette) };
}

export type AppleMode = 'system' | 'light' | 'dark';
export const nativeMode = () => window.__TEXLINE_APPEARANCE__;
export function selectNativeMode(mode: AppleMode): void {
  if (!nativeMode()) return;
  window.webkit?.messageHandlers?.texline?.postMessage({ appleAppearance: mode });
}

type AppearanceSettings = Pick<AppSettings, 'enabledExtensions' | 'themePalette' | 'darkTheme' | 'customCss'>;
const systemDark = typeof window !== 'undefined' && window.__TEXLINE_APPEARANCE__
  ? window.matchMedia('(prefers-color-scheme: dark)') : undefined;
let repaint: (() => void) | undefined;
if (systemDark) {
  window.addEventListener('texline-appearance', () => repaint?.());
  systemDark.addEventListener('change', () => { if (nativeMode() === 'system') repaint?.(); });
}

export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  shellEl?: HTMLElement | null,
  preview = false,
): void {
  const root = document.documentElement;
  const saved = resolveEffectivePalette(settings);
  const active = saved.active;
  let { palette, isDark } = saved;
  if (systemDark) {
    // One current document per WKWebView. Appearance changes must not rebuild the editor or PDF.
    repaint = () => applyAppearanceToDocument(settings, shellEl, preview);
    if (!preview) {
      const mode = nativeMode();
      isDark = mode === 'system' ? systemDark.matches : mode === 'dark';
      if (isDark !== saved.isDark) palette = isDark ? 'dark-obsidian' : 'light-classic';
    }
    root.classList.add('apple-appearance');
    root.style.colorScheme = isDark ? 'dark' : 'light';
    shellEl?.querySelector('.emb-pdf-stage')?.classList.toggle('pdf-night-mode', isDark);
    if (shellEl?.classList.contains('pdf-shell')) shellEl.classList.toggle('pdf-night-mode', isDark);
  }
  const targets: HTMLElement[] = shellEl ? [root, shellEl] : [root];

  for (const t of targets) {
    t.classList.toggle('theme-dark', isDark);
    for (const id of THEME_PALETTE_IDS) {
      t.classList.toggle(`palette-${id}`, active && id !== 'light-classic' && id === palette);
    }
  }

  let styleEl = document.getElementById(CUSTOM_CSS_STYLE_ID) as HTMLStyleElement | null;
  const cleanCss = active ? sanitizeCustomCss(settings.customCss || '') : '';
  if (cleanCss.trim()) {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = CUSTOM_CSS_STYLE_ID;
      document.head.appendChild(styleEl);
    }
    if (styleEl.textContent !== cleanCss) styleEl.textContent = cleanCss;
  } else if (styleEl) {
    styleEl.remove();
  }
}
