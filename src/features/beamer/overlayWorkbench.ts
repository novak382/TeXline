import type * as pdfjsLib from 'pdfjs-dist';
import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L } from '../../ui/i18n';
import type { BeamerFrame } from './beamerParser';

export interface OverlayItem {
  id: number;
  lineIndex: number;
  previewText: string;
  startStep: number;
  endStep: number | null;
}

function splitLineComment(line: string): { code: string; comment: string } {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%') {
      let bs = 0;
      for (let j = i - 1; j >= 0 && line[j] === '\\'; j--) bs++;
      if ((bs & 1) === 0) return { code: line.slice(0, i), comment: line.slice(i) };
    }
  }
  return { code: line, comment: '' };
}

export function parseOverlayItems(src: string): OverlayItem[] {
  const items: OverlayItem[] = [];
  let step = 1;
  src.split('\n').forEach((line, i) => {
    const { code } = splitLineComment(line);
    if (/\\pause\b/.test(code)) { step++; return; }
    const m = /^(\s*\\item)(?:<([^>]*)>)?(?:\[([^\]]*)\])?(?:<([^>]*)>)?(.*)$/.exec(code);
    if (!m) return;
    const rawSpec = (m[2] || m[4] || '').trim();
    let start = step;
    let end: number | null = null;
    if (rawSpec) {
      const rm = /^(\d+)-(\d*)$/.exec(rawSpec);
      if (rm) {
        start = parseInt(rm[1], 10);
        end = rm[2] ? parseInt(rm[2], 10) : null;
      } else if (/^\d+$/.test(rawSpec)) {
        start = end = parseInt(rawSpec, 10);
      }
    }
    const labelPrefix = m[3] ? `[${m[3].trim()}] ` : '';
    const preview = `${labelPrefix}${(m[5] || '').trim()}`.trim();
    items.push({
      id: items.length + 1,
      lineIndex: i,
      previewText: preview || L(`(第 ${items.length + 1} 项)`, `(Item ${items.length + 1})`),
      startStep: start,
      endStep: end,
    });
  });
  return items;
}

export function rebuildFrameWithOverlays(src: string, items: OverlayItem[]): string {
  const itemByLine = new Map<number, OverlayItem>();
  for (const it of items) itemByLine.set(it.lineIndex, it);

  const outLines: string[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const origLine = lines[i];
    const { code, comment } = splitLineComment(origLine);

    // Preserve comment lines and blank lines untouched; drop standalone \pause lines cleanly
    if (/^\s*\\pause\b\s*$/.test(code) && !comment) {
      continue;
    }

    let nextCode = code.includes('\\pause') ? code.replace(/\\pause\b[ \t]*/g, '') : code;
    const it = itemByLine.get(i);
    if (it) {
      const spec = it.endStep === null
        ? (it.startStep <= 1 ? '' : `<${it.startStep}->`)
        : it.endStep === it.startStep
          ? `<${it.startStep}>`
          : `<${it.startStep}-${it.endStep}>`;
      nextCode = nextCode.replace(/^(\s*\\item)(?:<[^>]*>)?(\[[^\]]*\])?(?:<[^>]*>)?/, (_full, lead, optLabel) => `${lead}${spec}${optLabel || ''}`);
    }
    outLines.push(nextCode + comment);
  }
  return outLines.join('\n');
}

export function openOverlayWorkbench(opts: { fullDoc: string; frame: BeamerFrame; workDir: string; engine: string; onApply: (newFrameSrc: string) => void }): void {
  const items = parseOverlayItems(opts.frame.rawSource);
  let draftSrc = opts.frame.rawSource, pdfDoc: pdfjsLib.PDFDocumentProxy | null = null, activePage = 1;
  const { box, close } = mountModal({
    onClose: () => { pdfDoc?.destroy(); pdfDoc = null; },
    html: `<div class="wb-header"><strong class="wb-header-title">${L('逐步显示', 'Overlays')} · ${escHtml(opts.frame.title)}</strong><div class="wb-toolbar"><button class="btn-subtle" id="ov-seq">${L('逐条显示', 'One by One')}</button><button class="btn-subtle" id="ov-all1">${L('全部显示', 'Show All')}</button><button class="btn-subtle" id="ov-refresh">${L('刷新预览', 'Refresh Preview')}</button></div></div>
      <div class="wb-split">
        <div class="workbench-preview" style="padding:14px"><div id="ov-canvas-wrap" style="display:flex;align-items:center;justify-content:center;flex:1;overflow:auto;width:100%"><span class="wb-empty">${L('暂无预览', 'No Preview')}</span></div><div style="display:flex;align-items:center;gap:10px;padding-top:10px"><button class="btn-subtle" id="ov-prev">${L('上一步', 'Previous')}</button><span id="ov-step-label" style="font-size:12.4px;color:var(--ink-secondary);font-variant-numeric:tabular-nums">${L('步骤 1 / 1', 'Step 1 / 1')}</span><button class="btn-subtle" id="ov-next">${L('下一步', 'Next')}</button></div></div>
        <div class="workbench-inspector" id="ov-list"></div>
      </div>
      <div class="workbench-foot"><span></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="ov-cancel">${L('取消', 'Cancel')}</button><button class="btn-save" id="ov-apply">${L('应用', 'Apply')}</button></div></div>`,
  });

  const listEl = qs(box, '#ov-list'), canvasWrap = qs(box, '#ov-canvas-wrap'), stepLabel = qs(box, '#ov-step-label');
  const syncDraft = () => { draftSrc = rebuildFrameWithOverlays(opts.frame.rawSource, items); };
  const renderItems = () => {
    listEl.innerHTML = '';
    if (!items.length) { listEl.innerHTML = `<div style="padding:12px;font-size:12.5px;color:var(--ink-muted)">${L('无 <code>\\item</code> 列表项', 'No <code>\\item</code> entries found')}</div>`; return; }
    for (const it of items) {
      const card = document.createElement('div'); card.className = 'wb-card';
      card.innerHTML = `<div style="font-size:12.5px;font-weight:500;margin-bottom:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(it.previewText)}</div>
        <div style="display:flex;align-items:center;gap:8px;font-size:12px"><span>${L('出现', 'From')}</span><input type="number" min="1" max="40" value="${it.startStep}" class="settings-num ov-start" style="width:54px;height:26px" /><label class="chk-row" style="font-size:12px"><input type="checkbox" class="ov-cont" ${it.endStep === null ? 'checked' : ''} /><span>${L('持续', 'Keep')}</span></label><input type="number" min="1" max="40" value="${it.endStep ?? it.startStep}" class="settings-num ov-end" style="width:54px;height:26px;${it.endStep === null ? 'opacity:0.4' : ''}" ${it.endStep === null ? 'disabled' : ''} /></div>`;
      const sIn = qs<HTMLInputElement>(card, '.ov-start'), cIn = qs<HTMLInputElement>(card, '.ov-cont'), eIn = qs<HTMLInputElement>(card, '.ov-end');
      sIn.oninput = () => { it.startStep = Math.max(1, Math.min(40, parseInt(sIn.value, 10) || 1)); syncDraft(); };
      cIn.onchange = () => { it.endStep = cIn.checked ? null : Math.max(it.startStep, parseInt(eIn.value, 10) || it.startStep); eIn.disabled = cIn.checked; eIn.style.opacity = cIn.checked ? '0.4' : '1'; syncDraft(); };
      eIn.oninput = () => { it.endStep = Math.max(it.startStep, Math.min(40, parseInt(eIn.value, 10) || it.startStep)); syncDraft(); };
      listEl.appendChild(card);
    }
  };
  const renderPage = async (pNum: number) => {
    if (!pdfDoc) return;
    activePage = Math.max(1, Math.min(pNum, pdfDoc.numPages));
    stepLabel.textContent = L(`步骤 ${activePage} / ${pdfDoc.numPages}`, `Step ${activePage} / ${pdfDoc.numPages}`);
    const page = await pdfDoc.getPage(activePage);
    const cv = await renderPdfPageToCanvas(page, Math.min(1.8, (canvasWrap.clientWidth - 24) / page.getViewport({ scale: 1 }).width));
    cv.style.boxShadow = '0 2px 10px rgba(0,0,0,0.08)';
    canvasWrap.innerHTML = ''; canvasWrap.appendChild(cv);
  };
  qs(box, '#ov-seq').onclick = () => { items.forEach((it, idx) => { it.startStep = idx + 1; it.endStep = null; }); syncDraft(); renderItems(); };
  qs(box, '#ov-all1').onclick = () => { items.forEach((it) => { it.startStep = 1; it.endStep = null; }); syncDraft(); renderItems(); };
  qs(box, '#ov-prev').onclick = () => void renderPage(activePage - 1);
  qs(box, '#ov-next').onclick = () => void renderPage(activePage + 1);
  qs(box, '#ov-refresh').onclick = async () => {
    canvasWrap.innerHTML = `<span style="color:var(--ink-muted);font-size:12.5px">${L('正在使用项目导言编译预览…', 'Compiling preview with project preamble…')}</span>`;
    const preEnd = opts.fullDoc.indexOf('\\begin{document}');
    const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
      workDir: opts.workDir, texSource: `${preEnd > 0 ? opts.fullDoc.slice(0, preEnd) : '\\documentclass{beamer}\n'}\n\\begin{document}\n${draftSrc}\n\\end{document}\n`,
      engine: opts.engine, jobTag: 'beamer_overlay', baseName: 'overlay_preview',
    });
    if (!res?.ok || !res.pdfPath) { canvasWrap.innerHTML = `<span style="color:var(--accent-danger);font-size:12.5px">${L('预览编译失败，请检查当前页源码', 'Preview compilation failed — check slide source')}</span>`; return; }
    pdfDoc?.destroy(); pdfDoc = await openAuthenticPdfTask(res.pdfPath).promise;
    await renderPage(1);
  };
  qs(box, '#ov-cancel').onclick = close;
  qs(box, '#ov-apply').onclick = () => { opts.onApply(draftSrc); close(); };
  renderItems();
}
