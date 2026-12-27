import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath } from '../../bridge/platform';
import { parseAuxLabels, type AuxLabelRecord } from '../../pdf/pointToCite';
import { t } from '../../ui/i18n';
import { afterSurfaceExit } from '../../ui/dom';
import type { ArticleTheoremObj } from './articleManager';

export interface PinnedRefTarget {
  kind: string;
  title: string;
  label: string;
  filePath: string;
  startLine: number;
  endLine: number;
  sourceExcerpt: string;
  auxNumber?: string;
}

export type PinnedAuxMapInput =
  | ReadonlyMap<string, AuxLabelRecord | { numberText?: string; num?: string; kind?: string }>
  | Record<string, string>
  | null
  | undefined;

export interface PinnedRefHeaderParts {
  heading: string;
  auxBadge: string;
  labelText: string;
}

const HIGHER_OVERLAY_SELECTOR = [
  'body > .modal-backdrop.visible',
  '.palette-backdrop.visible',
  '.popover.visible',
  '.tl-find-bar.visible',
  '.collab-drawer.visible',
  '.agent-drawer.visible',
  '.pdf-link-preview.visible',
].join(', ');

export function formatPinnedAuxNumber(rawNum: string, kind = '', label = ''): string {
  const num = rawNum.trim();
  if (!num) return '';
  const k = kind.toLowerCase();
  const isEq = k === 'equation' || k === 'eq' || k === '公式' || /^eq(?:n)?[:_-]/i.test(label);
  if (isEq) return /^\(.+\)$/.test(num) ? num : `(${num})`;
  const isSec = k === 'section' || k === 'sec' || k === '章节' || /^(?:sec|subsec|ch|chap|part)[:_-]/i.test(label);
  if (isSec) return num.startsWith('§') ? num : `§${num}`;
  return num;
}

export function resolvePinnedAuxNumber(
  label: string,
  auxLabels: PinnedAuxMapInput,
  fallbackKind = '',
): string {
  const key = label.trim();
  if (!key || !auxLabels) return '';
  if (auxLabels instanceof Map) {
    const rec = auxLabels.get(key);
    if (!rec) return '';
    const num = ('numberText' in rec ? rec.numberText : undefined) ?? ('num' in rec ? rec.num : undefined) ?? '';
    return formatPinnedAuxNumber(String(num), rec.kind || fallbackKind, key);
  }
  const raw = (auxLabels as Record<string, string>)[key];
  return typeof raw === 'string' ? formatPinnedAuxNumber(raw, fallbackKind, key) : '';
}

export function formatPinnedRefHeaderParts(
  target: PinnedRefTarget | null,
  auxNumber = '',
): PinnedRefHeaderParts {
  if (!target) {
    return {
      heading: t('pinRef.pinnedReference'),
      auxBadge: '',
      labelText: '',
    };
  }
  const kind = target.kind.trim();
  const title = target.title.trim();
  const heading = kind && title ? `${kind} · ${title}` : kind || title || t('pinRef.pinnedReference');
  const resolvedNum = auxNumber.trim() || (target.auxNumber ? formatPinnedAuxNumber(target.auxNumber, target.kind, target.label) : '');
  return {
    heading,
    auxBadge: resolvedNum,
    labelText: target.label.trim(),
  };
}

export class PinnedReferencePanel {
  private titleEl: HTMLElement;
  private auxEl: HTMLElement;
  private labelEl: HTMLElement;
  private badgeEl: HTMLElement;
  private jumpBtn: HTMLButtonElement;
  private closeBtn: HTMLButtonElement;
  private bodyEl: HTMLElement;
  private target: PinnedRefTarget | null = null;
  private auxLabels: ReadonlyMap<string, AuxLabelRecord | { numberText?: string; num?: string; kind?: string }> | Record<string, string> | null = null;
  private resolvedAuxNumber = '';
  private renderToken = 0;
  private heightPx = 212;
  private escBound = false;

  private readonly onEscKeyDown = (ev: KeyboardEvent): void => {
    if (!this.isOpen() || ev.defaultPrevented || ev.isComposing || ev.key !== 'Escape') return;
    const active = document.activeElement as Node | null;
    const focusInsidePanel = Boolean(active && this.rootEl.contains(active));
    if (!focusInsidePanel && document.querySelector(HIGHER_OVERLAY_SELECTOR)) return;
    ev.preventDefault();
    ev.stopPropagation();
    this.close();
  };

  constructor(private rootEl: HTMLElement, private onJump: (filePath: string, line: number) => void) {
    this.rootEl.innerHTML = `<div class="pinned-ref-resizer" id="pinned-ref-resizer" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="${t('pinRef.resizePinnedReference')}" title="${t('pinRef.dragToResize')}"></div>
      <div class="pinned-ref-head">
        <div class="pinned-ref-meta">
          <span class="pinned-ref-title" id="pinned-ref-title">${t('pinRef.pinnedReference')}</span>
          <span class="pinned-ref-aux" id="pinned-ref-aux" hidden></span>
          <span class="pinned-ref-label" id="pinned-ref-label" hidden></span>
          <span class="pinned-ref-badge" id="pinned-ref-badge">${t('pdfSourceBtn')}</span>
        </div>
        <div class="pinned-ref-actions">
          <button type="button" class="tb-btn" id="pinned-ref-jump" style="height:24px;font-size:12px;white-space:nowrap;flex-shrink:0">${t('pinRef.source')}</button>
          <button type="button" class="tb-btn" id="pinned-ref-close" aria-label="${t('diagClose')}" title="${t('findClose')}" style="height:24px;font-size:12px;white-space:nowrap;flex-shrink:0">${t('diagClose')}</button>
        </div>
      </div>
      <div class="pinned-ref-body" id="pinned-ref-body"></div>`;
    this.titleEl = this.rootEl.querySelector('#pinned-ref-title')!;
    this.auxEl = this.rootEl.querySelector('#pinned-ref-aux')!;
    this.labelEl = this.rootEl.querySelector('#pinned-ref-label')!;
    this.badgeEl = this.rootEl.querySelector('#pinned-ref-badge')!;
    this.jumpBtn = this.rootEl.querySelector('#pinned-ref-jump') as HTMLButtonElement;
    this.closeBtn = this.rootEl.querySelector('#pinned-ref-close') as HTMLButtonElement;
    this.bodyEl = this.rootEl.querySelector('#pinned-ref-body')!;
    this.jumpBtn.onclick = () => { if (this.target) this.onJump(this.target.filePath, this.target.startLine); };
    this.closeBtn.onclick = () => this.close();
    this.bindResizer(this.rootEl.querySelector('#pinned-ref-resizer') as HTMLElement);
  }

  private bindEscListener(): void {
    if (this.escBound || typeof window === 'undefined') return;
    this.escBound = true;
    window.addEventListener('keydown', this.onEscKeyDown, true);
  }

  private unbindEscListener(): void {
    if (!this.escBound || typeof window === 'undefined') return;
    this.escBound = false;
    window.removeEventListener('keydown', this.onEscKeyDown, true);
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
      else if (ev.key === 'Escape') { ev.preventDefault(); this.close(); }
    });
  }

  private syncHeaderDom(): void {
    const parts = formatPinnedRefHeaderParts(this.target, this.resolvedAuxNumber);
    this.titleEl.textContent = parts.heading;
    this.auxEl.textContent = parts.auxBadge;
    this.auxEl.hidden = !parts.auxBadge;
    this.labelEl.textContent = parts.labelText;
    this.labelEl.hidden = !parts.labelText;
  }

  public isOpen(): boolean { return this.rootEl.classList.contains('visible'); }
  public getTarget(): PinnedRefTarget | null { return this.target; }

  public matchTheorem(items: readonly ArticleTheoremObj[]): ArticleTheoremObj | null {
    const target = this.target;
    if (!target) return null;
    let match: ArticleTheoremObj | null = null;
    for (const item of items) {
      if (item.filePath !== target.filePath) continue;
      if (target.label ? item.label !== target.label : item.displayKind !== target.kind ||
          item.title !== target.title || !target.sourceExcerpt || item.sourceExcerpt !== target.sourceExcerpt) continue;
      if (match) return null;
      match = item;
    }
    return match;
  }

  public setAuxLabels(auxLabels: PinnedAuxMapInput): void {
    this.auxLabels = auxLabels ?? null;
    if (this.target?.label) {
      this.resolvedAuxNumber = resolvePinnedAuxNumber(this.target.label, this.auxLabels, this.target.kind)
        || (this.target.auxNumber ? formatPinnedAuxNumber(this.target.auxNumber, this.target.kind, this.target.label) : '');
      this.syncHeaderDom();
    }
  }

  public close(): void {
    this.renderToken++;
    this.target = null;
    this.resolvedAuxNumber = '';
    this.unbindEscListener();
    this.rootEl.classList.remove('visible');
    afterSurfaceExit(this.rootEl, () => { this.bodyEl.innerHTML = ''; });
    document.getElementById('editor-pane')?.classList.toggle('has-pinned-ref', false);
  }

  public destroy(): void {
    this.close();
  }

  public refreshLanguage(): void {
    const resizer = this.rootEl.querySelector<HTMLElement>('#pinned-ref-resizer');
    if (resizer) {
      resizer.setAttribute('aria-label', t('pinRef.resizePinnedReference'));
      resizer.title = t('pinRef.dragToResize');
    }
    this.jumpBtn.textContent = t('pinRef.source');
    this.closeBtn.textContent = t('diagClose');
    this.closeBtn.setAttribute('aria-label', t('diagClose'));
    this.closeBtn.title = t('findClose');
    this.syncHeaderDom();
  }

  public async pin(
    obj: ArticleTheoremObj | PinnedRefTarget,
    pdfPath: string,
    isCertifiedClean: boolean,
    auxLabels?: PinnedAuxMapInput,
  ): Promise<void> {
    if (auxLabels !== undefined) this.auxLabels = auxLabels ?? null;
    this.target = {
      kind: 'displayKind' in obj ? obj.displayKind : obj.kind,
      title: obj.title,
      label: obj.label,
      filePath: obj.filePath,
      startLine: obj.startLine,
      endLine: obj.endLine,
      sourceExcerpt: obj.sourceExcerpt,
      auxNumber: 'auxNumber' in obj ? obj.auxNumber : undefined,
    };
    this.resolvedAuxNumber = this.target.auxNumber
      ? formatPinnedAuxNumber(this.target.auxNumber, this.target.kind, this.target.label)
      : resolvePinnedAuxNumber(this.target.label, this.auxLabels, this.target.kind);
    this.refreshLanguage();
    this.jumpBtn.disabled = false;
    this.rootEl.classList.add('visible');
    document.getElementById('editor-pane')?.classList.toggle('has-pinned-ref', true);
    this.bindEscListener();
    await this.refreshContent(pdfPath, isCertifiedClean, !this.resolvedAuxNumber);
  }

  public updateOnSourceEdit(updatedObj: ArticleTheoremObj | null): void {
    if (!this.isOpen() || !this.target) return;
    if (updatedObj && !this.jumpBtn.disabled && updatedObj.sourceExcerpt === this.target.sourceExcerpt
        && updatedObj.startLine === this.target.startLine && updatedObj.endLine === this.target.endLine
        && updatedObj.filePath === this.target.filePath && updatedObj.label === this.target.label) return;
    this.renderToken++;
    if (!updatedObj) {
      this.badgeEl.textContent = t('pinRef.unavailable');
      this.jumpBtn.disabled = true;
      this.bodyEl.innerHTML = `<div style="color:var(--ink-muted);padding:10px">${t('pinRef.referenceTargetNotFound')}</div>`;
      return;
    }
    Object.assign(this.target, {
      filePath: updatedObj.filePath,
      title: updatedObj.title,
      startLine: updatedObj.startLine,
      endLine: updatedObj.endLine,
      sourceExcerpt: updatedObj.sourceExcerpt,
      label: updatedObj.label,
    });
    this.resolvedAuxNumber = resolvePinnedAuxNumber(this.target.label, this.auxLabels, this.target.kind) || this.resolvedAuxNumber;
    this.syncHeaderDom();
    this.jumpBtn.disabled = false;
    this.showSourceFallback(t('pinRef.sourceEdited'));
  }

  public async refreshAfterCompile(
    pdfPath: string,
    updatedObj: ArticleTheoremObj | null,
    auxLabels?: PinnedAuxMapInput,
  ): Promise<void> {
    if (!this.isOpen() || !this.target) return;
    if (auxLabels !== undefined) this.auxLabels = auxLabels ?? null;
    if (!updatedObj && this.jumpBtn.disabled) return;
    if (updatedObj) {
      this.jumpBtn.disabled = false;
      Object.assign(this.target, {
        filePath: updatedObj.filePath,
        title: updatedObj.title,
        startLine: updatedObj.startLine,
        endLine: updatedObj.endLine,
        sourceExcerpt: updatedObj.sourceExcerpt,
        label: updatedObj.label,
      });
    }
    this.resolvedAuxNumber = resolvePinnedAuxNumber(this.target.label, this.auxLabels, this.target.kind);
    this.syncHeaderDom();
    await this.refreshContent(pdfPath, true, auxLabels === undefined, true);
  }

  private async fetchLiveAuxNumber(pdfPath: string, token: number): Promise<void> {
    if (!this.target?.label || !bridge.isNative) return;
    const docDir = this.target.filePath ? dirnamePath(this.target.filePath) : '';
    const pdfHint = pdfPath || (this.target.filePath ? this.target.filePath.replace(/\.tex$/i, '.pdf') : '');
    if (!pdfHint && !this.target.filePath) return;
    try {
      const auxRes = await bridge.invoke<{ ok?: boolean; auxTexts?: string[] }>('tex.readAuxLabels', {
        pdfPath: pdfHint,
        docDir,
        rootPath: this.target.filePath,
      });
      if (token !== this.renderToken || !this.target) return;
      const parsed = parseAuxLabels(Array.isArray(auxRes?.auxTexts) ? auxRes.auxTexts : []);
      if (parsed.size > 0) {
        this.auxLabels = parsed;
        this.resolvedAuxNumber = resolvePinnedAuxNumber(this.target.label, parsed, this.target.kind);
        this.syncHeaderDom();
      }
    } catch { /* ignore unavailable .aux */ }
  }

  private async refreshContent(pdfPath: string, isCertifiedClean: boolean, shouldFetchAux = false, refreshing = false): Promise<void> {
    if (!this.target) return;
    const token = ++this.renderToken;
    const retain = refreshing && isCertifiedClean && !!pdfPath && bridge.isNative
      && !!this.bodyEl.querySelector('.pinned-ref-card');
    if (!retain) this.showSourceFallback(t('pdfSourceBtn'));
    if (shouldFetchAux && this.target.label) {
      void this.fetchLiveAuxNumber(pdfPath, token);
    }
    if (!isCertifiedClean || !pdfPath || !bridge.isNative) return;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined;
    let replaced = false;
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
      const contentHits = hits.filter((h) => !isMacroWrapperLine(h.line - startL));
      const primaryHits = contentHits.length ? contentHits : hits;
      const pageCounts = new Map<number, number>();
      for (const h of primaryHits) pageCounts.set(h.page, (pageCounts.get(h.page) || 0) + 1);
      const targetPage = [...pageCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      const pageContentHits = primaryHits.filter((h) => h.page === targetPage);
      if (!pageContentHits.length) return;

      const contentMinTop = Math.min(...pageContentHits.map((h) => h.y - h.h));
      const contentMaxBot = Math.max(...pageContentHits.map((h) => h.y));
      const validHits = hits.filter((h) =>
        h.page === targetPage && (h.y - h.h) >= contentMinTop - 36 && h.y <= contentMaxBot + 36
      );
      const useHits = validHits.length ? validHits : pageContentHits;
      const boxTopPt = Math.min(...useHits.map((h) => h.y - h.h));
      const boxBotPt = Math.max(...useHits.map((h) => h.y));

      const { openAuthenticPdfTask, renderPdfPageToCanvas } = await import('../../pdf/pdfViewer');
      if (token !== this.renderToken) return;
      task = openAuthenticPdfTask(pdfPath);
      const doc = await task.promise;
      if (token !== this.renderToken) return;
      const page = await doc.getPage(targetPage);
      if (token !== this.renderToken) return;
      const vp1 = page.getViewport({ scale: 1.0 });
      const rawTopPt = Math.max(8, boxTopPt - 10);
      const rawBotPt = Math.min(vp1.height - 8, boxBotPt + 5);
      if (rawBotPt - rawTopPt < 14 || rawBotPt - rawTopPt > vp1.height * 0.72) return;

      const scale = Math.min(1.65, Math.max(320, this.bodyEl.clientWidth - 48) / (vp1.width * 0.86));
      const off = await renderPdfPageToCanvas(page, scale);
      if (token !== this.renderToken) return;

      // The viewer caps canvas pixels on large pages and high-DPI screens.
      const ptPx = off.height / vp1.height;
      const dpr = ptPx / scale;
      const ctx = off.getContext('2d', { alpha: false, willReadFrequently: true });
      const marginX = Math.round(off.width * 0.05);
      let cropY0 = Math.max(0, Math.round(rawTopPt * ptPx));
      let cropY1 = Math.min(off.height - 1, Math.round(rawBotPt * ptPx));
      let cropX0 = marginX, cropX1 = Math.max(marginX + 100, off.width - marginX);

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
        const maxWalk = Math.round(18 * ptPx);
        let walked = 0;
        while (rTop > 0 && rowInk[rTop] && walked < maxWalk) { rTop--; walked++; }
        while (rTop < rBot && !rowInk[rTop]) rTop++;
        walked = 0;
        while (rBot < sh - 1 && rowInk[rBot] && walked < maxWalk) { rBot++; walked++; }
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
      off.width = off.height = 0;
      const card = document.createElement('div'); card.className = 'pinned-ref-card';
      card.dataset.cropPage = String(targetPage);
      card.dataset.cropYtop = String(Math.round(cropY0 / ptPx));
      card.dataset.cropYbot = String(Math.round(cropY1 / ptPx));
      card.appendChild(out);
      this.badgeEl.textContent = 'PDF'; this.bodyEl.innerHTML = ''; this.bodyEl.appendChild(card);
      replaced = true;
    } catch { /* keep clean source fallback */ }
    finally {
      if (task) void task.destroy().catch(() => {});
      if (retain && !replaced && token === this.renderToken) this.showSourceFallback(t('pdfSourceBtn'));
    }
  }

  private showSourceFallback(badge: string): void {
    if (!this.target) return;
    this.badgeEl.textContent = badge;
    const pre = document.createElement('pre'); pre.className = 'pinned-ref-source'; pre.textContent = this.target.sourceExcerpt;
    this.bodyEl.innerHTML = ''; this.bodyEl.appendChild(pre);
  }
}
