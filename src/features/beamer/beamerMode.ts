import type * as pdfjsLib from 'pdfjs-dist';
import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { PdfLinkHoverPopover, mountPdfLinkLayer } from '../../pdf/pdfLinkPreview';
import { monoIcon } from '../../ui/icons';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';
import {
  BeamerFrame, BeamerLayoutCard, getBuiltinBeamerLayouts, parseBeamerFrames,
  extractBeamerDocMeta, applyBeamerDocMeta, updateFrameTitleInSource, updateFrameNotesInSource, hasBalancedBraces,
} from './beamerParser';
import { openOverlayWorkbench } from './overlayWorkbench';

export interface BeamerHostHooks {
  getLang?: () => 'zh' | 'en';
  getText: () => string; getFilePath: () => string; getPdfPath: () => string; getEngine: () => string;
  isDirtySinceCompile: () => boolean;
  replaceRangeAtomic: (from: number, to: number, insert: string, cursorPos?: number) => void;
  setScopeLines: (range: { fromLine: number; toLine: number } | null) => void;
  jumpToLine: (line: number) => void;
  showToast: (msg: string) => void;
  onExitRequested?: () => void;
}

export class BeamerModeController {
  private active = false;
  private frames: BeamerFrame[] = [];
  private selectedIndices = new Set<number>();
  private activeFrameIdx = 0;
  private viewMode: 'single' | 'full' | 'preamble' = 'single';
  private filterKind: 'all' | 'main' | 'backup' | 'sections' = 'all';
  private searchQuery = '';
  private expandedPreview = false;
  private notesOpen = false;
  private notesDraft = '';
  private customLayouts: BeamerLayoutCard[] = [];
  private pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  private currentPreviewPage = 1;
  private lastSlideScale = 1.0;
  private slideRenderToken = 0;
  private pdfLoadToken = 0;
  private linkPopover: PdfLinkHoverPopover | null = null;
  private framePageMap = new Map<number, number[]>();

  constructor(private sidebarEl: HTMLElement, private previewEl: HTMLElement, private hooks: BeamerHostHooks) {
    if (bridge.isNative) {
      bridge.invoke<{ exists: boolean; data: BeamerLayoutCard[] }>('store.readJson', { relPath: 'beamer-layouts.json' })
        .then((r) => { if (r?.exists && Array.isArray(r.data)) this.customLayouts = r.data.slice(0, 30); }).catch(() => {});
    }
  }

  public isActive(): boolean { return this.active; }
  private saveCustomLayouts() {
    if (bridge.isNative) return bridge.invoke('store.writeJson', { relPath: 'beamer-layouts.json', data: this.customLayouts.slice(0, 30) });
    return Promise.resolve();
  }

  public enter(): void {
    if (this.active) return;
    this.active = true;
    this.sidebarEl.classList.add('beamer-active'); this.previewEl.classList.add('visible');
    this.refreshFrames(); this.selectFrame(0, false);
    if (this.hooks.isDirtySinceCompile()) { this.pdfDoc = null; this.renderPreviewChrome(); }
    else void this.loadVerifiedPdf(this.hooks.getPdfPath());
  }

  public exit(commitNotes = true): void {
    if (!this.active) return;
    if (commitNotes) this.commitNotesDraftIfNeeded();
    this.active = false; this.expandedPreview = false;
    this.notesOpen = false; this.notesDraft = ''; this.activeFrameIdx = -1; this.frames = [];
    this.sidebarEl.classList.remove('beamer-active'); this.previewEl.classList.remove('visible', 'expanded');
    this.hooks.setScopeLines(null);
    this.pdfLoadToken++;
    this.linkPopover?.destroy(); this.linkPopover = null;
    this.pdfDoc?.destroy(); this.pdfDoc = null;
  }

  public refreshFrames(): void {
    if (!this.active) return;
    this.frames = parseBeamerFrames(this.hooks.getText());
    if (this.activeFrameIdx >= this.frames.length) this.activeFrameIdx = Math.max(0, this.frames.length - 1);
    this.renderSidebar(); this.renderPreviewChrome();
  }

  public async loadVerifiedPdf(pdfPath: string): Promise<void> {
    if (!this.active || !pdfPath) { this.renderPreviewChrome(); return; }
    const tok = ++this.pdfLoadToken;
    try {
      const nextDoc = await openAuthenticPdfTask(pdfPath).promise;
      if (!this.active || tok !== this.pdfLoadToken) { nextDoc.destroy(); return; }
      this.pdfDoc?.destroy();
      this.pdfDoc = nextDoc;
      this.framePageMap.clear();
      let p = 1;
      for (let i = 0; i < this.frames.length; i++) {
        const pages: number[] = [];
        for (let k = 0; k < Math.max(1, this.frames[i].estimatedSteps) && p <= this.pdfDoc.numPages; k++, p++) pages.push(p);
        this.framePageMap.set(i, pages.length ? pages : [Math.min(this.pdfDoc.numPages, i + 1)]);
      }
      await this.renderActiveSlideCanvas();
    } catch {
      if (tok === this.pdfLoadToken) { this.pdfDoc?.destroy(); this.pdfDoc = null; this.renderPreviewChrome(); }
    }
  }

  public openOverlayForActiveFrame(): void {
    const f = this.frames[this.activeFrameIdx];
    if (!f) { this.hooks.showToast(L('请先选中一张幻灯片', 'Select a slide first')); return; }
    const fp = this.hooks.getFilePath();
    openOverlayWorkbench({
      fullDoc: this.hooks.getText(), frame: f, workDir: fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', engine: this.hooks.getEngine(),
      onApply: (src) => { this.hooks.replaceRangeAtomic(f.startOffset, f.endOffset, src); this.refreshFrames(); },
    });
  }

  private getFilteredFrames(): BeamerFrame[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.frames.filter((f) => {
      if ((this.filterKind === 'main' && f.isBackup) || (this.filterKind === 'backup' && !f.isBackup)) return false;
      return !q || f.title.toLowerCase().includes(q) || f.sectionTitle.toLowerCase().includes(q) || String(f.index) === q;
    });
  }

  private selectFrame(idx: number, focusEditor = true): void {
    this.commitNotesDraftIfNeeded();
    if (idx < 0 || idx >= this.frames.length) return;
    this.activeFrameIdx = idx; this.selectedIndices = new Set([idx]);
    const f = this.frames[idx]; this.notesDraft = f.notes.join('\n\n');
    if (this.viewMode === 'single') this.hooks.setScopeLines({ fromLine: f.startLine, toLine: f.endLine });
    else if (this.viewMode === 'full') this.hooks.jumpToLine(f.startLine);
    if (focusEditor) this.hooks.jumpToLine(f.startLine);
    const mapped = this.framePageMap.get(idx);
    if (mapped?.length) this.currentPreviewPage = mapped[0];
    this.renderSidebar(); this.renderPreviewChrome(); void this.renderActiveSlideCanvas();
  }

  public commitNotesDraftIfNeeded(): void {
    if (!this.active || !this.notesOpen) return;
    const f = this.frames[this.activeFrameIdx];
    if (!f || this.notesDraft.trim() === f.notes.join('\n\n').trim()) return;
    if (!hasBalancedBraces(this.notesDraft)) { this.hooks.showToast(L('讲者备注花括号不配对，草稿已保留未写入', 'Unbalanced braces in speaker notes — draft kept')); return; }
    this.hooks.replaceRangeAtomic(f.startOffset, f.endOffset, updateFrameNotesInSource(f.rawSource, this.notesDraft));
    this.frames = parseBeamerFrames(this.hooks.getText());
  }

  private renderSidebar(): void {
    const en = this.hooks.getLang?.() === 'en';
    this.sidebarEl.innerHTML = `<div class="beamer-sb-top"><button class="beamer-sb-btn bm-primary" id="bm-new">${monoIcon('plus')}<span>${en ? 'New' : '新建'}</span></button><button class="beamer-sb-btn" id="bm-overview">${monoIcon('grid')}<span>${en ? 'Overview' : '总览'}</span></button><button class="beamer-sb-btn bm-icon-only" id="bm-exit" title="${en ? 'Exit Beamer Mode (Ctrl+Alt+B)' : '退出幻灯片模式 (Ctrl+Alt+B)'}">${monoIcon('exit')}</button></div>
      <div class="beamer-sb-seg-row"><div class="seg-control" role="group"><button type="button" id="bm-single" class="${this.viewMode === 'single' ? 'active' : ''}">${en ? 'Slide' : '单页'}</button><button type="button" id="bm-preamble" class="${this.viewMode === 'preamble' ? 'active' : ''}">${en ? 'Preamble' : '导言'}</button><button type="button" id="bm-full" class="${this.viewMode === 'full' ? 'active' : ''}">${en ? 'Full' : '全文'}</button></div></div>
      <div class="beamer-sb-row2"><input class="beamer-sb-search" id="bm-search" placeholder="${en ? 'Filter…' : '筛选…'}" value="${escHtml(this.searchQuery)}" /><select class="beamer-sb-filter" id="bm-filter"><option value="all" ${this.filterKind === 'all' ? 'selected' : ''}>${en ? 'All' : '全部'}</option><option value="main" ${this.filterKind === 'main' ? 'selected' : ''}>${en ? 'Main' : '正文'}</option><option value="backup" ${this.filterKind === 'backup' ? 'selected' : ''}>${en ? 'Backup' : '备用'}</option><option value="sections" ${this.filterKind === 'sections' ? 'selected' : ''}>${en ? 'Section' : '按节'}</option></select></div>
      <div class="beamer-frame-list" id="bm-frame-list" tabindex="0"></div>
      <div class="beamer-sb-foot"><button class="beamer-sb-btn" id="bm-doc-settings" style="width:100%">${en ? 'Deck Settings' : '文档设置'}</button></div>`;
    qs(this.sidebarEl, '#bm-new').onclick = (e) => { e.stopPropagation(); this.openNewSlideModal(); };
    qs(this.sidebarEl, '#bm-overview').onclick = () => this.openOverviewModal();
    qs(this.sidebarEl, '#bm-exit').onclick = () => { if (this.hooks.onExitRequested) this.hooks.onExitRequested(); else this.exit(); };
    qs(this.sidebarEl, '#bm-single').onclick = () => { this.viewMode = 'single'; const f = this.frames[this.activeFrameIdx]; if (f) this.hooks.setScopeLines({ fromLine: f.startLine, toLine: f.endLine }); this.renderSidebar(); };
    qs(this.sidebarEl, '#bm-preamble').onclick = () => { this.viewMode = 'preamble'; const t = this.hooks.getText(); this.hooks.setScopeLines({ fromLine: 1, toLine: Math.max(1, t.slice(0, Math.max(0, t.indexOf('\\begin{document}'))).split('\n').length) }); this.renderSidebar(); };
    qs(this.sidebarEl, '#bm-full').onclick = () => { this.viewMode = 'full'; this.hooks.setScopeLines(null); this.renderSidebar(); };
    qs<HTMLInputElement>(this.sidebarEl, '#bm-search').oninput = (e) => { this.searchQuery = (e.target as HTMLInputElement).value; this.renderFrameItems(); };
    qs<HTMLSelectElement>(this.sidebarEl, '#bm-filter').onchange = (e) => { this.filterKind = (e.target as HTMLSelectElement).value as any; this.renderFrameItems(); };
    qs(this.sidebarEl, '#bm-doc-settings').onclick = () => this.openDocSettingsModal();
    qs(this.sidebarEl, '#bm-frame-list').onkeydown = (ev) => {
      if ((ev.target as HTMLElement | null)?.closest('input, textarea, select')) return;
      if (ev.key === 'F2') { ev.preventDefault(); this.startInlineRename(this.activeFrameIdx); }
      else if (ev.key === 'Insert') { ev.preventDefault(); this.openNewSlideModal(); }
      else if (ev.key === 'Delete') { ev.preventDefault(); this.deleteSelectedFrames(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'd') { ev.preventDefault(); this.duplicateSelectedFrames(); }
      else if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) { ev.preventDefault(); this.moveFrame(this.activeFrameIdx, ev.key === 'ArrowUp' ? -1 : 1); }
    };
    this.renderFrameItems();
  }

  private renderFrameItems(): void {
    const listEl = qs(this.sidebarEl, '#bm-frame-list'); listEl.innerHTML = '';
    let lastSec = '__NONE__', dragFromIdx = -1;
    for (const f of this.getFilteredFrames()) {
      const idx = f.index - 1;
      if (this.filterKind === 'sections' && f.sectionTitle !== lastSec) {
        lastSec = f.sectionTitle;
        const sh = document.createElement('div'); sh.className = 'popover-section-label'; sh.textContent = f.sectionTitle || L('未分节', 'Unsectioned'); listEl.appendChild(sh);
      }
      const row = document.createElement('div');
      row.className = `beamer-frame-row${idx === this.activeFrameIdx ? ' active' : ''}${this.selectedIndices.has(idx) ? ' selected' : ''}`;
      row.draggable = this.filterKind !== 'sections'; row.dataset.idx = String(idx);
      row.title = `${f.index}. ${f.title}${f.estimatedSteps > 1 ? L(` · ${f.estimatedSteps} 步`, ` · ${f.estimatedSteps} steps`) : ''}`;
      row.innerHTML = `<span class="bm-num">${f.index}</span><span class="bm-title">${escHtml(f.title)}${f.isBackup ? L(' [备]', ' [B]') : ''}</span>`;
      row.onclick = (ev) => {
        if (ev.ctrlKey || ev.metaKey) { if (this.selectedIndices.has(idx)) this.selectedIndices.delete(idx); else this.selectedIndices.add(idx); this.renderFrameItems(); }
        else if (ev.shiftKey) { this.selectedIndices.clear(); for (let k = Math.min(this.activeFrameIdx, idx); k <= Math.max(this.activeFrameIdx, idx); k++) this.selectedIndices.add(k); this.renderFrameItems(); }
        else this.selectFrame(idx, true);
      };
      row.ondblclick = () => this.startInlineRename(idx);
      row.oncontextmenu = (ev) => { ev.preventDefault(); this.selectFrame(idx, false); this.openFrameContextMenu(ev.clientX, ev.clientY, idx); };
      row.ondragstart = () => { dragFromIdx = idx; row.style.opacity = '0.45'; };
      row.ondragend = () => { row.style.opacity = ''; listEl.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after')); };
      row.ondragover = (ev) => { if (dragFromIdx < 0 || dragFromIdx === idx) return; ev.preventDefault(); const r = row.getBoundingClientRect(); row.classList.toggle('drop-before', ev.clientY < r.top + r.height / 2); row.classList.toggle('drop-after', ev.clientY >= r.top + r.height / 2); };
      row.ondragleave = () => row.classList.remove('drop-before', 'drop-after');
      row.ondrop = (ev) => { ev.preventDefault(); const before = row.classList.contains('drop-before'); row.classList.remove('drop-before', 'drop-after'); if (dragFromIdx >= 0 && dragFromIdx !== idx) this.reorderFrame(dragFromIdx, before ? idx : idx + 1); dragFromIdx = -1; };
      listEl.appendChild(row);
    }
  }

  private startInlineRename(idx: number): void {
    const f = this.frames[idx], row = this.sidebarEl.querySelector(`.beamer-frame-row[data-idx="${idx}"]`);
    if (!f || f.isAgainFrame || !row) return;
    const input = document.createElement('input'); input.className = 'sidebar-filter-input'; input.value = f.title;
    row.querySelector('.bm-title')!.replaceWith(input); input.focus(); input.select();
    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const val = input.value.trim();
      if (commit && val && val !== f.title) {
        if (!hasBalancedBraces(val)) this.hooks.showToast(L('标题花括号不配对，已取消修改', 'Unbalanced braces in title — edit canceled'));
        else this.hooks.replaceRangeAtomic(f.startOffset, f.endOffset, updateFrameTitleInSource(f.rawSource, val));
      }
      this.refreshFrames();
    };
    input.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } if (ev.key === 'Escape') { ev.preventDefault(); finish(false); } };
    input.onblur = () => finish(false);
  }

  private insertNewFrameAfter(idx: number, template: string): void {
    const txt = this.hooks.getText();
    let pos = idx >= 0 && idx < this.frames.length ? this.frames[idx].endOffset : txt.lastIndexOf('\\end{document}');
    if (pos < 0) pos = txt.length;
    this.hooks.replaceRangeAtomic(pos, pos, (pos > 0 && txt[pos - 1] !== '\n' ? '\n\n' : '\n') + template);
    this.refreshFrames(); this.selectFrame(Math.min(this.frames.length - 1, idx + 1), true);
  }
  private duplicateSelectedFrames(): void {
    const f = this.frames[this.activeFrameIdx]; if (!f) return;
    if (f.hasExplicitLabel) { this.hooks.showToast(L('该页包含显式标签（\\label 或 frame label），已停止复制以防重复引用', 'Slide has an explicit label — duplicate skipped to avoid collisions')); return; }
    this.insertNewFrameAfter(this.activeFrameIdx, f.rawSource + '\n');
  }
  private deleteSelectedFrames(): void {
    const f = this.frames[this.activeFrameIdx]; if (!f) return;
    if (f.frameLabel && this.frames.some((o) => o.againTarget === f.frameLabel)) { this.hooks.showToast(L('该页被 \\againframe 引用，已阻止删除', 'Slide is referenced by \\againframe — deletion blocked')); return; }
    this.hooks.replaceRangeAtomic(f.startOffset, f.endOffset, ''); this.refreshFrames();
  }
  private moveFrame(idx: number, delta: -1 | 1): void {
    const t = idx + delta; if (t >= 0 && t < this.frames.length) this.reorderFrame(idx, delta > 0 ? t + 1 : t);
  }
  private reorderFrame(fromIdx: number, insertBeforeIdx: number): void {
    const f = this.frames[fromIdx], target = this.frames[Math.min(this.frames.length - 1, insertBeforeIdx)];
    if (!f || !target) return;
    if (f.sectionTitle !== target.sectionTitle) { this.hooks.showToast(L('不允许跨 \\section 边界拖动，请在全文源码中调整章节顺序', 'Cannot drag across \\section boundaries — reorder sections in Full Source')); return; }
    const txt = this.hooks.getText();
    let nextTxt = txt.slice(0, f.startOffset) + txt.slice(f.endOffset);
    let pos = insertBeforeIdx >= this.frames.length ? this.frames[this.frames.length - 1].endOffset : this.frames[insertBeforeIdx].startOffset;
    if (pos > f.startOffset) pos -= f.endOffset - f.startOffset;
    this.hooks.replaceRangeAtomic(0, txt.length, nextTxt.slice(0, pos) + f.rawSource + '\n' + nextTxt.slice(pos));
    this.refreshFrames();
  }

  private openFrameContextMenu(x: number, y: number, idx: number): void {
    const pop = document.createElement('div'); pop.className = 'popover visible';
    pop.style.left = `${Math.min(x, window.innerWidth - 210)}px`; pop.style.top = `${Math.min(y, window.innerHeight - 260)}px`;
    const onDown = (ev: MouseEvent) => { if (!pop.contains(ev.target as Node)) close(); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === 'Escape') close(); };
    const close = () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); pop.remove(); };
    const add = (label: string, fn: () => void) => { const b = document.createElement('button'); b.className = 'menu-item'; b.textContent = label; b.onclick = () => { close(); fn(); }; pop.appendChild(b); };
    add(L('新建幻灯片…', 'New Slide…'), () => this.openNewSlideModal()); add(L('重命名 (F2)', 'Rename (F2)'), () => this.startInlineRename(idx));
    add(L('复制 (Ctrl+D)', 'Duplicate (Ctrl+D)'), () => this.duplicateSelectedFrames()); add(L('向上移动 (Alt+↑)', 'Move Up (Alt+↑)'), () => this.moveFrame(idx, -1));
    add(L('向下移动 (Alt+↓)', 'Move Down (Alt+↓)'), () => this.moveFrame(idx, 1)); add(L('逐步显示…', 'Overlays…'), () => this.openOverlayForActiveFrame());
    add(L('保存为布局', 'Save as Layout'), async () => {
      const f = this.frames[idx]; if (!f || f.hasExplicitLabel) { this.hooks.showToast(L('含显式标签的页不保存为复用布局', 'Slides with explicit labels cannot be saved as reusable layouts')); return; }
      this.customLayouts.push({ id: `custom_${Date.now()}`, name: f.title.slice(0, 18), schematic: L('自定义', 'Custom'), template: f.rawSource + '\n', isCustom: true });
      await this.saveCustomLayouts(); this.hooks.showToast(L(`已保存布局 “${f.title}”`, `Saved layout "${f.title}"`));
    });
    add(L('删除 (Delete)', 'Delete (Delete)'), () => this.deleteSelectedFrames());
    document.body.appendChild(pop);
    window.setTimeout(() => { window.addEventListener('mousedown', onDown); window.addEventListener('keydown', onKey); }, 10);
  }

  private renderPreviewChrome(): void {
    const en = this.hooks.getLang?.() === 'en', f = this.frames[this.activeFrameIdx], stale = this.hooks.isDirtySinceCompile();
    this.previewEl.innerHTML = `<div class="beamer-pv-head">
        <div style="display:flex;align-items:center;gap:7px;min-width:0"><span style="font-size:12.4px;font-weight:500;color:var(--ink-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${f ? (en ? `Slide ${f.index} · ${escHtml(f.title)}` : `第 ${f.index} 张 · ${escHtml(f.title)}`) : (en ? 'Slide Preview' : '幻灯片预览')}</span>${stale ? `<span class="bm-stale-pill">${en ? 'Stale' : '待编译'}</span>` : ''}</div>
        <button class="tb-btn" id="bm-expand" style="height:24px;font-size:12px">${this.expandedPreview ? (en ? 'Back' : '返回编辑') : (en ? 'Expand' : '展开')}</button>
      </div>
      <div class="beamer-pv-canvas-box" id="bm-pv-canvas-box">${this.pdfDoc ? '' : `<div class="bm-empty-slide-card"><div class="bm-empty-slide-num">${f ? `${f.index} / ${this.frames.length}` : '16:9'}</div><div class="bm-empty-slide-title">${f ? escHtml(f.title) : 'Beamer'}</div><div class="bm-empty-slide-hint">${en ? 'Press Ctrl+T to preview' : '按 Ctrl+T 编译预览'}</div></div>`}</div>
      <div class="beamer-pv-bar">
        <div style="display:flex;align-items:center;gap:4px"><button class="tb-btn" id="bm-step-prev" style="height:24px;min-width:24px;padding:0 4px">${monoIcon('arrowLeft')}</button><span id="bm-step-info" style="font-size:12px;color:var(--ink-secondary);font-variant-numeric:tabular-nums">${en ? `Page ${this.currentPreviewPage}` : `页 ${this.currentPreviewPage}`}</span><button class="tb-btn" id="bm-step-next" style="height:24px;min-width:24px;padding:0 4px">${monoIcon('arrowRight')}</button></div>
        <div style="display:flex;align-items:center;gap:3px"><button class="tb-btn" id="bm-overlay-btn" style="height:24px;font-size:12px">${en ? 'Overlays' : '逐步显示'}</button><button class="tb-btn${this.notesOpen ? ' active' : ''}" id="bm-notes-btn" style="height:24px;font-size:12px">${en ? 'Notes' : '备注'}</button><button class="tb-btn" id="bm-export-btn" style="height:24px;font-size:12px">${en ? 'Export' : '导出'}</button></div>
      </div>
      <div class="beamer-notes-box${this.notesOpen ? ' visible' : ''}" id="bm-notes-box"><textarea id="bm-notes-input" placeholder="${en ? 'Speaker notes…' : '讲者备注…'}">${escHtml(this.notesDraft)}</textarea></div>`;
    qs(this.previewEl, '#bm-expand').onclick = () => { this.expandedPreview = !this.expandedPreview; this.previewEl.classList.toggle('expanded', this.expandedPreview); this.renderPreviewChrome(); void this.renderActiveSlideCanvas(); };
    qs(this.previewEl, '#bm-step-prev').onclick = () => { if (this.currentPreviewPage > 1) { this.currentPreviewPage--; void this.renderActiveSlideCanvas(); } };
    qs(this.previewEl, '#bm-step-next').onclick = () => { if (this.pdfDoc && this.currentPreviewPage < this.pdfDoc.numPages) { this.currentPreviewPage++; void this.renderActiveSlideCanvas(); } };
    qs(this.previewEl, '#bm-overlay-btn').onclick = () => this.openOverlayForActiveFrame();
    qs(this.previewEl, '#bm-notes-btn').onclick = () => { if (this.notesOpen) this.commitNotesDraftIfNeeded(); this.notesOpen = !this.notesOpen; this.renderPreviewChrome(); void this.renderActiveSlideCanvas(); };
    qs(this.previewEl, '#bm-export-btn').onclick = () => this.openExportModal();
    this.previewEl.querySelector<HTMLTextAreaElement>('#bm-notes-input')?.addEventListener('input', (e) => { this.notesDraft = (e.target as HTMLTextAreaElement).value; });
  }

  private async renderActiveSlideCanvas(): Promise<void> {
    const box = this.previewEl.querySelector('#bm-pv-canvas-box'), info = this.previewEl.querySelector('#bm-step-info');
    if (!box || !this.pdfDoc) return;
    const token = ++this.slideRenderToken;
    this.linkPopover?.hideNow();
    const doc = this.pdfDoc;
    const pNum = Math.max(1, Math.min(this.currentPreviewPage, doc.numPages));
    if (info) info.textContent = this.hooks.getLang?.() === 'en' ? `Page ${pNum} / ${doc.numPages}` : `页 ${pNum} / ${doc.numPages}`;
    const page = await doc.getPage(pNum);
    if (token !== this.slideRenderToken || doc !== this.pdfDoc) return;
    const scale = Math.min(2.0, Math.max(200, box.clientWidth - 36) / page.getViewport({ scale: 1 }).width);
    this.lastSlideScale = scale;
    const cv = await renderPdfPageToCanvas(page, scale);
    if (token !== this.slideRenderToken || doc !== this.pdfDoc) return;
    const stage = document.createElement('div');
    stage.className = 'bm-slide-stage';
    stage.style.width = cv.style.width;
    stage.style.height = cv.style.height;
    cv.style.boxShadow = '0 2px 10px rgba(0,0,0,0.08)';
    stage.appendChild(cv);
    box.innerHTML = ''; box.appendChild(stage);
    if (!this.linkPopover) {
      this.linkPopover = new PdfLinkHoverPopover(document.body, {
        getLang: () => this.hooks.getLang?.() || 'zh',
        getDoc: () => this.pdfDoc,
        getPage: (p) => this.pdfDoc!.getPage(p),
        getScale: () => this.lastSlideScale,
        onJumpDest: (d) => { this.currentPreviewPage = d.pageNum; void this.renderActiveSlideCanvas(); },
      });
    }
    await mountPdfLinkLayer({
      doc, page, wrap: stage, scale, popover: this.linkPopover,
      onJumpDest: (d) => { this.currentPreviewPage = d.pageNum; void this.renderActiveSlideCanvas(); },
      onOpenExternal: (u) => bridge.invoke('shell.openExternal', { url: u }).catch(() => {}),
    });
  }

  private openNewSlideModal(): void {
    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:620px;height:auto;max-height:80vh',
      html: `<div style="display:flex;justify-content:space-between;align-items:center"><strong style="font-size:13.5px">${L('新建幻灯片', 'New Slide')}</strong><button class="btn-subtle" id="bm-insert-img">${L('插入图片…', 'Insert Image…')}</button></div><div class="beamer-layout-grid" id="bm-card-grid"></div><div class="settings-footer"><span></span><button class="btn-subtle" id="bm-new-cancel">${L('取消', 'Cancel')}</button></div>`,
    });
    const grid = qs(box, '#bm-card-grid');
    for (const c of [...getBuiltinBeamerLayouts(), ...this.customLayouts]) {
      const b = document.createElement('button'); b.className = 'beamer-layout-card';
      b.innerHTML = `<pre class="bm-card-art">${c.schematic}</pre><div class="bm-card-name">${c.name}</div>`;
      b.onclick = () => { close(); this.insertNewFrameAfter(this.activeFrameIdx, c.template); };
      grid.appendChild(b);
    }
    qs(box, '#bm-insert-img').onclick = async () => {
      close();
      const imgs = await bridge.invoke<string[]>('file.pickImages').catch(() => []); if (!imgs?.length) return;
      const fp = this.hooks.getFilePath(), cp = await bridge.invoke<{ ok: boolean; relPath?: string }>('file.copyAssetToFigures', { docDir: fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', srcFile: imgs[0] });
      if (cp?.ok && cp.relPath) this.insertNewFrameAfter(this.activeFrameIdx, `\\begin{frame}{${L('图示', 'Figure')}}\n  \\centering\n  \\includegraphics[width=0.82\\linewidth]{${cp.relPath}}\n\\end{frame}\n`);
    };
    qs(box, '#bm-new-cancel').onclick = close;
  }

  private openOverviewModal(): void {
    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:860px;height:600px',
      html: `<div style="display:flex;justify-content:space-between;align-items:center"><strong>${L(`幻灯片总览（共 ${this.frames.length} 张）`, `Slide Overview (${this.frames.length})`)}</strong><button class="btn-subtle" id="bm-ov-close">${L('关闭', 'Close')}</button></div><div class="beamer-overview-grid" id="bm-ov-grid"></div>`,
    });
    const grid = qs(box, '#bm-ov-grid');
    this.getFilteredFrames().slice(0, 24).forEach((f) => {
      const card = document.createElement('div');
      card.className = `beamer-ov-card${f.index - 1 === this.activeFrameIdx ? ' active' : ''}`;
      card.innerHTML = `<div class="bm-ov-thumb" id="ov-th-${f.index}">${f.index}</div><div class="bm-ov-cap">${f.index}. ${escHtml(f.title)}</div>`;
      card.onclick = () => this.selectFrame(f.index - 1, false);
      card.ondblclick = () => { close(); this.selectFrame(f.index - 1, true); };
      grid.appendChild(card);
      if (this.pdfDoc) {
        const pNo = this.framePageMap.get(f.index - 1)?.[0] || Math.min(this.pdfDoc.numPages, f.index);
        this.pdfDoc.getPage(pNo).then(async (pg) => {
          const cv = await renderPdfPageToCanvas(pg, 176 / pg.getViewport({ scale: 1 }).width);
          cv.style.width = '100%'; cv.style.height = 'auto';
          const h = card.querySelector(`#ov-th-${f.index}`); if (h) { h.innerHTML = ''; h.appendChild(cv); }
        }).catch(() => {});
      }
    });
    qs(box, '#bm-ov-close').onclick = close;
  }

  private openDocSettingsModal(): void {
    const meta = extractBeamerDocMeta(this.hooks.getText());
    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:560px;height:auto',
      html: `<strong style="font-size:13.5px">${L('Beamer 文档设置', 'Beamer Deck Settings')}</strong>
        ${[['bm-m-title', L('标题', 'Title'), meta.title], ['bm-m-sub', L('副标题', 'Subtitle'), meta.subtitle], ['bm-m-auth', L('作者', 'Author'), meta.author], ['bm-m-inst', L('单位', 'Institute'), meta.institute], ['bm-m-date', L('日期', 'Date'), meta.date]]
          .map(([id, lbl, val]) => `<div class="settings-field-row"><span class="settings-field-label">${lbl}</span><input class="settings-search" id="${id}" value="${escHtml(val)}" /></div>`).join('')}
        <div class="settings-field-row"><span class="settings-field-label">${L('主题 / 配色', 'Theme / Colors')}</span><input class="settings-search" id="bm-m-theme" style="width:140px" value="${escHtml(meta.theme)}" placeholder="metropolis / Madrid" /><input class="settings-search" id="bm-m-color" style="width:140px" value="${escHtml(meta.colorTheme)}" placeholder="${L('配色主题', 'Color theme')}" /></div>
        <div class="settings-field-row"><span class="settings-field-label">${L('页面比例', 'Aspect Ratio')}</span><select class="settings-select" id="bm-m-ar"><option value="169" ${meta.aspectRatio === '169' ? 'selected' : ''}>${L('16:9 宽屏', '16:9 Widescreen')}</option><option value="1610" ${meta.aspectRatio === '1610' ? 'selected' : ''}>16:10</option><option value="43" ${meta.aspectRatio === '43' ? 'selected' : ''}>${L('4:3 标准', '4:3 Standard')}</option></select></div>
        <div class="settings-footer"><span></span><div class="settings-footer-right"><button class="btn-save" id="bm-m-apply">${L('应用', 'Apply')}</button><button class="btn-subtle" id="bm-m-cancel">${L('取消', 'Cancel')}</button></div></div>`,
    });
    qs(box, '#bm-m-cancel').onclick = close;
    qs(box, '#bm-m-apply').onclick = () => {
      const v = (id: string) => qs<HTMLInputElement>(box, `#${id}`).value;
      const orig = this.hooks.getText();
      this.hooks.replaceRangeAtomic(0, orig.length, applyBeamerDocMeta(orig, {
        title: v('bm-m-title'), subtitle: v('bm-m-sub'), author: v('bm-m-auth'), institute: v('bm-m-inst'), date: v('bm-m-date'),
        theme: v('bm-m-theme').trim() || 'default', colorTheme: v('bm-m-color').trim() || 'default', fontTheme: meta.fontTheme, aspectRatio: qs<HTMLSelectElement>(box, '#bm-m-ar').value,
      }));
      this.refreshFrames(); close();
    };
  }

  private openExportModal(): void {
    this.commitNotesDraftIfNeeded();
    const fp = this.hooks.getFilePath(), defaultDir = fp ? fp.replace(/[\\/][^\\/]+$/, '') : '', defaultPrefix = fp ? (fp.split(/[\\/]/).pop() || 'slides').replace(/\.tex$/i, '') : 'slides';
    const { box, close } = mountModal({
      boxClass: 'settings-box', boxStyle: 'width:520px;height:auto',
      html: `<strong style="font-size:13.5px">${L('导出 PDF', 'Export PDF')}</strong>
        <label class="rad-row"><input type="radio" name="bmexp" value="projection" checked /><span>${L('投影版', 'Audience')} (<code>-projection.pdf</code>)</span></label>
        <label class="rad-row"><input type="radio" name="bmexp" value="speaker" /><span>${L('讲者版', 'Presenter')} (<code>-speaker.pdf</code>)</span></label>
        <label class="rad-row"><input type="radio" name="bmexp" value="both" /><span>${L('同时导出两版', 'Export Both')}</span></label>
        <div class="settings-field-row"><span class="settings-field-label">${L('文件前缀', 'Filename Prefix')}</span><input class="settings-search" id="bm-exp-prefix" value="${escHtml(defaultPrefix)}" /></div>
        <div id="bm-exp-status" style="font-size:12px;color:var(--ink-secondary);min-height:18px"></div>
        <div class="settings-footer"><span></span><div class="settings-footer-right"><button class="btn-save" id="bm-exp-run">${L('开始导出', 'Export')}</button><button class="btn-subtle" id="bm-exp-cancel">${L('取消', 'Cancel')}</button></div></div>`,
    });
    const statusEl = qs(box, '#bm-exp-status');
    qs(box, '#bm-exp-cancel').onclick = close;
    qs(box, '#bm-exp-run').onclick = async () => {
      const mode = qs<HTMLInputElement>(box, 'input[name="bmexp"]:checked').value;
      const prefix = qs<HTMLInputElement>(box, '#bm-exp-prefix').value.trim() || 'slides';
      const picked = await bridge.invoke<{ path: string }>('file.pickFolder', { title: L('选择导出目录', 'Choose Export Folder') }).catch(() => null);
      const outDir = picked?.path || '';
      if (!outDir) { statusEl.textContent = L('已取消导出', 'Export canceled'); return; }
      const raw = this.hooks.getText(), jobs: [string, string][] = [];
      if (mode !== 'speaker') jobs.push(['-projection.pdf', '\\setbeameroption{hide notes}']);
      if (mode !== 'projection') jobs.push(['-speaker.pdf', '\\usepackage{pgfpages}\n\\setbeameroption{show notes on second screen=right}']);
      const built: { pdfPath: string; dst: string }[] = [];
      for (const [suf, opt] of jobs) {
        statusEl.textContent = L(`正在后台编译 ${prefix}${suf}…`, `Building ${prefix}${suf}…`);
        const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
          workDir: defaultDir, texSource: raw.replace(/\\begin\{document\}/, `${opt}\n\\begin{document}`), engine: this.hooks.getEngine(), jobTag: 'beamer_export', baseName: prefix + suf.replace(/\.pdf$/, ''),
        });
        if (!res?.ok || !res.pdfPath) { statusEl.textContent = L(`编译 ${prefix}${suf} 失败，已中止导出`, `Failed to build ${prefix}${suf}`); return; }
        built.push({ pdfPath: res.pdfPath, dst: `${outDir}\\${prefix}${suf}` });
      }
      const saved: string[] = [];
      for (const b of built) if ((await bridge.invoke<{ ok: boolean }>('file.exportCopy', { srcPath: b.pdfPath, dstPath: b.dst, overwrite: true }))?.ok) saved.push(b.dst);
      statusEl.textContent = L(`导出完成：${saved.join('，')}`, `Exported: ${saved.join(', ')}`);
    };
  }
}
