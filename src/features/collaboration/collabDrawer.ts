import { bridge } from '../../bridge/nativeBridge';
import { type Lang, tr } from '../../ui/i18n';
import { monoIcon } from '../../ui/icons';
import {
  CommentThread,
  ReviewActor,
  SuggestedEdit,
  createTextAnchor,
  escHtml,
  formatRelativeTime,
  makeReviewId,
  resolveSuggestionAnchor,
  resolveTextAnchor,
} from './reviewModel';
import { ReviewStore, sha256HexBytes } from './reviewStore';
import { pickAfterResolveHunkId, pickNextReviewHunkId, sortReviewHunksByOffset } from './hunkDiff';
import type { ActiveCommentMarker, ActiveSuggestionItem, CapturedSuggestChange } from '../../editor/reviewExtension';
import { checkedSourceEdits } from '../../editor/sourceRanges';

export type CollabTab = 'comments' | 'changes' | 'timeline' | 'sync';

export interface CollabDrawerHost {
  getLang: () => Lang;
  getAuthor: () => ReviewActor;
  getDocDir: () => string;
  getDocGen: () => number;
  getDocVersion: () => number;
  canReview?: () => boolean;
  validateReviewSource?: () => Promise<boolean>;
  getMappedSuggestions?: () => readonly ActiveSuggestionItem[];
  getCurrentFilePath: () => string;
  getDocRelPath: () => string;
  getText: () => string;
  isDirty: () => boolean;
  saveBeforeMilestone: () => Promise<boolean>;
  getSelection: () => { from: number; to: number; text: string };
  openPaperTimeline?: () => void;
  getPreferredEngine: () => string;
  jumpToOffset: (from: number, to: number) => void;
  onScopedReview?: (id: string) => void;
  setReviewDecorations: (suggestions: ActiveSuggestionItem[], comments: ActiveCommentMarker[], activeId?: string | null) => void;
  setSuggestingMode: (enabled: boolean) => void;
  isSuggestingMode: () => boolean;
  acceptSuggestion: (id: string) => { ok: boolean; error?: string };
  acceptAllSuggestions: () => { ok: boolean; count: number; ids: string[]; error?: string };
  rejectSuggestions: (ids: string[]) => { ok: boolean; count: number; ids: string[] };
  restoreFileAtomic: (content: string) => void;
  openDiffPreview: (title: string, oldText: string, newText: string, onApply: (merged: string) => void) => void;
  openPdfFile: (pdfPath: string, title: string) => Promise<void>;
  openFullGitModal: () => void;
  openClonedProject: (dir: string) => Promise<void>;
  onCountsChanged: (openComments: number, pendingSuggestions: number) => void;
  showToast: (msg: string) => void;
}

export class CollabDrawerController {
  public readonly store = new ReviewStore();
  private host: CollabDrawerHost;
  private drawerEl: HTMLElement;
  private visible = false;
  private tab: CollabTab = 'comments';
  private commentFilter: 'open' | 'resolved' | 'all' = 'open';
  private activeId: string | null = null;
  private remoteUrlCache = '';
  private remoteBranchCache = '';
  private busyMsg = '';
  private remoteReqSeq = 0;
  private lastTypedSuggestionId: string | null = null;
  private projectLoad?: Promise<void>;

  constructor(container: HTMLElement, host: CollabDrawerHost) {
    this.host = host;
    this.drawerEl = document.createElement('aside');
    this.drawerEl.id = 'collab-drawer';
    this.drawerEl.className = 'side-drawer collab-drawer';
    this.drawerEl.setAttribute('role', 'region');
    this.drawerEl.setAttribute('aria-label', 'Collaboration & Review');
    container.appendChild(this.drawerEl);
  }

  public isVisible(): boolean { return this.visible; }
  public close(): void { this.visible = false; this.drawerEl.classList.remove('visible'); }

  public open(tab?: CollabTab, focusCommentComposer = false): void {
    if (tab) this.tab = tab;
    this.visible = true;
    this.drawerEl.classList.add('visible');
    this.render();
    void this.refreshRemoteInfo();
    if (focusCommentComposer && this.tab === 'comments') {
      window.setTimeout(() => (this.drawerEl.querySelector('#cl-new-comment-input') as HTMLTextAreaElement | null)?.focus(), 40);
    }
  }

  public toggle(tab?: CollabTab): void {
    if (this.visible && (!tab || this.tab === tab)) this.close(); else this.open(tab);
  }

  public async loadForCurrentProject(): Promise<void> {
    const load = this.fetchProject();
    this.projectLoad = load;
    try { await load; }
    finally { if (this.projectLoad === load) this.projectLoad = undefined; }
  }

  public async ready(): Promise<void> {
    while (this.projectLoad) await this.projectLoad;
  }

  private async fetchProject(): Promise<void> {
    this.remoteUrlCache = '';
    this.remoteBranchCache = '';
    this.lastTypedSuggestionId = null;
    this.activeId = null;
    this.store.setDocDir(this.host.getDocDir());
    if (!(await this.store.loadAll()) && this.host.getDocDir()) return;
    this.syncDecorations();
    if (this.visible) this.render();
  }

  public async migrateUntitledToSaved(newDocDir: string, newRelPath: string): Promise<void> {
    const prevThreads = this.store.threads.slice();
    const prevSugs = this.store.suggestions.slice();
    const normRel = newRelPath.replace(/\\/g, '/');
    this.lastTypedSuggestionId = null;
    this.store.setDocDir(newDocDir);
    const generation = this.host.getDocGen();
    const current = () => this.host.getDocGen() === generation && this.store.getDocDir() === newDocDir;
    if (!await this.store.loadAll() || !current()) return;
    if (prevThreads.length) {
      for (const t of prevThreads) { t.anchor = { ...t.anchor, docRelPath: normRel }; this.store.threads.unshift(t); }
      await this.store.saveComments();
      if (!current()) return;
    }
    if (prevSugs.length) {
      for (const s of prevSugs) { s.anchor = { ...s.anchor, docRelPath: normRel }; this.store.suggestions.unshift(s); }
      await this.store.saveSuggestions();
      if (!current()) return;
    }
    this.syncDecorations();
    if (this.visible) this.render();
  }

  public inspectItem(id: string): void {
    this.activeId = id;
    if (this.store.suggestions.some((s) => s.id === id)) this.open('changes');
    else if (this.store.threads.some((t) => t.id === id)) this.open('comments');
    this.syncDecorations();
    if (this.visible) {
      this.render();
      this.scrollActiveCardIntoView();
    }
  }

  public getPendingHunksForCurrentDoc(): { item: SuggestedEdit; id: string; from: number; to: number; line: number; anchored: boolean }[] {
    const docText = this.host.getText();
    const rel = this.host.getDocRelPath();
    const pending = this.store.suggestions.filter((s) => s.status === 'pending' && s.anchor.docRelPath === rel);
    const resolved = pending.map((item) => {
      const r = resolveSuggestionAnchor(docText, item);
      if (r.status === 'anchored') {
        return { item, id: item.id, from: r.from, to: r.to, line: r.line, anchored: true };
      }
      return { item, id: item.id, from: item.anchor.from, to: item.anchor.to, line: item.anchor.lineHint, anchored: false };
    });
    return sortReviewHunksByOffset(resolved);
  }

  public hasPendingHunks(): boolean {
    const rel = this.host.getDocRelPath();
    return this.store.suggestions.some((s) => s.status === 'pending' && (!rel || s.anchor.docRelPath === rel));
  }

  public selectHunk(id: string): void {
    this.activeId = id;
    this.syncDecorations();
  }

  public getActiveHunkId(): string | null {
    return this.activeId;
  }

  private scrollActiveCardIntoView(): void {
    if (!this.visible || !this.activeId) return;
    const card = this.drawerEl.querySelector<HTMLElement>(`.sd-card.tl-review-hunk-active, .sd-card.active`);
    if (!card || typeof card.scrollIntoView !== 'function') return;
    const reduce = typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion');
    card.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }

  public navigateHunk(dir: 1 | -1): { ok: boolean; id?: string; index?: number; total?: number; line?: number } {
    const ordered = this.getPendingHunksForCurrentDoc();
    if (!ordered.length) return { ok: false };
    const nextId = pickNextReviewHunkId(ordered, this.activeId, dir);
    if (!nextId) return { ok: false };
    const idx = ordered.findIndex((h) => h.id === nextId);
    const hit = ordered[idx];
    if (!hit) return { ok: false };
    this.activeId = hit.id;
    if (hit.anchored) this.host.jumpToOffset(hit.from, hit.to);
    this.syncDecorations();
    if (this.visible) {
      if (this.tab !== 'changes') this.tab = 'changes';
      this.render();
      this.scrollActiveCardIntoView();
    }
    return { ok: true, id: hit.id, index: idx + 1, total: ordered.length, line: hit.line };
  }

  public async resolveActiveHunk(decision: 'accept' | 'reject'): Promise<{ ok: boolean; remaining: number }> {
    const generation = this.host.getDocGen();
    const version = this.host.getDocVersion();
    const ordered = this.getPendingHunksForCurrentDoc();
    if (!ordered.length) return { ok: false, remaining: 0 };
    const target = ordered.find((h) => h.id === this.activeId) || ordered[0];
    const en = this.host.getLang() === 'en';
    const nextActiveId = pickAfterResolveHunkId(ordered, target.id);

    if (decision === 'accept') {
      const { oldText, replacement, anchor } = target.item;
      const selected = this.activeId;
      if (!target.anchored || await this.host.validateReviewSource?.() === false || this.host.canReview?.() === false ||
          generation !== this.host.getDocGen() || version !== this.host.getDocVersion() || target.item.status !== 'pending' ||
          selected !== this.activeId || target.item.oldText !== oldText || target.item.replacement !== replacement || target.item.anchor !== anchor ||
          !this.store.suggestions.includes(target.item) ||
          resolveSuggestionAnchor(this.host.getText(), target.item).status !== 'anchored') {
        this.host.showToast(tr(en ? 'en' : 'zh', 'review.suggestionDriftedFromSource'));
        return { ok: false, remaining: ordered.length };
      }
      this.activeId = target.id;
      this.syncDecorations();
      const r = this.host.acceptSuggestion(target.id);
      if (!r.ok) {
        this.host.showToast(r.error || (tr(en ? 'en' : 'zh', 'review.sourceTextChanged')));
        return { ok: false, remaining: ordered.length };
      }
      this.activeId = nextActiveId;
      await this.finishSuggestionTransition([target.id], 'accepted');
    } else {
      this.host.rejectSuggestions([target.id]);
      this.activeId = nextActiveId;
      await this.finishSuggestionTransition([target.id], 'rejected');
    }

    if (generation !== this.host.getDocGen()) return { ok: true, remaining: 0 };
    const after = this.getPendingHunksForCurrentDoc();
    if (nextActiveId) {
      const nextHit = after.find((h) => h.id === nextActiveId);
      if (nextHit?.anchored) this.host.jumpToOffset(nextHit.from, nextHit.to);
      this.syncDecorations();
      if (this.visible) {
        this.render();
        this.scrollActiveCardIntoView();
      }
    }
    if (after.length === 0) {
      this.host.showToast(
        decision === 'accept'
          ? (tr(en ? 'en' : 'zh', 'review.allPendingEditsReviewed'))
          : (tr(en ? 'en' : 'zh', 'review.allPendingEditsReviewed2')),
      );
    } else if (!this.visible) {
      this.host.showToast(
        decision === 'accept'
          ? (tr(en ? 'en' : 'zh', 'review.acceptedEditLeftCtrl', { count: after.length }))
          : (tr(en ? 'en' : 'zh', 'review.rejectedEditLeft', { count: after.length })),
      );
    }
    return { ok: true, remaining: after.length };
  }

  private async persistSuggestions(rollbackIds?: string[]): Promise<{ ok: boolean; error?: string }> {
    if (!this.host.getDocDir()) return { ok: true };
    const generation = this.host.getDocGen();
    const saved = await this.store.saveSuggestions();
    if (generation !== this.host.getDocGen()) return { ok: false, error: tr(this.host.getLang(), 'review.sourceTextChanged') };
    if (!saved.ok) {
      if (rollbackIds) {
        const drop = new Set(rollbackIds);
        this.store.suggestions = this.store.suggestions.filter((s) => !drop.has(s.id));
        this.lastTypedSuggestionId = null;
      }
      this.host.showToast(saved.error || (tr(this.host.getLang(), 'review.failedSavingSuggestions')));
    }
    return saved;
  }

  public async addAuthorSuggestedEdits(edits: CapturedSuggestChange[]): Promise<void> {
    if (!edits.length) return;
    const docText = this.host.getText();
    if (edits.some(e => e.docSnapshot !== docText) || checkedSourceEdits(docText, edits)?.length !== edits.length) return;
    if (edits.some(e => e.oldText.length > 262144 || e.replacement.length > 262144)) {
      this.host.showToast(tr(this.host.getLang(), 'review.suggestedEditExceedsMax'));
      return;
    }
    const rel = this.host.getDocRelPath();
    const now = new Date().toISOString();
    const actor = this.host.getAuthor();
    const en = this.host.getLang() === 'en';

    // Coalesce consecutive pure insertions by the same author during active typing
    if (edits.length === 1 && edits[0].from === edits[0].to && !edits[0].oldText && edits[0].replacement && this.lastTypedSuggestionId) {
      const e = edits[0];
      const existing = this.store.suggestions.find(
        (s) => s.id === this.lastTypedSuggestionId && s.status === 'pending' && s.source === 'author'
          && s.actor.id === actor.id && s.anchor.docRelPath === rel && !s.oldText
          && s.anchor.from === e.from && s.anchor.to === e.to
      );
      if (existing) {
        if (existing.replacement.length + e.replacement.length > 262144) {
          this.host.showToast(tr(en ? 'en' : 'zh', 'review.suggestedEditExceedsMax'));
          return;
        }
        existing.replacement += e.replacement;
        existing.updatedAt = now;
        this.activeId = existing.id;
        await this.persistSuggestions();
        this.syncDecorations();
        if (this.visible) this.render();
        return;
      }
    }

    this.lastTypedSuggestionId = null;
    const addedIds: string[] = [];
    for (const e of edits) {
      const item: SuggestedEdit = {
        id: makeReviewId('chg'), source: 'author', actor, at: now, updatedAt: now,
        anchor: createTextAnchor(docText, e.from, e.to, rel), oldText: e.oldText, replacement: e.replacement, status: 'pending',
      };
      this.store.suggestions.unshift(item);
      addedIds.push(item.id);
      this.activeId = item.id;
      if (edits.length === 1 && e.from === e.to && !e.oldText) this.lastTypedSuggestionId = item.id;
    }
    if (!(await this.persistSuggestions(addedIds)).ok) return;
    this.syncDecorations();
    if (this.visible) this.render();
  }

  public async addBatchSuggestions(
    items: { from: number; to: number; oldText: string; replacement: string; note?: string }[],
    source: SuggestedEdit['source'],
    actor: ReviewActor,
    opts?: { presentation?: 'auto' | 'quiet' },
  ): Promise<{ ok: boolean; count: number; ids?: string[]; error?: string }> {
    const docText = this.host.getText();
    const rel = this.host.getDocRelPath();
    const generation = this.host.getDocGen();
    if (this.host.canReview?.() === false || this.store.getDocDir() !== this.host.getDocDir() ||
        !items.length || items.some(i => typeof i.oldText !== 'string') || checkedSourceEdits(docText, items)?.length !== items.length) {
      return { ok: false, count: 0, error: tr(this.host.getLang(), 'review.sourceTextChanged') };
    }
    const now = new Date().toISOString();
    this.lastTypedSuggestionId = null;
    const created: SuggestedEdit[] = [];
    for (const it of items) {
      if (it.oldText.length > 262144 || it.replacement.length > 262144)
        return { ok: false, count: 0, error: tr(this.host.getLang(), 'review.suggestedEditExceedsMax') };
      created.push({
        id: makeReviewId('chg'), source, actor, at: now, updatedAt: now,
        anchor: createTextAnchor(docText, it.from, it.to, rel), oldText: it.oldText, replacement: it.replacement, note: it.note, status: 'pending',
      });
    }
    const createdIds = created.map((c) => c.id);
    for (let i = created.length - 1; i >= 0; i--) this.store.suggestions.unshift(created[i]);
    const saved = await this.persistSuggestions(createdIds);
    if (!saved.ok) return { ok: false, count: 0, error: saved.error };
    if (generation !== this.host.getDocGen() || rel !== this.host.getDocRelPath())
      return { ok: false, count: 0, error: tr(this.host.getLang(), 'review.sourceTextChanged') };
    this.syncDecorations();
    if (opts?.presentation === 'quiet') {
      if (this.visible) this.render();
    } else if (source === 'agent' && created[0] && created.length <= 8 && this.host.onScopedReview) {
      this.close();
      this.host.onScopedReview(created[0].id);
    } else {
      this.open('changes');
    }
    return { ok: true, count: created.length, ids: createdIds };
  }

  public syncStatusTransitions(transitions: { id: string; status: 'pending' | 'accepted' | 'rejected' }[]): void {
    void this.persistStatusTransitions(transitions);
  }

  // Only a local review transaction or its inverse is allowed to update the
  // context of a neighbouring, previously verified edit. Never infer this map
  // from a search for the old text elsewhere in the document.
  private captureMappedAnchors(): void {
    const mapped = this.host.getMappedSuggestions?.();
    if (!mapped?.length) return;
    const byId = new Map(mapped.map(m => [m.id, m]));
    const rel = this.host.getDocRelPath(), doc = this.host.getText();
    for (const item of this.store.suggestions) {
      const m = byId.get(item.id);
      if (!m || item.status !== 'pending' || item.anchor.docRelPath !== rel || m.oldText !== item.oldText ||
          m.replacement !== item.replacement || m.from < 0 || m.to < m.from || m.to > doc.length ||
          doc.slice(m.from, m.to) !== item.oldText) continue;
      item.anchor = createTextAnchor(doc, m.from, m.to, rel);
    }
  }

  public async persistStatusTransitions(
    transitions: { id: string; status: 'pending' | 'accepted' | 'rejected' }[],
  ): Promise<{ ok: boolean; error?: string }> {
    if (!transitions.length) return { ok: true };
    let dirty = false;
    const now = new Date().toISOString();
    for (const tr of transitions) {
      const s = this.store.suggestions.find((x) => x.id === tr.id);
      if (s && s.status !== tr.status) { s.status = tr.status; s.updatedAt = now; dirty = true; }
    }
    if (!dirty) return { ok: true };
    this.captureMappedAnchors();
    this.syncDecorations();
    this.emitCounts();
    if (this.visible) this.render();
    return this.persistSuggestions();
  }

  private async finishSuggestionTransition(ids: string[], status: 'accepted' | 'rejected'): Promise<boolean> {
    const suggestions = this.store.suggestions;
    const selected = new Set(ids);
    const now = new Date().toISOString();
    for (const item of suggestions) {
      if (selected.has(item.id)) { item.status = status; item.updatedAt = now; }
    }
    if (status === 'accepted') this.captureMappedAnchors();
    this.lastTypedSuggestionId = null;
    this.syncDecorations();
    this.render();

    const docGen = this.host.getDocGen();
    const saved = await this.persistSuggestions();
    if (docGen === this.host.getDocGen() && suggestions !== this.store.suggestions) {
      this.syncDecorations();
      if (this.visible) this.render();
    }
    return saved.ok;
  }

  public syncDecorations(): number {
    const docText = this.host.getText();
    const rel = this.host.getDocRelPath();
    const activeSug: ActiveSuggestionItem[] = [];
    const activeCmt: ActiveCommentMarker[] = [];

    for (const s of this.store.suggestions) {
      if (s.status !== 'pending' || s.anchor.docRelPath !== rel) continue;
      const r = resolveSuggestionAnchor(docText, s);
      if (r.status === 'anchored') {
        activeSug.push({ id: s.id, from: r.from, to: r.to, oldText: s.oldText, replacement: s.replacement, source: s.source, author: s.actor.display, note: s.note });
      }
    }
    for (const t of this.store.threads) {
      if (t.anchor.docRelPath !== rel) continue;
      const r = resolveTextAnchor(docText, t.anchor);
      if (r.status === 'anchored') {
        activeCmt.push({ id: t.id, from: r.from, to: r.to, resolved: t.resolved, author: t.actor.display, count: 1 + t.replies.length });
      }
    }
    this.host.setReviewDecorations(activeSug, activeCmt, this.activeId);
    this.emitCounts();
    return activeSug.length;
  }

  private emitCounts(): void {
    const rel = this.host.getDocRelPath();
    const openC = this.store.threads.filter((t) => !t.resolved && (!rel || t.anchor.docRelPath === rel)).length;
    const pendS = this.store.suggestions.filter((s) => s.status === 'pending' && (!rel || s.anchor.docRelPath === rel)).length;
    this.host.onCountsChanged(openC, pendS);
  }

  private async refreshRemoteInfo(): Promise<void> {
    const dir = this.host.getDocDir();
    const seq = ++this.remoteReqSeq;
    if (!bridge.isNative || !dir) { this.remoteUrlCache = ''; this.remoteBranchCache = ''; return; }
    const [rem, br] = await Promise.all([
      bridge.invoke<{ ok: boolean; stdout: string }>('git.run', { workDir: dir, args: ['remote', 'get-url', 'origin'] }).catch(() => null),
      bridge.invoke<{ ok: boolean; stdout: string }>('git.run', { workDir: dir, args: ['rev-parse', '--abbrev-ref', 'HEAD'] }).catch(() => null),
    ]);
    if (seq !== this.remoteReqSeq || dir !== this.host.getDocDir()) return;
    this.remoteUrlCache = rem?.ok ? rem.stdout.trim() : '';
    this.remoteBranchCache = br?.ok ? br.stdout.trim() : '';
    if (this.visible && this.tab === 'sync') this.render();
  }

  public render(): void {
    const en = this.host.getLang() === 'en';
    const rel = this.host.getDocRelPath();
    const docText = this.host.getText();
    const openC = this.store.threads.filter((t) => !t.resolved && t.anchor.docRelPath === rel).length;
    const pendS = this.store.suggestions.filter((s) => s.status === 'pending' && s.anchor.docRelPath === rel).length;
    const tabs: { id: CollabTab; label: string; count?: number }[] = [
      { id: 'comments', label: tr(en ? 'en' : 'zh', 'review.comments'), count: openC },
      { id: 'changes', label: tr(en ? 'en' : 'zh', 'review.changes'), count: pendS },
      { id: 'timeline', label: tr(en ? 'en' : 'zh', 'review.history'), count: this.store.milestones.length },
      { id: 'sync', label: tr(en ? 'en' : 'zh', 'review.sync') },
    ];

    this.drawerEl.innerHTML = `
      <header class="sd-head">
        <div class="sd-title">${tr(en ? 'en' : 'zh', 'agent.review')}</div>
        <button type="button" class="tb-btn icon-only" id="cl-close" aria-label="${tr(en ? 'en' : 'zh', 'diagClose')}">${monoIcon('close')}</button>
      </header>
      <div class="sd-tabs" role="tablist">
        ${tabs.map((t) => `<button type="button" class="sd-tab${this.tab === t.id ? ' active' : ''}" data-tab="${t.id}" role="tab" aria-selected="${this.tab === t.id}"><span>${t.label}</span>${t.count ? `<span class="sd-count">${t.count}</span>` : ''}</button>`).join('')}
      </div>
      ${this.busyMsg ? `<div class="sd-busy-bar">${escHtml(this.busyMsg)}</div>` : ''}
      <div class="sd-body" id="cl-body"></div>`;

    this.drawerEl.querySelector('#cl-close')!.addEventListener('click', () => this.close());
    this.drawerEl.querySelectorAll<HTMLButtonElement>('.sd-tab').forEach((b) =>
      b.addEventListener('click', () => { this.tab = b.dataset.tab as CollabTab; this.render(); if (this.tab === 'sync') void this.refreshRemoteInfo(); })
    );

    const body = this.drawerEl.querySelector('#cl-body') as HTMLElement;
    if (this.tab === 'comments') this.renderCommentsTab(body, en, rel, docText);
    else if (this.tab === 'changes') this.renderChangesTab(body, en, rel, docText);
    else if (this.tab === 'timeline') this.renderTimelineTab(body, en, rel);
    else this.renderSyncTab(body, en, rel);
  }

  private renderCommentsTab(body: HTMLElement, en: boolean, rel: string, docText: string): void {
    const sel = this.host.getSelection();
    const snippet = sel.text.trim().slice(0, 68) || (tr(en ? 'en' : 'zh', 'review.currentCursorLine'));
    const list = this.store.threads.filter((t) => (!rel || t.anchor.docRelPath === rel)
      && (this.commentFilter === 'all' || (this.commentFilter === 'open' ? !t.resolved : t.resolved)));
    const lang = en ? 'en' : 'zh';

    body.innerHTML = `
      <div class="sd-composer">
        <div class="sd-anchor-quote">${escHtml(snippet)}</div>
        <textarea id="cl-new-comment-input" class="sd-textarea" rows="2" placeholder="${tr(en ? 'en' : 'zh', 'review.addComment')}"></textarea>
        <div class="sd-composer-foot">
          <div class="sd-filter-pills">
            ${(['open', 'resolved', 'all'] as const).map((f) => `<button type="button" class="sd-pill${this.commentFilter === f ? ' active' : ''}" data-cf="${f}">${f === 'open' ? (tr(en ? 'en' : 'zh', 'review.open')) : f === 'resolved' ? (tr(en ? 'en' : 'zh', 'review.resolved')) : (tr(en ? 'en' : 'zh', 'beamer.all'))}</button>`).join('')}
          </div>
          <button type="button" class="btn-primary sd-btn-sm" id="cl-post-comment">${tr(en ? 'en' : 'zh', 'review.comment')}</button>
        </div>
      </div>
      <div class="sd-list" id="cl-thread-list">
        ${!list.length ? `<div class="sd-empty">${tr(en ? 'en' : 'zh', 'review.noComments')}</div>` : list.map((t) => {
          const safeId = escHtml(t.id);
          const res = resolveTextAnchor(docText, t.anchor);
          const ln = res.status === 'anchored' ? res.line : t.anchor.lineHint;
          return `<article class="sd-card${this.activeId === t.id ? ' active' : ''}${t.resolved ? ' is-resolved' : ''}" data-tid="${safeId}">
            <div class="sd-card-top"><span class="sd-author">${escHtml(t.actor.display)}</span><span class="sd-meta">${tr(en ? 'en' : 'zh', 'review.l', { ln })} · ${escHtml(formatRelativeTime(t.at, lang))}</span></div>
            ${t.anchor.quote ? `<div class="sd-quote-chip">${escHtml(t.anchor.quote.slice(0, 76))}</div>` : ''}
            <div class="sd-card-body">${escHtml(t.body)}</div>
            ${t.replies.length ? `<div class="sd-replies">${t.replies.map((r) => `<div class="sd-reply"><div class="sd-card-top"><span class="sd-author">${escHtml(r.actor.display)}</span><span class="sd-meta">${escHtml(formatRelativeTime(r.at, lang))}</span></div><div class="sd-card-body">${escHtml(r.body)}</div></div>`).join('')}</div>` : ''}
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-act="jump" data-tid="${safeId}">${tr(en ? 'en' : 'zh', 'peekJump')}</button>
              <button type="button" class="sd-link-btn" data-act="reply" data-tid="${safeId}">${tr(en ? 'en' : 'zh', 'review.reply')}</button>
              <button type="button" class="sd-link-btn" data-act="toggle" data-tid="${safeId}">${t.resolved ? (tr(en ? 'en' : 'zh', 'review.reopen')) : (tr(en ? 'en' : 'zh', 'review.resolve'))}</button>
            </div>
            <div class="sd-reply-box" style="display:none"><input class="sd-input sd-reply-in" placeholder="${tr(en ? 'en' : 'zh', 'review.reply2')}" /></div>
          </article>`;
        }).join('')}
      </div>`;

    const postComment = async () => {
      const text = (body.querySelector('#cl-new-comment-input') as HTMLTextAreaElement).value.trim();
      if (!text) return;
      if (!this.host.getDocDir()) { this.host.showToast(tr(en ? 'en' : 'zh', 'review.saveTheDocumentFirst')); return; }
      const curSel = this.host.getSelection();
      const now = new Date().toISOString();
      const th: CommentThread = { id: makeReviewId('cmt'), anchor: createTextAnchor(this.host.getText(), curSel.from, curSel.to, rel), actor: this.host.getAuthor(), at: now, updatedAt: now, body: text, resolved: false, replies: [] };
      this.store.threads.unshift(th);
      const saved = await this.store.saveComments();
      if (!saved.ok) { this.store.threads = this.store.threads.filter((x) => x.id !== th.id); this.host.showToast(saved.error || (tr(en ? 'en' : 'zh', 'review.failedSavingComment'))); return; }
      this.activeId = th.id;
      this.syncDecorations();
      this.render();
    };

    body.querySelector('#cl-post-comment')!.addEventListener('click', () => void postComment());
    body.querySelector('#cl-new-comment-input')!.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if ((ke.ctrlKey || ke.metaKey) && ke.key === 'Enter') { ke.preventDefault(); void postComment(); }
    });
    body.querySelectorAll<HTMLButtonElement>('[data-cf]').forEach((b) =>
      b.addEventListener('click', () => { this.commentFilter = b.dataset.cf as 'open' | 'resolved' | 'all'; this.render(); })
    );
    body.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      const th = this.store.threads.find((x) => x.id === b.dataset.tid);
      if (!th) return;
      if (b.dataset.act === 'jump') {
        this.activeId = th.id;
        const r = resolveTextAnchor(this.host.getText(), th.anchor);
        if (r.status === 'anchored') this.host.jumpToOffset(r.from, r.to);
        this.syncDecorations(); this.render();
      } else if (b.dataset.act === 'toggle') {
        const prev = th.resolved; th.resolved = !prev; th.updatedAt = new Date().toISOString();
        const saved = await this.store.saveComments();
        if (!saved.ok) { th.resolved = prev; this.host.showToast(saved.error || (tr(en ? 'en' : 'zh', 'review.failedSavingCommentUpdate'))); return; }
        this.syncDecorations(); this.render();
      } else if (b.dataset.act === 'reply') {
        const card = b.closest('.sd-card');
        const box = card?.querySelector('.sd-reply-box') as HTMLElement | null;
        const inp = card?.querySelector('.sd-reply-in') as HTMLInputElement | null;
        if (!box || !inp) return;
        box.style.display = box.style.display === 'none' ? 'block' : 'none';
        if (box.style.display === 'block') {
          inp.focus();
          inp.onkeydown = async (kev) => {
            if (kev.key !== 'Enter' || !inp.value.trim()) return;
            const rep = { id: makeReviewId('rep'), actor: this.host.getAuthor(), at: new Date().toISOString(), body: inp.value.trim() };
            th.replies.push(rep); th.updatedAt = rep.at;
            const saved = await this.store.saveComments();
            if (!saved.ok) { th.replies.pop(); this.host.showToast(saved.error || (tr(en ? 'en' : 'zh', 'review.failedSavingReply'))); return; }
            this.render();
          };
        }
      }
    }));
  }

  private renderChangesTab(body: HTMLElement, en: boolean, rel: string, docText: string): void {
    const ordered = this.getPendingHunksForCurrentDoc();
    const generation = this.host.getDocGen();
    const current = () => generation === this.host.getDocGen() && rel === this.host.getDocRelPath();
    const pending = ordered.map((o) => o.item);
    const shown = new Map(pending.map(item => [item, { oldText: item.oldText, replacement: item.replacement, anchor: item.anchor }]));
    const unchanged = (item: SuggestedEdit) => {
      const original = shown.get(item);
      return original && original.oldText === item.oldText && original.replacement === item.replacement && original.anchor === item.anchor;
    };
    const activeIdx = this.activeId ? ordered.findIndex((o) => o.id === this.activeId) : -1;
    const srcLabel = (src: SuggestedEdit['source']) =>
      src === 'agent' ? (tr(en ? 'en' : 'zh', 'review.agent')) : src === 'external' || src === 'git' ? (tr(en ? 'en' : 'zh', 'review.external')) : (tr(en ? 'en' : 'zh', 'review.suggestion'));

    body.innerHTML = `
      <div class="sd-toolbar-card">
        <label class="sd-switch-row"><span>${tr(en ? 'en' : 'zh', 'review.suggestingMode')}</span><input type="checkbox" id="cl-suggest-toggle" ${this.host.isSuggestingMode() ? 'checked' : ''} /></label>
        ${pending.length ? `<div class="sd-hunk-nav">
          <span class="sd-hunk-nav-pos">${activeIdx >= 0 ? `${activeIdx + 1} / ${pending.length}` : `${pending.length}`}</span>
          <div class="sd-hunk-nav-btns">
            <button type="button" class="sd-link-btn" id="cl-hunk-prev" title="${tr(en ? 'en' : 'zh', 'review.previousEditAlt')}">‹</button>
            <button type="button" class="sd-link-btn" id="cl-hunk-next" title="${tr(en ? 'en' : 'zh', 'review.nextEditAlt')}">›</button>
          </div>
        </div>
        <div class="sd-bulk-row">
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-reject-all">${tr(en ? 'en' : 'zh', 'review.rejectAll')}</button>
          <button type="button" class="btn-primary sd-btn-sm" id="cl-accept-all">${tr(en ? 'en' : 'zh', 'review.acceptAll', { count: pending.length })}</button>
        </div>` : ''}
      </div>
      <div class="sd-list">
        ${!pending.length ? `<div class="sd-empty">${tr(en ? 'en' : 'zh', 'review.noPendingEdits')}</div>` : ordered.map(({ item: s, anchored, line }) => {
          const safeId = escHtml(s.id);
          const loc = anchored ? (tr(en ? 'en' : 'zh', 'review.l2', { line })) : (tr(en ? 'en' : 'zh', 'review.driftedL', { lineHint: s.anchor.lineHint }));
          const isAct = this.activeId === s.id;
          return `<article class="sd-card${isAct ? ' active tl-review-hunk-active' : ''}" data-sid="${safeId}">
            <div class="sd-card-top"><span class="sd-source-tag src-${escHtml(s.source)}">${srcLabel(s.source)} · ${escHtml(s.actor.display)}</span><span class="sd-meta">${escHtml(loc)}</span></div>
            ${s.note ? `<div class="sd-change-note">${escHtml(s.note)}</div>` : ''}
            <div class="sd-diff-mini">${s.oldText ? `<div class="sd-diff-del">− ${escHtml(s.oldText.slice(0, 140))}</div>` : ''}${s.replacement ? `<div class="sd-diff-ins">+ ${escHtml(s.replacement.slice(0, 140))}</div>` : ''}</div>
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-cact="jump" data-sid="${safeId}">${tr(en ? 'en' : 'zh', 'peekJump')}</button>
              <button type="button" class="sd-link-btn" data-cact="reject" data-sid="${safeId}">${tr(en ? 'en' : 'zh', 'review.reject')}</button>
              <button type="button" class="sd-link-btn is-accept" data-cact="accept" data-sid="${safeId}">${tr(en ? 'en' : 'zh', 'review.accept')}</button>
            </div>
          </article>`;
        }).join('')}
      </div>`;

    body.querySelector('#cl-hunk-prev')?.addEventListener('click', () => { this.navigateHunk(-1); });
    body.querySelector('#cl-hunk-next')?.addEventListener('click', () => { this.navigateHunk(1); });

    body.querySelector('#cl-suggest-toggle')!.addEventListener('change', (ev) => {
      const on = (ev.target as HTMLInputElement).checked;
      this.lastTypedSuggestionId = null;
      this.host.setSuggestingMode(on);
      this.host.showToast(on ? (tr(en ? 'en' : 'zh', 'review.suggestingModeOnEdits')) : (tr(en ? 'en' : 'zh', 'review.directEditingModeRestored')));
    });

    const bulkApply = async (accept: boolean) => {
      if (accept && await this.host.validateReviewSource?.() === false) {
        this.host.showToast(tr(this.host.getLang(), 'review.sourceTextChanged'));
        return;
      }
      const ids = pending.filter((s) => s.status === 'pending').map((s) => s.id);
      const live = this.getPendingHunksForCurrentDoc();
      if (!current() || live.length !== pending.length || !live.every((h, i) => h.item === pending[i] && unchanged(h.item)) ||
          (accept && (this.host.canReview?.() === false || this.syncDecorations() !== ids.length))) {
        this.host.showToast(tr(en ? 'en' : 'zh', 'review.someSuggestionsNoLonger'));
        return;
      }
      const r = accept ? this.host.acceptAllSuggestions() : this.host.rejectSuggestions(ids);
      if (!r.ok) { this.host.showToast((r as { error?: string }).error || (tr(en ? 'en' : 'zh', 'review.couldNotAcceptAll'))); return; }
      if (!r.count) return;
      if (await this.finishSuggestionTransition(r.ids, accept ? 'accepted' : 'rejected')) {
        this.host.showToast(accept ? (tr(en ? 'en' : 'zh', 'review.acceptedEditSCtrl', { count: r.count })) : (tr(en ? 'en' : 'zh', 'review.rejectedEditS', { count: r.count })));
      }
    };
    body.querySelector('#cl-accept-all')?.addEventListener('click', () => void bulkApply(true));
    body.querySelector('#cl-reject-all')?.addEventListener('click', () => void bulkApply(false));

    body.querySelectorAll<HTMLButtonElement>('[data-cact]').forEach((b) => b.addEventListener('click', async () => {
      const item = this.store.suggestions.find((x) => x.id === b.dataset.sid && x.status === 'pending');
      if (!current() || !item || !pending.includes(item) || item.anchor.docRelPath !== rel) return;
      if (b.dataset.cact === 'jump') {
        this.activeId = item.id;
        const r = resolveSuggestionAnchor(this.host.getText(), item);
        if (r.status === 'anchored') this.host.jumpToOffset(r.from, r.to);
        this.syncDecorations(); this.render();
      } else if (b.dataset.cact === 'accept') {
        if (await this.host.validateReviewSource?.() === false || !current() || this.host.canReview?.() === false ||
            item.status !== 'pending' || !this.store.suggestions.includes(item) || !unchanged(item) ||
            resolveSuggestionAnchor(this.host.getText(), item).status !== 'anchored') {
          this.host.showToast(tr(en ? 'en' : 'zh', 'review.suggestionDriftedFromSource'));
          return;
        }
        this.syncDecorations();
        const r = this.host.acceptSuggestion(item.id);
        if (!r.ok) { this.host.showToast(r.error || (tr(en ? 'en' : 'zh', 'review.sourceTextChanged'))); return; }
        await this.finishSuggestionTransition([item.id], 'accepted');
      } else if (b.dataset.cact === 'reject') {
        this.host.rejectSuggestions([item.id]);
        await this.finishSuggestionTransition([item.id], 'rejected');
      }
    }));
  }

  private renderTimelineTab(body: HTMLElement, en: boolean, rel: string): void {
    const lang = en ? 'en' : 'zh';
    body.innerHTML = `
      <div class="sd-composer"><div class="sd-row-inline">
        <input id="cl-ms-name" class="sd-input" placeholder="${tr(en ? 'en' : 'zh', 'review.snapshotName')}" />
        <button type="button" class="btn-primary sd-btn-sm" id="cl-ms-save">${tr(en ? 'en' : 'zh', 'menuSave')}</button>
      </div></div>
      <div class="sd-list">
        ${!this.store.milestones.length ? `<div class="sd-empty">${tr(en ? 'en' : 'zh', 'review.noSnapshots')}</div>` : this.store.milestones.map((ms) => {
          const safeId = escHtml(ms.id);
          return `<article class="sd-card sd-milestone-card" data-msid="${safeId}">
            <div class="sd-card-top"><span class="sd-author">${escHtml(ms.name)}</span><span class="sd-meta">${escHtml(formatRelativeTime(ms.at, lang))}</span></div>
            <div class="sd-meta">${escHtml(ms.actor.display)} · ${ms.files.length} ${tr(en ? 'en' : 'zh', 'review.files')}</div>
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-mact="diff" data-msid="${safeId}">${tr(en ? 'en' : 'zh', 'review.diff')}</button>
              <button type="button" class="sd-link-btn" data-mact="restore" data-msid="${safeId}">${tr(en ? 'en' : 'zh', 'review.restore')}</button>
              <button type="button" class="sd-link-btn is-accept" data-mact="latexdiff" data-msid="${safeId}">${tr(en ? 'en' : 'zh', 'review.diffPdf')}</button>
            </div>
          </article>`;
        }).join('')}
      </div>`;

    if (this.host.openPaperTimeline) {
      const history = document.createElement('button');
      history.type = 'button';
      history.className = 'btn-subtle';
      history.textContent = tr(lang, 'timeline.open');
      history.onclick = () => { this.close(); this.host.openPaperTimeline?.(); };
      body.prepend(history);
    }

    const doSave = async () => {
      const generation = this.host.getDocGen();
      const msName = (body.querySelector('#cl-ms-name') as HTMLInputElement).value.trim();
      if (this.host.isDirty() && !(await this.host.saveBeforeMilestone())) {
        this.host.showToast(tr(en ? 'en' : 'zh', 'review.saveYourCurrentFile'));
        return;
      }
      if (generation !== this.host.getDocGen() || rel !== this.host.getDocRelPath() || this.host.isDirty()) return;
      this.busyMsg = tr(en ? 'en' : 'zh', 'review.savingProjectMilestone');
      this.render();
      const r = await this.store.createMilestone(rel || 'main.tex', msName, this.host.getAuthor());
      this.busyMsg = '';
      if (!r.ok) this.host.showToast(r.error || (tr(en ? 'en' : 'zh', 'review.failedSavingMilestone')));
      else {
        const skip = r.skippedCount ? (tr(en ? 'en' : 'zh', 'review.oversizedSkipped', { skippedCount: r.skippedCount })) : '';
        this.host.showToast(tr(en ? 'en' : 'zh', 'review.savedMilestone', { name: r.milestone!.name, skip }));
      }
      this.render();
    };
    body.querySelector('#cl-ms-save')!.addEventListener('click', () => void doSave());
    body.querySelector('#cl-ms-name')!.addEventListener('keydown', (ev) => { if ((ev as KeyboardEvent).key === 'Enter') void doSave(); });

    body.querySelectorAll<HTMLButtonElement>('[data-mact]').forEach((b) => b.addEventListener('click', async () => {
      const ms = this.store.milestones.find((x) => x.id === b.dataset.msid);
      if (!ms) return;
      const act = b.dataset.mact!;
      const expGen = this.host.getDocGen(), expVer = this.host.getDocVersion(), expPath = this.host.getCurrentFilePath(), expRel = this.host.getDocRelPath();
      const loaded = await this.store.loadMilestoneFiles(ms);
      if (!loaded.ok) { this.host.showToast(loaded.error || (tr(en ? 'en' : 'zh', 'review.milestoneObjectsIncomplete'))); return; }
      if (this.host.getDocGen() !== expGen || this.host.getCurrentFilePath() !== expPath) return;

      if (act === 'diff' || act === 'restore') {
        const match = loaded.files.find((f) => f.relPath === expRel);
        if (!match) { this.host.showToast(tr(en ? 'en' : 'zh', 'review.activeFileWasNot')); return; }
        let bytes: Uint8Array;
        try { bytes = Uint8Array.from(atob(match.bytesBase64), (c) => c.charCodeAt(0)); }
        catch { this.host.showToast(tr(en ? 'en' : 'zh', 'review.corruptSnapshotData')); return; }
        if ((await sha256HexBytes(bytes)) !== match.sha256) {
          this.host.showToast(tr(en ? 'en' : 'zh', 'review.snapshotIntegrityCheckFailed'));
          return;
        }
        const unchanged = () => this.host.getDocGen() === expGen && this.host.getCurrentFilePath() === expPath && this.host.getDocVersion() === expVer;
        if (!unchanged()) { this.host.showToast(tr(en ? 'en' : 'zh', 'review.documentChangedWhileLoading')); return; }
        let decoded: string;
        try {
          decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          if (decoded.includes('\0')) throw new Error();
        } catch {
          this.host.showToast(tr(lang, 'review.corruptSnapshotData'));
          return;
        }
        if (act === 'restore') {
          if (await this.host.validateReviewSource?.() === false || !unchanged()) {
            this.host.showToast(tr(lang, 'review.documentChangedWhileLoading'));
            return;
          }
          this.host.restoreFileAtomic(decoded);
          this.host.showToast(tr(en ? 'en' : 'zh', 'review.restoredCtrlZTo', { name: ms.name }));
        } else {
          this.host.openDiffPreview(ms.name, decoded, this.host.getText(), async (merged) => {
            if (unchanged() && await this.host.validateReviewSource?.() !== false && unchanged()) this.host.restoreFileAtomic(merged);
            else this.host.showToast(tr(en ? 'en' : 'zh', 'review.documentEditedWhileDiff'));
          });
        }
      } else if (act === 'latexdiff') {
        if (this.host.isDirty() && !(await this.host.saveBeforeMilestone())) return;
        this.busyMsg = tr(en ? 'en' : 'zh', 'review.buildingRedBlueLatexdiff');
        this.render();
        const curRes = await this.store.loadCurrentProjectFiles();
        if (!curRes.ok) { this.busyMsg = ''; this.render(); this.host.showToast(curRes.error || (tr(en ? 'en' : 'zh', 'review.couldNotReadCurrent'))); return; }
        const res = await bridge.invoke<{ ok: boolean; pdfPath?: string; error?: string }>('collab.snapshotLatexdiff', {
          workDir: this.host.getDocDir(), rootRelPath: expRel || ms.rootRelPath, oldFiles: loaded.files, newFiles: curRes.files, engine: this.host.getPreferredEngine(),
        }).catch((e) => ({ ok: false, error: String(e) } as { ok: boolean; pdfPath?: string; error?: string }));
        this.busyMsg = ''; this.render();
        if (res.ok && res.pdfPath) await this.host.openPdfFile(res.pdfPath, `diff_${ms.name}.pdf`);
        else this.host.showToast(res.error || (tr(en ? 'en' : 'zh', 'review.latexdiffFailed')));
      }
    }));
  }

  private renderSyncTab(body: HTMLElement, en: boolean, rel: string): void {
    const isOverleaf = /overleaf\.com/i.test(this.remoteUrlCache);
    body.innerHTML = `
      <section class="sd-section">
        <div class="sd-section-title">${tr(en ? 'en' : 'zh', 'review.gitSync')}</div>
        ${this.remoteUrlCache ? `<div class="sd-info-card">
          <div class="sd-info-url">${escHtml(this.remoteUrlCache)}</div>
          <div class="sd-meta">${tr(en ? 'en' : 'zh', 'review.branch')}${escHtml(this.remoteBranchCache || 'main')}</div>
          ${isOverleaf ? `<div class="sd-note-warn">${tr(en ? 'en' : 'zh', 'review.overleafGitSupportsA')}</div>` : ''}
          <div class="sd-bulk-row" style="margin-top:8px">
            <button type="button" class="btn-subtle sd-btn-sm" id="cl-git-pull">${tr(en ? 'en' : 'zh', 'review.pull')}</button>
            <button type="button" class="btn-primary sd-btn-sm" id="cl-git-push">${tr(en ? 'en' : 'zh', 'review.push')}</button>
            <button type="button" class="btn-subtle sd-btn-sm" id="cl-git-open">Git</button>
          </div>
        </div>` : ''}
        <div class="sd-row-inline" style="margin-top:8px">
          <input id="cl-clone-url" class="sd-input" placeholder="https://git.overleaf.com/..." />
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-clone-btn">${tr(en ? 'en' : 'zh', 'review.clone')}</button>
        </div>
      </section>
      <section class="sd-section">
        <div class="sd-section-title">${tr(en ? 'en' : 'zh', 'review.reviewBundle')}</div>
        <div class="sd-bulk-row">
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-bundle-export">${tr(en ? 'en' : 'zh', 'beamer.export')}</button>
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-bundle-import">${tr(en ? 'en' : 'zh', 'bib.import')}</button>
        </div>
      </section>`;

    const runBusy = async <T>(msg: string, fn: () => Promise<T>): Promise<T> => {
      this.busyMsg = msg; this.render();
      try { return await fn(); } finally { this.busyMsg = ''; this.render(); }
    };

    body.querySelector('#cl-git-open')?.addEventListener('click', () => this.host.openFullGitModal());
    body.querySelector('#cl-git-pull')?.addEventListener('click', async () => {
      if (this.host.isDirty()) { this.host.showToast(tr(en ? 'en' : 'zh', 'review.saveYourCurrentFile2')); return; }
      const r = await runBusy(tr(en ? 'en' : 'zh', 'review.pullingRemoteChanges'), () =>
        bridge.invoke<{ ok: boolean; stderr: string }>('git.run', { workDir: this.host.getDocDir(), args: ['pull', '--ff-only'] }).catch((e) => ({ ok: false, stderr: String(e) }))
      );
      if (r.ok) { await this.loadForCurrentProject(); this.host.showToast(tr(en ? 'en' : 'zh', 'review.pulledLatestChanges')); }
      else { this.host.showToast(tr(en ? 'en' : 'zh', 'review.divergedHistoryOpeningGit')); this.host.openFullGitModal(); }
    });
    body.querySelector('#cl-git-push')?.addEventListener('click', async () => {
      const r = await runBusy(tr(en ? 'en' : 'zh', 'review.pushingToRemote'), () =>
        bridge.invoke<{ ok: boolean; stderr: string }>('git.run', { workDir: this.host.getDocDir(), args: ['push'] }).catch((e) => ({ ok: false, stderr: String(e) }))
      );
      this.host.showToast(r.ok ? (tr(en ? 'en' : 'zh', 'review.pushedCleanly')) : (r.stderr || 'Push failed'));
    });
    body.querySelector('#cl-clone-btn')!.addEventListener('click', async () => {
      const url = (body.querySelector('#cl-clone-url') as HTMLInputElement).value.trim();
      if (!url) return;
      const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: tr(en ? 'en' : 'zh', 'review.selectParentFolderFor') })
        .catch((e) => { this.host.showToast(String(e)); return { path: '' }; });
      if (!picked?.path) return;
      const slug = url.split('/').pop()?.replace(/\.git$/i, '').replace(/[^a-zA-Z0-9_-]/g, '') || 'texline-repo';
      const targetDir = `${picked.path.replace(/[\\/]+$/, '')}\\${slug}`;
      const r = await runBusy(tr(en ? 'en' : 'zh', 'review.cloningRepository'), () =>
        bridge.invoke<{ ok: boolean; targetDir?: string; error?: string }>('git.clone', { url, targetDir }).catch((e) => ({ ok: false, error: String(e) } as { ok: boolean; targetDir?: string; error?: string }))
      );
      if (r.ok && r.targetDir) await this.host.openClonedProject(r.targetDir);
      else this.host.showToast(r.error || (tr(en ? 'en' : 'zh', 'review.cloneFailed')));
    });
    body.querySelector('#cl-bundle-export')!.addEventListener('click', async () => {
      const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: `${(rel || 'paper').replace(/\.tex$/i, '')}.texline-review.json` }).catch(() => ({ path: '' }));
      if (!dst?.path) return;
      const w = await bridge.invoke<{ ok?: boolean }>('file.write', { path: dst.path, content: JSON.stringify(this.store.buildPortableBundle(this.host.getAuthor(), rel || 'main.tex'), null, 2) })
        .catch((e) => ({ ok: false, err: String(e) }));
      this.host.showToast((w as { ok?: boolean; err?: string })?.ok === false ? ((w as { err?: string }).err || (tr(en ? 'en' : 'zh', 'review.exportFailed'))) : (tr(en ? 'en' : 'zh', 'review.exportedReviewBundle')));
    });
    body.querySelector('#cl-bundle-import')!.addEventListener('click', async () => {
      const src = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
      if (!src?.path) return;
      const rd = await bridge.invoke<{ content: string }>('file.read', { path: src.path }).catch(() => null);
      if (!rd?.content) return;
      const res = await this.store.importPortableBundle(rd.content);
      if (res.ok) {
        this.syncDecorations(); this.render();
        this.host.showToast(tr(en ? 'en' : 'zh', 'review.importedCommentSAnd', { addedComments: res.addedComments, addedSuggestions: res.addedSuggestions }));
      } else this.host.showToast(res.error || 'Import failed');
    });
  }
}
