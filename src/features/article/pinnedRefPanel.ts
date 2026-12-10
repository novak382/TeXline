import { bridge } from '../../bridge/nativeBridge';
import type { ArticleTheoremObj } from './articleManager';

export interface PinnedRefTarget {
  kind: string; title: string; label: string; filePath: string; startLine: number; endLine: number; sourceExcerpt: string;
}

export class PinnedReferencePanel {
  private titleEl: HTMLElement;
  private badgeEl: HTMLElement;
  private jumpBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  private target: PinnedRefTarget | null = null;
  private renderToken = 0;
  private heightPx = 212;

  constructor(private rootEl: HTMLElement, private onJump: (filePath: string, line: number) => void) {
    this.rootEl.innerHTML = `<div class="pinned-ref-resizer" id="pinned-ref-resizer" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="拖动调整固定查阅高度" title="拖动调整高度"></div>
      <div class="pinned-ref-head"><div class="pinned-ref-meta"><span class="pinned-ref-title" id="pinned-ref-title">固定查阅</span><span class="pinned-ref-badge" id="pinned-ref-badge">源码</span></div><div style="display:flex;gap:4px;align-items:center"><button class="tb-btn" id="pinned-ref-jump" style="height:24px;font-size:12px">转到源码</button><button class="tb-btn" id="pinned-ref-close" style="height:24px;font-size:12px">关闭</button></div></div>
      <div class="pinned-ref-body" id="pinned-ref-body"></div>`;
    this.titleEl = this.rootEl.querySelector('#pinned-ref-title')!;
    this.badgeEl = this.rootEl.querySelector('#pinned-ref-badge')!;
    this.jumpBtn = this.rootEl.querySelector('#pinned-ref-jump') as HTMLButtonElement;
    this.bodyEl = this.rootEl.querySelector('#pinned-ref-body')!;
    this.jumpBtn.onclick = () => { if (this.target) this.onJump(this.target.filePath, this.target.startLine); };
    this.rootEl.querySelector<HTMLElement>('#pinned-ref-close')!.onclick = () => this.close();
    this.bindResizer(this.rootEl.querySelector('#pinned-ref-resizer') as HTMLElement);
  }

  private applyHeight(px: number): void {
    const shell = this.rootEl.closest<HTMLElement>('.shell');
    this.heightPx = Math.max(116, Math.min(Math.max(140, (shell?.clientHeight || window.innerHeight) - 190), Math.round(px)));
    this.rootEl.style.setProperty('--pin-height', `${this.heightPx}px`);
  }

  private bindResizer(handle: HTMLElement): void {
    let dragging = false, startY = 0, startH = this.heightPx, pid = -1;
    const end = () => { if (!dragging) return; dragging = false; if (pid >= 0 && handle.hasPointerCapture?.(pid)) try { handle.releasePointerCapture(pid); } catch {} pid = -1; };
    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return; ev.preventDefault(); dragging = true; startY = ev.clientY;
      startH = this.rootEl.getBoundingClientRect().height || this.heightPx; pid = ev.pointerId;
      try { handle.setPointerCapture(pid); } catch {}
    });
    handle.addEventListener('pointermove', (ev) => { if (dragging) this.applyHeight(startH + (startY - ev.clientY)); });
    handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end); handle.addEventListener('lostpointercapture', end);
    handle.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { ev.preventDefault(); this.applyHeight(this.heightPx + (ev.key === 'ArrowUp' ? 20 : -20)); }
    });
  }

  public isOpen(): boolean { return this.rootEl.classList.contains('visible'); }
  public getTarget(): PinnedRefTarget | null { return this.target; }
  public close(): void { this.renderToken++; this.target = null; this.rootEl.classList.remove('visible'); }

  public async pin(obj: ArticleTheoremObj | PinnedRefTarget, pdfPath: string, isCertifiedClean: boolean): Promise<void> {
    this.target = { kind: 'displayKind' in obj ? obj.displayKind : obj.kind, title: obj.title, label: obj.label, filePath: obj.filePath, startLine: obj.startLine, endLine: obj.endLine, sourceExcerpt: obj.sourceExcerpt };
    this.titleEl.textContent = `查阅 · ${this.target.kind}${this.target.title ? ` (${this.target.title})` : ''}${this.target.label ? ` · ${this.target.label}` : ''}`;
    this.jumpBtn.disabled = false; this.rootEl.classList.add('visible');
    await this.refreshContent(pdfPath, isCertifiedClean);
  }

  public updateOnSourceEdit(updatedObj: ArticleTheoremObj | null): void {
    if (!this.isOpen() || !this.target) return;
    this.renderToken++;
    if (!updatedObj) {
      this.badgeEl.textContent = '不可用'; this.jumpBtn.disabled = true;
      this.bodyEl.innerHTML = `<div style="color:var(--ink-muted);padding:10px">未找到查阅对象，它可能已被删除或改名</div>`; return;
    }
    Object.assign(this.target, { startLine: updatedObj.startLine, endLine: updatedObj.endLine, sourceExcerpt: updatedObj.sourceExcerpt });
    this.jumpBtn.disabled = false; this.showSourceFallback('源码（已编辑）');
  }

  public async refreshAfterCompile(pdfPath: string, updatedObj: ArticleTheoremObj | null): Promise<void> {
    if (!this.isOpen() || !this.target) return;
    if (updatedObj) Object.assign(this.target, { startLine: updatedObj.startLine, endLine: updatedObj.endLine, sourceExcerpt: updatedObj.sourceExcerpt });
    await this.refreshContent(pdfPath, true);
  }

  private async refreshContent(pdfPath: string, isCertifiedClean: boolean): Promise<void> {
    if (!this.target) return;
    const token = ++this.renderToken;
    this.showSourceFallback('源码');
    if (!isCertifiedClean || !pdfPath || !bridge.isNative) return;
    try {
      const [s, e] = await Promise.all([
        bridge.invoke<any>('synctex.forward', { texPath: this.target.filePath, pdfPath, line: this.target.startLine, col: 0 }),
        bridge.invoke<any>('synctex.forward', { texPath: this.target.filePath, pdfPath, line: this.target.endLine, col: 0 }),
      ]);
      if (token !== this.renderToken || !s?.ok || !e?.ok || !s.page || s.page !== e.page) return;
      const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
      const doc = await openAuthenticPdfTask(pdfPath).promise;
      if (token !== this.renderToken) { doc.destroy(); return; }
      const page = await doc.getPage(s.page), vp1 = page.getViewport({ scale: 1.0 });
      const yTop = Math.max(12, Math.min(s.y, e.y) - 24), cropHpt = Math.min(vp1.height - 12, Math.max(s.y, e.y) + 22) - yTop;
      if (cropHpt < 18 || cropHpt > vp1.height * 0.65) { doc.destroy(); return; }
      const scale = Math.min(1.65, Math.max(320, this.bodyEl.clientWidth - 48) / (vp1.width * 0.86)), dpr = Math.max(1, window.devicePixelRatio || 1);
      const off = await renderPdfPageToCanvas(page, scale * dpr);
      doc.destroy();
      if (token !== this.renderToken) return;
      const marginX = Math.round(vp1.width * 0.07 * scale * dpr), cropW = Math.max(100, off.width - marginX * 2), cropH = Math.max(40, Math.round(cropHpt * scale * dpr));
      const out = document.createElement('canvas'); out.width = cropW; out.height = cropH;
      out.style.width = `${Math.round(cropW / dpr)}px`; out.style.height = `${Math.round(cropH / dpr)}px`;
      out.getContext('2d', { alpha: false })!.drawImage(off, marginX, Math.round(yTop * scale * dpr), cropW, cropH, 0, 0, cropW, cropH);
      const card = document.createElement('div'); card.className = 'pinned-ref-card'; card.appendChild(out);
      this.badgeEl.textContent = 'PDF'; this.bodyEl.innerHTML = ''; this.bodyEl.appendChild(card);
    } catch { /* keep clean source fallback */ }
  }

  private showSourceFallback(badge: string): void {
    if (!this.target) return;
    this.badgeEl.textContent = badge;
    const pre = document.createElement('pre'); pre.className = 'pinned-ref-source'; pre.textContent = this.target.sourceExcerpt;
    this.bodyEl.innerHTML = ''; this.bodyEl.appendChild(pre);
  }
}
