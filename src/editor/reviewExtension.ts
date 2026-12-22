import {
  Compartment, EditorSelection, EditorState, Extension, RangeSet, RangeSetBuilder,
  StateEffect, StateField, Transaction,
} from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, GutterMarker, WidgetType, gutter } from '@codemirror/view';
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { SuggestionSource } from '../features/collaboration/reviewModel';

export interface ActiveSuggestionItem { id: string; from: number; to: number; oldText: string; replacement: string; source: SuggestionSource; author: string; note?: string; }
export interface ActiveCommentMarker { id: string; from: number; to: number; resolved: boolean; author: string; count: number; }
export interface ReviewEditorState { suggestions: ActiveSuggestionItem[]; comments: ActiveCommentMarker[]; suggestingMode: boolean; activeId: string | null; }
export interface SuggestionStatusTransition { ids: string[]; prevStatus: 'pending' | 'accepted' | 'rejected'; nextStatus: 'pending' | 'accepted' | 'rejected'; items: ActiveSuggestionItem[]; }
export interface CapturedSuggestChange { from: number; to: number; oldText: string; replacement: string; docSnapshot: string; }
export interface ReviewExtensionCallbacks {
  onInspectItem: (id: string) => void;
  onUserSuggestEdits: (edits: CapturedSuggestChange[]) => void;
  onReviewStatusTransitions: (transitions: { id: string; status: 'pending' | 'accepted' | 'rejected' }[]) => void;
}

export const setReviewItemsEffect = StateEffect.define<{ suggestions?: ActiveSuggestionItem[]; comments?: ActiveCommentMarker[]; activeId?: string | null }>();
export const transitionSuggestionsEffect = StateEffect.define<SuggestionStatusTransition>();
export const setSuggestingModeEffect = StateEffect.define<boolean>();

const EMPTY_STATE: ReviewEditorState = { suggestions: [], comments: [], suggestingMode: false, activeId: null };
const clampPos = (pos: number, len: number) => Math.max(0, Math.min(pos, len));

export const reviewStateField = StateField.define<ReviewEditorState>({
  create: () => EMPTY_STATE,
  update(value, tr) {
    let { suggestions, comments, suggestingMode, activeId } = value, changed = false;
    if (tr.docChanged && (suggestions.length || comments.length)) {
      const n = tr.newDoc.length;
      suggestions = suggestions.map((s) => ({ ...s, from: clampPos(tr.changes.mapPos(s.from, 1), n), to: clampPos(tr.changes.mapPos(s.to, -1), n) }));
      comments = comments.map((c) => ({ ...c, from: clampPos(tr.changes.mapPos(c.from, 1), n), to: clampPos(tr.changes.mapPos(c.to, -1), n) }));
      changed = true;
    }
    for (const ef of tr.effects) {
      if (ef.is(setReviewItemsEffect)) {
        if (ef.value.suggestions !== undefined) suggestions = ef.value.suggestions;
        if (ef.value.comments !== undefined) comments = ef.value.comments;
        if (ef.value.activeId !== undefined) activeId = ef.value.activeId;
        changed = true;
      } else if (ef.is(transitionSuggestionsEffect)) {
        const { ids, nextStatus, items } = ef.value;
        if (nextStatus === 'pending') {
          const map = new Map(suggestions.map((s) => [s.id, s]));
          for (const it of items) map.set(it.id, it);
          suggestions = Array.from(map.values()); changed = true;
        } else {
          const idSet = new Set(ids), next = suggestions.filter((s) => !idSet.has(s.id));
          if (next.length !== suggestions.length) { suggestions = next; changed = true; }
        }
      } else if (ef.is(setSuggestingModeEffect)) { suggestingMode = ef.value; changed = true; }
    }
    return changed ? { suggestions, comments, suggestingMode, activeId } : value;
  },
});

const reviewHistoryInverter = invertedEffects.of((tr) =>
  tr.effects.filter((ef) => ef.is(transitionSuggestionsEffect)).map((ef) =>
    transitionSuggestionsEffect.of({ ids: ef.value.ids, prevStatus: ef.value.nextStatus, nextStatus: ef.value.prevStatus, items: ef.value.items })
  )
);

class InlineInsertionWidget extends WidgetType {
  constructor(readonly id: string, readonly replacement: string, readonly source: SuggestionSource, readonly isActive: boolean, readonly onInspect: (id: string) => void) { super(); }
  eq(o: InlineInsertionWidget) { return o.id === this.id && o.replacement === this.replacement && o.source === this.source && o.isActive === this.isActive; }
  toDOM() {
    const span = document.createElement('span');
    span.className = `cm-tc-ins source-${this.source}${this.isActive ? ' active' : ''}`;
    span.textContent = (this.replacement.length > 72 ? this.replacement.slice(0, 70) + '…' : this.replacement).replace(/\n/g, ' ↵ ');
    span.title = this.replacement;
    span.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); this.onInspect(this.id); });
    return span;
  }
  ignoreEvent() { return false; }
}

class ReviewGutterTick extends GutterMarker {
  constructor(readonly kind: 'comment' | 'change' | 'both', readonly targetId: string) { super(); }
  eq(o: ReviewGutterTick) { return o.kind === this.kind && o.targetId === this.targetId; }
  toDOM() { const d = document.createElement('div'); d.className = `cm-rev-tick kind-${this.kind}`; d.dataset.revId = this.targetId; return d; }
}

function buildReviewDecorations(state: EditorState, onInspect: (id: string) => void): DecorationSet {
  const rv = state.field(reviewStateField, false);
  if (!rv || (!rv.suggestions.length && !rv.comments.length)) return Decoration.none;
  const n = state.doc.length, entries: { from: number; to: number; deco: Decoration }[] = [];
  for (const c of rv.comments) {
    if (c.resolved) continue;
    const a = clampPos(c.from, n), b = clampPos(c.to, n);
    if (b > a) entries.push({ from: a, to: b, deco: Decoration.mark({ class: `cm-cmnt-range${rv.activeId === c.id ? ' active' : ''}`, attributes: { 'data-cmnt-id': c.id } }) });
  }
  for (const s of rv.suggestions) {
    const a = clampPos(s.from, n), b = clampPos(s.to, n);
    if (b > a) entries.push({ from: a, to: b, deco: Decoration.mark({ class: `cm-tc-del source-${s.source}${rv.activeId === s.id ? ' active' : ''}`, attributes: { 'data-tc-id': s.id } }) });
    if (s.replacement.length > 0) entries.push({ from: b, to: b, deco: Decoration.widget({ widget: new InlineInsertionWidget(s.id, s.replacement, s.source, rv.activeId === s.id, onInspect), side: 1 }) });
  }
  entries.sort((x, y) => x.from - y.from || x.to - y.to);
  const b = new RangeSetBuilder<Decoration>();
  for (const e of entries) b.add(e.from, e.to, e.deco);
  return b.finish();
}

export class ReviewExtensionHost {
  private bufferEpoch = 0;
  resetForDocumentSwitch(): void { this.bufferEpoch++; }
  private presentationComp = new Compartment();
  private visible = true;
  constructor(private callbacks: ReviewExtensionCallbacks) {}

  private createPresentationExtensions(): Extension {
    if (!this.visible) return [];
    const decos = EditorView.decorations.compute([reviewStateField], (s) => buildReviewDecorations(s, this.callbacks.onInspectItem));
    // Markers depend on mapped review positions, never on the viewport or caret.
    let previous: ReviewEditorState | undefined;
    let markers: RangeSet<GutterMarker> = RangeSet.empty;
    const reviewClass = EditorView.editorAttributes.from(reviewStateField, rv => ({
      class: rv.suggestions.length || rv.comments.some(c => !c.resolved) ? 'has-review-ticks' : '',
    }));
    const revGutter = gutter({
      class: 'cm-review-gutter',
      markers: (view) => {
        const rv = view.state.field(reviewStateField, false);
        if (!rv || (!rv.suggestions.length && !rv.comments.length)) return RangeSet.empty;
        if (rv === previous) return markers;
        previous = rv;
        const lineKinds = new Map<number, { comment?: string; change?: string }>(), doc = view.state.doc;
        for (const c of rv.comments) if (!c.resolved) { const lf = doc.lineAt(clampPos(c.from, doc.length)).from; const cur = lineKinds.get(lf) || {}; cur.comment = c.id; lineKinds.set(lf, cur); }
        for (const s of rv.suggestions) { const lf = doc.lineAt(clampPos(s.from, doc.length)).from; const cur = lineKinds.get(lf) || {}; cur.change = s.id; lineKinds.set(lf, cur); }
        const b = new RangeSetBuilder<GutterMarker>();
        for (const [lf, info] of Array.from(lineKinds.entries()).sort((a, b2) => a[0] - b2[0])) {
          b.add(lf, lf, new ReviewGutterTick(info.comment && info.change ? 'both' : info.change ? 'change' : 'comment', info.change || info.comment || ''));
        }
        markers = b.finish();
        return markers;
      },
      domEventHandlers: {
        mousedown: (_v, _l, ev) => {
          const id = (ev.target as HTMLElement)?.closest<HTMLElement>('.cm-rev-tick')?.dataset.revId;
          if (!id) return false;
          this.callbacks.onInspectItem(id); return true;
        },
      },
    });
    return [decos, reviewClass, revGutter];
  }

  public createExtension(): Extension {
    const cb = this.callbacks;
    const suggestFilter = EditorState.transactionFilter.of((tr) => {
      if (!tr.docChanged) return tr;
      const rv = tr.startState.field(reviewStateField, false);
      if (!rv?.suggestingMode) return tr;
      const ev = tr.annotation(Transaction.userEvent);
      if (tr.isUserEvent('undo') || tr.isUserEvent('redo') || tr.isUserEvent('input.type.compose') ||
          ev === 'review.accept' || ev === 'review.reject' || ev === 'sync.external' ||
          tr.effects.some((e) => e.is(transitionSuggestionsEffect) || e.is(setReviewItemsEffect))) return tr;
      if (!(tr.isUserEvent('input.type') || tr.isUserEvent('input.paste') || tr.isUserEvent('delete.backward') || tr.isUserEvent('delete.forward') || tr.isUserEvent('delete.cut'))) return tr;
      const docSnapshot = tr.startState.doc.toString(), edits: CapturedSuggestChange[] = [];
      tr.changes.iterChanges((fromA, toA, _fB, _tB, ins) => edits.push({ from: fromA, to: toA, oldText: tr.startState.doc.sliceString(fromA, toA), replacement: ins.toString(), docSnapshot }));
      if (edits.length) {
        const epoch = this.bufferEpoch;
        window.setTimeout(() => { if (epoch === this.bufferEpoch) cb.onUserSuggestEdits(edits); }, 0);
        return [];
      }
      return tr;
    });

    let imeStartDoc: string | null = null, imeStartSel: { from: number; to: number } | null = null;
    let compositionEpoch = 0, compositionSeq = 0;
    const imeSuggestHandlers = EditorView.domEventHandlers({
      compositionstart: (_ev, view) => {
        compositionEpoch = this.bufferEpoch;
        compositionSeq++;
        if (view.state.field(reviewStateField, false)?.suggestingMode) {
          imeStartDoc = view.state.doc.toString();
          const s = view.state.selection.main; imeStartSel = { from: s.from, to: s.to };
        } else { imeStartDoc = null; imeStartSel = null; }
        return false;
      },
      compositionend: (_ev, view) => {
        const baseDoc = imeStartDoc, baseSel = imeStartSel, epoch = compositionEpoch, seq = compositionSeq;
        imeStartDoc = null; imeStartSel = null;
        if (baseDoc === null || !baseSel || epoch !== this.bufferEpoch) return false;
        const committed = view.state.doc;
        window.setTimeout(() => {
          if (epoch !== this.bufferEpoch || seq !== compositionSeq || view.state.doc !== committed) return;
          if (!view.state.field(reviewStateField, false)?.suggestingMode) return;
          const afterDoc = view.state.doc.toString();
          if (afterDoc === baseDoc) return;
          const end = afterDoc.length - (baseDoc.length - baseSel.to);
          if (end < baseSel.from || !afterDoc.startsWith(baseDoc.slice(0, baseSel.from)) ||
              !afterDoc.endsWith(baseDoc.slice(baseSel.to))) return;
          const oldText = baseDoc.slice(baseSel.from, baseSel.to);
          const replacement = afterDoc.slice(baseSel.from, end);
          if (replacement === oldText) return;
          view.dispatch({
            changes: { from: baseSel.from, to: end, insert: oldText },
            selection: EditorSelection.cursor(baseSel.from),
            annotations: [Transaction.userEvent.of('sync.external'), Transaction.addToHistory.of(false)],
          });
          cb.onUserSuggestEdits([{ from: baseSel.from, to: baseSel.to, oldText, replacement, docSnapshot: baseDoc }]);
        }, 0);
        return false;
      },
    });

    // Feedback is local to rendered lines. It never dispatches or changes history.
    const resolution = EditorView.updateListener.of(({ view, transactions }) => {
      if (!this.visible || !transactions.some(t => t.isUserEvent('review')) ||
          view.dom.ownerDocument.documentElement.classList.contains('reduce-motion') ||
          view.dom.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const lines = new Set<HTMLElement>();
      for (const tr of transactions) for (const effect of tr.effects) {
        if (!effect.is(transitionSuggestionsEffect) || effect.value.nextStatus === 'pending') continue;
        const accept = effect.value.nextStatus === 'accepted';
        for (const item of effect.value.items) {
          if (lines.size >= 6) return;
          const pos = tr.changes.mapPos(item.from, -1);
          if (pos < view.viewport.from || pos > view.viewport.to) continue;
          const { node } = view.domAtPos(pos);
          const line = (node.nodeType === 1 ? node as HTMLElement : node.parentElement)?.closest<HTMLElement>('.cm-line');
          if (!line || lines.has(line)) continue;
          lines.add(line);
          const ink = accept ? 'rgba(16,165,120,.15)' : 'rgba(127,128,161,.13)';
          line.animate([{backgroundColor: ink, boxShadow: 'inset 3px 0 ' + ink}, {}],
            {duration: 360, easing: 'cubic-bezier(.2,.72,.35,1)'});
        }
      }
    });

    const historySync = EditorView.updateListener.of((upd) => {
      const applied: { id: string; status: 'pending' | 'accepted' | 'rejected' }[] = [];
      for (const tr of upd.transactions) {
        if (!tr.isUserEvent('undo') && !tr.isUserEvent('redo')) continue;
        for (const ef of tr.effects) if (ef.is(transitionSuggestionsEffect)) for (const id of ef.value.ids) applied.push({ id, status: ef.value.nextStatus });
      }
      if (applied.length) cb.onReviewStatusTransitions(applied);
    });

    return [reviewStateField, reviewHistoryInverter, suggestFilter, imeSuggestHandlers, resolution, historySync, this.presentationComp.of(this.createPresentationExtensions())];
  }

  public setPresentationVisible(view: EditorView, visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.syncPresentation(view);
  }
  public syncPresentation(view: EditorView): void {
    view.dispatch({ effects: this.presentationComp.reconfigure(this.createPresentationExtensions()) });
  }
}

export function acceptSingleSuggestion(view: EditorView, id: string): { ok: boolean; error?: string } {
  const item = view.state.field(reviewStateField, false)?.suggestions.find((s) => s.id === id);
  if (!item) return { ok: false, error: 'Suggestion not found' };
  const from = clampPos(item.from, view.state.doc.length), to = clampPos(item.to, view.state.doc.length);
  if (view.state.doc.sliceString(from, to) !== item.oldText) return { ok: false, error: 'Document changed around this suggestion; re-verify before accepting' };
  view.dispatch({
    changes: { from, to, insert: item.replacement },
    effects: [transitionSuggestionsEffect.of({ ids: [id], prevStatus: 'pending', nextStatus: 'accepted', items: [{ ...item, from, to }] })],
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('review.accept')],
    selection: EditorSelection.cursor(from + view.state.toText(item.replacement).length),
  });
  return { ok: true };
}

export function acceptAllSuggestionsAtomic(view: EditorView): { ok: boolean; count: number; ids: string[]; error?: string } {
  const items = (view.state.field(reviewStateField, false)?.suggestions || []).slice().sort((a, b) => a.from - b.from || a.to - b.to);
  if (!items.length) return { ok: true, count: 0, ids: [] };
  const doc = view.state.doc;
  for (let i = 0; i < items.length; i++) {
    const cur = items[i];
    if (cur.from < 0 || cur.to > doc.length || cur.to < cur.from) return { ok: false, count: 0, ids: [], error: 'Invalid suggestion range' };
    if (doc.sliceString(cur.from, cur.to) !== cur.oldText) return { ok: false, count: 0, ids: [], error: 'Source text drifted on at least one suggestion' };
    if (i > 0) {
      const prev = items[i - 1];
      if (cur.from < prev.to || (cur.from === prev.to && cur.from === cur.to && prev.from === prev.to)) {
        return { ok: false, count: 0, ids: [], error: 'Overlapping suggestions detected — review individually' };
      }
    }
  }
  const ids = items.map((s) => s.id);
  view.dispatch({
    changes: items.map((s) => ({ from: s.from, to: s.to, insert: s.replacement })),
    effects: [transitionSuggestionsEffect.of({ ids, prevStatus: 'pending', nextStatus: 'accepted', items })],
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('review.accept')],
  });
  return { ok: true, count: items.length, ids };
}

export function rejectSuggestionsAtomic(view: EditorView, ids?: string[]): { ok: boolean; count: number; ids: string[] } {
  const active = view.state.field(reviewStateField, false)?.suggestions || [];
  const rejectedIds = ids ?? active.map((s) => s.id);
  if (!rejectedIds.length) return { ok: true, count: 0, ids: [] };
  // Detached suggestions have a ledger ID, but no range to restore into the editor.
  const rejected = new Set(rejectedIds);
  const items = active.filter((s) => rejected.has(s.id));
  view.dispatch({
    effects: [transitionSuggestionsEffect.of({ ids: rejectedIds, prevStatus: 'pending', nextStatus: 'rejected', items })],
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('review.reject')],
  });
  return { ok: true, count: rejectedIds.length, ids: rejectedIds };
}
