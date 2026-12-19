import { bridge } from '../../bridge/nativeBridge';
import type { Lang } from '../../ui/i18n';
import { monoIcon } from '../../ui/icons';
import {
  CommentThread,
  ReviewActor,
  SuggestedEdit,
  createTextAnchor,
  escHtml,
  formatRelativeTime,
  makeReviewId,
  resolveTextAnchor,
} from './reviewModel';
import { ReviewStore, sha256HexBytes } from './reviewStore';
import { pickAfterResolveHunkId, pickNextReviewHunkId, sortReviewHunksByOffset } from './hunkDiff';
import type { ActiveCommentMarker, ActiveSuggestionItem, CapturedSuggestChange } from '../../editor/reviewExtension';

export type CollabTab = 'comments' | 'changes' | 'timeline' | 'sync';

export interface CollabDrawerHost {
  getLang: () => Lang;
  getAuthor: () => ReviewActor;
  getDocDir: () => string;
  getDocGen: () => number;
  getDocVersion: () => number;
  getCurrentFilePath: () => string;
  getDocRelPath: () => string;
  getText: () => string;
  isDirty: () => boolean;
  saveBeforeMilestone: () => Promise<boolean>;
  getSelection: () => { from: number; to: number; text: string };
  getPreferredEngine: () => string;
  jumpToOffset: (from: number, to: number) => void;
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
    this.remoteUrlCache = '';
    this.remoteBranchCache = '';
    this.lastTypedSuggestionId = null;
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
    await this.store.loadAll();
    if (prevThreads.length) {
      for (const t of prevThreads) { t.anchor = { ...t.anchor, docRelPath: normRel }; this.store.threads.unshift(t); }
      await this.store.saveComments();
    }
    if (prevSugs.length) {
      for (const s of prevSugs) { s.anchor = { ...s.anchor, docRelPath: normRel }; this.store.suggestions.unshift(s); }
      await this.store.saveSuggestions();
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
    const pending = this.store.suggestions.filter((s) => s.status === 'pending' && (!rel || s.anchor.docRelPath === rel));
    const resolved = pending.map((item) => {
      const r = resolveTextAnchor(docText, item.anchor);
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
    } else {
      const en = this.host.getLang() === 'en';
      this.host.showToast(en ? `Edit ${idx + 1} / ${ordered.length} · Ln ${hit.line}` : `待审修订 ${idx + 1} / ${ordered.length} · 第 ${hit.line} 行`);
    }
    return { ok: true, id: hit.id, index: idx + 1, total: ordered.length, line: hit.line };
  }

  public async resolveActiveHunk(decision: 'accept' | 'reject'): Promise<{ ok: boolean; remaining: number }> {
    const ordered = this.getPendingHunksForCurrentDoc();
    if (!ordered.length) return { ok: false, remaining: 0 };
    const target = ordered.find((h) => h.id === this.activeId) || ordered[0];
    const en = this.host.getLang() === 'en';
    const nextActiveId = pickAfterResolveHunkId(ordered, target.id);

    if (decision === 'accept') {
      if (!target.anchored || resolveTextAnchor(this.host.getText(), target.item.anchor).status !== 'anchored') {
        this.host.showToast(en ? 'Suggestion drifted from source text — locate manually' : '对应源码上下文已变化，请核对后再处理');
        return { ok: false, remaining: ordered.length };
      }
      this.activeId = target.id;
      this.syncDecorations();
      const r = this.host.acceptSuggestion(target.id);
      if (!r.ok) {
        this.host.showToast(r.error || (en ? 'Source text changed' : '对应源码已改动，无法直接应用'));
        return { ok: false, remaining: ordered.length };
      }
      this.activeId = nextActiveId;
      await this.finishSuggestionTransition([target.id], 'accepted');
    } else {
      this.host.rejectSuggestions([target.id]);
      this.activeId = nextActiveId;
      await this.finishSuggestionTransition([target.id], 'rejected');
    }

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
          ? (en ? 'All pending edits reviewed · Ctrl+Z to undo' : '全部修订已处理 · 可按 Ctrl+Z 撤销')
          : (en ? 'All pending edits reviewed' : '全部修订已处理'),
      );
    } else if (!this.visible) {
      this.host.showToast(
        decision === 'accept'
          ? (en ? `Accepted edit (${after.length} left) · Ctrl+Z to undo` : `已接受修订（剩余 ${after.length} 处）· Ctrl+Z 撤销`)
          : (en ? `Rejected edit (${after.length} left)` : `已拒绝修订（剩余 ${after.length} 处）`),
      );
    }
    return { ok: true, remaining: after.length };
  }

  private async persistSuggestions(rollbackIds?: string[]): Promise<{ ok: boolean; error?: string }> {
    if (!this.host.getDocDir()) return { ok: true };
    const saved = await this.store.saveSuggestions();
    if (!saved.ok) {
      if (rollbackIds) {
        const drop = new Set(rollbackIds);
        this.store.suggestions = this.store.suggestions.filter((s) => !drop.has(s.id));
        this.lastTypedSuggestionId = null;
      }
      this.host.showToast(saved.error || (this.host.getLang() === 'en' ? 'Failed saving suggestions' : '保存修订失败'));
    }
    return saved;
  }

  public async addAuthorSuggestedEdits(edits: CapturedSuggestChange[]): Promise<void> {
    if (!edits.length) return;
    const docText = this.host.getText();
    if (edits[0].docSnapshot !== docText) return;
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
          this.host.showToast(en ? 'Suggested edit exceeds max size' : '单条建议修订内容过长');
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
      if (e.oldText.length > 262144 || e.replacement.length > 262144) {
        this.host.showToast(en ? 'Suggested edit exceeds max size' : '单条建议修订内容过长');
        return;
      }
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
    actor: ReviewActor
  ): Promise<{ ok: boolean; count: number; error?: string }> {
    const docText = this.host.getText();
    const rel = this.host.getDocRelPath();
    const now = new Date().toISOString();
    this.lastTypedSuggestionId = null;
    const created: SuggestedEdit[] = [];
    for (const it of items) {
      if (it.oldText.length > 262144 || it.replacement.length > 262144) return { ok: false, count: 0, error: 'Patch exceeds maximum suggestion size' };
      created.push({
        id: makeReviewId('chg'), source, actor, at: now, updatedAt: now,
        anchor: createTextAnchor(docText, it.from, it.to, rel), oldText: it.oldText, replacement: it.replacement, note: it.note, status: 'pending',
      });
    }
    for (let i = created.length - 1; i >= 0; i--) this.store.suggestions.unshift(created[i]);
    const saved = await this.persistSuggestions(created.map((c) => c.id));
    if (!saved.ok) return { ok: false, count: 0, error: saved.error };
    this.syncDecorations();
    this.open('changes');
    return { ok: true, count: created.length };
  }

  public syncStatusTransitions(transitions: { id: string; status: 'pending' | 'accepted' | 'rejected' }[]): void {
    if (!transitions.length) return;
    let dirty = false;
    const now = new Date().toISOString();
    for (const tr of transitions) {
      const s = this.store.suggestions.find((x) => x.id === tr.id);
      if (s && s.status !== tr.status) { s.status = tr.status; s.updatedAt = now; dirty = true; }
    }
    if (dirty) {
      void this.persistSuggestions();
      this.emitCounts();
      if (this.visible) this.render();
    }
  }

  private async finishSuggestionTransition(ids: string[], status: 'accepted' | 'rejected'): Promise<boolean> {
    const suggestions = this.store.suggestions;
    const selected = new Set(ids);
    const now = new Date().toISOString();
    for (const item of suggestions) {
      if (selected.has(item.id)) { item.status = status; item.updatedAt = now; }
    }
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
      const r = resolveTextAnchor(docText, s.anchor);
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
      { id: 'comments', label: en ? 'Comments' : '批注', count: openC },
      { id: 'changes', label: en ? 'Changes' : '修订', count: pendS },
      { id: 'timeline', label: en ? 'History' : '历史', count: this.store.milestones.length },
      { id: 'sync', label: en ? 'Sync' : '同步' },
    ];

    this.drawerEl.innerHTML = `
      <header class="sd-head">
        <div class="sd-title">${en ? 'Review' : '审阅'}</div>
        <button type="button" class="tb-btn icon-only" id="cl-close" aria-label="${en ? 'Close' : '关闭'}">${monoIcon('close')}</button>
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
    const snippet = sel.text.trim().slice(0, 68) || (en ? 'Current cursor line' : '当前光标所在行');
    const list = this.store.threads.filter((t) => (!rel || t.anchor.docRelPath === rel)
      && (this.commentFilter === 'all' || (this.commentFilter === 'open' ? !t.resolved : t.resolved)));
    const lang = en ? 'en' : 'zh';

    body.innerHTML = `
      <div class="sd-composer">
        <div class="sd-anchor-quote">${escHtml(snippet)}</div>
        <textarea id="cl-new-comment-input" class="sd-textarea" rows="2" placeholder="${en ? 'Add comment…' : '添加批注…'}"></textarea>
        <div class="sd-composer-foot">
          <div class="sd-filter-pills">
            ${(['open', 'resolved', 'all'] as const).map((f) => `<button type="button" class="sd-pill${this.commentFilter === f ? ' active' : ''}" data-cf="${f}">${f === 'open' ? (en ? 'Open' : '未解决') : f === 'resolved' ? (en ? 'Resolved' : '已解决') : (en ? 'All' : '全部')}</button>`).join('')}
          </div>
          <button type="button" class="btn-primary sd-btn-sm" id="cl-post-comment">${en ? 'Comment' : '添加'}</button>
        </div>
      </div>
      <div class="sd-list" id="cl-thread-list">
        ${!list.length ? `<div class="sd-empty">${en ? 'No comments' : '暂无批注'}</div>` : list.map((t) => {
          const safeId = escHtml(t.id);
          const res = resolveTextAnchor(docText, t.anchor);
          const ln = res.status === 'anchored' ? res.line : t.anchor.lineHint;
          return `<article class="sd-card${this.activeId === t.id ? ' active' : ''}${t.resolved ? ' is-resolved' : ''}" data-tid="${safeId}">
            <div class="sd-card-top"><span class="sd-author">${escHtml(t.actor.display)}</span><span class="sd-meta">${en ? `L${ln}` : `第 ${ln} 行`} · ${escHtml(formatRelativeTime(t.at, lang))}</span></div>
            ${t.anchor.quote ? `<div class="sd-quote-chip">${escHtml(t.anchor.quote.slice(0, 76))}</div>` : ''}
            <div class="sd-card-body">${escHtml(t.body)}</div>
            ${t.replies.length ? `<div class="sd-replies">${t.replies.map((r) => `<div class="sd-reply"><div class="sd-card-top"><span class="sd-author">${escHtml(r.actor.display)}</span><span class="sd-meta">${escHtml(formatRelativeTime(r.at, lang))}</span></div><div class="sd-card-body">${escHtml(r.body)}</div></div>`).join('')}</div>` : ''}
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-act="jump" data-tid="${safeId}">${en ? 'Go to' : '转到'}</button>
              <button type="button" class="sd-link-btn" data-act="reply" data-tid="${safeId}">${en ? 'Reply' : '回复'}</button>
              <button type="button" class="sd-link-btn" data-act="toggle" data-tid="${safeId}">${t.resolved ? (en ? 'Reopen' : '重新打开') : (en ? 'Resolve' : '解决')}</button>
            </div>
            <div class="sd-reply-box" style="display:none"><input class="sd-input sd-reply-in" placeholder="${en ? 'Reply…' : '回复…'}" /></div>
          </article>`;
        }).join('')}
      </div>`;

    const postComment = async () => {
      const text = (body.querySelector('#cl-new-comment-input') as HTMLTextAreaElement).value.trim();
      if (!text) return;
      if (!this.host.getDocDir()) { this.host.showToast(en ? 'Save the document first to attach review comments' : '请先保存文档再添加批注'); return; }
      const curSel = this.host.getSelection();
      const now = new Date().toISOString();
      const th: CommentThread = { id: makeReviewId('cmt'), anchor: createTextAnchor(this.host.getText(), curSel.from, curSel.to, rel), actor: this.host.getAuthor(), at: now, updatedAt: now, body: text, resolved: false, replies: [] };
      this.store.threads.unshift(th);
      const saved = await this.store.saveComments();
      if (!saved.ok) { this.store.threads = this.store.threads.filter((x) => x.id !== th.id); this.host.showToast(saved.error || (en ? 'Failed saving comment' : '保存批注失败')); return; }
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
        if (!saved.ok) { th.resolved = prev; this.host.showToast(saved.error || (en ? 'Failed saving comment update' : '保存批注状态失败')); return; }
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
            if (!saved.ok) { th.replies.pop(); this.host.showToast(saved.error || (en ? 'Failed saving reply' : '保存回复失败')); return; }
            this.render();
          };
        }
      }
    }));
  }

  private renderChangesTab(body: HTMLElement, en: boolean, rel: string, docText: string): void {
    const ordered = this.getPendingHunksForCurrentDoc();
    const pending = ordered.map((o) => o.item);
    const activeIdx = this.activeId ? ordered.findIndex((o) => o.id === this.activeId) : -1;
    const srcLabel = (src: SuggestedEdit['source']) =>
      src === 'agent' ? (en ? 'Agent' : 'AI 建议') : src === 'external' || src === 'git' ? (en ? 'External' : '外部更新') : (en ? 'Suggestion' : '建议修订');

    body.innerHTML = `
      <div class="sd-toolbar-card">
        <label class="sd-switch-row"><span>${en ? 'Suggesting mode' : '建议模式'}</span><input type="checkbox" id="cl-suggest-toggle" ${this.host.isSuggestingMode() ? 'checked' : ''} /></label>
        ${pending.length ? `<div class="sd-hunk-nav">
          <span class="sd-hunk-nav-pos">${activeIdx >= 0 ? `${activeIdx + 1} / ${pending.length}` : `${pending.length}`}</span>
          <div class="sd-hunk-nav-btns">
            <button type="button" class="sd-link-btn" id="cl-hunk-prev" title="${en ? 'Previous edit (Alt+[)' : '上一处修订 (Alt+[)'}">‹</button>
            <button type="button" class="sd-link-btn" id="cl-hunk-next" title="${en ? 'Next edit (Alt+])' : '下一处修订 (Alt+])'}">›</button>
          </div>
        </div>
        <div class="sd-bulk-row">
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-reject-all">${en ? 'Reject all' : '全部拒绝'}</button>
          <button type="button" class="btn-primary sd-btn-sm" id="cl-accept-all">${en ? `Accept all (${pending.length})` : `全部接受 (${pending.length})`}</button>
        </div>` : ''}
      </div>
      <div class="sd-list">
        ${!pending.length ? `<div class="sd-empty">${en ? 'No pending edits' : '暂无修订'}</div>` : ordered.map(({ item: s, anchored, line }) => {
          const safeId = escHtml(s.id);
          const loc = anchored ? (en ? `L${line}` : `第 ${line} 行`) : (en ? `Drifted (L${s.anchor.lineHint})` : `已漂移 (L${s.anchor.lineHint})`);
          const isAct = this.activeId === s.id;
          return `<article class="sd-card${isAct ? ' active tl-review-hunk-active' : ''}" data-sid="${safeId}">
            <div class="sd-card-top"><span class="sd-source-tag src-${escHtml(s.source)}">${srcLabel(s.source)} · ${escHtml(s.actor.display)}</span><span class="sd-meta">${escHtml(loc)}</span></div>
            ${s.note ? `<div class="sd-change-note">${escHtml(s.note)}</div>` : ''}
            <div class="sd-diff-mini">${s.oldText ? `<div class="sd-diff-del">− ${escHtml(s.oldText.slice(0, 140))}</div>` : ''}${s.replacement ? `<div class="sd-diff-ins">+ ${escHtml(s.replacement.slice(0, 140))}</div>` : ''}</div>
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-cact="jump" data-sid="${safeId}">${en ? 'Go to' : '转到'}</button>
              <button type="button" class="sd-link-btn" data-cact="reject" data-sid="${safeId}">${en ? 'Reject' : '拒绝'}</button>
              <button type="button" class="sd-link-btn is-accept" data-cact="accept" data-sid="${safeId}">${en ? 'Accept' : '接受'}</button>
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
      this.host.showToast(on ? (en ? 'Suggesting mode on — edits become reviewable proposals' : '已开启建议修订模式，后续输入将记录为待审建议') : (en ? 'Direct editing mode restored' : '已恢复直接编辑模式'));
    });

    const bulkApply = async (accept: boolean) => {
      const ids = pending.filter((s) => s.status === 'pending').map((s) => s.id);
      if (accept && this.syncDecorations() !== ids.length) {
        this.host.showToast(en ? 'Some suggestions no longer match the source text. Review them individually' : '部分修订已无法定位到当前正文，请逐条处理');
        return;
      }
      const r = accept ? this.host.acceptAllSuggestions() : this.host.rejectSuggestions(ids);
      if (!r.ok) { this.host.showToast((r as { error?: string }).error || (en ? 'Could not accept all changes' : '部分修订已与正文冲突，请逐条处理')); return; }
      if (!r.count) return;
      if (await this.finishSuggestionTransition(r.ids, accept ? 'accepted' : 'rejected')) {
        this.host.showToast(accept ? (en ? `Accepted ${r.count} edit(s) · Ctrl+Z to undo` : `已接受 ${r.count} 处修订 · 可按 Ctrl+Z 一步撤销`) : (en ? `Rejected ${r.count} edit(s)` : `已拒绝 ${r.count} 处修订`));
      }
    };
    body.querySelector('#cl-accept-all')?.addEventListener('click', () => void bulkApply(true));
    body.querySelector('#cl-reject-all')?.addEventListener('click', () => void bulkApply(false));

    body.querySelectorAll<HTMLButtonElement>('[data-cact]').forEach((b) => b.addEventListener('click', async () => {
      const item = this.store.suggestions.find((x) => x.id === b.dataset.sid && x.status === 'pending');
      if (!item) return;
      if (b.dataset.cact === 'jump') {
        this.activeId = item.id;
        const r = resolveTextAnchor(this.host.getText(), item.anchor);
        if (r.status === 'anchored') this.host.jumpToOffset(r.from, r.to);
        this.syncDecorations(); this.render();
      } else if (b.dataset.cact === 'accept') {
        if (resolveTextAnchor(this.host.getText(), item.anchor).status !== 'anchored') {
          this.host.showToast(en ? 'Suggestion drifted from source text — locate manually' : '对应源码上下文已变化，请核对后再处理');
          return;
        }
        this.syncDecorations();
        const r = this.host.acceptSuggestion(item.id);
        if (!r.ok) { this.host.showToast(r.error || (en ? 'Source text changed' : '对应源码已改动，无法直接应用')); return; }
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
        <input id="cl-ms-name" class="sd-input" placeholder="${en ? 'Snapshot name' : '快照名称'}" />
        <button type="button" class="btn-primary sd-btn-sm" id="cl-ms-save">${en ? 'Save' : '保存'}</button>
      </div></div>
      <div class="sd-list">
        ${!this.store.milestones.length ? `<div class="sd-empty">${en ? 'No snapshots' : '暂无快照'}</div>` : this.store.milestones.map((ms) => {
          const safeId = escHtml(ms.id);
          return `<article class="sd-card sd-milestone-card" data-msid="${safeId}">
            <div class="sd-card-top"><span class="sd-author">${escHtml(ms.name)}</span><span class="sd-meta">${escHtml(formatRelativeTime(ms.at, lang))}</span></div>
            <div class="sd-meta">${escHtml(ms.actor.display)} · ${ms.files.length} ${en ? 'files' : '个文件'}</div>
            <div class="sd-card-actions">
              <button type="button" class="sd-link-btn" data-mact="diff" data-msid="${safeId}">${en ? 'Diff' : '对比'}</button>
              <button type="button" class="sd-link-btn" data-mact="restore" data-msid="${safeId}">${en ? 'Restore' : '恢复'}</button>
              <button type="button" class="sd-link-btn is-accept" data-mact="latexdiff" data-msid="${safeId}">${en ? 'Diff PDF' : '修订 PDF'}</button>
            </div>
          </article>`;
        }).join('')}
      </div>`;

    const doSave = async () => {
      const msName = (body.querySelector('#cl-ms-name') as HTMLInputElement).value.trim();
      if (this.host.isDirty() && !(await this.host.saveBeforeMilestone())) {
        this.host.showToast(en ? 'Save your current file before creating a milestone' : '请先保存当前改动后再创建里程碑');
        return;
      }
      this.busyMsg = en ? 'Saving project milestone…' : '正在保存项目里程碑快照…';
      this.render();
      const r = await this.store.createMilestone(rel || 'main.tex', msName, this.host.getAuthor());
      this.busyMsg = '';
      if (!r.ok) this.host.showToast(r.error || (en ? 'Failed saving milestone' : '保存里程碑失败'));
      else {
        const skip = r.skippedCount ? (en ? ` (${r.skippedCount} oversized/skipped)` : `（已跳过 ${r.skippedCount} 个过大或受限文件）`) : '';
        this.host.showToast(en ? `Saved milestone "${r.milestone!.name}"${skip}` : `已保存里程碑「${r.milestone!.name}」${skip}`);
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
      if (!loaded.ok) { this.host.showToast(loaded.error || (en ? 'Milestone objects incomplete' : '快照文件不完整，无法加载')); return; }
      if (this.host.getDocGen() !== expGen || this.host.getCurrentFilePath() !== expPath) return;

      if (act === 'diff' || act === 'restore') {
        const match = loaded.files.find((f) => f.relPath === expRel);
        if (!match) { this.host.showToast(en ? 'Active file was not present in this milestone' : '该里程碑中不包含当前打开的文件'); return; }
        let bytes: Uint8Array;
        try { bytes = Uint8Array.from(atob(match.bytesBase64), (c) => c.charCodeAt(0)); }
        catch { this.host.showToast(en ? 'Corrupt snapshot data' : '快照数据已损坏'); return; }
        if ((await sha256HexBytes(bytes)) !== match.sha256) {
          this.host.showToast(en ? 'Snapshot integrity check failed (SHA-256 mismatch)' : '快照校验失败（SHA-256 不一致），已中止恢复');
          return;
        }
        const unchanged = () => this.host.getDocGen() === expGen && this.host.getCurrentFilePath() === expPath && this.host.getDocVersion() === expVer;
        if (!unchanged()) { this.host.showToast(en ? 'Document changed while loading milestone — try again' : '加载快照期间文档已变化，请重试'); return; }
        const decoded = new TextDecoder().decode(bytes);
        if (act === 'restore') {
          this.host.restoreFileAtomic(decoded);
          this.host.showToast(en ? `Restored "${ms.name}" · Ctrl+Z to undo` : `已恢复「${ms.name}」· 按 Ctrl+Z 可一步撤销`);
        } else {
          this.host.openDiffPreview(ms.name, decoded, this.host.getText(), (merged) => {
            if (unchanged()) this.host.restoreFileAtomic(merged);
            else this.host.showToast(en ? 'Document edited while diff was open — reopen diff' : '查看差异期间文档已改动，请重新打开对比');
          });
        }
      } else if (act === 'latexdiff') {
        if (this.host.isDirty() && !(await this.host.saveBeforeMilestone())) return;
        this.busyMsg = en ? 'Building red/blue latexdiff PDF…' : '正在跨快照生成红蓝修订 PDF…';
        this.render();
        const curRes = await this.store.loadCurrentProjectFiles();
        if (!curRes.ok) { this.busyMsg = ''; this.render(); this.host.showToast(curRes.error || (en ? 'Could not read current project files' : '读取当前项目文件失败，已中止对比')); return; }
        const res = await bridge.invoke<{ ok: boolean; pdfPath?: string; error?: string }>('collab.snapshotLatexdiff', {
          workDir: this.host.getDocDir(), rootRelPath: expRel || ms.rootRelPath, oldFiles: loaded.files, newFiles: curRes.files, engine: this.host.getPreferredEngine(),
        }).catch((e) => ({ ok: false, error: String(e) } as { ok: boolean; pdfPath?: string; error?: string }));
        this.busyMsg = ''; this.render();
        if (res.ok && res.pdfPath) await this.host.openPdfFile(res.pdfPath, `diff_${ms.name}.pdf`);
        else this.host.showToast(res.error || (en ? 'latexdiff failed' : '生成红蓝修订 PDF 失败'));
      }
    }));
  }

  private renderSyncTab(body: HTMLElement, en: boolean, rel: string): void {
    const isOverleaf = /overleaf\.com/i.test(this.remoteUrlCache);
    body.innerHTML = `
      <section class="sd-section">
        <div class="sd-section-title">${en ? 'Git Sync' : 'Git 同步'}</div>
        ${this.remoteUrlCache ? `<div class="sd-info-card">
          <div class="sd-info-url">${escHtml(this.remoteUrlCache)}</div>
          <div class="sd-meta">${en ? 'Branch: ' : '分支：'}${escHtml(this.remoteBranchCache || 'main')}</div>
          ${isOverleaf ? `<div class="sd-note-warn">${en ? 'Overleaf Git supports a single branch without tags' : 'Overleaf 仅支持单分支同步'}</div>` : ''}
          <div class="sd-bulk-row" style="margin-top:8px">
            <button type="button" class="btn-subtle sd-btn-sm" id="cl-git-pull">${en ? 'Pull' : '拉取'}</button>
            <button type="button" class="btn-primary sd-btn-sm" id="cl-git-push">${en ? 'Push' : '推送'}</button>
            <button type="button" class="btn-subtle sd-btn-sm" id="cl-git-open">Git</button>
          </div>
        </div>` : ''}
        <div class="sd-row-inline" style="margin-top:8px">
          <input id="cl-clone-url" class="sd-input" placeholder="https://git.overleaf.com/..." />
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-clone-btn">${en ? 'Clone' : '克隆'}</button>
        </div>
      </section>
      <section class="sd-section">
        <div class="sd-section-title">${en ? 'Review Bundle' : '审阅包'}</div>
        <div class="sd-bulk-row">
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-bundle-export">${en ? 'Export' : '导出'}</button>
          <button type="button" class="btn-subtle sd-btn-sm" id="cl-bundle-import">${en ? 'Import' : '导入'}</button>
        </div>
      </section>`;

    const runBusy = async <T>(msg: string, fn: () => Promise<T>): Promise<T> => {
      this.busyMsg = msg; this.render();
      try { return await fn(); } finally { this.busyMsg = ''; this.render(); }
    };

    body.querySelector('#cl-git-open')?.addEventListener('click', () => this.host.openFullGitModal());
    body.querySelector('#cl-git-pull')?.addEventListener('click', async () => {
      if (this.host.isDirty()) { this.host.showToast(en ? 'Save your current file before pulling remote changes' : '请先保存当前未保存改动再拉取更新'); return; }
      const r = await runBusy(en ? 'Pulling remote changes…' : '正在拉取远程更新…', () =>
        bridge.invoke<{ ok: boolean; stderr: string }>('git.run', { workDir: this.host.getDocDir(), args: ['pull', '--ff-only'] }).catch((e) => ({ ok: false, stderr: String(e) }))
      );
      if (r.ok) { await this.loadForCurrentProject(); this.host.showToast(en ? 'Pulled latest changes' : '已拉取最新协作更新'); }
      else { this.host.showToast(en ? 'Diverged history — opening Git merge view' : '存在分叉改动，请到完整 Git 窗口合并'); this.host.openFullGitModal(); }
    });
    body.querySelector('#cl-git-push')?.addEventListener('click', async () => {
      const r = await runBusy(en ? 'Pushing to remote…' : '正在推送至远程仓库…', () =>
        bridge.invoke<{ ok: boolean; stderr: string }>('git.run', { workDir: this.host.getDocDir(), args: ['push'] }).catch((e) => ({ ok: false, stderr: String(e) }))
      );
      this.host.showToast(r.ok ? (en ? 'Pushed cleanly' : '已推送到远程仓库') : (r.stderr || 'Push failed'));
    });
    body.querySelector('#cl-clone-btn')!.addEventListener('click', async () => {
      const url = (body.querySelector('#cl-clone-url') as HTMLInputElement).value.trim();
      if (!url) return;
      const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: en ? 'Select parent folder for cloned repository' : '选择存放克隆项目的父目录' })
        .catch((e) => { this.host.showToast(String(e)); return { path: '' }; });
      if (!picked?.path) return;
      const slug = url.split('/').pop()?.replace(/\.git$/i, '').replace(/[^a-zA-Z0-9_-]/g, '') || 'texline-repo';
      const targetDir = `${picked.path.replace(/[\\/]+$/, '')}\\${slug}`;
      const r = await runBusy(en ? 'Cloning repository…' : '正在克隆远程仓库…', () =>
        bridge.invoke<{ ok: boolean; targetDir?: string; error?: string }>('git.clone', { url, targetDir }).catch((e) => ({ ok: false, error: String(e) } as { ok: boolean; targetDir?: string; error?: string }))
      );
      if (r.ok && r.targetDir) await this.host.openClonedProject(r.targetDir);
      else this.host.showToast(r.error || (en ? 'Clone failed' : '克隆失败，请检查地址与凭据'));
    });
    body.querySelector('#cl-bundle-export')!.addEventListener('click', async () => {
      const dst = await bridge.invoke<{ path: string }>('file.saveDialog', { defaultName: `${(rel || 'paper').replace(/\.tex$/i, '')}.texline-review.json` }).catch(() => ({ path: '' }));
      if (!dst?.path) return;
      const w = await bridge.invoke<{ ok?: boolean }>('file.write', { path: dst.path, content: JSON.stringify(this.store.buildPortableBundle(this.host.getAuthor(), rel || 'main.tex'), null, 2) })
        .catch((e) => ({ ok: false, err: String(e) }));
      this.host.showToast((w as { ok?: boolean; err?: string })?.ok === false ? ((w as { err?: string }).err || (en ? 'Export failed' : '导出审阅包失败')) : (en ? 'Exported review bundle' : '已导出便携审阅包'));
    });
    body.querySelector('#cl-bundle-import')!.addEventListener('click', async () => {
      const src = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
      if (!src?.path) return;
      const rd = await bridge.invoke<{ content: string }>('file.read', { path: src.path }).catch(() => null);
      if (!rd?.content) return;
      const res = await this.store.importPortableBundle(rd.content);
      if (res.ok) {
        this.syncDecorations(); this.render();
        this.host.showToast(en ? `Imported ${res.addedComments} comment(s) and ${res.addedSuggestions} edit(s)` : `已导入 ${res.addedComments} 条批注与 ${res.addedSuggestions} 处待审修订`);
      } else this.host.showToast(res.error || 'Import failed');
    });
  }
}
