import { monoIcon, renderShortcutKeycaps } from './icons';
import { Lang, tr } from './i18n';
import { escHtml } from './dom';

export interface WelcomeActions {
  onNewBlank: () => void; onOpenFile: () => void; onFromTemplate: () => void; onOpenRecent: (path: string) => void;
}

const EMBLEM_SVG = `<svg class="welcome-emblem" viewBox="0 0 256 256" width="42" height="42" aria-hidden="true"><defs><path id="tl-w-paper" d="M68 8H188C236 8 248 20 248 68V188C248 236 236 248 188 248H68C20 248 8 236 8 188V68C8 20 20 8 68 8Z"/><linearGradient id="tl-w-wash" x2="0" y2="1"><stop stop-color="#ffffff"/><stop offset=".52" stop-color="#f7f9fc"/><stop offset="1" stop-color="#e8eef6"/></linearGradient></defs><use href="#tl-w-paper" fill="#d2dae6"/><use href="#tl-w-paper" transform="translate(1.6 1.6) scale(.9875)" fill="url(#tl-w-wash) #f7f9fc"/><path fill="#0d0f12" d="M48 64H176V88H128V176H96V88H48Z"/><path fill="#2563eb" d="M144 176H208V192H144V176Z"/></svg>`;

export class WelcomeViewController {
  private el: HTMLElement;
  private visible = false;
  constructor(host: HTMLElement, private actions: WelcomeActions) {
    this.el = document.createElement('div');
    this.el.className = 'welcome-overlay';
    host.appendChild(this.el);
  }
  public isVisible(): boolean { return this.visible; }
  public hide(): void { this.visible = false; this.el.classList.remove('visible'); }

  public show(lang: Lang, recentFiles: string[], showRecent: boolean): void {
    this.visible = true;
    const recentHtml = showRecent && recentFiles.length ? `<div class="welcome-recent"><div class="welcome-section-label">${tr(lang, 'welcomeRecent')}</div><div class="welcome-recent-list">${recentFiles.slice(0, 6).map((p, idx) => {
      const parts = p.split(/[\\/]/).filter(Boolean), name = parts.pop() || p;
      const dirTrail = parts.slice(-2).join(' / ');
      return `<button type="button" class="welcome-recent-row" data-idx="${idx}" title="${escHtml(p)}"><span class="welcome-recent-name">${monoIcon('doc')}<span>${escHtml(name)}</span></span>${dirTrail ? `<span class="welcome-recent-path">${escHtml(dirTrail)}</span>` : ''}</button>`;
    }).join('')}</div></div>` : '';

    this.el.innerHTML = `<div class="welcome-card">
      <div class="welcome-brand">${EMBLEM_SVG}<h1 class="welcome-title">TeXline</h1></div>
      <div class="welcome-actions">
        <button type="button" class="welcome-act-card" id="w-new-blank"><span class="welcome-act-left">${monoIcon('filePlus')}<span>${tr(lang, 'welcomeNewBlank')}</span></span>${renderShortcutKeycaps('Ctrl+N')}</button>
        <button type="button" class="welcome-act-card" id="w-open-file"><span class="welcome-act-left">${monoIcon('folderOpen')}<span>${tr(lang, 'welcomeOpenFile')}</span></span>${renderShortcutKeycaps('Ctrl+O')}</button>
        <button type="button" class="welcome-act-card" id="w-from-tpl"><span class="welcome-act-left">${monoIcon('template')}<span>${tr(lang, 'welcomeFromTemplate')}</span></span></button>
      </div>${recentHtml}</div>`;

    this.el.querySelector('#w-new-blank')!.addEventListener('click', () => this.actions.onNewBlank());
    this.el.querySelector('#w-open-file')!.addEventListener('click', () => this.actions.onOpenFile());
    this.el.querySelector('#w-from-tpl')!.addEventListener('click', () => this.actions.onFromTemplate());
    this.el.querySelectorAll<HTMLButtonElement>('.welcome-recent-row').forEach((b) =>
      b.addEventListener('click', () => { const p = recentFiles[parseInt(b.dataset.idx || '-1', 10)]; if (p) this.actions.onOpenRecent(p); })
    );
    this.el.classList.add('visible');
  }
}
