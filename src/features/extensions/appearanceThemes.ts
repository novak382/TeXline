import { bridge, AppSettings, ThemePaletteId } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';
import { applyAppearanceToDocument, selectNativeMode, isDarkPalette, sanitizeCustomCss } from '../../ui/appearanceRuntime';

export interface ThemePaletteMeta {
  id: ThemePaletteId;
  nameZh: string;
  nameEn: string;
  isDark: boolean;
  bg: string;
  chrome: string;
  accent: string;
  ink: string;
}

export const THEME_PALETTES: ThemePaletteMeta[] = [
  { id: 'light-classic', nameZh: '冷白极简', nameEn: 'Cool Silver', isDark: false, bg: '#ffffff', chrome: '#f7f8fa', accent: '#2563eb', ink: '#0d0f12' },
  { id: 'paper-sepia', nameZh: '典藏手稿纸', nameEn: 'Archival Paper', isDark: false, bg: '#f7f3ea', chrome: '#f0eadc', accent: '#9a5b25', ink: '#231e18' },
  { id: 'dark-obsidian', nameZh: '冷调暗色', nameEn: 'Obsidian Dark', isDark: true, bg: '#111317', chrome: '#16191f', accent: '#60a5fa', ink: '#e6ebf2' },
  { id: 'nord-frost', nameZh: '极地冰蓝', nameEn: 'Nord Frost', isDark: true, bg: '#1b212c', chrome: '#222938', accent: '#88c0d0', ink: '#e5e9f0' },
  { id: 'slate-ink', nameZh: '暮色石青', nameEn: 'Slate Ink', isDark: true, bg: '#141923', chrome: '#1a2130', accent: '#818cf8', ink: '#e4e8f4' },
  { id: 'forest-night', nameZh: '松墨夜色', nameEn: 'Forest Night', isDark: true, bg: '#121917', chrome: '#17211e', accent: '#34d399', ink: '#e2ede9' },
];

export function openAppearanceThemesModal(opts: {
  lang: Lang;
  settings: AppSettings;
  shellEl: HTMLElement;
  onSave: (patch: Partial<AppSettings>) => void;
  onToast: (msg: string) => void;
}): void {
  const en = opts.lang === 'en';
  const origSnapshot: Pick<AppSettings, 'enabledExtensions' | 'themePalette' | 'darkTheme' | 'customCss'> = {
    enabledExtensions: { ...(opts.settings.enabledExtensions || {}) },
    themePalette: opts.settings.themePalette || (opts.settings.darkTheme ? 'dark-obsidian' : 'light-classic'),
    darkTheme: Boolean(opts.settings.darkTheme),
    customCss: opts.settings.customCss || '',
  };
  let selectedPalette: ThemePaletteId = origSnapshot.themePalette;
  let draftCss = origSnapshot.customCss;
  let committed = false;
  let closed = false;
  let cssTimer: number | null = null;

  const previewNow = () => {
    if (closed) return;
    applyAppearanceToDocument({
      enabledExtensions: { ...(origSnapshot.enabledExtensions || {}), appearanceThemes: true },
      themePalette: selectedPalette,
      darkTheme: isDarkPalette(selectedPalette),
      customCss: draftCss,
    }, opts.shellEl, true);
  };

  const { body, footer, close } = createModalShell({
    title: en ? 'Appearance Themes & Custom CSS' : '外观主题与自定义 CSS',
    width: 600,
    onClose: () => {
      closed = true;
      if (cssTimer !== null) { window.clearTimeout(cssTimer); cssTimer = null; }
      if (!committed) applyAppearanceToDocument(origSnapshot, opts.shellEl);
    },
    bodyHtml: `
      <div style="font-size:12px;color:var(--ink-secondary);margin-bottom:8px">${en ? 'Color Palette' : '色板主题'}</div>
      <div id="at-grid" class="at-palette-grid" role="radiogroup"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 6px">
        <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Custom CSS Injection' : '自定义 CSS 注入'}</span>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn-subtle" id="at-import-css" style="height:24px;padding:0 9px;font-size:11.6px">${en ? 'Import .css…' : '导入 .css…'}</button>
          <button type="button" class="btn-subtle" id="at-clear-css" style="height:24px;padding:0 9px;font-size:11.6px">${en ? 'Clear' : '清空'}</button>
        </div>
      </div>
      <textarea id="at-css" spellcheck="false" style="width:100%;height:142px;font-family:var(--font-mono);font-size:12px;line-height:1.5;padding:9px 11px;border-radius:9px;border:1px solid var(--border);background:var(--bg-canvas);color:var(--ink-primary);resize:vertical;outline:none" placeholder=":root {&#10;  --accent-cool: #3b82f6;&#10;}"></textarea>
      <div style="font-size:11.2px;color:var(--ink-muted);margin-top:5px;font-family:var(--font-mono)">--bg-canvas · --bg-chrome · --accent-cool · --tex-section · --tex-delimiter · .cm-content</div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="at-save">${en ? 'Save' : '保存'}</button>
    `,
  });

  const gridEl = body.querySelector<HTMLElement>('#at-grid')!;
  const cssEl = body.querySelector<HTMLTextAreaElement>('#at-css')!;
  cssEl.value = draftCss;

  const renderGrid = () => {
    gridEl.innerHTML = THEME_PALETTES.map((p) => `
      <button type="button" class="at-swatch-card${selectedPalette === p.id ? ' selected' : ''}" data-pal="${p.id}" role="radio" aria-checked="${selectedPalette === p.id}">
        <span class="at-swatch-preview" style="background:${p.bg};border-color:${p.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)'}">
          <span class="at-swatch-bar" style="background:${p.chrome}"></span>
          <span class="at-swatch-lines">
            <span style="background:${p.accent};width:44%"></span>
            <span style="background:${p.ink};opacity:0.45;width:72%"></span>
            <span style="background:${p.ink};opacity:0.25;width:58%"></span>
          </span>
        </span>
        <span class="at-swatch-name">${escHtml(en ? p.nameEn : p.nameZh)}</span>
      </button>
    `).join('');
    gridEl.querySelectorAll<HTMLButtonElement>('[data-pal]').forEach((b) => b.addEventListener('click', () => {
      selectedPalette = b.dataset.pal as ThemePaletteId;
      renderGrid();
      previewNow();
    }));
  };

  cssEl.addEventListener('input', () => {
    draftCss = cssEl.value;
    if (cssTimer !== null) window.clearTimeout(cssTimer);
    cssTimer = window.setTimeout(() => { cssTimer = null; previewNow(); }, 140);
  });

  body.querySelector('#at-import-css')!.addEventListener('click', async () => {
    if (!bridge.isNative || closed) return;
    const picked = await bridge.invoke<{ path?: string }>('file.openDialog').catch(() => null);
    if (closed || !picked?.path) return;
    const rd = await bridge.invoke<{ content?: string }>('file.read', { path: picked.path }).catch(() => null);
    if (closed) return;
    if (typeof rd?.content !== 'string') { opts.onToast(en ? 'Failed reading CSS file' : '读取 CSS 文件失败'); return; }
    draftCss = sanitizeCustomCss(rd.content);
    cssEl.value = draftCss;
    previewNow();
  });

  body.querySelector('#at-clear-css')!.addEventListener('click', () => {
    draftCss = '';
    cssEl.value = '';
    previewNow();
  });

  footer.querySelector('#at-save')!.addEventListener('click', () => {
    committed = true;
    const cleanCss = sanitizeCustomCss(draftCss);
    const nextExt = { ...(opts.settings.enabledExtensions || {}), appearanceThemes: true };
    selectNativeMode(isDarkPalette(selectedPalette) ? 'dark' : 'light');
    opts.onSave({
      enabledExtensions: nextExt,
      themePalette: selectedPalette,
      darkTheme: isDarkPalette(selectedPalette),
      customCss: cleanCss,
    });
    opts.onToast(en ? 'Applied appearance theme' : '已应用外观主题配置');
    close();
  });

  renderGrid();
  previewNow();
}
