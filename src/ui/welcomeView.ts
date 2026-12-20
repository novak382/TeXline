import type { WorkspaceProjectState } from '../features/collaboration/workspaceMemory';
import { Lang, tr } from './i18n';
import { escHtml } from './dom';

export function formatRelativeTime(lang: Lang, timestamp?: number, now = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  if (now - timestamp < 60000) return tr(lang, 'review.justNow');
  const day = (time: number) => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  };
  const n = (day(now) - day(timestamp)) / 86400000;
  return n === 0 ? tr(lang, 'welcomeToday') : n === 1 ? tr(lang, 'welcomeYesterday') : tr(lang, 'welcomeDaysAgo', { n });
}

export interface WelcomeActions {
  getWorkspace?: (path: string) => WorkspaceProjectState | null | undefined;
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
    const recent = showRecent ? recentFiles.slice(0, 6) : [];
    const paper = (path: string, idx: number) => {
      const parts = path.split(/[\\/]/).filter(Boolean);
      const name = parts.pop() || path;
      const state = this.actions.getWorkspace?.(path);
      const section = state?.lastSectionTitle;
      const line = state?.cursorLine ? 'L' + state.cursorLine : '';
      const page = state?.pdfPage ? 'P' + state.pdfPage : '';
      const resume = [section, line, page].filter(Boolean).slice(0, 2).join(' · ');
      const context = (idx ? section : resume) || parts.slice(-2).join(' / ');
      return `<button type="button" class="welcome-recent-row${idx ? '' : ' welcome-continue'}" data-idx="${idx}" title="${escHtml(path)}">
        <span class="welcome-recent-name">${escHtml(name)}</span>
        <span class="welcome-recent-path">${escHtml(context)}</span>
        <time>${escHtml(formatRelativeTime(lang, state?.updatedAt))}</time>
      </button>`;
    };
    this.el.innerHTML = `<div class="welcome-card">
      <div class="welcome-brand">${EMBLEM_SVG}<h1 class="welcome-title">TeXline</h1></div>
      ${recent.length ? `<div><div class="welcome-section-label">${tr(lang, 'welcomeContinue')}</div>${paper(recent[0], 0)}</div>` : ''}
      ${recent.length > 1 ? `<div class="welcome-recent"><div class="welcome-section-label">${tr(lang, 'welcomeRecent')}</div>
        ${recent.slice(1).map((path, i) => paper(path, i + 1)).join('')}</div>` : ''}
      <div class="welcome-actions">
        <button type="button" id="w-new-blank">${tr(lang, 'welcomeNewBlank')}</button>·
        <button type="button" id="w-open-file">${tr(lang, 'welcomeOpenFile')}</button>·
        <button type="button" id="w-from-tpl">${tr(lang, 'welcomeFromTemplate')}</button>
      </div></div>`;

    this.el.querySelector('#w-new-blank')!.addEventListener('click', () => this.actions.onNewBlank());
    this.el.querySelector('#w-open-file')!.addEventListener('click', () => this.actions.onOpenFile());
    this.el.querySelector('#w-from-tpl')!.addEventListener('click', () => this.actions.onFromTemplate());
    this.el.querySelectorAll<HTMLButtonElement>('.welcome-recent-row').forEach((b) =>
      b.addEventListener('click', () => { const p = recentFiles[parseInt(b.dataset.idx || '-1', 10)]; if (p) this.actions.onOpenRecent(p); })
    );
    this.el.classList.add('visible');
  }
}
