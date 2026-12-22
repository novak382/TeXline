import type { EditorView } from '@codemirror/view';
import { SearchQuery, setSearchQuery, findNext, findPrevious, replaceNext, replaceAll } from '@codemirror/search';
import { monoIcon } from './icons';
import { Lang, tr } from './i18n';
import { syncLiquidGlassElement } from './liquidGlass';

export class CustomFindBarController {
  private el: HTMLElement;
  private findInput!: HTMLInputElement;
  private replaceInput!: HTMLInputElement;
  private replaceRow!: HTMLElement;
  private countEl!: HTMLElement;
  private btnToggleReplace!: HTMLButtonElement;
  private matchCase = false;
  private wholeWord = false;
  private regexp = false;
  private replaceExpanded = false;
  private visible = false;
  private countTimer: number | null = null;

  constructor(host: HTMLElement, private view: EditorView, private getLang: () => Lang) {
    this.el = document.createElement('div');
    this.el.className = 'tl-find-bar';
    host.appendChild(this.el);
    this.renderDom();
  }

  public isOpen(): boolean { return this.visible; }
  public refreshLang(): void {
    const f = this.findInput?.value || '', r = this.replaceInput?.value || '';
    this.renderDom(); this.findInput.value = f; this.replaceInput.value = r;
    if (this.visible) this.syncQuery();
  }

  private renderDom(): void {
    const l = this.getLang();
    this.el.innerHTML = `<div class="tl-find-row">
      <button type="button" class="tl-find-icon-btn${this.replaceExpanded ? ' expanded' : ''}" id="tl-find-toggle-rep" aria-expanded="${this.replaceExpanded}" title="${tr(l, 'findToggleReplace')}">${monoIcon('chevronRight')}</button>
      <div class="tl-find-input-wrap"><input class="tl-find-input" id="tl-find-input" placeholder="${tr(l, 'findPlaceholder')}" autocomplete="off" spellcheck="false" /><span class="tl-find-count" id="tl-find-count" aria-live="polite"></span></div>
      <div class="tl-find-flags">
        <button type="button" class="tl-find-flag${this.matchCase ? ' active' : ''}" id="tl-find-case" aria-pressed="${this.matchCase}" title="${tr(l, 'findMatchCase')}">Aa</button>
        <button type="button" class="tl-find-flag${this.wholeWord ? ' active' : ''}" id="tl-find-word" aria-pressed="${this.wholeWord}" title="${tr(l, 'findWholeWord')}">ab</button>
        <button type="button" class="tl-find-flag${this.regexp ? ' active' : ''}" id="tl-find-regex" aria-pressed="${this.regexp}" title="${tr(l, 'findRegex')}">.*</button>
      </div>
      <span class="tl-find-sep" aria-hidden="true"></span>
      <button type="button" class="tl-find-icon-btn" id="tl-find-prev" title="${tr(l, 'findPrev')}">${monoIcon('arrowUp')}</button>
      <button type="button" class="tl-find-icon-btn" id="tl-find-next" title="${tr(l, 'findNext')}">${monoIcon('arrowDown')}</button>
      <button type="button" class="tl-find-icon-btn" id="tl-find-close" title="${tr(l, 'findClose')}">${monoIcon('close')}</button>
    </div>
    <div class="tl-find-row tl-replace-row${this.replaceExpanded ? ' visible' : ''}" id="tl-replace-row">
      <span class="tl-find-spacer"></span>
      <div class="tl-find-input-wrap"><input class="tl-find-input" id="tl-replace-input" placeholder="${tr(l, 'replacePlaceholder')}" autocomplete="off" spellcheck="false" /></div>
      <button type="button" class="tl-find-act-btn" id="tl-replace-one">${tr(l, 'replaceOne')}</button>
      <button type="button" class="tl-find-act-btn" id="tl-replace-all">${tr(l, 'replaceAll')}</button>
    </div>`;

    const $ = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
    this.findInput = $('#tl-find-input'); this.replaceInput = $('#tl-replace-input');
    this.replaceRow = $('#tl-replace-row'); this.countEl = $('#tl-find-count');
    this.btnToggleReplace = $('#tl-find-toggle-rep');
    this.findInput.oninput = () => this.syncQuery();
    this.replaceInput.oninput = () => this.syncQuery();
    this.findInput.onkeydown = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); (ev.shiftKey ? findPrevious : findNext)(this.view); this.updateCount(); }
    };
    this.replaceInput.onkeydown = (ev) => {
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); replaceNext(this.view); this.updateCount(); }
    };
    this.btnToggleReplace.onclick = () => {
      this.replaceExpanded = !this.replaceExpanded;
      this.replaceRow.classList.toggle('visible', this.replaceExpanded);
      this.btnToggleReplace.classList.toggle('expanded', this.replaceExpanded);
      this.btnToggleReplace.setAttribute('aria-expanded', String(this.replaceExpanded));
      syncLiquidGlassElement(this.el);
      if (this.replaceExpanded) this.replaceInput.focus();
    };
    const bindFlag = (sel: string, get: () => boolean, set: (v: boolean) => void) => {
      const b = $<HTMLButtonElement>(sel); b.onclick = () => { const nv = !get(); set(nv); b.classList.toggle('active', nv); b.setAttribute('aria-pressed', String(nv)); this.syncQuery(); };
    };
    bindFlag('#tl-find-case', () => this.matchCase, (v) => (this.matchCase = v));
    bindFlag('#tl-find-word', () => this.wholeWord, (v) => (this.wholeWord = v));
    bindFlag('#tl-find-regex', () => this.regexp, (v) => (this.regexp = v));
    $('#tl-find-prev').onclick = () => { findPrevious(this.view); this.updateCount(); };
    $('#tl-find-next').onclick = () => { findNext(this.view); this.updateCount(); };
    $('#tl-find-close').onclick = () => this.close();
    $('#tl-replace-one').onclick = () => { replaceNext(this.view); this.scheduleCountUpdate(); };
    $('#tl-replace-all').onclick = () => { this.runReplaceAll(); this.scheduleCountUpdate(); };
  }

  public open(withReplace = false): void {
    this.visible = true; this.el.classList.add('visible');
    if (withReplace) {
      this.replaceExpanded = true;
      this.replaceRow.classList.add('visible');
      this.btnToggleReplace.classList.add('expanded');
      this.btnToggleReplace.setAttribute('aria-expanded', 'true');
    }
    const sel = this.view.state.selection.main;
    if (!sel.empty && sel.to - sel.from <= 120) {
      const s = this.view.state.sliceDoc(sel.from, sel.to);
      if (!s.includes('\n')) this.findInput.value = s;
    }
    this.syncQuery(); syncLiquidGlassElement(this.el); this.findInput.focus(); this.findInput.select();
  }

  public close(): void {
    this.visible = false; this.el.classList.remove('visible');
    if (this.countTimer !== null) { window.clearTimeout(this.countTimer); this.countTimer = null; }
    this.countEl.classList.remove('is-empty', 'is-invalid');
    this.findInput.classList.remove('is-no-match', 'is-invalid');
    this.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) });
    this.view.focus();
  }

  private runReplaceAll(): void {
    const needle = this.findInput.value;
    if (!needle) return;
    const rep = this.replaceInput.value;
    if (this.regexp || this.wholeWord || rep.includes('\\') || this.view.state.doc.length <= 200000) {
      replaceAll(this.view);
      return;
    }
    const raw = this.view.state.doc.toString();
    const hay = this.matchCase ? raw : raw.toLowerCase();
    const sub = this.matchCase ? needle : needle.toLowerCase();
    // Bail out to CodeMirror replaceAll if case folding changed UTF-16 code-unit lengths (e.g. U+0130 İ -> i\u0307)
    if (hay.length !== raw.length || sub.length !== needle.length) {
      replaceAll(this.view);
      return;
    }
    const changes: { from: number; to: number; insert: string }[] = [];
    for (let pos = 0; ;) {
      const idx = hay.indexOf(sub, pos);
      if (idx === -1) break;
      const end = idx + sub.length;
      changes.push({ from: idx, to: end, insert: rep });
      pos = end;
    }
    if (changes.length) {
      this.view.dispatch({ changes, userEvent: 'input.replace.all' });
    }
  }

  private buildQuery() {
    return new SearchQuery({ search: this.findInput.value, replace: this.replaceInput.value, caseSensitive: this.matchCase, wholeWord: this.wholeWord, regexp: this.regexp });
  }
  private syncQuery(): void {
    this.view.dispatch({ effects: setSearchQuery.of(this.buildQuery()) });
    this.scheduleCountUpdate();
  }
  private scheduleCountUpdate(): void {
    if (this.countTimer !== null) { window.clearTimeout(this.countTimer); this.countTimer = null; }
    if (this.view.state.doc.lines > 3000) {
      this.countTimer = window.setTimeout(() => { this.countTimer = null; this.updateCount(); }, 90);
    } else {
      this.updateCount();
    }
  }

  private updateCount(): void {
    if (!this.findInput.value) {
      this.countEl.textContent = '';
      this.countEl.classList.remove('is-empty', 'is-invalid');
      this.findInput.classList.remove('is-no-match', 'is-invalid');
      return;
    }
    const q = this.buildQuery();
    if (!q.valid) {
      this.countEl.textContent = '!';
      this.countEl.classList.remove('is-empty');
      this.countEl.classList.add('is-invalid');
      this.findInput.classList.remove('is-no-match');
      this.findInput.classList.add('is-invalid');
      return;
    }
    const cur = q.getCursor(this.view.state.doc), selFrom = this.view.state.selection.main.from;
    let total = 0, currentIdx = 0;
    for (let step = cur.next(); !step.done && total < 2000; step = cur.next()) {
      total++;
      if ((step.value.from <= selFrom && step.value.to >= selFrom) || (currentIdx === 0 && step.value.from > selFrom)) currentIdx = total;
    }
    const empty = total === 0;
    this.countEl.classList.remove('is-invalid');
    this.countEl.classList.toggle('is-empty', empty);
    this.findInput.classList.remove('is-invalid');
    this.findInput.classList.toggle('is-no-match', empty);
    this.countEl.textContent = empty ? tr(this.getLang(), 'findNoMatch') : `${currentIdx || 1} / ${total >= 2000 ? '2000+' : total}`;
  }
}
