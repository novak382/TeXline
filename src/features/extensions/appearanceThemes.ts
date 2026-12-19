import { bridge, AppSettings, ThemePaletteId } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, type MessageKey, tr } from '../../ui/i18n';
import { applyAppearanceToDocument, selectNativeMode, isDarkPalette, sanitizeCustomCss } from '../../ui/appearanceRuntime';

export interface ThemePaletteMeta {
  id: ThemePaletteId;
  nameKey: MessageKey;
  isDark: boolean;
  bg: string;
  chrome: string;
  accent: string;
  ink: string;
}

export const THEME_PALETTES: ThemePaletteMeta[] = [
  { id: 'light-classic', nameKey: 'themes.lightClassic', isDark: false, bg: '#ffffff', chrome: '#f7f8fa', accent: '#2563eb', ink: '#0d0f12' },
  { id: 'paper-sepia', nameKey: 'themes.paperSepia', isDark: false, bg: '#f7f3ea', chrome: '#f0eadc', accent: '#9a5b25', ink: '#231e18' },
  { id: 'dark-obsidian', nameKey: 'themes.darkObsidian', isDark: true, bg: '#111317', chrome: '#16191f', accent: '#60a5fa', ink: '#e6ebf2' },
  { id: 'nord-frost', nameKey: 'themes.nordFrost', isDark: true, bg: '#1b212c', chrome: '#222938', accent: '#88c0d0', ink: '#e5e9f0' },
  { id: 'slate-ink', nameKey: 'themes.slateInk', isDark: true, bg: '#141923', chrome: '#1a2130', accent: '#818cf8', ink: '#e4e8f4' },
  { id: 'forest-night', nameKey: 'themes.forestNight', isDark: true, bg: '#121917', chrome: '#17211e', accent: '#34d399', ink: '#e2ede9' },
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
    title: tr(en ? 'en' : 'zh', 'themes.appearanceThemesCustomCss'),
    width: 600,
    onClose: () => {
      closed = true;
      if (cssTimer !== null) { window.clearTimeout(cssTimer); cssTimer = null; }
      if (!committed) applyAppearanceToDocument(origSnapshot, opts.shellEl);
    },
    bodyHtml: `
      <div style="font-size:12px;color:var(--ink-secondary);margin-bottom:8px">${tr(en ? 'en' : 'zh', 'themes.colorPalette')}</div>
      <div id="at-grid" class="at-palette-grid" role="radiogroup"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 6px">
        <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'themes.customCssInjection')}</span>
        <div style="display:flex;gap:6px">
          <button type="button" class="btn-subtle" id="at-import-css" style="height:24px;padding:0 9px;font-size:11.6px">${tr(en ? 'en' : 'zh', 'themes.importCss')}</button>
          <button type="button" class="btn-subtle" id="at-clear-css" style="height:24px;padding:0 9px;font-size:11.6px">${tr(en ? 'en' : 'zh', 'agent.clear')}</button>
        </div>
      </div>
      <textarea id="at-css" spellcheck="false" style="width:100%;height:142px;font-family:var(--font-mono);font-size:12px;line-height:1.5;padding:9px 11px;border-radius:9px;border:1px solid var(--border);background:var(--bg-canvas);color:var(--ink-primary);resize:vertical;outline:none" placeholder=":root {&#10;  --accent-cool: #3b82f6;&#10;}"></textarea>
      <div style="font-size:11.2px;color:var(--ink-muted);margin-top:5px;font-family:var(--font-mono)">--bg-canvas · --bg-chrome · --accent-cool · --tex-section · --tex-delimiter · .cm-content</div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="at-save">${tr(en ? 'en' : 'zh', 'menuSave')}</button>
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
        <span class="at-swatch-name">${escHtml(tr(opts.lang, p.nameKey))}</span>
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
    if (typeof rd?.content !== 'string') { opts.onToast(tr(en ? 'en' : 'zh', 'themes.failedReadingCssFile')); return; }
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
    opts.onToast(tr(en ? 'en' : 'zh', 'themes.appliedAppearanceTheme'));
    close();
  });

  renderGrid();
  previewNow();
}
