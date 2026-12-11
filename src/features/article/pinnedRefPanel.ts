import { bridge } from '../../bridge/nativeBridge';
import { L } from '../../ui/i18n';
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
    this.rootEl.innerHTML = `<div class="pinned-ref-resizer" id="pinned-ref-resizer" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="${L('拖动调整固定查阅高度', 'Resize pinned reference')}" title="${L('拖动调整高度', 'Drag to resize')}"></div>
      <div class="pinned-ref-head"><div class="pinned-ref-meta"><span class="pinned-ref-title" id="pinned-ref-title">${L('固定查阅', 'Pinned Reference')}</span><span class="pinned-ref-badge" id="pinned-ref-badge">${L('源码', 'Source')}</span></div><div style="display:flex;gap:4px;align-items:center;flex-shrink:0"><button class="tb-btn" id="pinned-ref-jump" style="height:24px;font-size:12px;white-space:nowrap;flex-shrink:0">${L('转到源码', 'Source')}</button><button class="tb-btn" id="pinned-ref-close" style="height:24px;font-size:12px;white-space:nowrap;flex-shrink:0">${L('关闭', 'Close')}</button></div></div>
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

  public refreshLanguage(): void {
    const resizer = this.rootEl.querySelector<HTMLElement>('#pinned-ref-resizer');
    if (resizer) { resizer.setAttribute('aria-label', L('拖动调整固定查阅高度', 'Resize pinned reference')); resizer.title = L('拖动调整高度', 'Drag to resize'); }
    this.jumpBtn.textContent = L('转到源码', 'Source');
    const closeBtn = this.rootEl.querySelector<HTMLElement>('#pinned-ref-close');
    if (closeBtn) closeBtn.textContent = L('关闭', 'Close');
    if (this.target) {
      this.titleEl.textContent = `${L('查阅', 'Ref')} · ${this.target.kind}${this.target.title ? ` (${this.target.title})` : ''}${this.target.label ? ` · ${this.target.label}` : ''}`;
    } else {
      this.titleEl.textContent = L('固定查阅', 'Pinned Reference');
    }
  }

  public async pin(obj: ArticleTheoremObj | PinnedRefTarget, pdfPath: string, isCertifiedClean: boolean): Promise<void> {
    this.target = { kind: 'displayKind' in obj ? obj.displayKind : obj.kind, title: obj.title, label: obj.label, filePath: obj.filePath, startLine: obj.startLine, endLine: obj.endLine, sourceExcerpt: obj.sourceExcerpt };
    this.refreshLanguage();
    this.jumpBtn.disabled = false; this.rootEl.classList.add('visible');
    await this.refreshContent(pdfPath, isCertifiedClean);
  }

  public updateOnSourceEdit(updatedObj: ArticleTheoremObj | null): void {
    if (!this.isOpen() || !this.target) return;
    this.renderToken++;
    if (!updatedObj) {
      this.badgeEl.textContent = L('不可用', 'Unavailable'); this.jumpBtn.disabled = true;
      this.bodyEl.innerHTML = `<div style="color:var(--ink-muted);padding:10px">${L('未找到查阅对象，它可能已被删除或改名', 'Reference target not found — it may have been removed or renamed')}</div>`; return;
    }
    Object.assign(this.target, { startLine: updatedObj.startLine, endLine: updatedObj.endLine, sourceExcerpt: updatedObj.sourceExcerpt });
    this.jumpBtn.disabled = false; this.showSourceFallback(L('源码（已编辑）', 'Source (edited)'));
  }

  public async refreshAfterCompile(pdfPath: string, updatedObj: ArticleTheoremObj | null): Promise<void> {
    if (!this.isOpen() || !this.target) return;
    if (updatedObj) Object.assign(this.target, { startLine: updatedObj.startLine, endLine: updatedObj.endLine, sourceExcerpt: updatedObj.sourceExcerpt });
    await this.refreshContent(pdfPath, true);
  }

  private async refreshContent(pdfPath: string, isCertifiedClean: boolean): Promise<void> {
    if (!this.target) return;
    const token = ++this.renderToken;
    this.showSourceFallback(L('源码', 'Source'));
    if (!isCertifiedClean || !pdfPath || !bridge.isNative) return;
    try {
      const startL = Math.max(1, this.target.startLine), endL = Math.max(startL, this.target.endLine);
      const excerptLines = (this.target.sourceExcerpt || '').split('\n');
      const isMacroWrapperLine = (offset: number) => /^\s*\\(?:begin|end)\s*\{/.test(excerptLines[offset] || '');
      const probeLines: number[] = [];
      const addProbe = (ln: number) => { if (ln >= startL && ln <= endL && !probeLines.includes(ln)) probeLines.push(ln); };
      for (let off = 0; off < Math.min(excerptLines.length, endL - startL + 1); off++) {
        const s = (excerptLines[off] || '').trim();
        if (s && !s.startsWith('%') && !isMacroWrapperLine(off)) { addProbe(startL + off); break; }
      }
      if (endL > startL) {
        addProbe(Math.floor((startL + endL) / 2));
        for (let off = Math.min(excerptLines.length - 1, endL - startL); off >= 0; off--) {
          const s = (excerptLines[off] || '').trim();
          if (s && !s.startsWith('%') && !isMacroWrapperLine(off)) { addProbe(startL + off); break; }
        }
      }
      addProbe(startL);
      addProbe(endL);

      const hits = (await Promise.all(
        probeLines.slice(0, 5).map(async (line) => {
          const res = await bridge.invoke<any>('synctex.forward', { texPath: this.target!.filePath, pdfPath, line, col: 0 }).catch(() => null);
          return res?.ok && res.page > 0 ? { line, page: Number(res.page), y: Number(res.y), h: Math.max(8, Number(res.h) || 14) } : null;
        })
      )).filter((x): x is { line: number; page: number; y: number; h: number } => Boolean(x));

      if (token !== this.renderToken || !hits.length) return;
      // Prefer interior content lines over bare \begin/\end wrapper lines (XeLaTeX SyncTeX can snap \begin{theorem} upward to the prior display equation)
      const contentHits = hits.filter((h) => !isMacroWrapperLine(h.line - startL));
      const primaryHits = contentHits.length ? contentHits : hits;
      const pageCounts = new Map<number, number>();
      for (const h of primaryHits) pageCounts.set(h.page, (pageCounts.get(h.page) || 0) + 1);
      const targetPage = [...pageCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      const pageContentHits = primaryHits.filter((h) => h.page === targetPage);
      if (!pageContentHits.length) return;

      const contentMinTop = Math.min(...pageContentHits.map((h) => h.y - h.h));
      const contentMaxBot = Math.max(...pageContentHits.map((h) => h.y));
      // Include wrapper hits only if they sit tightly adjacent (not jumped upward to an earlier equation)
      const validHits = hits.filter((h) =>
        h.page === targetPage && (h.y - h.h) >= contentMinTop - 36 && h.y <= contentMaxBot + 36
      );
      const useHits = validHits.length ? validHits : pageContentHits;
      const boxTopPt = Math.min(...useHits.map((h) => h.y - h.h));
      const boxBotPt = Math.max(...useHits.map((h) => h.y));

      const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
      const doc = await openAuthenticPdfTask(pdfPath).promise;
      if (token !== this.renderToken) { doc.destroy(); return; }
      const page = await doc.getPage(targetPage), vp1 = page.getViewport({ scale: 1.0 });
      const rawTopPt = Math.max(8, boxTopPt - 10);
      const rawBotPt = Math.min(vp1.height - 8, boxBotPt + 5);
      if (rawBotPt - rawTopPt < 14 || rawBotPt - rawTopPt > vp1.height * 0.72) { doc.destroy(); return; }

      const scale = Math.min(1.65, Math.max(320, this.bodyEl.clientWidth - 48) / (vp1.width * 0.86));
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const off = await renderPdfPageToCanvas(page, scale);
      doc.destroy();
      if (token !== this.renderToken) return;

      const ptPx = scale * dpr;
      const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
      const marginX = Math.round(vp1.width * 0.05 * ptPx);
      let cropY0 = Math.max(0, Math.round(rawTopPt * ptPx));
      let cropY1 = Math.min(off.height - 1, Math.round(rawBotPt * ptPx));
      let cropX0 = marginX, cropX1 = Math.max(marginX + 100, off.width - marginX);

      // Snap top/bottom crop bounds onto blank whitespace scanlines so lines are never sliced mid-glyph
      if (ctx && cropY1 > cropY0 + 10) {
        const searchTop = Math.max(0, cropY0 - Math.round(28 * ptPx));
        const searchBot = Math.min(off.height - 1, cropY1 + Math.round(28 * ptPx));
        const sh = searchBot - searchTop + 1;
        const img = ctx.getImageData(0, searchTop, off.width, sh).data;
        const rowInk = new Uint8Array(sh);
        const rowMn = new Int32Array(sh).fill(off.width);
        const rowMx = new Int32Array(sh).fill(-1);
        for (let y = 0; y < sh; y++) {
          const ro = y * off.width * 4;
          let mn = off.width, mx = -1;
          for (let x = marginX; x < off.width - marginX; x++) {
            const i = ro + x * 4;
            if (img[i] < 245 || img[i + 1] < 245 || img[i + 2] < 245) { if (x < mn) mn = x; if (x > mx) mx = x; }
          }
          if (mx >= mn) { rowInk[y] = 1; rowMn[y] = mn; rowMx[y] = mx; }
        }
        let rTop = Math.max(0, cropY0 - searchTop);
        let rBot = Math.min(sh - 1, cropY1 - searchTop);
        // If top boundary lands mid-line, walk upward to finish the current line cleanly (up to 18pt)
        const maxWalk = Math.round(18 * ptPx);
        let walked = 0;
        while (rTop > 0 && rowInk[rTop] && walked < maxWalk) { rTop--; walked++; }
        // Trim excess blank top rows
        while (rTop < rBot && !rowInk[rTop]) rTop++;
        // If bottom boundary lands mid-line, walk downward to finish the current line cleanly (up to 18pt)
        walked = 0;
        while (rBot < sh - 1 && rowInk[rBot] && walked < maxWalk) { rBot++; walked++; }
        // Trim excess blank bottom rows
        while (rBot > rTop && !rowInk[rBot]) rBot--;

        let mnX = off.width, mxX = -1;
        for (let y = rTop; y <= rBot; y++) {
          if (rowInk[y]) { if (rowMn[y] < mnX) mnX = rowMn[y]; if (rowMx[y] > mxX) mxX = rowMx[y]; }
        }
        const padY = Math.round(10 * dpr), padX = Math.round(14 * dpr);
        cropY0 = Math.max(0, searchTop + rTop - padY);
        cropY1 = Math.min(off.height, searchTop + rBot + padY);
        if (mxX > mnX) { cropX0 = Math.max(0, mnX - padX); cropX1 = Math.min(off.width, mxX + padX); }
      }

      const cropW = Math.max(100, cropX1 - cropX0), cropH = Math.max(36, cropY1 - cropY0);
      const out = document.createElement('canvas'); out.width = cropW; out.height = cropH;
      out.style.width = `${Math.round(cropW / dpr)}px`; out.style.height = `${Math.round(cropH / dpr)}px`;
      const octx = out.getContext('2d', { alpha: false })!;
      octx.fillStyle = '#ffffff'; octx.fillRect(0, 0, cropW, cropH);
      octx.drawImage(off, cropX0, cropY0, cropW, cropH, 0, 0, cropW, cropH);
      const card = document.createElement('div'); card.className = 'pinned-ref-card';
      card.dataset.cropPage = String(targetPage);
      card.dataset.cropYtop = String(Math.round(cropY0 / ptPx));
      card.dataset.cropYbot = String(Math.round(cropY1 / ptPx));
      card.appendChild(out);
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
