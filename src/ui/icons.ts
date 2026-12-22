import { formatShortcutForPlatform } from '../bridge/platform';

export function renderMonoSvg(body: string, extraClass = ''): string {
  const cls = extraClass ? `tl-mono ${extraClass}` : 'tl-mono';
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export const CORE_ICON_BODY = {
  doc: '<path d="M3.5 2h5.8L13 5.7V14H3.5zM9 2.3V6h3.7"/>',
  sidebar: '<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.6"/><path d="M6.1 2.8v10.4"/>',
  agent: '<path d="M7 2c.7 4.3 1.7 5.3 6 6-4.3.7-5.3 1.7-6 6-.7-4.3-1.7-5.3-6-6 4.3-.7 5.3-1.7 6-6ZM13 1v4m-2-2h4"/>',
  search: '<circle cx="6.8" cy="6.8" r="4.5"/><path d="m10.2 10.2 3.6 3.6"/>',
  back: '<path d="M9.8 3.5L5.2 8l4.6 4.5"/>',
  chevron: '<path d="M4.2 6.2 8 10l3.8-3.8"/>',
  plus: '<path d="M8 2.8v10.4M2.8 8h10.4"/>',
  grid: '<rect x="2" y="2" width="4.6" height="4.6" rx=".8"/><rect x="9.4" y="2" width="4.6" height="4.6" rx=".8"/><rect x="2" y="9.4" width="4.6" height="4.6" rx=".8"/><rect x="9.4" y="9.4" width="4.6" height="4.6" rx=".8"/>',
  exit: '<path d="M7 2.5H3v11h4m3-8.7L13.5 8 10 11.2M6.4 8h6.8"/>',
  arrowLeft: '<path d="M13.5 8h-11m4.4-4.4L2.5 8l4.4 4.4"/>',
  arrowRight: '<path d="M2.5 8h11M9.1 3.6 13.5 8l-4.4 4.4"/>',
  arrowUp: '<path d="M8 13.5v-11M3.6 6.9 8 2.5l4.4 4.4"/>',
  arrowDown: '<path d="M8 2.5v11M3.6 9.1 8 13.5l4.4-4.4"/>',
  kbdEsc: '<path d="M3 7V2.8h4.2M3.2 3l5.1 5.1M9.4 3.8a5.1 5.1 0 1 1-6 6"/>',
  refresh: '<path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.6L13.5 6"/><path d="M13.5 2.8V6h-3.2"/>',
  external: '<path d="M9.5 2.5h4v4M13.3 2.7 7.8 8.2M6.8 3.5H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V9.2"/>',
  dualPane: '<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.8"/><path d="M8.5 2.8v10.4"/><rect class="dual-pane-fill" x="9.35" y="3.55" width="3.95" height="8.9" rx="0.85" fill="currentColor" stroke="none"/>',
  splitPane: '<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.6"/><path d="M8 2.8v10.4"/>',
  loupe: '<circle cx="6.9" cy="6.9" r="4.4"/><path d="m10.3 10.3 3.4 3.4M5.3 6.9h3.2M6.9 5.3v3.2"/>',
  more: '<circle cx="3.2" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/><circle cx="12.8" cy="8" r="1.15" fill="currentColor" stroke="none"/>',
  diff: '<path d="M4.5 3.4v9.2M11.5 3.4v9.2M2.7 5.6h3.6M4.5 3.8v3.6M9.7 10.4h3.6"/>',
  preflight: '<path d="M2.8 4.2h10.4M2.8 8h5.8M2.8 11.8h4.2"/><path d="m9.6 10.4 1.5 1.5 2.8-3.1"/>',
  clean: '<path d="M3.2 4.6h9.6M5.8 4.6V3.2a.8.8 0 0 1 .8-.8h2.8a.8.8 0 0 1 .8.8v1.4M4.6 4.6l.6 8a1 1 0 0 0 1 .9h3.6a1 1 0 0 0 1-.9l.6-8"/>',
  filePlus: '<path d="M3.5 2h5.8L13 5.7V14H3.5zM9 2.3V6h3.7M8 8.2v3.6M6.2 10h3.6"/>',
  folderOpen: '<path d="M2 4.4a1.2 1.2 0 0 1 1.2-1.2h3.1l1.4 1.5h5.1A1.2 1.2 0 0 1 14 5.9v6.2a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 12.1z"/>',
  template: '<rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.6"/><path d="M2.4 6h11.2M6.4 6v7.4"/>',
  pin: '<path d="M9.8 2.8 13.2 6.2 11.4 8l-1.3-.3-2.5 2.5.4 1.6-1.2 1.2-2.2-2.2L2.4 13.6M5 9.2 3.4 7.6l1.2-1.2 1.6.4 2.5-2.5-.3-1.3z"/>',
  table: '<rect x="2" y="2.8" width="12" height="10.4" rx="1.4"/><path d="M2 6.4h12M2 9.8h12M6.4 6.4v6.8"/>',
  sigma: '<path d="M12.2 3.2H4.2l4.4 4.8-4.4 4.8h8"/>',
  figure: '<rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5"/><circle cx="5.7" cy="6.1" r="1.1"/><path d="m2.5 11.4 3.4-3.2 2.4 2.2 2-1.8 3.2 2.8"/>',
  tikz: '<circle cx="4.2" cy="11.5" r="1.4"/><circle cx="11.8" cy="4.5" r="1.4"/><path d="M5.4 10.6 10.6 5.4"/><circle cx="8" cy="8" r="4.6" stroke-dasharray="2.1 1.8"/>',
  close: '<path d="M3.5 3.5 12.5 12.5M12.5 3.5 3.5 12.5"/>',
  chevronRight: '<path d="M6.2 4.2 10 8l-3.8 3.8"/>',
  general: '<path d="M2 5h2.5m4 0H14M2 11h5m4 0h3"/><circle cx="6.5" cy="5" r="2"/><circle cx="9" cy="11" r="2"/>',
  writing: '<path d="m3 13 1-4.5 6.8-6.8 3.1 3.1-6.8 6.8L3 13Zm5.9-9.4 3.1 3.1M4 8.5l3.1 3.1"/>',
  pdf: '<path d="M3.5 2h5.8L13 5.7V14H3.5zM9 2.3V6h3.7M5.8 8.8h4.6m-4.6 2.6H9"/>',
  shortcuts: '<rect x="1.6" y="3.5" width="12.8" height="9" rx="1.8"/><path d="M4 6.5h.8m2.6 0h.8m2.6 0h.8M5.4 9.6h5.2"/>',
  compile: '<path d="m2.1 5.1 5.9-3 5.9 3L8 8.1zM2.1 8.1l5.9 3 5.9-3M2.1 11.1l5.9 3 5.9-3"/>',
  extensions: '<rect x="2" y="2" width="5" height="5" rx="1.1"/><rect x="9" y="2" width="5" height="5" rx="1.1"/><rect x="2" y="9" width="5" height="5" rx="1.1"/><path d="M11.5 9.2v4.6M9.2 11.5h4.6"/>',
  aiLink: '<path d="M6.4 9.6 9.6 6.4"/><path d="M8.8 4.4 10.2 3a2.6 2.6 0 0 1 3.7 3.7L12.5 8"/><path d="M7.2 11.6 5.8 13a2.6 2.6 0 0 1-3.7-3.7L3.5 8"/>',
  advanced: '<path d="m5.2 4.5-3.4 3.5 3.4 3.5m5.6-7 3.4 3.5-3.4 3.5m-2-9-1.6 11"/>',
} as const;

export type CoreIconName = keyof typeof CORE_ICON_BODY;
export const monoIcon = (name: CoreIconName, extraClass = ''): string => renderMonoSvg(CORE_ICON_BODY[name], extraClass);

const compileSvg = (shape: string) => `<svg class="compile-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">${shape}</svg>`;
export const playIcon = compileSvg('<path d="M4 3.3C4 2.44 4.91 1.93 5.67 2.37L13.8 7.08C14.51 7.49 14.51 8.51 13.8 8.92L5.67 13.63C4.91 14.07 4 13.56 4 12.7Z"/>');
export const playCloudIcon = `<svg class="compile-glyph compile-glyph-cloud" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2.6 5.2C2.6 4.46 3.38 4.02 4.03 4.39L10.35 8.05C10.96 8.4 10.96 9.3 10.35 9.65L4.03 13.31C3.38 13.68 2.6 13.24 2.6 12.5Z"/><path d="M13.65 6.45H9.95a1.55 1.55 0 0 1-.15-3.09A2.35 2.35 0 0 1 14.3 3.8a1.35 1.35 0 0 1-.65 2.65Z"/></svg>`;
export const stopIcon = `<svg class="compile-glyph compile-stop-glyph" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><circle class="compile-stop-track" cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.35"/><circle class="compile-stop-arc" cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-dasharray="11 27"/><rect class="compile-stop-core" x="5.9" y="5.9" width="4.2" height="4.2" rx="1" fill="currentColor"/></svg>`;

export function renderShortcutKeycaps(shortcut?: string): string {
  if (!shortcut) return '';
  const localized = formatShortcutForPlatform(shortcut);
  const safe = localized.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return `<span class="kbd-hint" aria-label="${safe}">${safe}</span>`;
}
