import type { AppSettings, ThemePaletteId } from '../bridge/nativeBridge';

export const THEME_PALETTE_IDS: readonly ThemePaletteId[] = [
  'light-classic',
  'dark-obsidian',
  'nord-frost',
  'slate-ink',
  'forest-night',
  'paper-sepia',
] as const;

const DARK_PALETTES = new Set<ThemePaletteId>(['dark-obsidian', 'nord-frost', 'slate-ink', 'forest-night']);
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

export function applyAppearanceToDocument(
  settings: Pick<AppSettings, 'enabledExtensions' | 'themePalette' | 'darkTheme' | 'customCss'>,
  shellEl?: HTMLElement | null,
): void {
  const root = document.documentElement;
  const { active, palette, isDark } = resolveEffectivePalette(settings);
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
