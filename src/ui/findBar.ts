import type { EditorView, ViewUpdate } from '@codemirror/view';
import { SearchQuery, setSearchQuery } from '@codemirror/search';
import { isolateHistory } from '@codemirror/commands';
import type { Transaction } from '@codemirror/state';
import { extractOutlineAndLabelsFromDoc } from '../editor/latexEditor';
import { reviewStateField } from '../editor/reviewExtension';
import { parseBeamerFrames } from '../features/beamer/beamerParser';
import type { OpenBuffer, TeXlineAppInstance } from '../main';
import { intersection, lineRange, matchCount, matches, navigate, remap, replacement,
  type FindRange, type FindScope, type FindTarget } from './findScope';
import { monoIcon } from './icons';
import { Lang, tr } from './i18n';
import { syncLiquidGlassElement } from './liquidGlass';
import './findBar.css';

const scopeLabels = {
  selection: 'findSelection', section: 'findSection', slide: 'findSlide', preamble: 'preambleLabel',
  file: 'findFile', all: 'findOpen',
} as const;

export class CustomFindBarController {
  private el: HTMLElement;
  private findInput!: HTMLInputElement;
  private replaceInput!: HTMLInputElement;
  private replaceRow!: HTMLElement;
  private countEl!: HTMLElement;
  private hitActions: HTMLButtonElement[] = [];
  private btnToggleReplace!: HTMLButtonElement;
  private matchCase = false;
  private wholeWord = false;
  private regexp = false;
  private replaceExpanded = false;
  private visible = false;
  private countTimer: number | null = null;

  private scopeSelect!: HTMLSelectElement;
  private scopeText!: HTMLElement;
  private scope: FindScope = 'file';
  private ranges: Partial<Record<FindScope, FindRange>> = {};
  private bufferId = '';
  private navigation = 0;
  private switching = false;
  private refreshing = false;
  private updateQueued = false;

  constructor(host: HTMLElement, private view: EditorView, private getLang: () => Lang,
    private app: TeXlineAppInstance, private stage: (buffer: OpenBuffer, transaction: Transaction) => void,
    private remember: () => void) {
    this.el = document.createElement('div');
    this.el.className = 'tl-find-bar';
    host.appendChild(this.el);
    this.renderDom();
  }

  public isOpen(): boolean { return this.visible; }
  public refreshLang(): void {
    const active = document.activeElement;
    const field = active === this.findInput || active === this.replaceInput ? active as HTMLInputElement : null;
    const caret = field ? { find: field === this.findInput, start: field.selectionStart,
      end: field.selectionEnd, direction: field.selectionDirection } : null;
    const f = this.findInput?.value || '', r = this.replaceInput?.value || '';
    this.renderDom(); this.findInput.value = f; this.replaceInput.value = r;
    if (this.visible) this.syncQuery();
    if (this.visible && caret) {
      const target = caret.find ? this.findInput : this.replaceInput;
      target.focus({preventScroll:true});
      target.setSelectionRange(caret.start, caret.end, caret.direction ?? 'none');
    }
  }

  private renderDom(): void {
    const l = this.getLang();
    this.el.innerHTML = `<span class="bubble-glass" aria-hidden="true"></span><div class="tl-find-row">
      <button type="button" class="tl-find-icon-btn${this.replaceExpanded ? ' expanded' : ''}" id="tl-find-toggle-rep" aria-expanded="${this.replaceExpanded}" title="${tr(l, 'findToggleReplace')}">${monoIcon('chevronRight')}</button>
      <div class="tl-find-input-wrap"><input class="tl-find-input" id="tl-find-input" placeholder="${tr(l, 'findPlaceholder')}" autocomplete="off" spellcheck="false" /><span class="tl-find-count" id="tl-find-count" aria-live="polite"></span></div>
      <label class="tl-find-scope"><span aria-hidden="true"></span>${monoIcon('chevron')}<select id="tl-find-scope" aria-label="${tr(l, 'findScope')}"></select></label>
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
    this.findInput.setAttribute('aria-label',this.findInput.placeholder);
    this.findInput.setAttribute('aria-describedby','tl-find-count');
    this.replaceInput.setAttribute('aria-label',this.replaceInput.placeholder);
    this.hitActions = Array.from(this.el.querySelectorAll('#tl-find-prev,#tl-find-next,#tl-replace-one,#tl-replace-all'));
    this.replaceRow = $('#tl-replace-row'); this.countEl = $('#tl-find-count');
    this.btnToggleReplace = $('#tl-find-toggle-rep');
    this.scopeSelect = $('#tl-find-scope');
    this.scopeText = $('.tl-find-scope span');
    this.scopeSelect.onchange = () => this.changeScope(this.scopeSelect.value as FindScope);
    this.scopeSelect.onkeydown = () => this.prepareChoices();
    this.scopeSelect.onpointerdown = () => this.prepareChoices();
    this.renderScope();
    const commit = (ev: Event) => { if (!(ev as InputEvent).isComposing) this.syncQuery(); };
    this.findInput.oninput = this.replaceInput.oninput = commit;
    this.findInput.addEventListener('compositionend',commit);
    this.replaceInput.addEventListener('compositionend',commit);
    this.findInput.onkeydown = (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); void this.move(ev.shiftKey); }
    };
    this.replaceInput.onkeydown = (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
      else if (ev.key === 'Enter') { ev.preventDefault(); this.replaceOne(); }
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
    $('#tl-find-prev').onclick = () => void this.move(true);
    $('#tl-find-next').onclick = () => void this.move(false);
    $('#tl-find-close').onclick = () => this.close();
    $('#tl-replace-one').onclick = () => this.replaceOne();
    $('#tl-replace-all').onclick = () => { this.runReplaceAll(); this.scheduleCountUpdate(); };
  }

  public open(withReplace = false): void {
    if (!this.visible) this.capture(true);
    this.app.editor.onFindUpdate = (update, scopeSet) => this.onUpdate(update, scopeSet);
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
    this.navigation++;
    this.switching = false;
    this.app.editor.onFindUpdate = undefined;
    this.ranges = {};
    this.visible = false; this.el.classList.remove('visible');
    if (this.countTimer !== null) { window.clearTimeout(this.countTimer); this.countTimer = null; }
    this.countEl.classList.remove('is-empty', 'is-invalid');
    this.findInput.classList.remove('is-no-match', 'is-invalid');
    this.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: '' })) });
    this.view.focus();
  }

  private visibleRange(): FindRange | undefined {
    const r = this.app?.editor.getVisibleScope();
    if (!r) return;
    return lineRange(this.view.state.doc, r.fromLine, r.toLine) ?? { from: 0, to: 0 };
  }

  private capture(allowSelection: boolean, saved?: FindRange): void {
    this.bufferId = this.app.activeBufferId;
    this.ranges = {};
    const visible = this.visibleRange();
    const { from, to } = this.view.state.selection.main;
    const beamer = this.app.beamerCtrl;
    if (visible) {
      this.scope = !beamer?.isActive() ? 'section' : beamer.getSearchMode() === 'preamble' ? 'preamble' : 'slide';
      this.ranges[this.scope] = visible;
      if (this.scope === 'slide') {
        // Two frames may even share a physical source line.
        const frame = beamer!.getSearchFrameRange();
        this.ranges.slide = frame && intersection(visible, frame);
      }
    } else this.scope = 'file';
    if (saved || (allowSelection && from < to)) {
      const candidate = saved ?? { from, to };
      const selected = visible ? intersection(this.ranges[this.scope] ?? { from: 0, to: 0 }, candidate) : candidate;
      if (selected || saved) {
        this.ranges.selection = selected ?? { from: 0, to: 0 };
        this.scope = 'selection';
      }
    }
    this.renderScope();
  }

  private prepareChoices(): void {
    if (this.visibleRange()) return;
    const { doc, selection } = this.view.state;
    const pos = selection.main.head;
    const at = doc.lineAt(pos).number;
    if (this.scope !== 'section') {
      const h = extractOutlineAndLabelsFromDoc(doc).headings.find(h => !h.isPreamble && h.line <= at && at <= h.endLine);
      this.ranges.section = h && lineRange(doc, h.line, h.endLine);
    }
    if (this.scope !== 'slide') {
      const f = parseBeamerFrames(doc.toString()).find(f => f.startOffset <= pos && pos <= f.endOffset);
      this.ranges.slide = f && { from: f.startOffset, to: f.endOffset };
    }
    this.renderScope();
  }

  private renderScope(): void {
    const lang = this.getLang();
    const keys = Object.keys(scopeLabels) as FindScope[];
    const items = keys.filter(k => k !== 'preamble' || this.ranges.preamble);
    this.scopeSelect.replaceChildren(...items.map(k => {
      const option = new Option(tr(lang, scopeLabels[k]), k);
      option.disabled = k !== 'file' && k !== 'all' && !this.ranges[k] && k !== this.scope;
      return option;
    }));
    this.scopeSelect.value = this.scope;
    this.scopeSelect.title = tr(lang, scopeLabels[this.scope]);
    this.scopeText.textContent = this.scope === 'all' ? tr(lang, 'findOpenShort') : this.scopeSelect.title;
    this.scopeSelect.parentElement!.classList.toggle('is-bounded', this.scope !== 'file');
    const range = this.app.editor.getVisibleScope();
    this.el.toggleAttribute('data-yield', !!range && range.toLine - range.fromLine < 12);
  }

  private revealFull(): boolean {
    if (!this.visibleRange()) return true;
    this.refreshing = true;
    try {
      if (this.app.beamerCtrl?.isActive()) return this.app.beamerCtrl.showFullSourceForFind();
      this.app.setSectionScope(null);
      return true;
    } finally { this.refreshing = false; }
  }

  private changeScope(scope: FindScope): void {
    if ((scope === 'section' || scope === 'slide') && !this.ranges[scope]) this.prepareChoices();
    if (this.switching || ((scope === 'file' || scope === 'all') ? !this.revealFull() : !this.ranges[scope])) {
      this.renderScope();
      return;
    }
    this.scope = scope;
    this.renderScope();
    this.syncQuery();
    this.findInput.focus();
    syncLiquidGlassElement(this.el);
  }

  private onUpdate(update: ViewUpdate, scopeSet: boolean): void {
    if (this.switching || this.refreshing || !this.visible) return;
    if (scopeSet || this.bufferId !== this.app.activeBufferId) {
      const locked = this.scope === 'selection' && this.bufferId === this.app.activeBufferId && !update.docChanged;
      this.capture(false, locked ? this.ranges.selection : undefined);
    } else if (update.docChanged) {
      for (const k of Object.keys(this.ranges) as FindScope[]) {
        const range = this.ranges[k];
        if (range) this.ranges[k] = remap(range, update.changes);
      }
    } else if (update.selectionSet && this.scope !== 'selection' &&
      !update.transactions.some(t => t.isUserEvent('select.search'))) {
      const sel = update.state.selection.main, visible = this.visibleRange();
      if (!sel.empty) {
        const bounds = this.scope === 'slide' ? this.ranges.slide : visible;
        this.ranges.selection = visible ? bounds && intersection(bounds, sel) : { from: sel.from, to: sel.to };
        this.renderScope();
      }
    }
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      if (this.visible && !this.switching) this.scheduleCountUpdate();
    });
  }

  private targets(): FindTarget[] {
    const state = this.view.state;
    if (this.switching) return [];
    if (this.app && this.bufferId !== this.app.activeBufferId) this.capture(false);
    const visible = this.visibleRange();
    // A newly narrowed editor invalidates any earlier permission to search a wider span.
    if (visible && (this.scope === 'all' || this.scope === 'file')) this.capture(false);
    const active = { state, active: true, from: 0, to: state.doc.length };
    if (this.scope === 'all') {
      const targets: FindTarget[] = [];
      for (const buffer of this.app.openBuffers) {
        if (buffer.id === this.app.activeBufferId) targets.push(active);
        else if (buffer.stateSnap) targets.push({
          buffer, active: false, state: buffer.stateSnap.state, from: 0, to: buffer.stateSnap.state.doc.length,
        });
      }
      return targets;
    }
    if (!this.scope || this.scope === 'file') return [active];
    const range = this.ranges[this.scope];
    const bounded = range && visible ? intersection(visible, range) : range;
    return bounded ? [{ ...active, ...bounded }] : [];
  }

  private async move(backwards: boolean): Promise<void> {
    const query = this.buildQuery();
    const selected = navigate(this.targets(), query, backwards);
    if (!selected) return;
    const { target, hit } = selected;
    if (target.buffer) {
      const id = target.buffer.id, request = ++this.navigation;
      const focus = document.activeElement === this.replaceInput ? this.replaceInput : this.findInput;
      this.switching = true;
      try {
        this.remember();
        await this.app.switchToBuffer(id);
        if (!this.visible || request !== this.navigation || this.app.activeBufferId !== id) return;
        this.bufferId = id;
        this.ranges = {};
        if (!this.revealFull() || this.view.state.doc !== target.state.doc || !query.eq(this.buildQuery())) return;
        this.view.dispatch({ effects: setSearchQuery.of(this.buildQuery()) });
        focus.focus({ preventScroll: true });
      } finally {
        if (request === this.navigation) {
          this.switching = false;
          this.renderScope();
          this.scheduleCountUpdate();
        }
      }
    }
    this.view.dispatch({ selection: { anchor: hit.from, head: hit.to }, scrollIntoView: true, userEvent: 'select.search' });
    this.scheduleCountUpdate();
  }

  private writable(target: FindTarget): boolean {
    if (!target.state.readOnly && (!this.app || !target.state.field(reviewStateField, false)?.suggestingMode)) return true;
    this.app?.showToast(tr(this.getLang(), 'findReadOnly'));
    return false;
  }

  private replaceOne(): void {
    const query = this.buildQuery(), current = this.targets().find(t => t.active);
    if (!current || !query.valid || !this.writable(current)) return;
    const { from, to } = current.state.selection.main;
    for (const hit of matches(current, query)) {
      if (hit.from > from) break;
      if (hit.from !== from || hit.to !== to || !hit.precise) continue;
      const insert = current.state.toText(replacement(query, hit));
      this.view.dispatch({
        changes: { from, to, insert }, selection: { anchor: from + insert.length },
        userEvent: 'input.replace', annotations: isolateHistory.of('full'),
      });
      break;
    }
    void this.move(false);
  }

  private runReplaceAll(): void {
    const query = this.buildQuery();
    if (!query.valid) return;
    const plans: { target: FindTarget; transaction: Transaction }[] = [];
    for (const target of this.targets()) {
      const changes: { from: number; to: number; insert: string }[] = [];
      for (const hit of matches(target, query)) {
        if (!hit.precise) continue;
        const insert = replacement(query, hit);
        if (hit.to - hit.from !== insert.length || target.state.sliceDoc(hit.from, hit.to) !== insert) {
          changes.push({ from: hit.from, to: hit.to, insert });
        }
      }
      if (!changes.length) continue;
      if (!this.writable(target)) return;
      const set = target.state.changes(changes);
      const transaction = target.state.update({
        changes: set, userEvent: 'input.replace.all', annotations: isolateHistory.of('full'),
      });
      // Reject the whole batch if a filter attempted to amend any requested span.
      if (transaction.changes !== set) return;
      plans.push({ target, transaction });
    }
    const main = plans.find(p => p.target.active);
    if (main) this.view.dispatch(main.transaction);
    for (const { target, transaction } of plans) {
      const buffer = target.buffer, snap = buffer?.stateSnap;
      if (!buffer || !snap) continue;
      if (snap.scopeRange) {
        const before = lineRange(target.state.doc, snap.scopeRange.fromLine, snap.scopeRange.toLine);
        if (before) {
          const range = remap(before, transaction.changes);
          snap.scopeRange = {
            fromLine: transaction.newDoc.lineAt(range.from).number,
            toLine: transaction.newDoc.lineAt(range.to).number,
          };
          if (buffer.scopedHeading) buffer.scopedHeading = {
            ...buffer.scopedHeading, line: snap.scopeRange.fromLine, endLine: snap.scopeRange.toLine,
          };
        }
      }
      snap.state = transaction.state;
      snap.currentVersion++;
      buffer.dirtySinceCompile = true;
      this.stage(buffer, transaction);
    }
    if (plans.some(p => !p.target.active)) this.app.renderBufferTabs();
  }

  private buildQuery() {
    // Plain LaTeX commands such as \theta and \newcommand must survive both operations.
    return new SearchQuery({
      search: this.findInput.value, replace: this.replaceInput.value, literal: !this.regexp,
      caseSensitive: this.matchCase, wholeWord: this.wholeWord, regexp: this.regexp,
    });
  }
  private syncQuery(): void {
    this.view.dispatch({ effects: setSearchQuery.of(this.buildQuery()) });
    this.scheduleCountUpdate();
  }
  private scheduleCountUpdate(): void {
    if (this.countTimer !== null) { window.clearTimeout(this.countTimer); this.countTimer = null; }
    if (this.findInput.value && (this.scope === 'all' || this.view.state.doc.lines > 3000 || this.view.state.doc.length > 200000)) {
      this.countTimer = window.setTimeout(() => { this.countTimer = null; this.updateCount(); }, 90);
    } else {
      this.updateCount();
    }
  }

  private syncHitActions(available: boolean, invalid = false): void {
    for (const button of this.hitActions) button.disabled = !available;
    this.findInput.setAttribute('aria-invalid', String(invalid));
    this.countEl.title = invalid ? tr(this.getLang(), 'findInvalidPattern') : '';
  }

  private updateCount(): void {
    if (!this.findInput.value) {
      this.syncHitActions(false);
      this.countEl.textContent = '';
      this.countEl.classList.remove('is-empty', 'is-invalid');
      this.findInput.classList.remove('is-no-match', 'is-invalid');
      return;
    }
    const q = this.buildQuery();
    if (!q.valid) {
      this.syncHitActions(false, true);
      this.countEl.textContent = '!';
      this.countEl.classList.remove('is-empty');
      this.countEl.classList.add('is-invalid');
      this.findInput.classList.remove('is-no-match');
      this.findInput.classList.add('is-invalid');
      return;
    }
    const { current, total, capped } = matchCount(this.targets(), q);
    const empty = total === 0;
    this.syncHitActions(!empty);
    this.countEl.classList.remove('is-invalid');
    this.countEl.classList.toggle('is-empty', empty);
    this.findInput.classList.remove('is-invalid');
    this.findInput.classList.toggle('is-no-match', empty);
    this.countEl.textContent = empty ? tr(this.getLang(), 'findNoMatch') : current ? `${current} / ${capped ? '2000+' : total}` : '2000+';
  }
}
