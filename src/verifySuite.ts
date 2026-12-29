import { EditorSelection, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { bridge, type PreviewDone } from './bridge/nativeBridge';
import { wrapSelectionWithBracket, duplicateLines, deleteSelectedLines, toggleLatexComment, smartLatexEnter, toggleInlineDisplayMath } from './editor/latexEditor';
import { parseSnippetBody } from './features/completion/completionEngine';
import { parseBeamerFrames } from './features/beamer/beamerParser';
import { getLastManuscriptBuildMs } from './editor/manuscriptDecorations';
import { explainTexDiagnostic, t as localized } from './ui/i18n';
import { extractLatexMacros } from './editor/macroExtractor';
import { getDynamicKatexMacros } from './editor/mathPreview';
import { cycleLatexDelimiterSize } from './editor/delimiterCycle';
import { computeLineDiffHunks, buildMergedFromHunks, HunkChoice } from './features/collaboration/hunkDiff';
import { analyzeManuscriptPreflight } from './features/article/preflightAnalyzer';
import { resolveLabelInText, pickRefLabelAtColumn } from './editor/hoverPeek';
import { renderMathToElement, loadKatex } from './editor/mathPreview';
import { applyAppearanceToDocument } from './ui/appearanceRuntime';
import type { TeXlineAppInstance } from './main';

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
const joinWinPath = (dir: string, ...parts: string[]) => parts.reduce((acc, p) => `${acc}\\${p.replace(/^[\\/]+/, '')}`, dir.replace(/[\\/]+$/, ''));
const pct = (arr: number[], p: number) => {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] * 100) / 100;
};
const statsMs = (arr: number[]) => ({
  count: arr.length,
  p50Ms: pct(arr, 0.5),
  p95Ms: pct(arr, 0.95),
  maxMs: arr.length ? Math.round(Math.max(...arr) * 100) / 100 : 0,
  avgMs: arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 100) / 100 : 0,
});

async function runBookScaleStressSuite(app: TeXlineAppInstance, verifyDir: string, cfg: Record<string, string>): Promise<void> {
  const out: Record<string, any> = { dpi: window.devicePixelRatio, viewport: { width: window.innerWidth, height: window.innerHeight }, angles: {} };
  const resetToSingleTab = async (filePath: string) => {
    await app.openFileByPath(filePath);
    const keepId = (app as any).activeBufferId;
    const extras = app.openBuffers.filter((b) => b.id !== keepId).map((b) => b.id);
    for (const bid of extras) {
      const idx = app.openBuffers.findIndex((b) => b.id === bid);
      if (idx >= 0) app.openBuffers.splice(idx, 1);
    }
    (app as any).renderBufferTabs?.();
    await sleep(160);
  };
  await loadKatex();

  // Angle 1: 50,000-line (~3.5 MB) Mega-Book Typing, Math & Scroll Stress
  {
    const tLoad0 = performance.now();
    const opened = await app.openFileByPath(cfg.book50kTex);
    const loadMs = Math.round((performance.now() - tLoad0) * 100) / 100;
    const totalLines = app.editor.getLineCount();
    const totalChars = app.editor.getDocLength();

    // Jump to middle (line 25,000) and run 50 rapid prose keystrokes
    const midLine = Math.min(totalLines, 25000);
    app.editor.jumpToLine(midLine, false);
    await sleep(80);
    const proseTimes: number[] = [];
    for (let i = 0; i < 50; i++) {
      const pos = app.editor.view.state.selection.main.head;
      const t0 = performance.now();
      app.editor.view.dispatch({ changes: { from: pos, to: pos, insert: i % 10 === 9 ? ' ' : 'a' }, selection: EditorSelection.cursor(pos + 1) });
      proseTimes.push(performance.now() - t0);
    }

    // Move inside inline math on a middle line and run 30 rapid math keystrokes
    const doc = app.editor.view.state.doc;
    let mathPos = doc.line(midLine).from;
    for (let ln = midLine; ln < Math.min(totalLines, midLine + 40); ln++) {
      const txt = doc.line(ln).text;
      const dIdx = txt.indexOf('$');
      if (dIdx >= 0 && txt.indexOf('$', dIdx + 1) > dIdx + 1) { mathPos = doc.line(ln).from + dIdx + 2; break; }
    }
    app.editor.view.dispatch({ selection: EditorSelection.cursor(mathPos) });
    await sleep(60);
    const mathTimes: number[] = [];
    for (let i = 0; i < 30; i++) {
      const pos = app.editor.view.state.selection.main.head;
      const t0 = performance.now();
      app.editor.view.dispatch({ changes: { from: pos, to: pos, insert: '+x' }, selection: EditorSelection.cursor(pos + 2) });
      mathTimes.push(performance.now() - t0);
    }

    // 50 rapid cursor + scroll traversals across the 50k-line book
    const navTimes: number[] = [];
    for (let i = 0; i < 50; i++) {
      const targetLn = 1 + Math.floor(((i * 997) % Math.max(1, totalLines - 2)));
      const t0 = performance.now();
      const lf = app.editor.view.state.doc.line(targetLn).from;
      app.editor.view.dispatch({ selection: EditorSelection.cursor(lf) });
      app.editor.setScrollTop((i / 50) * Math.max(1000, app.editor.view.scrollDOM.scrollHeight - 700));
      app.contextChips.update(app.editor.view, false);
      navTimes.push(performance.now() - t0);
    }
    await sleep(80);
    const proseStats = statsMs(proseTimes), mathStats = statsMs(mathTimes), navStats = statsMs(navTimes);
    out.angles.angle1_megaBook50k = {
      opened, totalLines, totalChars, loadMs,
      proseKeystrokes: proseStats, mathKeystrokes: mathStats, cursorScrollTraversal: navStats,
      pass: Boolean(opened && totalLines >= 48000 && proseStats.p95Ms < 16 && mathStats.p95Ms < 16 && navStats.p95Ms < 16),
    };
  }

  // Angle 3: Book-Scale Virtualized Sidebar Stress (on the already-loaded 50k book)
  {
    const tRef0 = performance.now();
    await app.refreshArticleAndSymbols();
    const structMs = Math.round((performance.now() - tRef0) * 100) / 100;
    const tabStats: Record<string, any> = {};
    for (const tab of ['sections', 'theorems', 'labels'] as const) {
      app.settings.sidebarTab = tab;
      const t0 = performance.now();
      app.renderSidebar();
      const renderMs = Math.round((performance.now() - t0) * 100) / 100;
      tabStats[tab] = { renderMs, ...app.getSidebarDomStats() };
    }
    // Verify virtualized sidebar scroll extent actually reaches the very last label (non-shrinking spacers)
    const sbList = document.getElementById('sidebar-list');
    let lastLabelReachableOk = false;
    if (sbList) {
      sbList.scrollTop = sbList.scrollHeight;
      sbList.dispatchEvent(new Event('scroll'));
      await sleep(60);
      const renderedTexts = Array.from(sbList.querySelectorAll('.sidebar-item')).map((n) => n.textContent || '');
      lastLabelReachableOk = sbList.scrollHeight >= tabStats.labels.totalItems * 28 && renderedTexts.some((t) => t.includes('eq:e1000'));
      sbList.scrollTop = 0;
      sbList.dispatchEvent(new Event('scroll'));
      await sleep(30);
    }
    // Filter typing responsiveness on 3,000 labels
    const filterInp = document.getElementById('sidebar-filter-input') as HTMLInputElement | null;
    const filterTimes: number[] = [];
    if (filterInp) {
      for (const q of ['eq', 'eq:1', 'eq:12', 'thm', '']) {
        const t0 = performance.now();
        filterInp.value = q;
        filterInp.dispatchEvent(new Event('input'));
        filterTimes.push(performance.now() - t0);
      }
    }
    app.settings.sidebarTab = 'sections';
    app.renderSidebar();
    const maxButtons = Math.max(tabStats.sections.renderedButtons, tabStats.theorems.renderedButtons, tabStats.labels.renderedButtons);
    out.angles.angle3_virtualSidebar = {
      structMs, tabStats, filterTyping: statsMs(filterTimes), maxLiveButtons: maxButtons, lastLabelReachableOk,
      pass: Boolean(tabStats.labels.totalItems >= 2500 && tabStats.labels.virtualized && maxButtons <= 100 && tabStats.labels.renderMs < 20 && lastLabelReachableOk),
    };
  }

  // Angle 5: 50,000-Line Find & Replace-All (1,000 Matches) + 1-Step Undo
  {
    await app.openFindBar(true);
    await sleep(60);
    const findInp = document.getElementById('tl-find-input') as HTMLInputElement | null;
    const repInp = document.getElementById('tl-replace-input') as HTMLInputElement | null;
    const repAllBtn = document.getElementById('tl-replace-all') as HTMLButtonElement | null;
    const findTimes: number[] = [];
    if (findInp && repInp && repAllBtn) {
      for (const q of ['S', 'Sp', 'Spe', 'Spec', 'STRESS_TOKEN_ALPHA']) {
        const t0 = performance.now();
        findInp.value = q;
        findInp.dispatchEvent(new Event('input'));
        findTimes.push(performance.now() - t0);
      }
      await sleep(160);
      repInp.value = 'STRESS_TOKEN_BETA';
      repInp.dispatchEvent(new Event('input'));
      const tRep0 = performance.now();
      repAllBtn.click();
      const replaceAllMs = Math.round((performance.now() - tRep0) * 100) / 100;
      const tUndo0 = performance.now();
      undo(app.editor.view);
      const undoMs = Math.round((performance.now() - tUndo0) * 100) / 100;
      const findStats = statsMs(findTimes);
      out.angles.angle5_findReplace50k = {
        findTyping: findStats, replaceAllMs, undoMs,
        pass: Boolean(findStats.p95Ms < 30 && replaceAllMs < 500 && undoMs < 200),
      };
    }
    app.findBar?.close();
  }

  // Angle 2: 20,000-Char Single Unwrapped Mega-Paragraph + Heavy Math
  {
    const opened2 = await app.openFileByPath(cfg.singleLine20kTex);
    const lineLen = app.editor.view.state.doc.line(Math.min(app.editor.getLineCount(), 4)).length;
    const midOff = app.editor.view.state.doc.line(Math.min(app.editor.getLineCount(), 4)).from + Math.floor(lineLen / 2);
    app.editor.view.dispatch({ selection: EditorSelection.cursor(midOff) });
    await sleep(60);
    const times2: number[] = [];
    for (let i = 0; i < 30; i++) {
      const p = app.editor.view.state.selection.main.head;
      const t0 = performance.now();
      app.editor.view.dispatch({ changes: { from: p, to: p, insert: i % 5 === 0 ? '$y$' : 'z' }, selection: EditorSelection.cursor(p + (i % 5 === 0 ? 3 : 1)) });
      times2.push(performance.now() - t0);
    }
    const s2 = statsMs(times2);
    out.angles.angle2_singleLine20k = {
      opened: opened2, lineLen, keystrokes: s2,
      pass: Boolean(opened2 && lineLen >= 18000 && s2.p95Ms < 16),
    };
  }

  // Angle 4: Multi-File Book (15 \input Chapters + 1,500-Entry .bib) Cold vs Warm Cache
  {
    const opened4 = await app.openFileByPath(cfg.multiBookTex);
    app.clearExternalCaches();
    const tCold0 = performance.now();
    await app.refreshArticleAndSymbols();
    const coldMs = Math.round((performance.now() - tCold0) * 100) / 100;
    const tWarm0 = performance.now();
    await app.refreshArticleAndSymbols();
    const warmMs = Math.round((performance.now() - tWarm0) * 100) / 100;
    out.angles.angle4_multiFileBookCache = {
      opened: opened4,
      scannedFiles: app.articleStruct?.files.length || 0,
      sectionsCount: app.articleStruct?.sections.length || 0,
      theoremsCount: app.articleStruct?.theorems.length || 0,
      coldMs, warmMs,
      pass: Boolean(opened4 && (app.articleStruct?.files.length || 0) >= 15 && warmMs < coldMs && warmMs < 25),
    };
  }

  // Angle 6: 150-Page Real Compiled Book PDF Virtualization & LRU Canvas Pool
  {
    const pdfPath = cfg.book150pPdf;
    const pendingPerf = new Map<string, (ev: any) => void>();
    const unsub = bridge.on('pdf.stateChanged', (ev: any) => {
      if (ev?.verifyKind === 'pdfPerf' && ev.reqId && pendingPerf.has(ev.reqId)) {
        const fn = pendingPerf.get(ev.reqId)!; pendingPerf.delete(ev.reqId); fn(ev);
      }
    });
    const sendPdfPerf = (cmd: 'stats' | 'jump' | 'zoom' | 'reload' | 'overlapZoom' | 'search' | 'dock', extra: Record<string, unknown> = {}) =>
      new Promise<any>((resolve) => {
        const reqId = `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const tm = window.setTimeout(() => { pendingPerf.delete(reqId); resolve({ timeout: true }); }, cmd === 'stats' ? 620 : 20000);
        pendingPerf.set(reqId, (ev) => { window.clearTimeout(tm); resolve(ev); });
        void bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoPerfCmd: cmd, demoReqId: reqId, ...extra });
      });

    const tOpen0 = performance.now();
    await bridge.invoke('window.openPdf', { pdfPath, title: 'book_150p.pdf', focus: false });
    let stInit;
    do {
      await sleep(180);
      stInit = await sendPdfPerf('stats');
    } while ((!stInit?.totalPages || !stInit?.activeCanvases) && performance.now() - tOpen0 < 10000);
    const openToFirstPageMs = Math.round((performance.now() - tOpen0) * 100) / 100;
    const stJump75 = await sendPdfPerf('jump', { demoGoPage: 75 });
    const stJump150 = await sendPdfPerf('jump', { demoGoPage: 150 });
    const stJump40 = await sendPdfPerf('jump', { demoGoPage: 40 });
    const stJump110 = await sendPdfPerf('jump', { demoGoPage: 110 });
    const stJump1 = await sendPdfPerf('jump', { demoGoPage: 1 });
    const stZoom = await sendPdfPerf('zoom', { demoZoomScale: 1.35 });
    const stOverlapZoom = await sendPdfPerf('overlapZoom');
    const stReload = await sendPdfPerf('reload');
    await sleep(920);
    await bridge.invoke('debug.capturePng', {path: joinWinPath(verifyDir, 'reading-count.png'), target: 'pdf'});
    const dock = await sendPdfPerf('dock');
    await sleep(220);
    await bridge.invoke('debug.capturePng', {path: joinWinPath(verifyDir, 'reading-dock.png'), target: 'pdf'});
    const lookup = [];
    for (const query of ['spectral','spectral','probability','non-backtracking']) {
      const r = await sendPdfPerf('search', { query });
      lookup.push([query, r.elapsedMs, r.errMsg, r.lookup]);
    }
    unsub();

    const samples = [stInit, stJump75, stJump150, stJump40, stJump110, stJump1, stZoom, stOverlapZoom, stReload];
    const peakCanvases = Math.max(...samples.map((s) => Number(s?.activeCanvases || 0)));
    const totalPages = Number(stInit?.totalPages || 0);
    const overlapZoomHydratedOk = Boolean(!stOverlapZoom?.timeout && !stOverlapZoom?.errMsg && Number(stOverlapZoom?.activeCanvases || 0) > 0);
    out.angles.angle6_bookPdf150Pages = {
      totalPages,
      openToFirstPageMs, dock: dock.geometry, lookup,
      jump75Ms: stJump75?.elapsedMs,
      jump75Page: stJump75?.currentPage,
      jump150Ms: stJump150?.elapsedMs,
      jump150Page: stJump150?.currentPage,
      jump1Ms: stJump1?.elapsedMs,
      zoomMs: stZoom?.elapsedMs,
      overlapZoomMs: stOverlapZoom?.elapsedMs,
      overlapZoomHydratedOk,
      doubleBufferReloadMs: stReload?.elapsedMs,
      peakActiveCanvases: peakCanvases,
      maxHydratedCap: stInit?.maxHydratedCap,
      finalActiveCanvases: stReload?.activeCanvases,
      pass: Boolean(
        totalPages >= 140 && !samples.some((s) => s?.timeout || s?.errMsg)
        && stJump75?.currentPage === 75 && stJump150?.currentPage === 150
        && peakCanvases > 0 && peakCanvases <= 20 && overlapZoomHydratedOk
      ),
    };
  }

  out.allPassed = Object.values(out.angles).every((a: any) => Boolean(a?.pass));
  await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'stress_report.json'), text: JSON.stringify(out, null, 2) });
  await sleep(120);
  await bridge.invoke('window.close');
}

async function runOnboardingRecorder(app: TeXlineAppInstance, verifyDir: string, cfg: Record<string, any>): Promise<void> {
  const manifest: Record<string, any> = { dpi: window.devicePixelRatio, scenes: {} };
  const capture = async (rel: string, target: 'editor' | 'pdf' = 'editor', waitMs = 260) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, rel), target });
  };
  const normRect = (el: Element | null) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    return { x: Number(((r.left + r.width / 2) / w).toFixed(4)), y: Number(((r.top + r.height / 2) / h).toFixed(4)) };
  };
  const setWin = async (target: 'editor' | 'pdf', x: number, y: number, width: number, height: number) => {
    await bridge.invoke('window.setBounds', { target, x, y, width, height, maximized: false, animate: false }).catch(() => {});
    await sleep(160);
  };
  const resetToSingleTab = async (filePath: string) => {
    await app.openFileByPath(filePath);
    const keepId = (app as any).activeBufferId;
    const extras = app.openBuffers.filter((b) => b.id !== keepId).map((b) => b.id);
    for (const bid of extras) {
      const idx = app.openBuffers.findIndex((b) => b.id === bid);
      if (idx >= 0) app.openBuffers.splice(idx, 1);
    }
    (app as any).renderBufferTabs?.();
    await sleep(160);
  };
  await loadKatex();

  const langs: Array<'zh' | 'en'> = Array.isArray(cfg.langs) ? cfg.langs : ['zh', 'en'];
  const baseDir = String(cfg.projectsDir || '');

  for (const lg of langs) {
    const en = lg === 'en';
    const sc: Record<string, any> = {};
    manifest.scenes[lg] = sc;

    // Apply clean light default state for this language
    app.settings.language = lg;
    app.settings.darkTheme = false;
    app.settings.themePalette = 'light-classic';
    app.settings.enabledExtensions = { ...(app.settings.enabledExtensions || {}), appearanceThemes: false };
    app.settings.showStatusAi = true;
    app.settings.autoDetectSlides = true;
    app.settings.editorHoverPeekEnabled = true;
    app.settings.pdfHoverPreviewEnabled = true;
    app.applyLanguageUi();
    app.applySettingsToDom();
    app.saveSettings({ language: lg, darkTheme: false, themePalette: 'light-classic', showStatusAi: true, autoDetectSlides: true });
    await sleep(180);

    const mathTex = joinWinPath(baseDir, 'math', `spectral_${lg}.tex`);
    const mathPdf = joinWinPath(baseDir, 'math', `spectral_${lg}.pdf`);
    const diffPdf = joinWinPath(baseDir, 'diff', en ? 'diff_rev_en.pdf' : 'diff_rev.pdf');
    const archTex = joinWinPath(baseDir, 'arch', `arch_${lg}.tex`);
    const archPdf = joinWinPath(baseDir, 'arch', `arch_${lg}.pdf`);
    const astroTex = joinWinPath(baseDir, 'astro', `astro_${lg}.tex`);
    const humTex = joinWinPath(baseDir, 'hum', `hum_${lg}.tex`);

    // ---------------------------------------------------------
    // SCENE 1: Workspace (Twin Floating Folio -> Hover Peek -> Pinned PDF Crop + 2.5x Loupe -> Dual Window)
    // ---------------------------------------------------------
    await bridge.invoke('window.closePdf').catch(() => {});
    await app.setWindowLayoutMode('single', false);
    await setWin('editor', 80, 60, 1380, 820);
    await resetToSingleTab(mathTex);
    app.settings.showOutline = false;
    app.applySettingsToDom();
    await sleep(360);
    // Scroll editor so both Eq (1) and Theorem 1 (\eqref{eq:ihara}) are nicely framed
    app.editor.jumpToLine(28, false);
    app.editor.view.dispatch({ selection: EditorSelection.cursor(app.editor.getText().indexOf('\\section{') >= 0 ? app.editor.getText().indexOf('\\section{') : 0) });
    app.editor.setScrollTop(240);
    // Ensure embedded PDF is rendered cleanly
    if (app.embeddedPdf) {
      await app.embeddedPdf.loadPdf(mathPdf);
      await sleep(480);
    }
    await capture(`${lg}_ws_1_single.png`, 'editor', 220);

    // Trigger real CodeMirror hover tooltip on \eqref{eq:ihara}
    const mathTxt = app.editor.getText();
    const eqRefIdx = mathTxt.indexOf('\\eqref{eq:ihara}');
    let hoverPt = { x: 0.28, y: 0.64 };
    if (eqRefIdx >= 0) {
      const pos = eqRefIdx + 8;
      app.editor.view.dispatch({ selection: EditorSelection.cursor(pos) });
      app.editor.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      await sleep(180);
      const coords = app.editor.view.coordsAtPos(pos);
      if (coords) {
        const cx = (coords.left + coords.right) / 2;
        const cy = (coords.top + coords.bottom) / 2;
        hoverPt = { x: Number((cx / window.innerWidth).toFixed(4)), y: Number((cy / window.innerHeight).toFixed(4)) };
        app.editor.view.contentDOM.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: cx, clientY: cy }));
        await sleep(520);
      }
    }
    await capture(`${lg}_ws_2_hover.png`, 'editor', 160);
    // Dismiss hover tooltip cleanly
    app.editor.view.contentDOM.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true, clientX: 2, clientY: 2 }));
    app.editor.view.contentDOM.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 2, clientY: 2 }));
    await sleep(180);

    // Pin theorem PDF crop + activate embedded 2.5x vector loupe on equation (1)
    const thmObj = app.articleStruct?.theorems?.[0];
    if (thmObj) {
      const pr = await app.ensurePinnedRef();
      await pr.pin(thmObj, mathPdf, true);
      await sleep(480);
    }
    const embLoupeBtn = document.getElementById('emb-btn-loupe') as HTMLButtonElement | null;
    const embScroll = document.getElementById('emb-pdf-scroll');
    const embPageWrap = document.querySelector<HTMLElement>('#embedded-pdf-pane .pdf-page-wrap[data-page="1"]');
    let loupePt = { x: 0.75, y: 0.34 };
    if (embLoupeBtn && embPageWrap && embScroll) {
      embLoupeBtn.click();
      await sleep(140);
      const r = embPageWrap.getBoundingClientRect();
      const lx = r.left + r.width * 0.50;
      const ly = r.top + r.height * (en ? 0.385 : 0.365);
      loupePt = { x: Number((lx / window.innerWidth).toFixed(4)), y: Number((ly / window.innerHeight).toFixed(4)) };
      (app.embeddedPdf as any)?.updateLoupeAt?.(lx, ly);
      await sleep(480);
    }
    await capture(`${lg}_ws_3_pinned_loupe.png`, 'editor', 180);
    // Reset pinned ref & loupe
    if (embLoupeBtn?.classList.contains('active')) embLoupeBtn.click();
    app.pinnedRef?.close();
    await sleep(140);

    // Switch to Dual-Window Independent Mode
    await app.setWindowLayoutMode('dual', false);
    app.settings.showOutline = true;
    app.applySettingsToDom();
    await setWin('editor', 40, 70, 940, 760);
    await bridge.invoke('window.openPdf', { pdfPath: mathPdf, title: en ? 'spectral_en.pdf' : 'spectral_zh.pdf' }).catch(() => {});
    await sleep(520);
    await setWin('pdf', 996, 70, 820, 760);
    await sleep(360);
    await bridge.invoke('window.pdfForwardSync', {
      page: 1, x: 0, y: 0, w: 0, h: 0, demoLoupe: true, demoLoupeX: 0.50, demoLoupeY: en ? 0.39 : 0.38,
    }).catch(() => {});
    await sleep(440);
    await capture(`${lg}_ws_4_dual_ed.png`, 'editor', 140);
    await capture(`${lg}_ws_4_dual_pdf.png`, 'pdf', 140);
    await bridge.invoke('window.pdfForwardSync', { page: 1, x: 0, y: 0, w: 0, h: 0, demoLoupe: false }).catch(() => {});
    sc.workspace = { hoverPt, loupePt };

    // ---------------------------------------------------------
    // SCENE 2: AI Assistant + Safe Inline Track Changes
    // ---------------------------------------------------------
    await bridge.invoke('window.closePdf').catch(() => {});
    await setWin('editor', 80, 60, 1380, 820);
    await resetToSingleTab(mathTex);
    app.settings.showOutline = true;
    app.applySettingsToDom();
    await sleep(260);
    const aiTxt = app.editor.getText();
    const targetOld = en
      ? 'Combining~\\eqref{eq:ihara} with concentration bounds yields, in the large-graph limit,'
      : '结合公式~\\eqref{eq:ihara} 与标准收敛分析，在大样本极限下有';
    const targetNew = en
      ? 'Combining the Ihara--Bass identity~\\eqref{eq:ihara} with trace concentration yields'
      : '结合 Ihara--Bass 恒等式~\\eqref{eq:ihara} 与迹矩集中估计，在 $n \\to \\infty$ 时有';
    const tFrom = aiTxt.indexOf(targetOld);
    const tTo = tFrom >= 0 ? tFrom + targetOld.length : Math.min(aiTxt.length, 400);
    const scopeFrom = Math.max(0, tFrom - 60);
    const scopeTo = Math.min(aiTxt.length, tTo + 60);
    if (tFrom >= 0) {
      app.editor.view.dispatch({ selection: EditorSelection.range(tFrom, tTo), effects: EditorView.scrollIntoView(tFrom, { y: 'center' }) });
    }
    await sleep(220);
    const aiBtnPt = normRect(document.getElementById('btn-agent-top'));
    await capture(`${lg}_ai_1_base.png`, 'editor', 160);

    // Open real AI Drawer with concise prompt
    const ag = await app.ensureAgentDrawer();
    ag.open('assist');
    await ag.refreshConnections().catch(() => {});
    const agAny = ag as any;
    const demoPrompt = en
      ? 'Tighten the theorem lead-in and cite Ihara--Bass'
      : '精简定理表述并标明 Ihara--Bass 恒等式';
    agAny.clis = [
      { id: 'codex', installed: true, executable: true, authState: 'ready', version: '0.118.0', capabilities: { defaultModel: 'gpt-6.2-sol', defaultEffort: 'high', defaultServiceTier: 'fast', models: [{ id: 'gpt-6.2-sol', name: 'gpt-6.2-sol', efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high', serviceTiers: [{ id: 'standard', name: 'Standard' }, { id: 'fast', name: 'Fast' }] }] } },
      { id: 'claude', installed: true, executable: true, authState: 'ready', version: '2.1.0' },
      { id: 'gemini', installed: true, executable: true, authState: 'ready', version: '0.32.0' },
    ];
    agAny.entries = [];
    agAny.draftPrompt = demoPrompt;
    ag.render();
    await sleep(280);
    const sendPt = normRect(document.getElementById('ag-send'));
    await capture(`${lg}_ai_2_prompt.png`, 'editor', 160);

    // Render AI response with verified patch card (include excerpt so real routePatchesToReview succeeds!)
    agAny.draftPrompt = '';
    agAny.entries = [
      { id: 'demo_u1', role: 'user', text: demoPrompt },
      {
        id: 'demo_a1',
        role: 'assistant',
        backendLabel: 'Codex CLI · gpt-6.2-sol',
        text: en
          ? 'Tightened the phrasing while keeping \\eqref{eq:ihara} intact. Click Review to check the inline diff.'
          : '已精简定理表述并保留全部公式标签，点「审阅」可逐条核对行内修订',
        docPath: app.currentFilePath,
        docGen: (app as any).docGeneration,
        docVersion: app.editor.getDocVersion(),
        scopeFrom,
        scopeTo,
        excerpt: aiTxt.slice(scopeFrom, scopeTo),
        patches: tFrom >= 0 ? [{ from: tFrom, to: tTo, oldText: targetOld, replacement: targetNew, note: en ? 'Tighten statement' : '精简定理表述' }] : [],
        sentToReview: false,
      },
    ];
    ag.render();
    const feedEl = document.getElementById('ag-feed');
    if (feedEl) feedEl.scrollTop = 0;
    await sleep(280);
    const reviewBtn = document.querySelector<HTMLButtonElement>('[data-apply-entry="demo_a1"]');
    const reviewPt = normRect(reviewBtn);
    await capture(`${lg}_ai_3_reply.png`, 'editor', 160);

    // Route real patch into CodeMirror Inline Track Changes + open Review drawer
    reviewBtn?.click();
    await sleep(460);
    const collab = await app.ensureCollabDrawer();
    collab.open('changes');
    if (tFrom >= 0) {
      app.editor.view.dispatch({ selection: EditorSelection.cursor(tFrom), effects: EditorView.scrollIntoView(tFrom, { y: 'center' }) });
    }
    await sleep(340);
    const acceptBtn = document.querySelector<HTMLButtonElement>('[data-cact="accept"]');
    const acceptPt = normRect(acceptBtn);
    await capture(`${lg}_ai_4_track.png`, 'editor', 180);

    // Accept the inline suggestion -> clean LaTeX settled!
    acceptBtn?.click();
    await sleep(280);
    collab.close();
    await sleep(240);
    await capture(`${lg}_ai_5_accepted.png`, 'editor', 160);
    ag.close();
    agAny.entries = [];
    sc.ai = { aiBtnPt, sendPt, reviewPt, acceptPt };

    // ---------------------------------------------------------
    // SCENE 3: Cloud Sync + Hunk Merge + latexdiff + PDF Annotation
    // ---------------------------------------------------------
    await resetToSingleTab(mathTex);
    app.editor.view.dispatch({ selection: EditorSelection.cursor(0) });
    app.settings.showOutline = true;
    app.applySettingsToDom();
    await setWin('editor', 40, 70, 940, 760);
    await bridge.invoke('window.openPdf', { pdfPath: mathPdf, title: en ? 'spectral.pdf' : 'spectral.pdf' }).catch(() => {});
    await sleep(460);
    await setWin('pdf', 996, 70, 820, 760);
    await sleep(320);
    const compileBtnEl = document.getElementById('btn-compile');
    const statusSyncEl = document.getElementById('btn-status-sync');
    if (compileBtnEl) compileBtnEl.classList.add('is-cloud-sync');
    if (statusSyncEl) { statusSyncEl.style.display = ''; statusSyncEl.textContent = en ? 'Publish PDF' : '待发布'; statusSyncEl.classList.add('is-pending'); }
    await capture(`${lg}_sync_1_ed.png`, 'editor', 180);
    await capture(`${lg}_sync_1_pdf.png`, 'pdf', 140);

    // Open real External Hunk Merge modal on left editor
    const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
    const diskVariant = en
      ? mathTxt
        .replace('its non-backtracking matrix $B$ satisfies the Ihara--Bass determinant identity:', 'its non-backtracking matrix $B$ satisfies the classical Ihara--Bass determinant identity:')
        .replace('o_{\\mathbb{P}}(1)', 'O_{\\mathbb{P}}(n^{-1/3})')
      : mathTxt
        .replace('其非回溯矩阵 $B$ 满足如下 Ihara--Bass 恒等式：', '其非回溯矩阵 $B$ 在高概率事件下满足经典 Ihara--Bass 恒等式：')
        .replace('o_{\\mathbb{P}}(1)', 'O_{\\mathbb{P}}(n^{-1/3})');
    openExternalMergeModal({
      fileName: en ? 'spectral_en.tex' : 'spectral_zh.tex',
      currentText: mathTxt,
      diskText: diskVariant,
      onJumpToLine: () => {},
      onApplyMerged: () => {},
    });
    await sleep(320);
    const mergeApplyPt = normRect(document.getElementById('em-apply'));
    await capture(`${lg}_sync_2_merge_ed.png`, 'editor', 180);
    document.getElementById('em-use-disk')?.click();
    document.getElementById('em-apply')?.click();
    await sleep(220);
    if (statusSyncEl) { statusSyncEl.textContent = en ? 'Synced' : '已发布'; statusSyncEl.classList.remove('is-pending'); }
    await capture(`${lg}_sync_3_ed.png`, 'editor', 140);

    // Right PDF flips to authentic compiled latexdiff red-blue PDF
    await bridge.invoke('window.openPdf', { pdfPath: diffPdf, title: 'diff.pdf' }).catch(() => {});
    await sleep(560);
    await capture(`${lg}_sync_3_diff_pdf.png`, 'pdf', 180);

    // Open non-destructive PDF annotation composer on the latexdiff PDF
    await bridge.invoke('window.pdfForwardSync', {
      page: 1, x: 0, y: 0, w: 0, h: 0,
      demoAnnNote: {
        excerpt: en ? 'O_P(n^{-1/3}) second-order fluctuation bound' : '二阶涨落控制界 O_P(n^{-1/3})',
        comment: en ? 'Verified against Lemma 2.4 — keep the updated $O_{\\mathbb{P}}(n^{-1/3})$ rate.' : '已核对引理 2.4，保留新的 $O_{\\mathbb{P}}(n^{-1/3})$ 收敛阶',
        xFrac: 0.22,
        yFrac: 0.44,
      },
    }).catch(() => {});
    await sleep(420);
    await capture(`${lg}_sync_4_ann_pdf.png`, 'pdf', 160);
    await bridge.invoke('window.pdfForwardSync', { page: 1, x: 0, y: 0, w: 0, h: 0, demoAnnNote: false }).catch(() => {});
    if (compileBtnEl) compileBtnEl.classList.remove('is-cloud-sync');
    if (statusSyncEl) statusSyncEl.style.display = 'none';
    sc.sync = { mergeApplyPt };

    // ---------------------------------------------------------
    // SCENE 4: Visual Table Workbench (Archaeology bronze mirror + IntCal20 + booktabs)
    // ---------------------------------------------------------
    await resetToSingleTab(archTex);
    app.settings.showOutline = false;
    app.applySettingsToDom();
    await setWin('editor', 40, 70, 1140, 760);
    const archTxt = app.editor.getText();
    const tabPos = archTxt.indexOf('\\begin{tabular}');
    if (tabPos >= 0) {
      app.editor.view.dispatch({ selection: EditorSelection.cursor(tabPos + 20), effects: EditorView.scrollIntoView(tabPos, { y: 'center' }) });
    }
    await bridge.invoke('window.openPdf', { pdfPath: archPdf, title: en ? 'arch_en.pdf' : 'arch_zh.pdf' }).catch(() => {});
    await sleep(560);
    await setWin('pdf', 1200, 70, 820, 760);
    await sleep(340);
    await capture(`${lg}_tbl_1_ed.png`, 'editor', 160);
    await capture(`${lg}_tbl_1_pdf.png`, 'pdf', 160);

    // Open modern 2.0.0 Table Workbench directly on the tabular environment (full 2-column layout > 720 CSS px)
    const tabEnd = archTxt.indexOf('\\end{tabular}', Math.max(0, tabPos));
    const tabSpan = tabPos >= 0 && tabEnd > tabPos
      ? { from: tabPos, to: tabEnd + '\\end{tabular}'.length, raw: archTxt.slice(tabPos, tabEnd + '\\end{tabular}'.length) }
      : undefined;
    await app.openTableEditor(tabSpan);
    await sleep(340);
    const tblInputs = Array.from(document.querySelectorAll<HTMLInputElement>('.wb-cell-table tr td input'));
    const editCell = tblInputs[2] || tblInputs[1] || tblInputs[0] || null;
    const tblCellPt = normRect(editCell);
    const tblApplyPt = normRect(document.getElementById('tb-apply'));
    await capture(`${lg}_tbl_2_modal.png`, 'editor', 180);

    // Live cell edit inside Table Workbench
    if (editCell) {
      editCell.focus();
      editCell.value = en ? 'Gallery 170 · North Case' : '170 号展厅 · 北侧展柜';
      editCell.dispatchEvent(new Event('input', { bubbles: true }));
    }
    await sleep(240);
    await capture(`${lg}_tbl_3_edited.png`, 'editor', 160);

    // Apply clean booktabs LaTeX back to source
    document.getElementById('tb-apply')?.click();
    await sleep(280);
    await capture(`${lg}_tbl_4_applied_ed.png`, 'editor', 160);
    sc.tables = { tblCellPt, tblApplyPt };

    // ---------------------------------------------------------
    // SCENE 5: Beamer Slide Studio (Astrophysics JWST Carina & Stephan's Quintet)
    // ---------------------------------------------------------
    await bridge.invoke('window.closePdf').catch(() => {});
    // 1540px physical @ 150% DPI = 1026 CSS px (> 960px breakpoint so right slide preview is visible!)
    await setWin('editor', 40, 50, 1540, 860);
    await resetToSingleTab(astroTex);
    await sleep(850);
    const slide2Btn = document.querySelector<HTMLElement>('#bm-frame-list .beamer-frame-row[data-idx="1"]');
    const bmSlide2Pt = normRect(slide2Btn);
    await capture(`${lg}_bm_1_slide1.png`, 'editor', 280);

    // Switch to Slide 2 (Stephan's Quintet + Friedmann equation + Planck 2018)
    slide2Btn?.click();
    await sleep(700);
    const bmOverviewBtn = document.getElementById('bm-overview');
    const bmOverviewPt = normRect(bmOverviewBtn);
    await capture(`${lg}_bm_2_slide2.png`, 'editor', 240);

    // Open Thumbnail Overview Grid
    bmOverviewBtn?.click();
    await sleep(820);
    await capture(`${lg}_bm_3_overview.png`, 'editor', 220);
    document.getElementById('bm-ov-close')?.click();
    await sleep(200);
    await app.setBeamerMode(false);
    sc.beamer = { bmSlide2Pt, bmOverviewPt };

    // ---------------------------------------------------------
    // SCENE 6: Whisper-Warm Focus Mode (F11) -> Cold Dark Obsidian + Extensions
    // ---------------------------------------------------------
    await setWin('editor', 80, 60, 1380, 820);
    await resetToSingleTab(humTex);
    await sleep(280);
    app.setFocusMode(true);
    app.setFocusBarVisible(false);
    // Scroll down past preamble right into the humanities prose & Ostrom quotation!
    const humTxt = app.editor.getText();
    const secHumPos = humTxt.indexOf('\\section{');
    if (secHumPos >= 0) {
      app.editor.view.dispatch({ selection: EditorSelection.cursor(secHumPos), effects: EditorView.scrollIntoView(secHumPos, { y: 'start', yMargin: 44 }) });
    }
    await sleep(360);
    await capture(`${lg}_fc_1_calm.png`, 'editor', 180);

    // Hover top edge -> reveal Snell Liquid Glass tri-capsule Focus Island
    app.setFocusBarVisible(true);
    await sleep(360);
    await capture(`${lg}_fc_2_island.png`, 'editor', 180);

    // Exit Focus Mode -> transition into Cold Dark Obsidian Twin-Folio + Extensions
    app.setFocusMode(false);
    await sleep(220);
    await app.setWindowLayoutMode('single', false);
    await resetToSingleTab(mathTex);
    app.editor.view.dispatch({ selection: EditorSelection.cursor(0) });
    app.editor.setScrollTop(240);
    app.settings.showOutline = false;
    app.settings.enabledExtensions = { ...(app.settings.enabledExtensions || {}), appearanceThemes: true, remoteCompile: true, submissionBundle: true };
    app.settings.darkTheme = true;
    app.settings.themePalette = 'dark-obsidian';
    app.applySettingsToDom();
    if (app.embeddedPdf) {
      await app.embeddedPdf.loadPdf(mathPdf);
    }
    await sleep(520);
    await capture(`${lg}_fc_3_dark_twin.png`, 'editor', 200);

    // Open Settings -> Extensions over Dark Obsidian
    await app.openSettings('extensions');
    await sleep(380);
    await capture(`${lg}_fc_4_dark_ext.png`, 'editor', 180);
    app.settingsModal?.close();
    await sleep(140);
    await app.setWindowLayoutMode('dual', false);
    sc.focus = { topHoverPt: { x: 0.5, y: 0.04 } };
  }

  await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'ob_manifest.json'), text: JSON.stringify(manifest, null, 2) });
  await sleep(140);
  await bridge.invoke('window.close');
}

// Only run on a private verification desktop. Keep real SHA-checked disk writes,
// but deliver watcher events and delayed bridge replies in a reproducible order.
async function verifySaveAndSync(app: TeXlineAppInstance, dir: string): Promise<void> {
  const results: Record<string, boolean | string> = {};
  const a = app as any, ed = app.editor, invoke = bridge.invoke.bind(bridge);
  const savedInvoke = bridge.invoke;
  let seq = 0, path = '', failRead = false, failWrite = false;
  let nextDelay: { method: string; start: () => void; wait: Promise<void> } | undefined;
  function holdReply(method: string) {
    let start!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    nextDelay = { method, start, wait };
    return { started, release };
  }
  async function fresh() {
    path = joinWinPath(dir, `stability-${++seq}.tex`);
    const created = await invoke('file.write', { path, content: 'base\n', expectedSha256: '__ABSENT__' });
    if (!created.ok || !await app.openFileByPath(path)) throw new Error('Cannot create test document ' + seq);
  }
  const disk = () => invoke('file.read', { path });
  const external = async (content: string) => {
    if (!(await invoke('file.write', { path, content, expectedSha256: (await disk()).sha256 })).ok) throw new Error('Fixture write failed');
  };
  const edit = (text: string) => ed.replaceRangeAtomic(0, ed.getDocLength(), text);
  const banner = () => Boolean(a.dirtyExtState && a.externalBannerEl.classList.contains('visible'));
  const sync = () => a.handleExternalChange();
  const conflict = async () => {
    await fresh(); edit('draft\n'); await external('external\n'); await sync();
    if (!banner()) throw new Error('Missing conflict banner');
  };
  const click = (action: string) => document.getElementById('btn-ext-' + action)!.click();
  const waitFor = async (ready: () => boolean) => {
    for (let i = 0; !ready(); i++) {
      if (i === 100) throw new Error('Timed out waiting for review UI');
      await sleep(20);
    }
  };
  try {
    await invoke('file.watch', { path: '' });
    a.settings.autoCompileMode = 'manual';
    bridge.invoke = (async (method: any, params: Record<string, unknown> = {}) => {
      if (method === 'file.watch') return;
      if (method === 'file.saveDialog') return { path };
      if (params.path === path) {
        if (failRead && method === 'file.read') throw new Error('Simulated read failure');
        if (failWrite && method === 'file.write') return { ok: false };
        if (nextDelay?.method === method) {
          const delay = nextDelay!; nextDelay = undefined;
          const reply = await invoke(method, params);
          delay.start(); await delay.wait;
          return reply;
        }
      }
      return invoke(method, params);
    }) as typeof bridge.invoke;
    await fresh();
    edit('edit\n'); undo(ed.view);
    results.undoToDisk = !ed.isDirty() && ed.getText() === 'base\n';
    redo(ed.view); await app.saveCurrentFile(); undo(ed.view);
    const undone = ed.isDirty(); redo(ed.view);
    results.redoToDisk = undone && !ed.isDirty() && ed.getText() === 'edit\n';
    a.dirtySinceCompile = false;
    results.saveKeepsPdfFresh = await app.saveCurrentFile() && !a.dirtySinceCompile;

    edit('unsaved in first tab\n'); const dirtyTab = app.activeBufferId;
    await fresh(); edit('scheduled in second tab\n');
    let compiled = false;
    const compile = app.compileCurrentFile;
    app.compileCurrentFile = async () => { compiled = true; return null; };
    try {
      a.settings.autoCompileMode = 'onPause';
      a.verifyMode = false;
      try { a.schedulePauseAutoCompile(); } finally { a.verifyMode = true; }
      const scheduled = Boolean(a.pauseCompileTimer);
      await app.switchToBuffer(dirtyTab); await waitFor(() => !a.pauseCompileTimer);
      results.pauseCompileStaysOnTab = scheduled && !compiled && ed.isDirty() && ed.getText() === 'unsaved in first tab\n';
    } finally {
      a.settings.autoCompileMode = 'manual';
      app.compileCurrentFile = compile;
    }

    await fresh(); edit('first\n');
    const saving = holdReply('file.write'), first = app.saveCurrentFile();
    await saving.started; edit('second\n');
    const second = app.saveCurrentFile(); saving.release();
    const firstOk = await first, secondOk = await second;
    results.rapidSaves = firstOk && secondOk && !ed.isDirty() && (await disk()).content === 'second\n';
    await sleep(80);
    await fresh(); edit('A\n');
    const blocked = holdReply('file.write'), saveA = app.saveCurrentFile();
    await blocked.started; edit('B\n'); const saveB = app.saveCurrentFile();
    edit('C\n'); blocked.release(); await saveA; await saveB;
    results.queuedSnapshot = ed.getText() === 'C\n' && ed.isDirty() && (await disk()).content === 'B\n';
    await sleep(80);
    await fresh(); edit('captured\n');
    const pending = holdReply('file.write'), savingDraft = app.saveCurrentFile();
    await pending.started; edit('later\n'); pending.release(); await savingDraft;
    results.laterEditIsDirty = ed.isDirty() && ed.getText() === 'later\n' && (await disk()).content === 'captured\n';
    undo(ed.view);
    results.undoToDelayedSave = !ed.isDirty() && ed.getText() === 'captured\n';
    edit('unsaved\n'); failWrite = true;
    results.failedWriteStaysDirty = !await app.saveCurrentFile() && ed.isDirty(); failWrite = false;

    await fresh();
    const delayed = holdReply('file.read'), checking = sync();
    await delayed.started; edit('newest\n'); await app.saveCurrentFile(); delayed.release(); await checking;
    results.saveRecheckSettled = !a.pendingExternalRecheck && !a.externalSyncLock;
    results.lateReadCannotRollBackSave = ed.getText() === 'newest\n' && !ed.isDirty() && a.lastKnownSha256 === (await disk()).sha256;
    await conflict(); await external('base\n'); await sync();
    results.revertedDisk = !banner() && ed.isDirty() && ed.getText() === 'draft\n';
    await conflict(); await external('draft\r\n'); await sync();
    results.convergedDisk = !banner() && !ed.isDirty() && ed.getText() === 'draft\n';
    await conflict(); await external('unreviewed\n'); click('keep'); await sleep(100);
    const stillVisible = banner(), refused = !await app.saveCurrentFile();
    results.newerDiskNeedsReview = stillVisible && refused && (await disk()).content === 'unreviewed\n';
    await sleep(80);
    await conflict(); failRead = true; click('reload'); await sleep(60); failRead = false;
    results.reloadFailureRetainsConflict = banner() && ed.getText() === 'draft\n';
    await conflict(); click('keep'); await waitFor(() => !banner()); undo(ed.view);
    results.keepRebasesUndo = !banner() && ed.isDirty() && ed.getText() === 'base\n';
    await conflict(); click('reload'); await waitFor(() => !banner() && ed.getText() === 'external\n');
    const reloaded = !banner() && !ed.isDirty() && ed.getText() === 'external\n';
    undo(ed.view);
    results.reloadIsUndoable = reloaded && ed.isDirty() && ed.getText() === 'draft\n';
    await conflict(); const originalId = app.activeBufferId;
    await fresh(); const isolated = !a.dirtyExtState && !a.externalBannerEl.classList.contains('visible');
    await app.switchToBuffer(originalId); await sleep(80);
    results.tabIsolation = isolated && banner() && ed.getText() === 'draft\n';
    await fresh(); edit('draft\n'); await external('unreviewed\n');
    results.samePathSaveAs = !await app.saveFileAs() && (await disk()).content === 'unreviewed\n' && ed.isDirty();
    await sleep(80);
    await fresh();
    const opening = holdReply('file.read'), reload = app.openFileByPath(path, { forceReload: true });
    await opening.started; edit('typed while opening\n'); opening.release();
    results.typingDuringReload = !await reload && ed.isDirty() && ed.getText() === 'typed while opening\n';

    await conflict(); click('merge'); await waitFor(() => Boolean(document.getElementById('em-apply')));
    document.getElementById('em-use-disk')!.click(); document.getElementById('em-apply')!.click();
    // Merge now revalidates the on-disk SHA asynchronously at confirmation.
    // Wait for the decision, then keep the exact text, clean and undo checks.
    await waitFor(() => !banner());
    const merged = !banner() && !ed.isDirty() && ed.getText() === 'external\n';
    undo(ed.view);
    results.mergeMatchesDisk = merged && ed.isDirty() && ed.getText() === 'draft\n';

    await waitFor(() => !document.getElementById('em-apply'));
    await conflict(); click('merge'); await waitFor(() => !!document.getElementById('em-apply'));
    await external('another external revision\n');
    const revision = await disk();
    document.getElementById('em-use-disk')!.click(); document.getElementById('em-apply')!.click();
    await waitFor(() => !a.externalSyncLock && a.dirtyExtState?.sha256 === revision.sha256);
    results.mergeNewerDisk = banner() && ed.isDirty() && ed.getText() === 'draft\n' &&
      (await disk()).sha256 === revision.sha256;

    await waitFor(() => !document.getElementById('em-apply'));
    click('merge'); await waitFor(() => !!document.getElementById('em-apply'));
    const confirm = holdReply('file.read');
    document.getElementById('em-use-disk')!.click(); document.getElementById('em-apply')!.click();
    try {
      await waitFor(() => !nextDelay);
      await confirm.started;
      edit('typed during confirmation\n');
    } finally { confirm.release(); }
    await waitFor(() => !document.getElementById('em-apply'));
    results.mergeNewerBuffer = banner() && ed.isDirty() && ed.getText() === 'typed during confirmation\n' &&
      (await disk()).sha256 === revision.sha256;
    await fresh(); edit('snapshot\n');
    const saveTab = app.activeBufferId, slow = holdReply('file.write'), writing = app.saveCurrentFile();
    await slow.started; edit('newer edit\n'); await fresh();
    slow.release(); await writing;
    const untouched = ed.getText() === 'base\n' && !ed.isDirty();
    await app.switchToBuffer(saveTab); await sleep(100);
    const keptEdit = !banner() && ed.isDirty() && ed.getText() === 'newer edit\n';
    undo(ed.view);
    results.saveWhileSwitching = untouched && keptEdit && !ed.isDirty() && ed.getText() === 'snapshot\n';

    await fresh();
    const firstPath = path, firstId = app.activeBufferId;
    edit('first\n');
    const queueDelay = holdReply('file.write'), firstWrite = app.saveCurrentFile();
    await queueDelay.started;
    edit('queued\n');
    const queuedWrite = app.saveCurrentFile();
    edit('after queue\n');
    await fresh();
    edit('second file\n');
    const secondWrite = app.saveCurrentFile();
    queueDelay.release();
    await Promise.all([firstWrite, queuedWrite, secondWrite]);
    results.queuedAcrossTabs = (await invoke('file.read', { path: firstPath })).content === 'queued\n'
      && (await disk()).content === 'second file\n' && !ed.isDirty();
    const secondId = app.activeBufferId, secondPath = path;
    await app.switchToBuffer(firstId);
    results.newerEditPreserved = ed.isDirty() && ed.getText() === 'after queue\n';
    // The test dialog points to another open tab, never a user's file.
    const attempted = await app.saveFileAs();
    results.saveAsOpenTab = !attempted && app.openBuffers.some(b => b.id === secondId)
      && (await invoke('file.read', { path: secondPath })).content === 'second file\n';

    await fresh(); edit('IME destination\n');
    const dest = app.activeBufferId;
    await fresh();
    ed.setSuggestingMode(true);
    ed.view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    ed.view.dispatch({ changes: { from: 0, insert: '中文' }, userEvent: 'input.type.compose' });
    ed.view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }));
    const switching = app.switchToBuffer(dest);
    ed.setSuggestingMode(true);
    await switching;
    await sleep(80);
    results.imeTabIsolation = ed.getText() === 'IME destination\n';
    ed.setSuggestingMode(false);

    await fresh();
    const before = Array.from({length: 5000}, (_, i) => '段落 ' + i + ' 随机矩阵').join('\n');
    edit(before);
    await app.saveCurrentFile();
    const at = before.indexOf('段落 2500');
    ed.view.dispatch({ selection: EditorSelection.single(at + 7, at),
      effects: EditorView.scrollIntoView(at, { y: 'center' }) });
    await sleep(220);
    const top = ed.view.coordsAtPos(at)?.top;
    const after = '摘要\n\n' + before + '\n附录';
    await external(after);
    await sync();
    await sleep(250);
    const r = ed.view.state.selection.main;
    const now = ed.view.coordsAtPos(r.head)?.top;
    results.selectionTracked = r.head === at + 4 && r.anchor === at + 11 && !ed.isDirty() && ed.getText() === after;
    results.scrollTracked = top !== undefined && now !== undefined && Math.abs(top - now) < 4;
    undo(ed.view);
    results.externalOneUndo = ed.getText() === before && ed.view.state.selection.main.head === at && ed.isDirty();
    redo(ed.view);
    results.externalRedo = ed.getText() === after && !ed.isDirty() && ed.view.state.selection.main.head === at + 4;

    await fresh();
    const input = ed.view.contentDOM;
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await external('disk during IME\n');
    await sync();
    results.imeHoldsExternal = ed.getText() === 'base\n' && a.pendingExternalRecheck;
    ed.view.dispatch({ changes: { from: 0, insert: '编辑' }, userEvent: 'input.type.compose' });
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '编辑' }));
    await waitFor(banner);
    results.imeConflict = banner() && ed.getText() === '编辑base\n' && (await disk()).content === 'disk during IME\n';

    await fresh();
    const oldPath = path;
    const beforeSaveAs = { activeCompilePath: oldPath, activeCompileBufId: app.activeBufferId,
      activeCompileGen: a.docGeneration, activeCompileVersion: ed.getDocVersion() };
    path = joinWinPath(dir, 'renamed.tex');
    const renamed = await app.saveFileAs();
    Object.assign(a, beforeSaveAs);
    const previewBefore = a.previewRevision;
    a.handleCompileDone({ok: true, engine: 'xelatex', rootPath: oldPath, pdfPath: oldPath + '.pdf', diagnostics: [], durationMs: 100});
    results.lateCompileSaveAs = previewBefore === a.previewRevision && renamed && app.currentFilePath === path && !app.currentPdfPath && !ed.isDirty() &&
      (await disk()).content === 'base\n' && (await invoke('file.read', {path: oldPath})).content === 'base\n';

    // Independently written and checked by verify_document_continuity.py.
    path = joinWinPath(dir, 'source-mixed.tex');
    const source = '% 脚注 𝛼\r\nA & 12 \\\\[4pt]\nB & 13 \\\\\r尾\r\n';
    const revised = source.replace('12', '12.50');
    const initial = await disk();
    results.bytesOpened = !!initial.hasBom && initial.content === source && await app.openFileByPath(path);
    results.bytesNoEdit = await app.saveCurrentFile() && (await disk()).sha256 === initial.sha256;
    const cell = ed.getText().indexOf('12');
    ed.replaceRangeAtomic(cell, cell + 2, '12.50');
    results.bytesOneEdit = await app.saveCurrentFile() && (await disk()).content === revised && !!(await disk()).hasBom;
    results.bytesUndo = undo(ed.view) && await app.saveCurrentFile() && (await disk()).sha256 === initial.sha256;
    results.bytesRedo = redo(ed.view) && await app.saveCurrentFile() && (await disk()).content === revised;
    path = joinWinPath(dir, 'source-clone.tex');
    results.bytesSaveAs = await app.saveFileAs() && (await disk()).content === revised && !!(await disk()).hasBom;
    const changedFormat = revised.replace(/\r\n?|\n/g, '\r\n');
    await external(changedFormat); await sync();
    results.bytesFormatSync = !ed.isDirty() && await app.saveCurrentFile() &&
      (await disk()).content === changedFormat && !(await disk()).hasBom;
    const oldSha = (await disk()).sha256;
    await external('旁路更新\n');
    const stale = await invoke('file.write', { path, content: 'stale', expectedSha256: oldSha });
    results.bytesStale = !!stale.conflict && (await disk()).content === '旁路更新\n';
    await sync();
    const malformed = async (content: string) => {
      const sha = (await disk()).sha256;
      const ok = await invoke('file.write', { path, content, expectedSha256: sha }).then(r => !!r.ok, () => false);
      return !ok && (await disk()).sha256 === sha;
    };
    results.bytesMalformed = await malformed('a\u0000b') && await malformed('\ud800');
    for (const name of ['legacy', 'utf16', 'truncated']) {
      const bad = joinWinPath(dir, 'source-' + name + '.tex');
      results['bytesRefused_' + name] = !!(await invoke('file.stat', { path: bad })).exists &&
        await invoke('file.read', { path: bad }).then(() => false, () => true);
    }
    const bib = joinWinPath(dir, 'source-ref.bib');
    const noSha = await invoke('file.write', { path: bib, content: 'not authorized' });
    results.bytesBibRequiresSha = !!noSha.conflict && (await invoke('file.read', { path: bib })).content === '@book{x}\r\n';
  } catch (err) {
    results.error = String(err);
  } finally {
    bridge.invoke = savedInvoke;
    await invoke('debug.writeText', { path: joinWinPath(dir, 'stability-report.json'), text: JSON.stringify(results, null, 2) });
    await invoke('window.close');
  }
}

// Private verify profiles only. Relaunch with the same --user-data-dir and an
// externally edited fixture to test recovery across two native processes.
async function verifyRecovery(app: TeXlineAppInstance, dir: string, prepare: boolean): Promise<void> {
  const a = app as any, ed = app.editor, results: Record<string, boolean | string> = {};
  const edit = (text: string) => ed.replaceRangeAtomic(0, ed.getDocLength(), text);
  const report = async (name: string) => bridge.invoke('debug.writeText', {
    path: joinWinPath(dir, name + '.json'), text: JSON.stringify(results, null, 2),
  });
  try {
    const recovery = a.recovery = a.createRecovery();
    const file = app.currentFilePath;
    if (prepare) {
      results.emptyProfile = (await recovery.list()).length === 0;
      edit('草稿 A\n');
      await sleep(1100);
      results.idleCheckpoint = (await recovery.list())[0]?.text === '草稿 A\n';
      await app.openFileByPath(joinWinPath(dir, 'empty.tex'));
      edit('');
      await app.newDocument();
      edit('untitled draft');
      const flushing = recovery.flush();
      edit('untitled draft updated');
      await flushing;
      await recovery.flush();
      results.dirtyOnly = (await recovery.list()).length === 3;
      results.noWriteBack = (await bridge.invoke('file.read', { path: file })).content === 'original\n';
    } else {
      const drafts = await recovery.list();
      results.reopened = drafts.length === 3;
      const later = a.offerDrafts(drafts);
      document.getElementById('draft-later')!.click();
      await later;
      results.defer = (await recovery.list()).length === 3;
      const restore = a.offerDrafts(drafts);
      document.getElementById('draft-restore')!.click();
      await restore;
      const copies = app.openBuffers.filter(b => !b.filePath);
      const texts: string[] = [];
      let dirty = true;
      for (const b of copies) {
        await app.switchToBuffer(b.id);
        texts.push(ed.getText());
        dirty = dirty && ed.isDirty() && !app.currentFilePath;
      }
      results.independent = copies.length === 3 && dirty && texts.includes('草稿 A\n') && texts.includes('untitled draft updated');
      results.emptyRecovered = texts.includes('');
      for (const b of copies) await a.closeBuffer(b.id);
      await recovery.flush();
      results.cleanup = !(await recovery.list()).length;
      results.externalRetained = (await bridge.invoke('file.read', { path: file })).content === 'external\n'
        && ed.getText() === 'external\n' && !ed.isDirty();
      const origin = app.activeBufferId;
      await app.openFileByPath(joinWinPath(dir, 'empty.tex'));
      const other = app.activeBufferId;
      let ok = origin !== other;
      for (let i = 0; i < 100 && ok; i++) {
        await app.switchToBuffer(i % 2 ? other : origin);
        edit('session ' + i + '\n');
        ok = await app.saveCurrentFile(true) && !ed.isDirty();
        edit('transient');
        undo(ed.view);
        ok = ok && !ed.isDirty() && ed.getText() === 'session ' + i + '\n';
      }
      await recovery.flush();
      results.switchSaveUndo100 = ok && (await bridge.invoke('file.read', { path: file })).content === 'session 98\n'
        && (await bridge.invoke('file.read', { path: app.currentFilePath })).content === 'session 99\n'
        && !(await recovery.list()).length;
      const writeSection = (name: string, title: string) => bridge.invoke('debug.writeText', {
        path: joinWinPath(dir, name + '.tex'), text: '\\section{' + title + '}\n',
      });
      await writeSection('part1', 'First');
      await writeSection('part2', 'Second');
      edit('\\input{part1}\n\\input{part2}\n');
      await app.refreshArticleAndSymbols();
      const tree = app.articleStruct;
      await app.refreshArticleAndSymbols();
      results.reuseUnchanged = Boolean(tree && tree === app.articleStruct && tree.sections.length === 2);
      await writeSection('part2', 'Revised chapter');
      await app.refreshArticleAndSymbols();
      results.invalidateChapter = Boolean(app.articleStruct?.sections.some(s => s.title === 'Revised chapter'));
      edit('\\input{part1}\n\\section{New root}\n');
      await app.refreshArticleAndSymbols();
      results.invalidateRoot = Boolean(app.articleStruct?.sections.some(s => s.title === 'New root')
        && !app.articleStruct.sections.some(s => s.title === 'Revised chapter'));
      await bridge.invoke('window.openPdf', { focus: false });
      await report('display-ready');
      for (let i = 0; i < 120; i++) {
        if (await bridge.invoke('file.read', { path: joinWinPath(dir, 'display-done.json') }).catch(() => null)) break;
        await sleep(100);
      }
    }
  } catch (err) { results.error = String(err); }
  finally {
    await report(prepare ? 'prepare' : 'recover');
    // Intentionally bypass requestWindowClose and its discard cleanup.
    await bridge.invoke('window.close');
  }
}

// Isolated hidden-desktop end-to-end verification for Optical Reveal,
// 0ms Light-Table Blink/Onion-Skin Diff, and Point-to-Cite (single + dual window).
async function verifyOpticalAndPointToCite(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  const results: Record<string, any> = { checks: {}, details: {} };
  const capture = async (rel: string, target: 'editor' | 'pdf' = 'editor', waitMs = 180) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, rel), target }).catch(() => {});
  };
  const cjkRe = /[\u4e00-\u9fff]/;
  const pdfStates: any[] = [];
  const offState = bridge.on('pdf.stateChanged', (st: any) => { if (st) pdfStates.push(st); });
  const waitPdfState = async (kind: string, reqId: string, timeoutMs = 4500) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = pdfStates.find((s) => s?.verifyKind === kind && (!reqId || s?.reqId === reqId));
      if (hit) return hit;
      await sleep(50);
    }
    return null;
  };
  const lineNumOf = (txt: string, needle: string): number => {
    const idx = txt.indexOf(needle);
    if (idx < 0) return 1;
    return txt.slice(0, idx).split('\n').length;
  };

  try {
    const baseTex = [
      '\\documentclass[11pt]{article}',
      '\\usepackage{amsmath,amsthm}',
      '\\usepackage[hidelinks]{hyperref}',
      '\\newtheorem{theorem}{Theorem}',
      '\\begin{document}',
      '\\section{Spectral Estimates}\\label{sec:spectral}',
      'Consider a $d$-regular random graph with adjacency matrix $A$ and non-backtracking matrix $B$.',
      '\\begin{theorem}[Spectral Radius Bound]\\label{thm:spectral}',
      'For every sequence of sparse random graphs, $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathrm{P}}(1)$.',
      '\\end{theorem}',
      'Its spectrum is governed by the Ihara--Bass identity:',
      '\\begin{equation}\\label{eq:ihara}',
      '  \\det(I - u B) = (1 - u^2)^{m - n} \\det(I - u A + u^2 (D - I)).',
      '\\end{equation}',
      'Expanding around the bulk edge yields the coupled bounds:',
      '\\begin{align}',
      '  \\Phi_1(u) &= \\begin{cases} 1 - u^2, & |u| < 1, \\\\ 0, & |u| \\ge 1, \\end{cases} \\label{eq:align1} \\\\',
      '  \\Phi_2(u) &= \\operatorname{tr}(B^k) - \\rho(B)^k. \\label{eq:align2}',
      '\\end{align}',
      'By the identity',
      '',
      '\\end{document}',
      '',
    ].join('\n');

    const paperPath = joinWinPath(verifyDir, 'optical_cite_paper.tex');
    await bridge.invoke('file.write', { path: paperPath, content: baseTex, expectedSha256: '__ABSENT__' });
    await app.openFileByPath(paperPath);
    await sleep(220);

    // Ensure Chinese UI & Single-Window Twin-Folio first
    app.settings.language = 'zh';
    app.applyLanguageUi();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 60, y: 50, width: 1360, height: 840, maximized: false, animate: false }).catch(() => {});
    await app.setWindowLayoutMode('single', false);
    await sleep(250);

    // Build #1
    const c1 = await app.compileCurrentFile();
    await sleep(850);
    const emb = await app.ensureEmbeddedPdfPane();
    if ('report' in emb) throw new Error('This WebView PDF test requires compatibility mode');
    results.checks.build1Ok = Boolean(c1?.ok && emb.getCurrentPdfPath());
    results.checks.noPrevBeforeBuild2 = !emb.hasPreviousBuild();

    // Edit & Build #2 (trigger Optical Reveal + pixel diff)
    const rev2 = baseTex
      .replace('\\section{Spectral Estimates}', '\\section{Spectral Gap Estimates}')
      .replace('(1 - u^2)^{m - n}', '(1 - u^2)^{m - n + 1}');
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), rev2);
    await app.saveCurrentFile(true);
    const c2 = await app.compileCurrentFile();
    await sleep(950);
    const embDelta = emb.getOpticalBuildDelta();
    results.details.embDelta = embDelta;
    results.checks.build2Ok = Boolean(c2?.ok);
    results.checks.embHasPrevBuild = emb.hasPreviousBuild();
    results.checks.embChangedPagesDetected = embDelta.changedPages.length >= 1;

    // Blink Mode in Single Window
    const blinkOn = emb.setBlinkMode(true);
    await sleep(160);
    const blinkOverlays = document.querySelectorAll('#emb-pdf-stage .pdf-lighttable-overlay').length;
    const blinkBadge = document.getElementById('emb-lt-badge')?.textContent || '';
    results.details.blinkBadge = blinkBadge;
    results.checks.singleBlinkOk = Boolean(blinkOn && emb.isBlinkActive() && blinkOverlays >= 1 && blinkBadge.includes('上一版') && !blinkBadge.includes('\u3002'));
    await capture('01_single_blink_zh.png', 'editor', 120);
    emb.setBlinkMode(false);

    // Onion-Skin Diff in Light Mode (with segmented [叠影 | 卷帘] capsule)
    const onionOn = emb.setOnionDiffMode(true);
    await sleep(180);
    const onionOverlays = document.querySelectorAll('#emb-pdf-stage .pdf-onion-overlay').length;
    const onionBadge = document.getElementById('emb-lt-badge')?.textContent || '';
    results.details.onionBadge = onionBadge;
    results.checks.singleOnionLightOk = Boolean(onionOn && emb.isOnionDiffActive() && onionOverlays >= 1 && onionBadge.includes('叠影') && onionBadge.includes('卷帘') && !onionBadge.includes('\u3002'));
    await capture('02_single_onion_light_zh.png', 'editor', 120);

    // Switch to 0ms Optical Split Curtain via segmented glass capsule
    document.querySelector<HTMLButtonElement>('#emb-lt-badge [data-lt-mode="split"]')?.click();
    await sleep(160);
    emb.setSplitRatio(0.62);
    await sleep(80);
    const splitRailEl = document.querySelector<HTMLElement>('#emb-pdf-stage .pdf-split-rail');
    results.checks.singleSplitCurtainOk = Boolean(
      emb.isSplitCompareActive()
      && document.querySelectorAll('#emb-pdf-stage .pdf-split-prev-canvas').length >= 1
      && splitRailEl && splitRailEl.style.left.startsWith('62')
    );
    await capture('02b_single_split_zh.png', 'editor', 100);
    // Switch back to Onion-Skin for Night paper no-double-invert check
    document.querySelector<HTMLButtonElement>('#emb-lt-badge [data-lt-mode="onion"]')?.click();
    await sleep(160);

    // Onion-Skin Diff in Night Paper Mode (verify filter: none, no double-inversion!)
    app.settings.pdfPaperColor = 'night';
    emb.applySettings(app.settings);
    await sleep(180);
    const nightOnionCanvas = document.querySelector<HTMLCanvasElement>('#emb-pdf-stage .pdf-onion-overlay');
    const nightOnionFilter = nightOnionCanvas ? window.getComputedStyle(nightOnionCanvas).filter : 'missing';
    results.details.nightOnionFilter = nightOnionFilter;
    results.checks.singleOnionNightNoDoubleInvert = nightOnionFilter === 'none';
    await capture('03_single_onion_night_zh.png', 'editor', 120);

    // Turn off Onion-Skin & restore white paper
    emb.setOnionDiffMode(false);
    app.settings.pdfPaperColor = 'white';
    emb.applySettings(app.settings);
    await sleep(140);
    results.checks.singleLightTableCleanExit = Boolean(
      !emb.isOnionDiffActive() && !emb.isBlinkActive()
      && document.querySelectorAll('#emb-pdf-stage .pdf-onion-overlay, #emb-pdf-stage .pdf-lighttable-overlay').length === 0
      && !document.getElementById('emb-lt-badge')?.classList.contains('visible')
    );

    // Keyboard Isolation: pressing 'b' inside CodeMirror must NOT trigger Blink
    app.editor.focus();
    const cmContent = document.querySelector<HTMLElement>('#editor-host .cm-content');
    cmContent?.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true }));
    await sleep(60);
    results.checks.editorKeyIsolationOk = !emb.isBlinkActive();

    // Point-to-Cite in Single Window: locate eq:ihara via real SyncTeX forward
    const curTxt = app.editor.getText();
    const proseMarker = 'By the identity';
    const caretPos = curTxt.indexOf(proseMarker) + proseMarker.length;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(caretPos) });
    const beforeCiteText = app.editor.getText();

    const eqLine = lineNumOf(curTxt, '\\det(I - u B)');
    const fwdEq = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', {
      texPath: paperPath, pdfPath: emb.getCurrentPdfPath(), line: eqLine, col: 4,
    });
    results.details.fwdEq = fwdEq;

    emb.setPointToCiteArmed(true);
    await sleep(120);
    const armedBadge = document.getElementById('emb-lt-badge')?.textContent || '';
    results.checks.singleCiteArmedOk = Boolean(emb.isPointToCiteArmed() && armedBadge.includes('指向引用') && !armedBadge.includes('\u3002'));
    await capture('04_single_cite_armed_zh.png', 'editor', 100);

    const pageMeta = (emb as any).viewer.getPageMeta(fwdEq.page || 1);
    const metaW = pageMeta?.widthPt || 612;
    const metaH = pageMeta?.heightPt || 792;
    const toFrac = (f: { x?: number; y?: number; w?: number; h?: number }, fxFallback: number, fyFallback: number) => ({
      xFrac: Math.max(0.06, Math.min(0.94, ((f.x ?? fxFallback * metaW) + (f.w ?? 20) * 0.5) / metaW)),
      yFrac: Math.max(0.06, Math.min(0.94, ((f.y ?? fyFallback * metaH) - (f.h ?? 10) * 0.5) / metaH)),
    });
    const wrap1 = document.querySelector<HTMLElement>(`#emb-pdf-stage .pdf-page-wrap[data-page="${fwdEq.page || 1}"]`);
    const eqPos = toFrac(fwdEq, 0.42, 0.36);
    const citeEqRes = wrap1 ? await emb.triggerPointToCiteAtFraction(fwdEq.page || 1, eqPos.xFrac, eqPos.yFrac) : null;
    await sleep(180);
    const afterEqText = app.editor.getText();
    results.details.citeEqRes = citeEqRes;
    results.checks.singleCiteEquationOk = Boolean(
      citeEqRes?.status === 'inserted'
      && citeEqRes.key === 'eq:ihara'
      && citeEqRes.insertText === '\\eqref{eq:ihara}'
      && afterEqText.includes('By the identity \\eqref{eq:ihara}')
      && !emb.isPointToCiteArmed()
      && Boolean(document.querySelector('#emb-pdf-stage .pdf-cite-toast.visible'))
    );
    await capture('05_single_cite_inserted_zh.png', 'editor', 100);

    // 1-step Undo restores exact pre-insert text
    undo(app.editor.view);
    await sleep(80);
    results.checks.singleCiteUndoOk = app.editor.getText() === beforeCiteText;

    // Context-aware insertion inside existing \ref{eq:ihara|}
    const insideRef = beforeCiteText.replace('By the identity', 'By \\ref{eq:ihara}');
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), insideRef);
    const insidePos = insideRef.indexOf('\\ref{eq:ihara}') + '\\ref{eq:ihara'.length;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(insidePos) });
    const thmLine = lineNumOf(insideRef, 'For every sequence of sparse random graphs');
    const fwdThm = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', {
      texPath: paperPath, pdfPath: emb.getCurrentPdfPath(), line: thmLine, col: 4,
    });
    const thmPos = toFrac(fwdThm, 0.34, 0.28);
    const citeThmRes = await emb.triggerPointToCiteAtFraction(fwdThm.page || 1, thmPos.xFrac, thmPos.yFrac);
    await sleep(160);
    results.details.citeThmRes = citeThmRes;
    results.checks.singleCiteInsideRefBareOk = Boolean(
      citeThmRes?.status === 'inserted'
      && citeThmRes.key === 'thm:spectral'
      && app.editor.getText().includes('\\ref{eq:ihara}, \\ref{thm:spectral}')
    );
    // Restore clean prose text
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), beforeCiteText);
    app.editor.view.dispatch({ selection: EditorSelection.cursor(beforeCiteText.indexOf(proseMarker) + proseMarker.length) });
    await sleep(80);

    // Multi-row align + nested cases row disambiguation + Snell glass candidate picker test
    const alignRow2Line = lineNumOf(beforeCiteText, '\\Phi_2(u)');
    const fwdAlign = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', {
      texPath: paperPath, pdfPath: emb.getCurrentPdfPath(), line: alignRow2Line, col: 4,
    });
    const alignPos = toFrac(fwdAlign, 0.38, 0.48);
    const alignRes = await emb.triggerPointToCiteAtFraction(fwdAlign.page || 1, alignPos.xFrac, alignPos.yFrac);
    await sleep(180);
    results.details.alignRes = alignRes;
    let pickerOk = false;
    if (alignRes?.status === 'ambiguous' && alignRes.candidates && alignRes.candidates.length >= 2) {
      const pickerItems = document.querySelectorAll<HTMLButtonElement>('#emb-pdf-stage .pdf-cite-picker.visible .pdf-cite-picker-item');
      const expectedKey = alignRes.candidates[1].key;
      await capture('06_single_cite_picker_zh.png', 'editor', 100);
      if (pickerItems.length >= 2) {
        pickerItems[1].click();
        await sleep(220);
        pickerOk = app.editor.getText().includes(`\\eqref{${expectedKey}}`)
          && document.querySelectorAll('#emb-pdf-stage .pdf-cite-picker').length === 0;
      }
    } else if (alignRes?.status === 'inserted' && alignRes.key === 'eq:align2') {
      // SyncTeX + outer-math row counter cleanly resolved row 2 despite nested cases!
      // Now also verify the Snell glass ambiguity picker end-to-end
      undo(app.editor.view);
      await sleep(60);
      const wr = wrap1?.getBoundingClientRect();
      (emb as any).presentCiteResult(
        { reqId: 'demo-pick', pdfPath: emb.getCurrentPdfPath(), page: 1, xPt: 220, yPt: 400, clientX: wr ? wr.left + wr.width * 0.52 : 900, clientY: wr ? wr.top + wr.height * 0.48 : 420 },
        {
          reqId: 'demo-pick',
          status: 'ambiguous',
          candidates: [
            { key: 'eq:align1', kind: 'equation', numberText: '2', displayLabel: '(2)', sourceLine: alignRow2Line - 1, filePath: paperPath, score: 90 },
            { key: 'eq:align2', kind: 'equation', numberText: '3', displayLabel: '(3)', sourceLine: alignRow2Line, filePath: paperPath, score: 90 },
          ],
        },
      );
      await sleep(180);
      const pickerItems = document.querySelectorAll<HTMLButtonElement>('#emb-pdf-stage .pdf-cite-picker.visible .pdf-cite-picker-item');
      await capture('06_single_cite_picker_zh.png', 'editor', 100);
      if (pickerItems.length === 2) {
        pickerItems[1].click();
        await sleep(220);
        pickerOk = app.editor.getText().includes('\\eqref{eq:align2}')
          && document.querySelectorAll('#emb-pdf-stage .pdf-cite-picker').length === 0;
      }
    }
    results.checks.singleAlignCiteOk = pickerOk;

    // Part C: Dual-Window Independent PDF + English Zero-CJK-Leak Check
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), rev2.replace('(1 - u^2)^{m - n + 1}', '(1 - u^2)^{m - n + 2}'));
    await app.saveCurrentFile(true);
    app.saveSettings({ language: 'en' });
    app.applyLanguageUi();
    await app.setWindowLayoutMode('dual', false);
    await sleep(250);
    await app.openSeparatePdfWindow(false);
    await sleep(750);

    // Recompile build #3 while dual PDF window is open -> triggers Optical Reveal in pdfWindow
    const c3 = await app.compileCurrentFile();
    await sleep(1100);
    results.checks.dualBuild3Ok = Boolean(c3?.ok);

    pdfStates.length = 0;
    await bridge.invoke('window.pdfForwardSync', { demoLightTable: 'onion', demoReqId: 'dual-onion' });
    const dualOnion = await waitPdfState('lightTable', 'dual-onion');
    results.details.dualOnion = dualOnion;
    results.checks.dualOnionEnOk = Boolean(
      dualOnion?.hasPrevBuild
      && dualOnion?.onionActive
      && (dualOnion?.onionOverlays || 0) >= 1
      && (dualOnion?.delta?.changedPages?.length || 0) >= 1
      && (dualOnion?.badgeTop || 0) >= 48
      && dualOnion?.badgeVisible
      && typeof dualOnion?.badgeText === 'string'
      && dualOnion.badgeText.includes('Diff')
      && dualOnion.badgeText.includes('Split')
      && !cjkRe.test(dualOnion.badgeText)
    );
    await capture('07_dual_onion_en.png', 'pdf', 140);

    await bridge.invoke('window.pdfForwardSync', { demoLightTable: 'off', demoReqId: 'dual-off' });
    await waitPdfState('lightTable', 'dual-off');

    // Dual-Window Point-to-Cite without stealing focus
    const dualTxt = app.editor.getText();
    const dualCaret = dualTxt.indexOf(proseMarker) + proseMarker.length;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(dualCaret) });
    await bridge.invoke('window.pdfForwardSync', {
      demoPointToCite: {
        page: fwdThm.page || 1,
        xFrac: thmPos.xFrac,
        yFrac: thmPos.yFrac,
      },
    });
    await sleep(650);
    results.checks.dualCiteInsertedOk = app.editor.getText().includes('By the identity \\ref{thm:spectral}');
    await capture('08_dual_cite_inserted_en.png', 'pdf', 120);

    // Restore defaults cleanly
    app.saveSettings({ language: 'zh' });
    app.applyLanguageUi();
    results.allPassed = Object.values(results.checks).every((v) => v === true);
  } catch (err) {
    results.error = String(err);
    results.allPassed = false;
  } finally {
    offState();
    await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'optical_cite_report.json'), text: JSON.stringify(results, null, 2) });
    await sleep(120);
    await bridge.invoke('window.close');
  }
}

async function runReleaseGifRecorder(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  const capture = async (rel: string, target: 'editor' | 'pdf' = 'editor', waitMs = 0) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, rel), target }).catch(() => {});
  };
  const lineNumOf = (txt: string, needle: string): number => {
    const idx = txt.indexOf(needle);
    return idx < 0 ? 1 : txt.slice(0, idx).split('\n').length;
  };
  const resetToSingleCleanTab = async (filePath: string) => {
    await app.openFileByPath(filePath);
    const keepId = (app as any).activeBufferId;
    const extras = app.openBuffers.filter((b) => b.id !== keepId).map((b) => b.id);
    for (const bid of extras) {
      const idx = app.openBuffers.findIndex((b) => b.id === bid);
      if (idx >= 0) app.openBuffers.splice(idx, 1);
    }
    (app as any).renderBufferTabs?.();
    await sleep(140);
  };

  try {
    const docV1 = [
      '\\documentclass[11pt]{article}',
      '\\usepackage{amsmath,amsthm}',
      '\\usepackage[hidelinks]{hyperref}',
      '\\newtheorem{theorem}{Theorem}',
      '\\begin{document}',
      '\\section{Spectral Estimates}\\label{sec:spectral}',
      'Consider a $d$-regular random graph with adjacency matrix $A$ and non-backtracking matrix $B$.',
      '\\begin{theorem}[Spectral Radius Bound]\\label{thm:spectral}',
      'For every sequence of sparse random graphs, $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathrm{P}}(1)$.',
      '\\end{theorem}',
      'Its spectrum is governed by the Ihara--Bass identity:',
      '\\begin{equation}\\label{eq:ihara}',
      '  \\det(I - u B) = (1 - u^2)^{m - n} \\det(I - u A + u^2 (D - I)).',
      '\\end{equation}',
      'Expanding around the bulk edge yields the coupled bounds:',
      '\\begin{align}',
      '  \\Phi_1(u) &= \\begin{cases} 1 - u^2, & |u| < 1, \\\\ 0, & |u| \\ge 1, \\end{cases} \\label{eq:align1} \\\\',
      '  \\Phi_2(u) &= \\operatorname{tr}(B^k) - \\rho(B)^k. \\label{eq:align2}',
      '\\end{align}',
      'By the identity',
      '',
      '\\end{document}',
      '',
    ].join('\n');

    const docV2 = docV1
      .replace('\\section{Spectral Estimates}', '\\section{Spectral Gap Estimates}')
      .replace('o_{\\mathrm{P}}(1)', 'O_{\\mathrm{P}}(n^{-1/3})')
      .replace('(1 - u^2)^{m - n}', '(1 - u^2)^{m - n + 1}');

    const paperPath = joinWinPath(verifyDir, 'spectral_paper.tex');
    await bridge.invoke('file.write', { path: paperPath, content: docV1, expectedSha256: '__ABSENT__' });
    app.saveSettings({ language: 'zh', showOutline: false, pdfPaperColor: 'white' });
    app.applyLanguageUi();
    app.applySettingsToDom();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 80, y: 50, width: 1280, height: 780, maximized: false, animate: false }).catch(() => {});
    await resetToSingleCleanTab(paperPath);
    await app.setWindowLayoutMode('single', false);
    await sleep(220);

    // Build v1
    await app.compileCurrentFile();
    await sleep(850);
    const emb = await app.ensureEmbeddedPdfPane();
    if ('report' in emb) throw new Error('This WebView PDF test requires compatibility mode');
    app.editor.view.dispatch({ selection: EditorSelection.cursor(docV1.indexOf('\\det(I - u B)')) });
    await sleep(160);
    await capture('g1_00_before.png', 'editor', 100);

    // Edit to v2 & show stale pill briefly
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), docV2);
    await app.saveCurrentFile(true);
    await capture('g1_01_edited.png', 'editor', 160);

    // Compile v2 and burst-capture during optical scanline reveal + changed-region bloom
    await app.compileCurrentFile();
    // Wait until embeddedPdf has started the optical reveal canvas or bloom
    const t0 = Date.now();
    while (Date.now() - t0 < 1200) {
      if (document.querySelector('#emb-pdf-stage .pdf-optical-reveal-canvas, #emb-pdf-stage .pdf-diff-bloom')) break;
      await sleep(15);
    }
    for (let i = 0; i < 20; i++) {
      await capture(`g1_burst_${String(i).padStart(2, '0')}.png`, 'editor', 0);
      await sleep(35);
    }
    await sleep(450);
    await capture('g1_99_settled.png', 'editor', 100);

    // GIF 2: Light-Table Blink & Archival Tracing-Paper Onion-Skin (Light + Night)
    await capture('g2_01_current.png', 'editor', 100);
    emb.setBlinkMode(true);
    await capture('g2_02_blink_prev.png', 'editor', 180);
    emb.setBlinkMode(false);
    await capture('g2_03_current.png', 'editor', 140);
    emb.setOnionDiffMode(true);
    await capture('g2_04_onion_light.png', 'editor', 200);
    app.settings.pdfPaperColor = 'night';
    emb.applySettings(app.settings);
    await capture('g2_05_onion_night.png', 'editor', 220);
    emb.setOnionDiffMode(false);
    app.settings.pdfPaperColor = 'white';
    emb.applySettings(app.settings);
    await capture('g2_06_clean.png', 'editor', 180);

    // GIF 4: Figure Insertion Page-Spill Reflow (Zero Giant Blue Slab + Insertion Horizon + 0ms Optical Split Curtain)
    const reflowV1 = [
      '\\documentclass[11pt]{article}',
      '\\usepackage{amsmath,amsthm}',
      '\\usepackage[margin=1.05in]{geometry}',
      '\\newtheorem{theorem}{Theorem}',
      '\\begin{document}',
      '\\section{Spectral Estimates}\\label{sec:spectral}',
      'Consider a $d$-regular random graph $G = (V, E)$ on $n$ vertices with adjacency matrix $A$ and non-backtracking operator $B$. Understanding the separation between the Perron eigenvalue and the bulk radius is central to community recovery and rapid mixing.',
      '',
      '\\begin{theorem}[Spectral Radius Bound]\\label{thm:spectral}',
      'For every sequence of sparse $d$-regular random graphs with fixed degree $d \\ge 3$, the second eigenvalue satisfies $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + O_{\\mathrm{P}}(n^{-1/3})$.',
      '\\end{theorem}',
      '',
      'The non-backtracking spectrum relates directly to the graph Laplacian through the Ihara--Bass determinant identity:',
      '\\begin{equation}\\label{eq:ihara}',
      '  \\det(I - u B) = (1 - u^2)^{m - n} \\det(I - u A + u^2 (D - I)).',
      '\\end{equation}',
      '',
      '\\section{Coupled Resolvent Expansions}\\label{sec:resolvent}',
      'Expanding the resolvent around the bulk boundary $|z| = \\sqrt{d - 1}$ yields two coupled spectral functionals governing the edge fluctuations of random walks:',
      '\\begin{align}',
      '  \\Phi_1(u) &= \\begin{cases} 1 - u^2, & |u| < 1, \\\\ 0, & |u| \\ge 1, \\end{cases} \\label{eq:align1} \\\\',
      '  \\Phi_2(u) &= \\operatorname{tr}(B^k) - \\rho(B)^k. \\label{eq:align2}',
      '\\end{align}',
      '',
      '\\section{Concluding Remarks}\\label{sec:conclude}',
      'Combining Theorem~\\ref{thm:spectral} with the identity~\\eqref{eq:ihara} gives an explicit non-asymptotic control on eigenvector delocalization. In particular, all bulk eigenmodes remain uniformly spread across vertex neighborhoods while outlier directions align closely with the planted partition. Further extensions to inhomogeneous degree distributions and weighted hypergraphs follow by replacing $(D - I)$ with the corresponding degree-shifted operator in~\\eqref{eq:ihara}.',
      '',
      'Moreover, the spectral stability of the non-backtracking matrix persists under moderate edge perturbations and random subsampling. When a vanishing fraction of edges is rewired, the local tree-like structure around typical vertices remains intact, ensuring that the limiting spectral measure converges weakly to the Kesten--McKay law while isolated eigenvalues outside the disk of radius $\\sqrt{d-1}$ stay separated from the bulk edge with high probability.',
      '',
      'Finally, from an algorithmic perspective, power iteration applied to the deflated operator converges in $O(\\log n)$ matrix-vector products whenever the signal-to-noise ratio exceeds the Kesten--Stigum threshold. This makes spectral initialization both statistically optimal up to the information-theoretic barrier and computationally practical for large-scale sparse networks.',
      '\\end{document}',
      '',
    ].join('\n');
    const figBlk = [
      '',
      '\\begin{figure}[h]',
      '  \\centering',
      '  \\setlength{\\unitlength}{1pt}',
      '  \\begin{picture}(300,235)',
      '    \\linethickness{0.8pt}',
      '    \\put(0,0){\\framebox(300,235){}}',
      '    \\put(24,36){\\vector(1,0){252}}',
      '    \\put(150,20){\\vector(0,1){196}}',
      '    \\put(150,118){\\circle{120}}',
      '    \\put(150,118){\\circle*{4}}',
      '    \\put(232,118){\\circle*{6}}',
      '    \\put(186,154){\\circle*{4}}',
      '    \\put(114,82){\\circle*{4}}',
      '    \\put(220,130){\\footnotesize $\\lambda_1 = d-1$}',
      '    \\put(158,200){\\footnotesize $\\mathrm{Im}(z)$}',
      '    \\put(250,20){\\footnotesize $\\mathrm{Re}(z)$}',
      '    \\put(48,196){\\footnotesize Bulk disk $|z| \\le \\sqrt{d-1}$}',
      '  \\end{picture}',
      '  \\caption{Eigenvalue distribution of the non-backtracking matrix $B$ in the complex plane.}',
      '  \\label{fig:spectrum}',
      '\\end{figure}',
      '',
    ].join('\n');
    const reflowV2 = reflowV1.replace('\\begin{theorem}[Spectral Radius Bound]', figBlk + '\\begin{theorem}[Spectral Radius Bound]');
    const reflowPath = joinWinPath(verifyDir, 'reflow_modern.tex');
    await bridge.invoke('file.write', { path: reflowPath, content: reflowV1, expectedSha256: '__ABSENT__' });
    await resetToSingleCleanTab(reflowPath);
    await app.compileCurrentFile();
    await sleep(850);
    await capture('g4_00_before.png', 'editor', 120);

    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), reflowV2);
    await app.saveCurrentFile(true);
    const fp = reflowV2.indexOf('\\begin{figure}');
    app.editor.view.dispatch({ selection: EditorSelection.cursor(fp), effects: EditorView.scrollIntoView(fp, { y: 'start', yMargin: 40 }) });
    await capture('g4_01_edited.png', 'editor', 140);

    await app.compileCurrentFile();
    const tr0 = Date.now();
    while (Date.now() - tr0 < 1200) {
      if (document.querySelector('#emb-pdf-stage .pdf-reflow-horizon, #emb-pdf-stage .pdf-optical-reveal-canvas')) break;
      await sleep(15);
    }
    await capture('g4_02_horizon.png', 'editor', 80);
    await sleep(750);
    await capture('g4_03_settled_whisper.png', 'editor', 100);

    // Auto-select Split Curtain on reflow via Shift+B equivalent (toggleOnionDiff)
    emb.toggleOnionDiff();
    await sleep(160);
    const ratios = [0.50, 0.34, 0.20, 0.32, 0.50, 0.68, 0.80, 0.64, 0.48];
    for (let i = 0; i < ratios.length; i++) {
      emb.setSplitRatio(ratios[i]);
      await capture(`g4_split_${String(i).padStart(2, '0')}.png`, 'editor', 70);
    }
    emb.setSplitCompareMode(false);
    await capture('g4_09_clean.png', 'editor', 140);

    // Restore spectral_paper.tex for GIF 3 (Point-to-Cite)
    await resetToSingleCleanTab(paperPath);
    await app.compileCurrentFile();
    await sleep(750);

    // GIF 3: Point-to-Cite (armed -> equation insert + ripple + flash -> multi-row picker -> pick)
    const proseMarker = 'By the identity';
    const caretPos = docV2.indexOf(proseMarker) + proseMarker.length;
    app.editor.view.dispatch({
      selection: EditorSelection.cursor(caretPos),
      effects: EditorView.scrollIntoView(caretPos, { y: 'center' }),
    });
    await capture('g3_01_idle.png', 'editor', 180);

    emb.setPointToCiteArmed(true);
    await capture('g3_02_armed.png', 'editor', 160);

    const pageMeta = (emb as any).viewer.getPageMeta(1);
    const metaW = pageMeta?.widthPt || 612;
    const metaH = pageMeta?.heightPt || 792;
    const toFrac = (f: { x?: number; y?: number; w?: number; h?: number }) => ({
      xFrac: Math.max(0.06, Math.min(0.94, ((f.x ?? 220) + (f.w ?? 20) * 0.5) / metaW)),
      yFrac: Math.max(0.06, Math.min(0.94, ((f.y ?? 300) - (f.h ?? 10) * 0.5) / metaH)),
    });
    const fwdEq = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', {
      texPath: paperPath, pdfPath: emb.getCurrentPdfPath(), line: lineNumOf(docV2, '\\det(I - u B)'), col: 4,
    });
    const eqPos = toFrac(fwdEq);
    const eqPromise = emb.triggerPointToCiteAtFraction(fwdEq.page || 1, eqPos.xFrac, eqPos.yFrac);
    await sleep(60);
    await capture('g3_03_ripple.png', 'editor', 0);
    await eqPromise;
    await capture('g3_04_inserted_eq.png', 'editor', 140);

    // Append " and" and trigger multi-row align candidate picker
    const curPos = app.editor.view.state.selection.main.head;
    app.editor.view.dispatch({ changes: { from: curPos, to: curPos, insert: ' and' }, selection: EditorSelection.cursor(curPos + 4) });
    await sleep(900);
    const fwdAlign = await bridge.invoke<{ ok: boolean; page?: number; x?: number; y?: number; w?: number; h?: number }>('synctex.forward', {
      texPath: paperPath, pdfPath: emb.getCurrentPdfPath(), line: lineNumOf(docV2, '\\Phi_2(u)'), col: 4,
    });
    const alignPos = toFrac(fwdAlign);
    await emb.triggerPointToCiteAtFraction(fwdAlign.page || 1, alignPos.xFrac, alignPos.yFrac);
    await capture('g3_05_picker_open.png', 'editor', 180);

    // Highlight second candidate before clicking
    const items = document.querySelectorAll<HTMLButtonElement>('#emb-pdf-stage .pdf-cite-picker.visible .pdf-cite-picker-item');
    if (items.length >= 2) {
      items[1].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await capture('g3_06_picker_hover.png', 'editor', 140);
      items[1].click();
      await capture('g3_07_picker_inserted.png', 'editor', 180);
    }
    await sleep(950);
    await capture('g3_08_final.png', 'editor', 100);
    await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'gif_demo_done.json'), text: JSON.stringify({ ok: true }) });
  } catch (err) {
    await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'gif_demo_done.json'), text: JSON.stringify({ ok: false, error: String(err) }) });
  } finally {
    await sleep(120);
    await bridge.invoke('window.close');
  }
}

async function verifyV21VisualSuite(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  const results: Record<string, any> = { checks: {}, details: {} };
  const capture = async (rel: string, target: 'editor' | 'pdf' = 'editor', waitMs = 180) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, rel), target }).catch(() => {});
  };
  const pdfStates: any[] = [];
  const offState = bridge.on('pdf.stateChanged', (st: any) => { if (st) pdfStates.push(st); });
  const waitPdfState = async (kind: string, reqId: string, timeoutMs = 4500) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = pdfStates.find((s) => s?.verifyKind === kind && (!reqId || s?.reqId === reqId));
      if (hit) return hit;
      await sleep(50);
    }
    return null;
  };

  try {
    const sampleTex = [
      '\\documentclass[11pt]{article}',
      '\\usepackage{amsmath,amssymb,amsthm}',
      '\\usepackage[hidelinks]{hyperref}',
      '\\newtheorem{theorem}{Theorem}',
      '\\begin{document}',
      '\\section{Spectral Gap Estimates}\\label{sec:spectral}',
      'Consider a $d$-regular random graph with adjacency matrix $A$ and non-backtracking matrix $B$.',
      '',
      '\\begin{theorem}[Spectral Radius Bound]\\label{thm:spectral}',
      'For every sequence of sparse random graphs, $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathrm{P}}(1)$.',
      '\\end{theorem}',
      '',
      'Its spectrum is governed by the Ihara--Bass determinant identity (see also \\eqref{eq:missing_ref}):',
      '\\begin{equation}\\label{eq:ihara}',
      '  \\det(I - u B) = (1 - u^2)^{m - n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).',
      '\\end{equation}',
      '',
      'Expanding around the bulk edge yields the coupled resolvent bounds:',
      '\\begin{align}',
      '  \\Phi_1(u) &= \\frac{1}{z} \\sum_{k=0}^{\\infty} \\left(\\frac{B}{z}\\right)^k \\label{eq:align1} \\\\',
      '  \\Phi_2(u) &= \\operatorname{tr}(B^k) - \\rho(B)^k. \\label{eq:align2}',
      '\\end{align}',
      '',
      'In particular, Equation~\\eqref{eq:ihara} and Theorem~\\ref{thm:spectral} remain sharp in the sparse regime.',
      '\\end{document}',
      '',
    ].join('\n');

    const paperPath = joinWinPath(verifyDir, 'v21_sample.tex');
    await bridge.invoke('file.write', { path: paperPath, content: sampleTex, expectedSha256: '__ABSENT__' });
    await app.openFileByPath(paperPath);
    await sleep(220);

    app.settings.language = 'zh';
    app.applyLanguageUi();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 50, y: 40, width: 1400, height: 860, maximized: false, animate: false }).catch(() => {});
    await app.setWindowLayoutMode('single', false);
    await sleep(260);

    // 1. Real compile #1 -> Upright ghost labels + unresolved \eqref lint + editorial paper elevation + pruned static chrome
    const c1 = await app.compileCurrentFile();
    await sleep(1000);
    const emb = await app.ensureEmbeddedPdfPane();
    results.checks.build1Ok = Boolean(c1?.ok && emb.getCurrentPdfPath());

    const ghostEls = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .tl-ghost-label'));
    const ghostTexts = ghostEls.map((el) => (el.textContent || '').trim()).filter(Boolean);
    const thmGhost = document.querySelector<HTMLElement>('#editor-host .tl-ghost-label[data-kind="theorem"]');
    const thmGhostStyle = thmGhost ? getComputedStyle(thmGhost).fontStyle : 'missing';
    results.details.ghostTexts = ghostTexts;
    results.details.thmGhostFontStyle = thmGhostStyle;
    results.checks.ghostLabelsUpright = ghostTexts.length >= 4 && thmGhostStyle === 'normal';

    const unresolvedEls = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .tl-ref-unresolved'));
    const unresolvedTexts = unresolvedEls.map((el) => (el.textContent || '').trim());
    results.details.unresolvedTexts = unresolvedTexts;
    results.checks.unresolvedRefLintOk = unresolvedTexts.includes('eq:missing_ref') && !unresolvedTexts.includes('eq:ihara') && !unresolvedTexts.includes('thm:spectral');

    const chromeTopStyle = getComputedStyle(document.querySelector('.chrome-top')!);
    results.details.chromeBackdropFilter = chromeTopStyle.backdropFilter;
    results.checks.staticChromeBlurPruned = chromeTopStyle.backdropFilter === 'none' || !chromeTopStyle.backdropFilter.includes('blur');

    const pageWrap = document.querySelector<HTMLElement>('#emb-pdf-stage .pdf-page-wrap');
    const paperShadow = pageWrap ? getComputedStyle(pageWrap).boxShadow : '';
    results.details.paperShadow = paperShadow;
    results.checks.paperElevationStyled = Boolean(paperShadow && paperShadow !== 'none');

    // 2. Paired \begin{equation} <-> \end{equation} live sync rename + 1-step undo
    const beforeSyncText = app.editor.getText();
    const beginEqIdx = beforeSyncText.indexOf('\\begin{equation}');
    const insertStarAt = beginEqIdx + '\\begin{equation'.length;
    app.editor.view.dispatch({
      changes: { from: insertStarAt, to: insertStarAt, insert: '*' },
      selection: EditorSelection.cursor(insertStarAt + 1),
      annotations: Transaction.userEvent.of('input.type'),
    });
    await sleep(80);
    const syncedText = app.editor.getText();
    const pairSynced = syncedText.includes('\\begin{equation*}') && syncedText.includes('\\end{equation*}');
    undo(app.editor.view);
    await sleep(80);
    const pairUndone = app.editor.getText() === beforeSyncText;
    results.checks.envRenameSyncAndUndo = Boolean(pairSynced && pairUndone);

    // 3. Two-stage GPU Ctrl+wheel zoom + live .pdf-zoom-hud + 480ms fade + Light Classic screenshot
    const eqPos = app.editor.getText().indexOf('\\det(I - u B)');
    if (eqPos >= 0) app.editor.view.dispatch({ selection: EditorSelection.cursor(eqPos + 4) });
    document.documentElement.dataset.compilePhase = 'pass1';

    const embScroll = document.querySelector<HTMLElement>('#emb-pdf-scroll');
    const embZoomStage = document.querySelector<HTMLElement>('#emb-pdf-stage .pdf-zoom-stage');
    let stage1Zooming = false;
    let hudVisibleDuringZoom = false;
    let hudTextDuringZoom = '';
    let stage2Committed = false;
    let hudFadedAfterCommit = false;
    if (embScroll && embZoomStage) {
      const r = embScroll.getBoundingClientRect();
      const beforeScale = (emb as any).viewer.getActiveScale();
      embScroll.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120, ctrlKey: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.45,
        bubbles: true, cancelable: true,
      }));
      await sleep(50);
      stage1Zooming = embZoomStage.classList.contains('is-zooming') && Boolean(embZoomStage.style.transform);
      const hudEl = document.querySelector<HTMLElement>('#emb-pdf-stage .pdf-zoom-hud');
      hudVisibleDuringZoom = Boolean(hudEl?.classList.contains('visible'));
      hudTextDuringZoom = (hudEl?.textContent || '').trim();
      await sleep(220); // Stage 2 committed (~140ms), still inside 480ms HUD linger window
      const afterScale = (emb as any).viewer.getActiveScale();
      stage2Committed = !embZoomStage.classList.contains('is-zooming') && !embZoomStage.style.transform && afterScale > beforeScale * 1.05;
      const afterStyle = getComputedStyle(document.querySelector('.chrome-top')!, '::after');
      results.details.compileHairlineOpacity = afterStyle.opacity;
      results.checks.compileExposureActive = document.documentElement.dataset.compilePhase === 'pass1' && parseFloat(afterStyle.opacity || '0') > 0.2;
      await capture('v21_w4_light_classic.png', 'editor', 40);
      await sleep(560);
      hudFadedAfterCommit = !document.querySelector('#emb-pdf-stage .pdf-zoom-hud.visible');
      results.details.gpuZoom = { beforeScale, afterScale, stage1Zooming, hudVisibleDuringZoom, hudTextDuringZoom, stage2Committed, hudFadedAfterCommit };
    }
    document.documentElement.dataset.compilePhase = '';
    results.checks.gpuTwoStageZoomAndHud = Boolean(stage1Zooming && hudVisibleDuringZoom && hudTextDuringZoom.endsWith('%') && stage2Committed && hudFadedAfterCommit);

    // 3b. Preflight Manuscript Readiness Modal (catches unresolved \eqref{eq:missing_ref})
    await app.openPreflightCheck();
    await sleep(260);
    const pfBadgeEl = document.getElementById('pf-readiness');
    const pfRows = document.querySelectorAll('.pf-row.is-clickable').length;
    const pfText = (document.querySelector('.modal-backdrop.visible')?.textContent || '').trim();
    results.details.preflight = {
      badgeClass: pfBadgeEl?.className || '',
      badgeText: (pfBadgeEl?.textContent || '').trim(),
      clickableRows: pfRows,
    };
    results.checks.preflightReadinessOk = Boolean(
      pfBadgeEl && !pfBadgeEl.hidden && pfRows >= 1 && !pfText.includes('\u3002')
    );
    await capture('v21_w4_preflight.png', 'editor', 140);
    document.getElementById('pf-close')?.click();
    await sleep(120);

    // 4. Multi-theme visual verification: Dark Obsidian + Paper Sepia
    const prevExt = { ...(app.settings.enabledExtensions || {}) };
    const prevDark = app.settings.darkTheme;
    const prevPal = app.settings.themePalette;
    const prevPaper = app.settings.pdfPaperColor;

    app.settings.enabledExtensions = { ...prevExt, appearanceThemes: true };
    app.settings.darkTheme = true;
    app.settings.themePalette = 'dark-obsidian';
    app.settings.pdfPaperColor = 'night';
    app.applySettingsToDom();
    await sleep(260);
    const darkObsidianOk = document.documentElement.classList.contains('theme-dark') && document.documentElement.classList.contains('palette-dark-obsidian');
    await capture('v21_w4_dark_obsidian.png', 'editor', 140);

    app.settings.darkTheme = false;
    app.settings.themePalette = 'paper-sepia';
    app.settings.pdfPaperColor = 'warm';
    app.applySettingsToDom();
    await sleep(260);
    const paperSepiaOk = !document.documentElement.classList.contains('theme-dark') && document.documentElement.classList.contains('palette-paper-sepia');
    await capture('v21_w4_paper_sepia.png', 'editor', 140);

    app.settings.enabledExtensions = prevExt;
    app.settings.darkTheme = prevDark;
    app.settings.themePalette = prevPal;
    app.settings.pdfPaperColor = prevPaper;
    app.applySettingsToDom();
    await sleep(160);
    results.checks.multiThemeApplied = Boolean(darkObsidianOk && paperSepiaOk);

    // 5. Real compile error -> Sleek single-row .tl-diag-quickfix capsule (does NOT auto-pop #diag-drawer, zero \u3002)
    const brokenTex = sampleTex.replace(
      '\\det(I - u B)',
      '\\undefinedSpectralOp(I - u B)',
    );
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), brokenTex);
    await app.saveCurrentFile(true);
    const cErr = await app.compileCurrentFile();
    await sleep(450);
    const qfEl = document.querySelector<HTMLElement>('#editor-pane .tl-diag-quickfix.visible');
    const diagBeforeLog = document.querySelector<HTMLElement>('#editor-pane #diag-drawer.visible');
    const qfText = (qfEl?.textContent || '').trim();
    const qfRect = qfEl?.getBoundingClientRect();
    const capsuleSleekHeightOk = Boolean(qfRect && qfRect.height > 26 && qfRect.height <= 48);
    const drawerNotAutoPopped = !diagBeforeLog;
    await capture('v21_w4_quickfix_capsule.png', 'editor', 160);

    // Clicking [日志] inside the capsule opens #diag-drawer and lifts capsule cleanly above it
    const logBtn = qfEl?.querySelector<HTMLButtonElement>('[data-action="log"]');
    logBtn?.click();
    await sleep(160);
    const diagAfterLog = document.querySelector<HTMLElement>('#editor-pane #diag-drawer.visible');
    const qfRectLifted = qfEl?.getBoundingClientRect();
    const diagRect = diagAfterLog?.getBoundingClientRect();
    const logToggleAndClearanceOk = Boolean(diagAfterLog && qfRectLifted && diagRect && qfRectLifted.bottom <= diagRect.top + 2);
    document.getElementById('diag-close')?.click();
    await sleep(80);

    results.details.quickFix = {
      compileOk: cErr?.ok,
      text: qfText,
      heightPx: qfRect ? Math.round(qfRect.height) : null,
      drawerNotAutoPopped,
      liftedBottom: qfRectLifted ? Math.round(qfRectLifted.bottom) : null,
      diagTop: diagRect ? Math.round(diagRect.top) : null,
    };
    results.checks.singleRowQuickFixCapsule = Boolean(
      cErr && !cErr.ok && qfEl && qfText.length > 4 && !qfText.includes('\u3002')
      && capsuleSleekHeightOk && drawerNotAutoPopped && logToggleAndClearanceOk
    );

    // 6. Restore valid revised doc + Build #2/#3 -> Dual-Window PDF with Editorial Paper Elevation + Worker Onion Diff
    const rev2Tex = sampleTex
      .replace('\\section{Spectral Gap Estimates}', '\\section{Sharp Spectral Gap Estimates}')
      .replace('(1 - u^2)^{m - n}', '(1 - u^2)^{m - n + 1}');
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), rev2Tex);
    await app.saveCurrentFile(true);
    await app.setWindowLayoutMode('dual', false);
    await sleep(240);
    await app.openSeparatePdfWindow(false);
    await sleep(750);

    const c2 = await app.compileCurrentFile();
    await sleep(1100);
    results.checks.dualBuild2Ok = Boolean(c2?.ok);
    const rev3Tex = rev2Tex
      .replace('\\det(I - u B)', '\\det(I - z B)')
      .replace('(1 - u^2)^{m - n + 1}', '(1 - z^2)^{m - n + 1}');
    app.editor.replaceRangeAtomic(0, app.editor.getDocLength(), rev3Tex);
    await app.saveCurrentFile(true);
    const c3 = await app.compileCurrentFile();
    await sleep(1150);
    results.checks.dualBuild3Ok = Boolean(c3?.ok);

    pdfStates.length = 0;
    await bridge.invoke('window.pdfForwardSync', { demoLightTable: 'onion', demoReqId: 'v21-onion' });
    const dualOnion = await waitPdfState('lightTable', 'v21-onion');
    await sleep(320);
    results.details.dualOnion = dualOnion;
    results.checks.dualWorkerOnionDiffOk = Boolean(
      dualOnion?.hasPrevBuild && dualOnion?.onionActive && (dualOnion?.onionOverlays || 0) >= 1
      && (dualOnion?.delta?.changedPages?.length || 0) >= 1
    );
    await capture('v21_w4_dual_optical_diff.png', 'pdf', 180);
    await bridge.invoke('window.pdfForwardSync', { demoLightTable: 'off', demoReqId: 'v21-off' });
    await waitPdfState('lightTable', 'v21-off');

    // 7. Focus Mode (F11) whisper-warm #fcfaf6 + cohesive paragraph/math spotlight + ghost/unresolved/quickfix hidden
    const prevSpot = app.settings.spotlightEnabled;
    app.settings.spotlightEnabled = true;
    app.syncEditorSettings();
    const focusEqPos = app.editor.getText().indexOf('\\det(I - z B)');
    if (focusEqPos >= 0) app.editor.view.dispatch({ selection: EditorSelection.cursor(focusEqPos + 4) });
    app.setFocusMode(true);
    await sleep(280);
    const shellEl = document.getElementById('shell');
    const activeParaCount = document.querySelectorAll('#editor-host .cm-focus-para-active').length;
    const dimParaCount = document.querySelectorAll('#editor-host .cm-focus-para-dim').length;
    const visibleGhostsInFocus = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .tl-ghost-label'))
      .filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== 'none').length;
    const visibleUnresolvedInFocus = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .tl-ref-unresolved'))
      .filter((el) => getComputedStyle(el).textDecorationLine !== 'none').length;
    const visibleQuickFixInFocus = Array.from(document.querySelectorAll<HTMLElement>('.tl-diag-quickfix'))
      .filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== 'none').length;
    const visibleDiagDotsInFocus = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .tl-diag-dot, #editor-host .cm-diag-gutter, #editor-host .cm-lint-marker'))
      .filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== 'none').length;
    const visibleDiagSquigglesInFocus = Array.from(document.querySelectorAll<HTMLElement>('#editor-host .cm-diag-error-line, #editor-host .cm-diag-warn-line, #editor-host .cm-lintRange'))
      .filter((el) => {
        const cs = getComputedStyle(el);
        return (cs.backgroundImage && cs.backgroundImage !== 'none') || (cs.textDecorationLine && cs.textDecorationLine !== 'none');
      }).length;
    results.details.focusMode = {
      activeParaCount, dimParaCount, visibleGhostsInFocus, visibleUnresolvedInFocus, visibleQuickFixInFocus,
      visibleDiagDotsInFocus, visibleDiagSquigglesInFocus,
      shellFocusClass: Boolean(shellEl?.classList.contains('focus-mode')),
    };
    results.checks.focusSpotlightAndZeroControls = Boolean(
      shellEl?.classList.contains('focus-mode')
      && activeParaCount >= 3 && dimParaCount >= 4
      && visibleGhostsInFocus === 0 && visibleUnresolvedInFocus === 0 && visibleQuickFixInFocus === 0
      && visibleDiagDotsInFocus === 0 && visibleDiagSquigglesInFocus === 0
    );
    await capture('v21_w4_focus_spotlight.png', 'editor', 160);

    app.setFocusMode(false);
    app.settings.spotlightEnabled = prevSpot;
    app.syncEditorSettings();
    await sleep(120);

    results.allPassed = Object.values(results.checks).every((v) => v === true);
  } catch (err) {
    results.error = String(err);
    results.allPassed = false;
  } finally {
    offState();
    await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'v21_visual_report.json'), text: JSON.stringify(results, null, 2) });
    await sleep(120);
    await bridge.invoke('window.close');
  }
}

// Only operates on a freshly created fixture under the isolated verify directory.
async function verifyWarmEdits(app: TeXlineAppInstance, dir: string, long: boolean): Promise<void> {
  const results: Record<string, any> = { builds: [] };
  const file = joinWinPath(dir, 'paper.tex');
  const marker = (name: string) => bridge.invoke('debug.writeText', {
    path: joinWinPath(dir, 'warm-phase.txt'), text: name,
  });
  try {
    const text = '\\documentclass{ctexart}\n\\usepackage{amsmath,amssymb,amsthm,graphicx}\n\\usepackage{hyperref}\n' +
      '\\begin{document}\n\\section{Test}\\label{sec:test}\n' +
      ('中文排版速度测试，中国统计学和随机矩阵中的特征值\u3002Sample2 $\\lambda_1=\\max_{\\|x\\|=1}x^\\top A x$. See \\ref{sec:test}.\n\n').repeat(long ? 500 : 2) +
      '\\end{document}\n';
    const wr = await bridge.invoke<{ok: boolean}>('file.write', { path: file, content: text, expectedSha256: '__ABSENT__' });
    if (!wr?.ok) throw new Error('Expected a new isolated paper fixture');
    app.verifyLivePreview = true;
    app.settings.liveTexPreview = true;
    app.settings.preferredEngine = 'xelatex';
    app.settings.autoCompileMode = 'manual';
    if (!await app.openFileByPath(file)) throw new Error('Open failed');
    const view = app.editor.view;
    const change = (index: number, insert: string) => {
      const from = index + 6;
      view.dispatch({changes: {from, to: from + 1, insert}, selection: {anchor: from + 1},
        annotations: Transaction.userEvent.of('input.type'), scrollIntoView: true});
    };
    const last = text.lastIndexOf('Sample2');
    await marker('open');
    await sleep(2200);
    for (let i = 3; i <= 7; i++) {
      change(last, String(i));
      await sleep(i === 6 ? 250 : 6500);
      if (i === 3) await marker('warm');
      await sleep(450);
      if (document.querySelector('.tex-preview-lens:not([hidden])')) throw new Error('Prose triggered preview');
      const t = performance.now();
      const r = await app.compileCurrentFile(false);
      results.builds.push({edit: i, ok: r?.ok, engineMs: r?.durationMs, wallMs: Math.round(performance.now()-t),
        warm: r?.log.includes('TeXline warm document'), checkpoint: r?.log.includes('(paragraphs)')});
      if (!r?.ok) throw new Error('Build failed');
      await marker('pass' + i);
      await sleep(300);
    }
    change(last, '8');
    await marker('inactive');
    await sleep(14000);
    await marker('released');
    await sleep(1000);
    // Return the editor to the last published revision so closing needs no prompt.
    undo(view);
    if (app.editor.isDirty()) await app.compileCurrentFile(false);
    results.allPassed = results.builds.every((b: any) => b.ok);
  } catch (err) { results.error = String(err); }
  finally {
    await bridge.invoke('debug.writeText', {path: joinWinPath(dir, 'warm-report.json'), text: JSON.stringify(results,null,2)});
    await bridge.invoke('window.close');
  }
}

async function verifyV22Preview(app: TeXlineAppInstance, dir: string, chinese = false, motion = false): Promise<void> {
  const results: Record<string, any> = { checks: {}, allPassed: false };
  const file = joinWinPath(dir, 'preview-' + Date.now() + '.tex');
  const read = () => bridge.invoke('file.read', { path: file });
  const off = bridge.on('tex.preview.done', ev => { results.fragment = ev; });
  const ready = bridge.on('tex.preview.ready', ev => { results.ready = ev; });
  try {
    const text = [
      chinese ? '\\documentclass{ctexart}' : '\\documentclass{article}', '\\usepackage{amsmath}', '\\begin{document}',
      '\\section{Spectral estimates}', chinese ? '对任意实对称矩阵 $A$，考虑其最大特征值' : 'For a real symmetric matrix $A$ we have',
      '\\begin{equation}', '\\lVert A \\rVert_2 = x', '\\end{equation}', '\\end{document}', '',
    ].join('\n');
    await bridge.invoke('file.write', { path: file, content: text, expectedSha256: '__ABSENT__' });
    const original = await read();
    app.verifyLivePreview = true;
    app.settings.liveTexPreview = true;
    app.settings.preferredEngine = chinese ? 'xelatex' : 'pdflatex';
    app.settings.autoCompileMode = 'manual';
    if (!await app.openFileByPath(file)) throw new Error('Opening verification fixture failed');
    const until = async (check: () => boolean, ms: number) => {
      const start = Date.now();
      while (!check() && Date.now() - start < ms) await sleep(50);
      return check();
    };
    const view = app.editor.view;
    const plain = view.state.doc.toString().indexOf(chinese ? '最大' : 'real');
    const change = (from: number, to: number, insert: string) =>
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length },
        annotations: Transaction.userEvent.of('input.type'), scrollIntoView: true });
    const hidden = () => !document.querySelector('.tex-preview-lens:not([hidden])');
    const toggle = () => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown',
      {altKey: true, code: 'KeyP', key: 'p', bubbles: true, cancelable: true}));
    change(plain, plain, chinese ? '绝对值' : 'any ');
    await sleep(350);
    results.checks.proseQuiet = hidden() && !results.fragment;
    const from = view.state.doc.toString().indexOf('= x') + 2;
    const insert = '\\max_{1\\leq i\\leq n}|\\lambda_i(A)|';
    const editStart = performance.now();
    view.dispatch({ changes: { from, to: from + 1, insert }, selection: { anchor: from + insert.length },
      annotations: Transaction.userEvent.of('input.type'), scrollIntoView: true });
    const draft = () => document.querySelector<HTMLElement>('.tex-preview-lens:not([hidden])[data-mode="draft"] .preview-draft');
    while (!draft() && performance.now() - editStart < 1400) await sleep(5);
    results.draftMs = Math.round(performance.now() - editStart);
    results.checks.draft = !!draft()?.querySelector('.katex');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    results.draftFrameMs = Math.round(performance.now() - editStart);
    await sleep(260);
    const panel = document.querySelector<HTMLElement>('.tex-preview-lens')!;
    const box = panel.getBoundingClientRect(), caret = view.coordsAtPos(view.state.selection.main.head);
    const glass = panel.querySelector<HTMLElement>('.preview-glass')!;
    results.checks.bareBubble = !panel.querySelector('button, header') && !!glass;
    results.checks.refraction = !!glass.style.getPropertyValue('--lg-lens-url') ||
      matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('reduce-motion');
    results.checks.anchored = !!caret && (box.bottom < caret.top || box.top > caret.bottom) &&
      box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    results.draftShot = await bridge.invoke('debug.capturePng', {
      target: 'editor', previewShot: true, path: joinWinPath(dir, 'v22_draft.png'),
    });
    const exactStart = performance.now();
    if (chinese) panel.click();
    else toggle();
    results.checks.pendingDraft = await until(() => panel.getAttribute('aria-busy') === 'true' && !!draft(), 900);
    if (motion) {
      await sleep(615);
      results.waitingShot = await bridge.invoke('debug.capturePng', {
        target: 'editor', previewShot: true, path: joinWinPath(dir, 'v22_waiting.png'),
      });
    }
    const lens = () => document.querySelector<HTMLCanvasElement>('.tex-preview-lens:not([hidden]) canvas');
    while (!lens() && performance.now() - editStart < 20000) await sleep(8);
    if (!lens()) throw new Error('Preview did not appear');
    results.requestToCanvasMs = Math.round(performance.now() - exactStart);
    results.checks.prepared = !!results.ready;
    const canvas = lens()!;
    const { width, height } = canvas;
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
    results.checks.realPageTwo = results.fragment?.outcome === 'ok' && results.fragment.previewPage === 2 && canvas.dataset.page === '2';
    results.checks.croppedInk = canvas.getBoundingClientRect().height > 0 && height < Number(canvas.dataset.fullHeight)
      && pixels.some((value, index) => index % 4 === 0 && value < 128 && pixels[index + 3] > 0);
    const end = from + insert.length;
    change(end, end, '+a');
    results.checks.updated = await until(() => !!draft() && !lens() && !!draft()!.textContent?.includes('+'), 1400);
    const repeat = performance.now();
    change(end, end + 2, '');
    while (!lens() && performance.now() - repeat < 2000) await sleep(8);
    results.repeatToCanvasMs = Math.round(performance.now() - repeat);
    results.checks.reusedCanvas = lens() === canvas;
    const after = await read();
    results.checks.unsaved = app.editor.isDirty() && after.sha256 === original.sha256 && after.content === original.content
      && (after.stat as { mtimeMs?: number } | undefined)?.mtimeMs === (original.stat as { mtimeMs?: number } | undefined)?.mtimeMs;
    const settledStart = performance.now();
    results.checks.settled = await until(() => panel.getAttribute('aria-busy') === 'false' &&
      !panel.getAnimations({subtree:true}).length, 900);
    results.settledMs = Math.round(performance.now() - settledStart);
    results.checks.actionHidden = !panel.querySelector('button, header') && panel.dataset.mode === 'tex';
    const typesetBox = panel.getBoundingClientRect();
    results.bubble = { draft: box.toJSON(), typeset: typesetBox.toJSON(), numbered: canvas.dataset.numbered === 'true' };
    results.checks.stableCenter = Math.abs(typesetBox.left + typesetBox.width/2 - box.left - box.width/2) < 3 &&
      Math.abs(typesetBox.top + typesetBox.height/2 - box.top - box.height/2) < 3 && results.bubble.numbered;
    results.shot = await bridge.invoke('debug.capturePng', {
      target: 'editor', previewShot: true, path: joinWinPath(dir, 'v22_preview.png'),
    });
    if (motion) {
      const add = '+a+b+c+d+e+f+g';
      const animated = () => glass.getAnimations().some(a => a.playState === 'running');
      change(end, end, add);
      const growing = await until(() => !!draft() && panel.offsetWidth > box.width + 30 && animated(), 800);
      const first = glass.getAnimations()[0];
      const midWidth = glass.getBoundingClientRect().width;
      results.bubble.intermediateWidth = midWidth;
      const extra = '+z';
      change(end + add.length, end + add.length, extra);
      const restarted = await until(() => !!draft()?.textContent?.includes('z') && animated() &&
        glass.getAnimations()[0] !== first, 600);
      await sleep(290);
      results.bubble.expanded = panel.getBoundingClientRect().toJSON();
      results.checks.grow = growing && restarted && !!draft() && getComputedStyle(draft()!).transform === 'none' &&
        panel.getBoundingClientRect().right <= innerWidth;
      await bridge.invoke('debug.capturePng', {
        target: 'editor', previewShot: true, path: joinWinPath(dir, 'v22_expanded.png'),
      });
      change(end, end + add.length + extra.length, '');
      results.checks.contract = await until(() => animated() && panel.offsetWidth <= box.width + 2, 900);
      await sleep(320);
      results.bubble.restored = panel.getBoundingClientRect().toJSON();
      results.checks.returnToAnchor = Math.abs(results.bubble.restored.x - box.x) < 2;
      const tall = '+\\frac{1}{1+\\frac{1}{x}}';
      change(end, end, tall);
      results.checks.taller = await until(() => !!draft() && animated() && panel.offsetHeight > box.height + 8, 800);
      await sleep(280);
      results.bubble.tall = panel.getBoundingClientRect().toJSON();
      const wide = '+x'.repeat(45);
      change(end, end + tall.length, wide);
      const scroller = panel.querySelector<HTMLElement>('.preview-content')!;
      results.checks.overflow = await until(() => scroller.scrollWidth > scroller.clientWidth &&
        panel.getBoundingClientRect().right <= innerWidth && panel.offsetWidth <= 640, 850);
      change(end, end + wide.length, '');
      results.checks.backToFormula = await until(() => !!lens(), 1500);
    }
    const anchor = view.state.doc.toString().indexOf('$A$') + 2;
    view.dispatch({ selection: { anchor } });
    results.checks.inlineOnly = await until(() => !!draft()?.querySelector('.katex') &&
      !draft()!.textContent?.includes(chinese ? '矩阵' : 'matrix'), 900);
    view.dispatch({ selection: { anchor: plain } });
    results.checks.closedOnProse = await until(hidden, 600);
    results.checks.glassReleased = !glass.style.getPropertyValue('--lg-lens-url');
    toggle();
    results.checks.manualProse = await until(() => !!lens(), 20000);
    toggle();
    results.checks.closed = await until(hidden, 600);
    if (motion) {
      const switchTab = (key: string) => {
        document.getElementById('btn-sidebar-mode')?.click();
        document.querySelector<HTMLButtonElement>('#popover-scope [data-tab="' + key + '"]')?.click();
      };
      switchTab('labels');
      await sleep(240);
      results.checks.sidebar = app.settings.sidebarTab === 'labels';
      switchTab('sections');
      document.getElementById('btn-main-menu')?.click();
      await sleep(280);
      results.checks.menu = !!document.querySelector('#popover-menu.visible .menu-item');
      await bridge.invoke('debug.capturePng', {
        target: 'editor', previewShot: true, path: joinWinPath(dir, 'v22_menu.png'),
      });
      document.getElementById('btn-main-menu')?.click();

      const oldMotion = document.documentElement.classList.contains('reduce-motion');
      document.documentElement.classList.add('reduce-motion');
      try {
        view.dispatch({ selection: {anchor} });
        change(anchor, anchor, 'B');
        results.checks.reduced = await until(() => !!draft() && !panel.getAnimations({subtree:true}).length, 1000);
        view.dispatch({ selection: {anchor: plain} });
        results.checks.closedReduced = await until(hidden, 500);
      } finally { document.documentElement.classList.toggle('reduce-motion', oldMotion); }
      const start = view.state.doc.toString().indexOf('Spectral');
      const item = { id: 'motion-test', from: start, to: start + 8, source: 'agent' as const,
        oldText: 'Spectral', replacement: 'Eigenvalue', author: 'Test' };
      app.editor.setReviewItems([item], []);
      (app as any).closePopovers();
      if (app.settings.showOutline) document.getElementById('btn-sidebar')?.click();
      await sleep(310);
      const { ReviewMicroBar } = await import('./editor/reviewMicroBar');
      const testBar = new ReviewMicroBar(document.getElementById('editor-pane')!, view);
      testBar.show(app.lang, { id: item.id, item, from: start, to: start + 8, anchored: true }, 1, 1, {
        resolve() {}, navigate() {}, details() {},
      });
      await sleep(220);
      results.margin = document.querySelector('.review-micro-bar:not([hidden])')?.classList.contains('in-margin');
      results.checks.review = document.querySelector('.review-micro-bar:not([hidden]) ins')?.textContent === 'Eigenvalue';
      await bridge.invoke('debug.capturePng', {target: 'editor', path: joinWinPath(dir, 'margin.png')});
      testBar.hide();
      results.checks.agent = !!document.querySelector('.cm-tc-ins.source-agent');
      const before = view.state.doc.toString();
      results.checks.reject = app.editor.rejectAllSuggestions([item.id]).count === 1 && view.state.doc.toString() === before;
      app.editor.setReviewItems([{...item, id: 'motion-accept'}], []);
      results.checks.accept = app.editor.acceptSuggestion('motion-accept').ok && view.state.doc.toString().includes('Eigenvalue');
      results.checks.undo = undo(view) && view.state.doc.toString() === before;
      app.editor.setReviewItems([], []);
      app.setFocusMode(true);
      await sleep(220);
      results.checks.focus = getComputedStyle(panel).display === 'none' &&
        getComputedStyle(document.querySelector('.chrome-top')!).display === 'none' && !document.querySelector('.cm-tc-ins');
      app.setFocusMode(false);
      const { PdfOpticalStage } = await import('./pdf/pdfOpticalStage');
      const stage = new PdfOpticalStage({maxSnapshots: 1});
      const wrap = document.createElement('div'), paper = document.createElement('canvas');
      wrap.style.cssText = 'position:fixed;left:20px;top:90px;width:240px;height:130px;pointer-events:none';
      paper.width = 240; paper.height = 130;
      const ctx = paper.getContext('2d')!;
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 240, 130);
      wrap.appendChild(paper); document.body.appendChild(wrap);
      const page = {pageNum: 1, wrap, canvas: paper};
      try {
        stage.capturePreviousBuild(file, [page], 1);
        stage.onPageReloaded(page, paper, true);
        results.checks.noUnchangedAnimation = wrap.children.length === 1;
        ctx.fillStyle = 'black'; ctx.fillRect(30, 40, 102, 10);
        const report = stage.onPageReloaded(page, paper, true);
        const layer = wrap.querySelector('.pdf-optical-reveal-canvas');
        results.checks.diff = !!report?.hasChanges && !!layer;
        stage.setBlinkMode(true, [page]);
        results.checks.reuse = !!layer && wrap.querySelector('.pdf-lighttable-overlay') === layer;
        stage.setBlinkMode(false, [page]);
        stage.onPageReloaded(page, paper, true);
        results.checks.cleaned = await until(() => wrap.children.length === 1, 1700);
      } finally { stage.destroy(); wrap.remove(); }
    }
    const done = await app.compileCurrentFile(false);
    results.compileMs = done?.durationMs;
    results.checks.dismissed = !!done?.ok && !!done.pdfPath && hidden();
    results.allPassed = Object.values(results.checks).every(v => v === true);
  } catch (error) { results.error = String(error); }
  finally {
    off(); ready();
    await bridge.invoke('debug.writeText', { path: joinWinPath(dir, 'v22_preview_report.json'), text: JSON.stringify(results, null, 2) });
    await bridge.invoke('window.close');
  }
}

async function verifyBeamerStudio(app: TeXlineAppInstance, dir: string): Promise<void> {
  const checks: Record<string, boolean> = {};
  const report: Record<string, unknown> = { checks };
  const el = (id: string) => document.getElementById('bm-' + id)!;
  const row = (index: number) => el('frame-list').querySelector<HTMLElement>(`[data-idx="${index}"]`)!;
  const active = () => Number(el('frame-list').querySelector<HTMLElement>('.active')?.dataset.idx);
  const stage = () => el('pv-canvas-box').querySelector<HTMLElement>('.bm-slide-stage');
  const waitFor = async (ready: () => boolean, limit = 5000) => {
    const until = performance.now() + limit;
    while (!ready() && performance.now() < until) await sleep(35);
    return ready();
  };
  const shot = async (name: string) => {
    await sleep(250);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(dir, name + '.png'), target: 'editor' });
  };
  const key = (host: HTMLElement, key: string, options: KeyboardEventInit = {}) =>
    host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const edit = (input: HTMLTextAreaElement | HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  try {
    await app.setWindowLayoutMode('single', true);
    await app.setBeamerMode(true);
    await sleep(250);
    const text = () => app.editor.getText();
    const initial = text();
    const speed = await bridge.invoke('file.read', { path: joinWinPath(dir, 'BEAMER_SPEED.json') }).catch(() => null);
    const resume = !!speed?.content?.includes('"resume"');
    if (speed?.content) {
      app.verifyLivePreview = resume;
      app.settings.liveTexPreview = true;
      app.settings.preferredEngine = 'xelatex';
      app.settings.autoCompileMode = 'manual';
    }
    checks.frames = el('frame-list').children.length === 36;
    const result = await app.compileCurrentFile(false, 'xelatex');
    checks.compiled = !!result?.ok;
    report.compileMs = result?.durationMs;
    if (!result?.ok) report.diagnostics = result?.diagnostics?.slice(0, 3);
    checks.firstPage = await waitFor(() => stage()?.dataset.page === '1');
    checks.prevDisabled = (el('step-prev') as HTMLButtonElement).disabled;
    row(1).click();
    checks.exactMap = await waitFor(() => stage()?.dataset.page === '2') && !el('step-line').hidden;
    el('step-next').click();
    checks.step = await waitFor(() => stage()?.dataset.page === '3') && active() === 1;
    const originalStep = el('step-info').textContent;
    checks.stepLabel = originalStep === localized('beamer.stepCounter', {v0:2,v1:3});
    checks.quietSuccess = !document.querySelector('#status-msg')?.textContent &&
      !!document.getElementById('btn-compile-main')?.title.includes('XeLaTeX');
    const toolbar = document.querySelector('.beamer-pv-bar');
    const lens = toolbar && getComputedStyle(toolbar).backdropFilter.match(/tl-lg-lens-\d+/)?.[0];
    checks.toolbarLens = !!lens && !!document.getElementById(lens)?.querySelector('feDisplacementMap');
    const filter = lens ? document.getElementById(lens) : null;
    checks.clearCenter = !!filter && !filter.querySelector('feGaussianBlur') &&
      filter.querySelector('feDisplacementMap')?.getAttribute('in') === 'SourceGraphic';
    const hasClearCore = () => {
      if (!toolbar) return false;
      const style = getComputedStyle(toolbar);
      // Check the winning declaration, including selector specificity.
      const probe = document.createElement('span');
      probe.hidden = true;
      probe.style.background = 'var(--lens-skin)';
      toolbar.append(probe);
      try {
        const skin = getComputedStyle(probe).backgroundImage;
        return skin !== 'none' && style.backgroundImage === skin &&
          style.backgroundColor === 'rgba(0, 0, 0, 0)';
      } finally {
        probe.remove();
      }
    };
    checks.clearSkin = hasClearCore();
    await shot('studio');
    if (!speed?.content) {
      // Isolated screenshot fixtures. Only the parent background changes.
      const host = document.getElementById('beamer-preview-pane')!;
      const theme = document.documentElement.classList;
      const dark = theme.contains('theme-dark');
      const background = host.style.background;
      try {
        host.style.background = [
          'linear-gradient(109deg, transparent 31%, #1461ef 31% 31.6%, transparent 31.6% 63%, #683cbe 63% 63.6%, transparent 63.6%) bottom/100% 96px no-repeat',
          'linear-gradient(109deg, #f6f8ff 12%, #8fd4ff 26%, #9aefd6 42%, #ffeca5 55%, #ffb4b2 66%, #d1b6ff 80%, #e7f0ff 92%) bottom/100% 96px no-repeat',
          'var(--bg-gallery)',
        ].join(',');
        await shot('lens-stripe');
        theme.add('theme-dark');
        host.style.background = [
          'radial-gradient(ellipse 24% 100% at 86% 92%, #807ab9, transparent) bottom/100% 134px no-repeat',
          'radial-gradient(ellipse 24% 140% at 20% 100%, #777fc5, transparent) bottom/100% 134px no-repeat',
          'linear-gradient(113deg, #4f6985 0%, #142e58 29%, #05162c 34% 51%, #47568d 54%, #142f4d 70%) bottom/100% 134px no-repeat',
          'var(--bg-gallery)',
        ].join(',');
        await shot('lens-night');
        checks.nightSkin = hasClearCore();
      } finally {
        host.style.background = background;
        theme.toggle('theme-dark', dark);
      }

      el('rail').click();
      el('stack').click();
      await sleep(620);
      const frame = el('pv-canvas-box').getBoundingClientRect();
      const pane = document.getElementById('editor-pane')!.getBoundingClientRect();
      checks.stack = frame.height > 50 && frame.bottom < pane.top && pane.height > 120 &&
        document.getElementById('sidebar')!.clientWidth < 80;
      const nav = el('frame-list').getBoundingClientRect(), item = row(1).getBoundingClientRect();
      checks.railPosition = item.top >= nav.top - 1 && item.bottom <= nav.bottom + 1;
      await shot('stacked');
      el('rail').click();
      el('stack').click();
      await sleep(370);
    }
    if (speed?.content) {
      app.verifyLivePreview = true;
      const view = app.editor.view;
      const phase = (value: string) => bridge.invoke('debug.writeText', { path: joinWinPath(dir, 'phase.txt'), text: value });
      const pixels = () => {
        const canvas = stage()?.querySelector('canvas');
        return canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      // Whole-document page 3 is step 2 of the second frame.
      checks.beforeProof = stage()?.dataset.page === '3';
      const reference = pixels();
      const events: PreviewDone[] = [];
      const off = bridge.on('tex.preview.done', (ev: PreviewDone) => { events.push(ev); });
      const samples: number[] = [];
      Object.assign(report, { events, samples });
      const at = text().indexOf('实对称矩阵') + '实对称矩阵'.length;
      let len = 0;
      const type = (value: string) => {
        view.dispatch({ changes: { from: at, to: at + len, insert: value },
          selection: { anchor: at + value.length }, annotations: Transaction.userEvent.of('input.type') });
        len = value.length;
      };
      try {
        await phase('editing');
        for (const [i, value] of ['甲', '乙', '丙', '丁', '戊', '己', '庚'].entries()) {
          const pause = resume ? [12000, 12000, 1700, 1700, 250, 1700, 40000][i] : i === 4 ? 250 : i ? 1700 : 0;
          if (pause >= 10000) await phase('pause' + i);
          if (pause) await sleep(pause);
          if (pause >= 10000) await phase('editing');
          const start = performance.now();
          type(value);
          const version = String(app.editor.getDocVersion());
          const found = await waitFor(() => stage()?.dataset.proof === version || events.at(-1)?.outcome === 'miss', i ? 15000 : 80000);
          if (!found || stage()?.dataset.proof !== version) throw new Error('Missing proof ' + i);
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          samples.push(Math.round(performance.now() - start));
          if (resume && (i === 1 || i === 6))
            checks['resumed' + i] = !!events.at(-1)?.readyHit && !!events.at(-1)?.resumedSlide;
          checks['slide' + i] = active() === 1 && stage()?.dataset.page === '2' && events.at(-1)?.slidePages === 3;
        }
        type('未定');
        await sleep(160);
        const latestStart = performance.now();
        type('最新结果');
        const version = String(app.editor.getDocVersion());
        checks.latest = await waitFor(() => stage()?.dataset.proof === version, 12000);
        if (checks.latest) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          Object.assign(report, { latestToFrameMs: Math.round(performance.now() - latestStart) });
        }
        checks.stableCounter = el('step-info').textContent === originalStep;
        await shot('changed');
        const event = events.at(-1)!;
        const { openAuthenticPdfTask } = await import('./pdf/pdfViewer');
        const task = openAuthenticPdfTask(event.pdfPath, true);
        try {
          const doc = await task.promise;
          const words = (await (await doc.getPage(event.previewPage + 1)).getTextContent()).items
            .map(x => 'str' in x ? x.str : '').join('').replace(/\s/g, '');
          checks.actualText = words.includes('实对称矩阵最新结果') && words.includes('存在正交矩阵');
        } finally { await task.destroy(); }
        el('step-next').click();
        checks.proofStep = await waitFor(() => stage()?.dataset.page === '3' && stage()?.dataset.proof === version);
        el('step-prev').click();
        await waitFor(() => stage()?.dataset.page === '2');
        row(2).click();
        await waitFor(() => stage()?.dataset.page === '5' && !stage()?.dataset.proof);
        el('step-prev').click();
        checks.proofReturn = await waitFor(() => stage()?.dataset.page === '3' && stage()?.dataset.proof === version);
        el('step-prev').click();
        await sleep(1400);
        type('');
        const restored = String(app.editor.getDocVersion());
        const matched = await waitFor(() => stage()?.dataset.proof === restored, 10000);
        const actual = pixels();
        checks.samePixels = !!reference && !!actual && matched && reference.length === actual.length &&
          reference.every((v, i) => v === actual[i]);
        type('尾声');
        row(2).click();
        await sleep(350);
        checks.navigation = await waitFor(() => stage()?.dataset.page === '5' && !stage()?.dataset.proof);
        checks.unsaved = app.editor.isDirty() && text().includes('实对称矩阵尾声');
        await phase('idle');
        if (!resume) await app.setBeamerMode(false);
        await sleep(resume ? 62500 : 1600);
        await phase('released');
        await sleep(1200);
      } finally { off(); }
      return;
    }

    el('step-line').querySelector<HTMLButtonElement>('button')?.click();
    checks.directStep = await waitFor(() => stage()?.dataset.page === '2');
    key(el('expand'), 'PageDown');
    checks.pageKey = await waitFor(() => stage()?.dataset.page === '3');
    el('full').click();
    const sourceFrames = parseBeamerFrames(initial);
    app.editor.jumpToLine(sourceFrames[3].startLine);
    checks.fullSync = await waitFor(() => active() === 3 && stage()?.dataset.page === '6');
    app.editor.jumpToLine(sourceFrames[35].startLine);
    checks.fullLast = await waitFor(() => active() === 35 && stage()?.dataset.page === '38');
    app.editor.jumpToLine(sourceFrames[0].startLine);
    checks.fullFirst = await waitFor(() => active() === 0 && stage()?.dataset.page === '1');
    el('single').click();
    row(1).click();
    await waitFor(() => stage()?.dataset.page === '2');
    el('step-next').click();
    await waitFor(() => stage()?.dataset.page === '3');
    el('step-next').click();
    el('step-next').click();
    checks.forward = await waitFor(() => stage()?.dataset.page === '5') && active() === 2;
    el('step-prev').click();
    checks.reverse = await waitFor(() => stage()?.dataset.page === '4') && active() === 1;
    row(2).click();
    await waitFor(() => stage()?.dataset.page === '5');
    for (let i = 0; i < 20; ++i) row(i % 2 ? 2 : 4).click();
    await sleep(310);
    checks.rapid = stage()?.dataset.page === '5' && el('pv-canvas-box').querySelectorAll('canvas').length === 1;
    el('overview').click();
    const grid = el('ov-grid');
    await waitFor(() => grid.querySelectorAll('canvas').length >= 12);
    await shot('overview');
    checks.overview = grid.children.length === 36 && grid.querySelectorAll('canvas').length < 30;
    grid.scrollTop = grid.scrollHeight;
    checks.thumb = await waitFor(() => !!grid.lastElementChild?.querySelector('canvas'));
    checks.releaseOffscreen = !grid.firstElementChild?.querySelector('canvas') && grid.querySelectorAll('canvas').length < 30;
    report.bottomCanvases = grid.querySelectorAll('canvas').length;
    for (let n = 0; n < 4; ++n) {
      grid.scrollTop = n % 2 ? grid.scrollHeight : 0;
      await sleep(35);
    }
    checks.returnedThumb = await waitFor(() => grid.lastElementChild?.querySelectorAll('canvas').length === 1);
    grid.querySelector<HTMLElement>('[data-idx="35"]')!.click();
    checks.last = await waitFor(() => stage()?.dataset.page === '38') && active() === 35 && (el('step-next') as HTMLButtonElement).disabled;
    el('expand').click();
    await shot('expanded');
    const canvas = stage()?.querySelector('canvas'), area = el('pv-canvas-box');
    checks.fit = !!canvas && canvas.clientHeight <= area.clientHeight && canvas.clientWidth <= area.clientWidth;
    key(el('expand'), 'Escape');
    checks.escape = !area.closest('.expanded');
    const search = el('search') as HTMLInputElement;
    edit(search, '谱分解');
    key(search, 'Enter', { isComposing: true });
    // Filtering hides the active row. Observe the actual preview and the remaining match.
    checks.filterIme = stage()?.dataset.page === '38' && el('step-info').title === 'PDF · 38 / 38'
      && el('step-info').textContent === '36 / 36'
      && el('frame-list').children.length === 1 && !row(1).classList.contains('active');
    key(search, 'Enter');
    key(search, 'Escape');
    checks.filterJump = active() === 1 && !search.value && el('frame-list').children.length === 36;
    el('notes-btn').click();
    const notes = el('notes-input') as HTMLTextAreaElement;
    checks.readNote = notes.value === '解释第二步';
    await shot('notes');
    el('overlay-btn').click();
    const overlay = (name: string) => document.getElementById('ov-' + name) as HTMLButtonElement;
    checks.overlayList = overlay('list').children.length === 3 && overlay('apply').disabled;
    checks.relativeSteps = Array.from(overlay('list').querySelectorAll<HTMLInputElement>('.ov-start'), el => el.value).join() === '1,2,3';
    checks.overlayBorrowed = await waitFor(() => !!overlay('canvas-wrap').querySelector('canvas'));
    checks.overlayMath = await waitFor(() => overlay('list').querySelectorAll('.ov-label .katex').length === 3);
    overlay('next').click();
    checks.borrowedStep = await waitFor(() => overlay('list').children[1]?.getAttribute('aria-current') === 'step');
    overlay('seq').click();
    checks.staleCleared = !overlay('canvas-wrap').querySelector('canvas');
    overlay('refresh').click();
    checks.overlayPreview = await waitFor(() => !!overlay('canvas-wrap')?.querySelector('canvas'), 30000);
    overlay('next').click();
    await shot('overlays');
    overlay('cancel').click();
    await sleep(250);
    checks.overlayClosed = !overlay('list') && text() === initial;
    el('doc-settings').click();
    el('m-apply').click();
    checks.metaNoOp = text() === initial;
    await sleep(200);
    const invoke = bridge.invoke;
    try {
      // The picker alone is substituted. Compilation and no-clobber copies use native RPC.
      bridge.invoke = ((...args: Parameters<typeof bridge.invoke>) => args[0] === 'file.pickFolder'
        ? Promise.resolve({ path: dir }) : invoke.apply(bridge, args)) as typeof bridge.invoke;
      el('export-btn').click();
      const prefix = el('exp-prefix') as HTMLInputElement;
      prefix.value = '../bad';
      el('exp-run').click();
      checks.badPrefix = !!el('exp-status').textContent && !el('exp-status').textContent?.includes('bad');
      prefix.value = 'talk';
      document.querySelector<HTMLInputElement>('input[name="bmexp"][value="both"]')!.checked = true;
      el('exp-run').click();
      checks.exportBusy = (el('exp-run') as HTMLButtonElement).disabled;
      await waitFor(() => !(el('exp-run') as HTMLButtonElement).disabled, 60000);
      report.export = el('exp-status').textContent;
      checks.exported = String(report.export).includes('talk-projection (2).pdf') && String(report.export).includes('talk-speaker.pdf');
      el('exp-cancel').click();
      const { openAuthenticPdfTask } = await import('./pdf/pdfViewer');
      for (const [name, speaker] of [['talk-projection (2).pdf', false], ['talk-speaker.pdf', true]] as const) {
        const task = openAuthenticPdfTask(joinWinPath(dir, name));
        try {
          const doc = await task.promise;
          const page = await doc.getPage(3);
          const size = page.getViewport({ scale: 1 });
          const words = (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join('').replace(/\s/g, '');
          checks[speaker ? 'speakerPdf' : 'projectionPdf'] = doc.numPages === 38 && words.includes('谱分解') &&
            words.includes('解释第二步') === speaker && Math.abs(size.width / size.height - (speaker ? 32 : 16) / 9) < 0.01;
        } finally { await task.destroy(); }
      }
    } finally { bridge.invoke = invoke; }
    await sleep(230);
    edit(notes, '未完成{');
    row(2).click();
    checks.protect = active() === 1 && notes.value === '未完成{' && text() === initial && !(await app.saveCurrentFile(true));
    edit(notes, '讲解正交变换');
    row(2).click();
    checks.noteSpec = text() === initial.replace('解释第二步', '讲解正交变换') && active() === 2;
    el('notes-btn').click();
    undo(app.editor.view);
    await sleep(250);
    checks.undoNotes = text() === initial;
    el('preamble').click();
    row(3).click();
    checks.scope = el('single').classList.contains('active');
    key(el('frame-list'), 'ArrowDown');
    checks.arrow = active() === 4 && document.activeElement === el('frame-list');
    key(el('frame-list'), 'F2');
    const rename = row(4).querySelector<HTMLInputElement>('input')!;
    edit(rename, '候选词');
    key(rename, 'Enter', { isComposing: true });
    checks.ime = rename.isConnected && text() === initial;
    key(rename, 'Escape');
    row(3).click();
    row(5).dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }));
    key(el('frame-list'), 'Delete');
    checks.multi = !text().includes('{示例 4}') && !text().includes('{示例 6}') && text().includes('{示例 5}');
    undo(app.editor.view);
    await sleep(260);
    checks.undoBatch = text() === initial;
    row(3).click();
    row(5).dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }));
    key(el('frame-list'), 'd', { ctrlKey: true });
    checks.multiCopy = parseBeamerFrames(text()).length === 38;
    undo(app.editor.view);
    await sleep(230);
    checks.undoCopy = text() === initial;
    row(4).click();
    key(el('frame-list'), 'ArrowUp', { altKey: true });
    checks.reorder = parseBeamerFrames(text())[3].title === '示例 5' && active() === 3;
    undo(app.editor.view);
    await sleep(230);
    checks.undoMove = text() === initial;
    row(0).click();
    key(el('frame-list'), 'Delete');
    checks.reference = text() === initial;
    row(6).click();
    app.setFocusMode(true);
    app.setFocusMode(false);
    checks.resume = active() === 6;
    await app.setBeamerMode(false);
    checks.cleanup = !app.beamerCtrl?.isActive() && !document.querySelector('#beamer-preview-pane canvas, #bm-frame-list, #bm-ov-grid');
  } catch (e) { report.error = String(e); }
  finally {
    await bridge.invoke('debug.writeText', { path: joinWinPath(dir, 'beamer.json'), text: JSON.stringify(report) });
    await bridge.invoke('window.close');
  }
}

async function verifyPdfReading(app: TeXlineAppInstance, dir: string): Promise<void> {
  const checks: Record<string, boolean> = {};
  const report: Record<string, unknown> = { checks };
  const wait = async (ready: () => boolean) => {
    for (let i = 0; i < 125 && !ready(); i++) await sleep(40);
    return ready();
  };
  try {
    const path = joinWinPath(dir, 'reading.tex');
    const content = String.raw`% !TEX program = xelatex
\documentclass[fontset=fandol]{ctexart}
\pagestyle{empty}
\begin{document}
\section*{矩阵的谱分解}
在相同的假设下，谱分解给出了一个正交基
\par\vspace{12cm}
利用谱\textbf{分解}，可以直接计算矩阵范数
\newpage
\section*{例子}
下面考虑谱分解的一个应用
\end{document}`;
    const wr = await bridge.invoke('file.write', {path, content, expectedSha256: '__ABSENT__'});
    if (!wr.ok || !await app.openFileByPath(path)) throw Error('Cannot create PDF fixture');
    await app.setWindowLayoutMode('single', true);
    const result = await app.compileCurrentFile(false, 'xelatex');
    if (!result?.ok) throw Error('Compile ' + result?.log?.slice(-300));
    report.durationMs = result.durationMs;
    report.passes = result.passes;
    const pane = await app.ensureEmbeddedPdfPane();
    const viewer = (pane as any)?.viewer as import('./pdf/pdfViewer').PdfViewerController;
    const sc = document.getElementById('emb-pdf-scroll')!;
    const current = () => sc.querySelector<HTMLElement>('.pdf-find-hit.is-current');
    const seen = () => {
      const rect = current()?.getBoundingClientRect(), frame = sc.getBoundingClientRect();
      return !!rect && rect.width > 0 && rect.top >= frame.top && rect.bottom <= frame.bottom;
    };
    checks.loaded = await wait(() => viewer.getNumPages() === 2 && !!sc.querySelector('.pdf-text-layer span'));
    await viewer.setZoom(1.8);
    await sleep(300);
    viewer.goToPage(1, true);
    const first = sc.querySelector('.pdf-text-layer')!;
    const text = first.textContent;
    const hits = [];
    for (const direction of [1,1,1,1,1,-1] as const) {
      const found = await viewer.findText('谱分解', direction);
      const visible = await wait(seen);
      const marks = sc.querySelectorAll('.pdf-find-hit.is-current');
      hits.push({ page: found.currentPage, idx: found.currentIdx, count: found.matches, visible, fragments: marks.length });
      if (hits.length === 3) {
        checks.copyIntact = first.textContent === text;
        const box = current()?.getBoundingClientRect();
        checks.split = marks.length === 1 && !!box && box.width > 2.4 * box.height;
        await bridge.invoke('debug.capturePng', { path: joinWinPath(dir, 'search.png'), target: 'editor' });
      }
    }
    report.hits = hits;
    checks.order = hits.map(h => h.idx).join() === '1,2,3,4,1,4';
    checks.pages = hits.map(h => h.page).join() === '1,1,1,2,1,2';
    checks.visible = hits.every(h => h.visible && h.count === 4);
    await viewer.setZoom(1.3);
    checks.zoom = await wait(() => !!current());
    viewer.clearFindHighlights();
    checks.cleared = !sc.querySelector('.pdf-find-hit');
    const input = document.getElementById('emb-pdf-find-input') as HTMLInputElement;
    const status = document.getElementById('emb-pdf-find-status')!;
    input.value = '谱分解';
    document.getElementById('emb-pdf-find-go')!.click();
    checks.counter = await wait(() => !!status.textContent?.includes('4'));
    const at = app.editor.getText().indexOf('一个应用');
    app.editor.replaceRangeAtomic(at, at + 4, '另一个应用');
    const repeat = await app.compileCurrentFile(false, 'xelatex');
    report.repeatMs = repeat?.durationMs;
    report.repeatPasses = repeat?.passes;
    checks.refreshed = !!repeat?.ok && await wait(() => !status.textContent && !current()) && input.value === '谱分解';
    const prior = viewer.loadPdf(result.pdfPath);
    const newer = viewer.loadPdf(result.pdfPath);
    checks.superseded = !await prior && await newer && viewer.getNumPages() === 2;
    const closing = viewer.loadPdf(result.pdfPath);
    viewer.clear();
    checks.closed = !await closing && viewer.getNumPages() === 0 && !sc.querySelector('canvas');
  } catch (err) { report.error = String(err); }
  finally {
    await bridge.invoke('debug.writeText', { path: joinWinPath(dir, 'reading-report.json'), text: JSON.stringify(report, null, 2) });
    await bridge.invoke('window.close');
  }
}

export async function runVerificationSuite(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  if (app.currentFilePath === joinWinPath(verifyDir, 'engine-trial.tex') &&
      app.editor.getText().startsWith('% texline-engine-qualification')) {
    const results: Record<string, unknown> = {};
    try {
      const original = app.editor.getText();
      results.initial = app.settings.trialXeTeX;
      await app.openSettings('compile');
      await sleep(300);
      const toggle = Array.from(document.querySelectorAll('.settings-card-row .toggle-row'))
        .find(el => el.textContent?.includes('TeXline Engine'))?.querySelector('input');
      if (!toggle || toggle.checked !== results.initial) throw Error('Engine preference mismatch');
      const control = await bridge.invoke<{ exists: boolean }>('file.stat', { path: joinWinPath(verifyDir, 'trial-off.fixture') });
      if (toggle.checked === control.exists) toggle.click();
      await sleep(350);
      await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, 'trial.png'), target: 'editor' });
      app.closeSettings();
      results.enabled = app.settings.trialXeTeX;
      if (original.startsWith('% texline-engine-qualification-pdf-visible\n')) {
        const rows: Record<string, unknown>[] = [];
        results.visible = rows;
        const at = original.indexOf('TrialVisibleA');
        if (at < 0 || at !== original.lastIndexOf('TrialVisibleA')) throw Error('Invalid visibility fixture');
        await app.setWindowLayoutMode('single', true);
        const pane = await app.ensureEmbeddedPdfPane();
        const viewer = (pane as any).viewer as import('./pdf/pdfViewer').PdfViewerController;
        const sc = document.getElementById('emb-pdf-scroll')!;
        const measure = async (i: number) => {
          const previous = viewer.getPageMeta(1)?.canvas;
          const marker = i % 2 ? 'TrialVisibleB' : 'TrialVisibleA';
          const start = performance.now();
          if (i) app.editor.replaceRangeAtomic(at, at + marker.length, marker);
          let raf = 0, timer = 0;
          const deadline = new Promise<never>((_, reject) => {
            timer = window.setTimeout(() => reject(Error('Visible PDF timeout at ' + i)), 30000);
          });
          const nextFrame = () => new Promise<void>(resolve => { raf = requestAnimationFrame(() => resolve()); });
          try {
            const observe = async () => {
              let candidate: HTMLCanvasElement | HTMLImageElement | undefined, firstMs = 0;
              for (;;) {
                await nextFrame();
                const m = viewer.getPageMeta(1);
                const cv = m?.canvas;
                if (!m || !m.hydrated || m.stale || !cv?.isConnected || cv === previous || !cv.width || !cv.height ||
                    viewer.getCurrentPageNumber() !== 1 || !sc.contains(cv)) { candidate = undefined; continue; }
                const r = cv.getBoundingClientRect(), s = sc.getBoundingClientRect();
                if (Math.max(r.top,s.top) >= Math.min(r.bottom,s.bottom) || Math.max(r.left,s.left) >= Math.min(r.right,s.right)) {
                  candidate = undefined; continue;
                }
                if (candidate !== cv) { candidate = cv; firstMs = performance.now() - start; continue; }
                const visibleMs = performance.now() - start;
                // Confirm the new edition outside the timed raster interval.
                while (m.canvas === cv && cv.isConnected && !m.wrap.querySelector('.pdf-text-layer')?.textContent?.includes(marker)) await nextFrame();
                if (m.canvas === cv && cv.isConnected && !m.stale) return { firstMs, visibleMs, width: cv.width, height: cv.height };
                candidate = undefined;
              }
            };
            const [ev, view] = await Promise.race([Promise.all([app.compileCurrentFile(false, 'pdflatex'), observe()]), deadline]);
            if (!ev?.ok || ev.engine !== 'pdflatex') throw Error('Visibility compile failed at ' + i);
            const pdf = await bridge.invoke('collab.readFileBase64', { docDir: verifyDir, relPath: 'engine-trial.pdf' });
            if (!pdf.ok || !pdf.sha256) throw Error('Missing visible PDF');
            rows.push({ i, ...view, sha256: pdf.sha256, durationMs: ev.durationMs, passes: ev.passes,
              processMs: ev.texProcessMs, backend: ev.trialBackend ?? 'standard' });
          } finally { cancelAnimationFrame(raf); clearTimeout(timer); }
        };
        for (let i = 0; i <= 12; i++) await measure(i);
        results.unchanged = original === app.editor.getText();
        await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, 'visible.png'), target: 'editor' });
        await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'idle.flag'), text: 'ready' });
        await sleep(2500);
      } else {
      const before = performance.now();
      const ev = await app.compileCurrentFile(false, original.startsWith('% texline-engine-qualification-pdf') ? 'pdflatex' : 'xelatex');
      results.compile = { ok: ev?.ok, backend: ev?.trialBackend ?? 'standard', passes: ev?.passes,
        bibBackend: ev?.trialBibBackend ?? 'standard',
        invokeMs: Math.round(performance.now()-before), checkMs: ev?.trialCheckMs, processMs: ev?.texProcessMs,
        exitCode: ev?.exitCode, durationMs: ev?.durationMs, engine: ev?.engine, bibTool: ev?.bibTool };
      if (original.startsWith('% texline-engine-qualification-pdf') && ev?.ok) {
        const first = await bridge.invoke('collab.readFileBase64', { docDir: verifyDir, relPath: 'engine-trial.pdf' });
        if (!first.ok || !first.sha256) throw Error('Missing first PDF');
        results.firstSha256 = first.sha256;
        const repeat = await app.compileCurrentFile(false, 'pdflatex');
        results.repeat = { ok: repeat?.ok, passes: repeat?.passes, backend: repeat?.trialBackend ?? 'standard',
          durationMs: repeat?.durationMs, bibTool: repeat?.bibTool };
      }
      results.unchanged = original === app.editor.getText();
      }
    } catch (e) { results.error = String(e); }
    await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'trial.json'), text: JSON.stringify(results) });
    await bridge.invoke('window.close');
    return;
  }
  if (app.currentFilePath.endsWith('citation-notebook.tex') && app.editor.getText().startsWith('% citation-reliability-fixture'))
    return (await import('./verifyCitations')).verifyCitations(app, verifyDir);
  if (app.currentFilePath.endsWith('canopy-fidelity.tex') && app.editor.getText().startsWith('% texline-fidelity-fixture'))
    return (await import('./verifyFidelity')).verifyFidelity(app, verifyDir);
  if (app.currentFilePath.endsWith('reading-fixture.tex') && app.editor.getText().startsWith('% reading-history-fixture'))
    return (await import('./verifyReadingHistory')).verifyReadingHistory(app, verifyDir);
  if (app.currentFilePath.endsWith('bib-rename-fixture.tex') && app.editor.getText().startsWith('% bib-rename-fixture'))
    return (await import('./verifyBibRename')).verifyBibRename(app, verifyDir);
  const mapRun = await bridge.invoke('file.read', {path: joinWinPath(verifyDir, 'PAPER_MAP_MODE.json')}).catch(() => null);
  if (mapRun?.content) return (await import('./verifyPaperMap')).verifyPaperMap(app, verifyDir, JSON.parse(mapRun.content));
  const stageRun = await bridge.invoke('file.read', {path: joinWinPath(verifyDir, 'STAGE_MODE.json')}).catch(() => null);
  if (stageRun?.content) return (await import('./verifyContinuityStage')).verifyContinuityStage(app, verifyDir, JSON.parse(stageRun.content));
  const performanceRun = await bridge.invoke('file.read', {path: joinWinPath(verifyDir, 'PERFORMANCE_MODE.json')}).catch(() => null);
  if (performanceRun?.content) return (await import('./verifyPerformance')).verifyPerformance(app, verifyDir, JSON.parse(performanceRun.content));
  const reading = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'PDF_READING_MODE.json') }).catch(() => null);
  if (reading?.content) return verifyPdfReading(app, verifyDir);
  const slides = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'BEAMER_MODE.json') }).catch(() => null);
  if (slides?.content) return verifyBeamerStudio(app, verifyDir);
  const mcpTakeover = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'MCP_TAKEOVER_MODE.json') }).catch(() => null);
  if (mcpTakeover?.content) return verifyMcpTakeover(app, verifyDir);
  const geoMarker = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'GEOMETRY_INVARIANTS_MODE.json') }).catch(() => null);
  if (geoMarker?.content) return verifyGeometryInvariants(app, verifyDir);
  const v22Preview = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'V22_PREVIEW_MODE.json') }).catch(() => null);
  if (v22Preview?.content?.includes('warm-edits')) return verifyWarmEdits(app, verifyDir, v22Preview.content.includes('long'));
  if (v22Preview?.content) return verifyV22Preview(app, verifyDir, v22Preview.content.includes('ctexart'), v22Preview.content.includes('motion'));
  const v21Visual = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'V21_VISUAL_MODE.json') }).catch(() => null);
  if (v21Visual?.content) return verifyV21VisualSuite(app, verifyDir);
  const gifDemo = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'GIF_DEMO_MODE.json') }).catch(() => null);
  if (gifDemo?.content) return runReleaseGifRecorder(app, verifyDir);
  const opticalCite = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'OPTICAL_CITE_MODE.json') }).catch(() => null);
  if (opticalCite?.content) return verifyOpticalAndPointToCite(app, verifyDir);
  const p0 = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'P0_MODE.json') }).catch(() => null);
  if (p0?.content) return verifyRecovery(app, verifyDir, JSON.parse(p0.content).prepare === true);
  const stability = await bridge.invoke('file.read', { path: joinWinPath(verifyDir, 'STABILITY_MODE.json') }).catch(() => null);
  if (stability?.content) return verifySaveAndSync(app, verifyDir);
  const obRecMarker = await bridge.invoke<{ content?: string }>('file.read', { path: joinWinPath(verifyDir, 'ONBOARDING_RECORD.json') }).catch(() => null);
  if (obRecMarker?.content) {
    try {
      const cfg = JSON.parse(obRecMarker.content);
      await runOnboardingRecorder(app, verifyDir, cfg);
      return;
    } catch (err) { console.error('Onboarding recorder error:', err); }
  }
  const stressMarker = await bridge.invoke<{ content?: string }>('file.read', { path: joinWinPath(verifyDir, 'STRESS_MODE.json') }).catch(() => null);
  if (stressMarker?.content) {
    try {
      const cfg = JSON.parse(stressMarker.content);
      await runBookScaleStressSuite(app, verifyDir, cfg);
      return;
    } catch { /* fall through to normal verify */ }
  }
  const report: Record<string, any> = { dpi: window.devicePixelRatio, viewport: { width: window.innerWidth, height: window.innerHeight }, tests: {} };
  const capture = async (rel: string, target: 'editor' | 'pdf' = 'editor', waitMs = 200) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, rel), target });
  };

  // 0. Welcome Canvas
  const wv = await app.ensureWelcomeView();
  const sampleRecent = [app.currentFilePath || 'C:\\Papers\\spectral_gap\\main.tex', 'C:\\Papers\\beamer_talk\\slides.tex'];
  wv.show(app.lang, sampleRecent, true);
  await capture('v2_welcome.png', 'editor', 220);
  const welcomeDemoMissing = !document.getElementById('w-open-demo');
  const kbdCapCount = document.querySelectorAll('[class~="kbd-cap"]').length;
  wv.hide();

  // 1. Pure Uniform Code Mode
  const docText = app.editor.getText();
  const secIdx = docText.indexOf('\\section{');
  if (secIdx >= 0) app.editor.view.dispatch({ selection: EditorSelection.cursor(secIdx) });
  await capture('v2_editor_normal.png', 'editor', 260);
  const headingSpan = document.querySelector('.tl-tok-heading') as HTMLElement | null;
  const editorLine = document.querySelector('#editor-host .cm-line') as HTMLElement | null;
  const edHostRect = document.getElementById('editor-host')?.getBoundingClientRect();
  const lnEl = document.querySelector('#editor-host .cm-lineNumbers .cm-gutterElement') as HTMLElement | null;
  const gutterLeftOffsetPx = (edHostRect && lnEl) ? Math.round(lnEl.getBoundingClientRect().left - edHostRect.left) : 999;
  const uniformFontSizeOk = Boolean(headingSpan && editorLine && getComputedStyle(headingSpan).fontSize === getComputedStyle(editorLine).fontSize);
  const btnEmpty = (id: string) => (document.getElementById(id)?.textContent || '').trim() === '';
  report.tests.manuscriptUi = {
    pureUniformCodeMode: document.querySelectorAll('.ms-sec-shell, .ms-h1-promoted, .ms-h2-promoted, .ms-math, .ms-rail-thm, .ms-ref-pill').length === 0 && uniformFontSizeOk && app.settings.editorFontFamily === 'geist-mono',
    gutterLeftOffsetPx, tightGutterLeftOk: gutterLeftOffsetPx <= 6,
    preambleExpandedOnOpen: !app.editor.isPreambleFolded(),
    liveMathDefaultOff: !app.settings.liveMathMode && document.querySelectorAll('.cm-live-math-block').length === 0,
    option2PureIconHeader: btnEmpty('btn-compile-main') && btnEmpty('btn-pdf-window') && btnEmpty('btn-main-menu'),
    zeroKbdCaps: kbdCapCount === 0,
    welcomeDemoRemoved: welcomeDemoMissing,
    liquidGlassHeaderActive: getComputedStyle(document.querySelector('.chrome-top')!).backdropFilter === 'none',
    normalChromeBg: getComputedStyle(document.querySelector('.chrome-top')!).backgroundColor,
    hybridClassOff: !(document.getElementById('shell')?.classList.contains('editor-hybrid') ?? false),
    extractedMacrosCount: Object.keys(getDynamicKatexMacros()).length,
  };

  // 1b. In-Flow Math Preview + Ambient Context Chip (default OFF; opt-in test then restore)
  const alignEqIdx = docText.indexOf('\\det(I - u B)');
  if (alignEqIdx >= 0) {
    app.editor.view.dispatch({ selection: EditorSelection.cursor(alignEqIdx + 3) });
    await sleep(120);
    const defaultOffOk = !document.querySelector('.cm-inflow-math-preview') && !document.querySelector('.ambient-chip-bar.visible');
    app.settings.mathPreviewEnabled = true;
    app.settings.contextChipsEnabled = true;
    app.syncEditorSettings();
    app.contextChips.update(app.editor.view, false, true);
    await sleep(220); await capture('v2_math_preview.png', 'editor', 160);
    report.tests.mathAndChips = {
      defaultOffOk,
      inflowPresent: Boolean(document.querySelector('.cm-inflow-math-preview')),
      chipVisible: Boolean(document.querySelector('.ambient-chip-bar.visible')),
      chipLabel: document.querySelector('.ambient-chip-btn')?.textContent || '',
    };
    app.settings.mathPreviewEnabled = false;
    app.settings.contextChipsEnabled = false;
    app.syncEditorSettings();
  }

  // 1c. Find Bar
  const fb = await app.ensureFindBar(); fb.open(true);
  const findInp = document.getElementById('tl-find-input') as HTMLInputElement | null;
  if (findInp) { findInp.value = '算子'; findInp.dispatchEvent(new Event('input')); }
  await capture('v2_find_bar.png', 'editor', 180);
  report.tests.customFindBar = { matchCount: document.getElementById('tl-find-count')?.textContent || '' };
  fb.close();

  // 1d. Context Menu
  const thmIdx0 = docText.indexOf('\\begin{theorem}');
  if (thmIdx0 >= 0) {
    app.editor.view.dispatch({ selection: EditorSelection.cursor(thmIdx0 + 20) }); await sleep(160);
    app.openContextMenu(330, 260); await capture('v2_context_menu.png', 'editor', 180);
    const ctxLabels = Array.from(document.querySelectorAll('#popover-context .menu-item')).map((n) => n.textContent || '');
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    report.tests.contextMenu = { hasPinInsideTheorem: ctxLabels.some((s) => s.includes('固定查阅')), itemCount: ctxLabels.length };
  }

  // 1e. Command Palette & Settings
  app.openCommandPalette('commands'); await capture('v2_command_palette.png', 'editor', 200); app.closeCommandPalette();
  await app.openSettings('general'); await capture('v2_settings_general.png', 'editor', 200);
  app.settingsModal?.setTab('writing'); await capture('v2_settings_writing.png', 'editor', 200);
  app.settingsModal?.setTab('pdf'); await capture('v2_settings_pdf.png', 'editor', 200);
  app.closeSettings();

  // 1f. Live i18n Switch
  app.settings.language = 'en'; app.applyLanguageUi();
  if (secIdx >= 0) app.editor.view.dispatch({ selection: EditorSelection.cursor(secIdx) });
  await capture('v2_english_ui.png', 'editor', 220);
  report.tests.i18nSwitch = {
    compileTitleEn: document.getElementById('btn-compile-main')?.title || '',
    menuTitleEn: document.getElementById('btn-main-menu')?.title || '',
    outlineTabEn: document.getElementById('btn-sidebar-mode')?.textContent || '',
  };
  app.settings.language = 'zh'; app.applyLanguageUi();

  // 2. Compile + Pure-White PDF + Soft Night + Smart Multi-Pass BibTeX Compile
  const compileEv = await app.compileCurrentFile(true);
  report.tests.compile = {
    ok: Boolean(compileEv?.ok), engine: compileEv?.engine || '', durationMs: compileEv?.durationMs || 0,
    exitCode: compileEv?.exitCode ?? -1, passes: compileEv?.passes || 1, bibTool: compileEv?.bibTool || '',
  };
  await sleep(1400); await capture('v2_pdf_window.png', 'pdf', 200);
  app.settings.pdfPaperColor = 'night'; app.saveSettings(); await sleep(450); await capture('v2_pdf_night.png', 'pdf', 200);
  app.settings.pdfPaperColor = 'white'; app.saveSettings(); await sleep(300);

  // 2b. Real one-click smart compile with \cite + \eqref + hyperref + PDF Link Hover Preview + TextLayer Selection
  const scDir = joinWinPath(verifyDir, 'smart_cite_proj');
  const scBib = joinWinPath(scDir, 'smart_refs.bib'), scTex = joinWinPath(scDir, 'smart_cite.tex');
  await bridge.invoke('debug.writeText', { path: scBib, text: '@article{ihara1966,\n  author = {Yasutaka Ihara},\n  title = {On discrete subgroups of the projective linear group},\n  journal = {J. Math. Soc. Japan},\n  year = {1966}\n}\n' });
  const scBody = '% !TEX program = pdflatex\n\\documentclass[11pt]{article}\n\\usepackage{amsmath,amssymb,amsthm}\n\\usepackage[colorlinks=true,linkcolor=blue,citecolor=blue]{hyperref}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\section{Core Spectral Identity}\nFor a sparse random graph with adjacency matrix $A$, the Ihara--Bass identity holds:\n\\begin{align}\\label{eq:smart}\n  \\det(I - u B) = (1 - u^2)^{m-n} \\det\\bigl(I - u A + u^2 (D - I)\\bigr).\n\\end{align}\nMoreover, the normalized resolvent expands across paths of length $k$:\n\\begin{align}\\label{eq:multi}\n  R(z) &= \\frac{1}{z} \\sum_{k=0}^{\\infty} \\left(\\frac{B}{z}\\right)^k \\\\\n       &= (z I - B)^{-1}, \\qquad |z| > \\rho(B).\n\\end{align}\n\\begin{theorem}[Spectral Radius]\\label{thm:smart}\nThe nonbacktracking eigenvalues satisfy $|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_P(1)$, and the leading eigenvector correlates positively with the latent community labels.\n\\end{theorem}\n\\newpage\n\\section{Applications and Citations}\nAs established in \\cite{ihara1966}, combining Equation~\\eqref{eq:smart} and the resolvent expansion~\\eqref{eq:multi} with Theorem~\\ref{thm:smart} yields sharp spectral gap bounds for community detection in sparse networks.\n\\bibliographystyle{plain}\n\\bibliography{smart_refs}\n\\end{document}\n';
  await bridge.invoke('debug.writeText', { path: scTex, text: scBody });
  const mainBufId = app.activeBufferId;
  await app.openFileByPath(scTex); await sleep(120);
  const scBufId = app.activeBufferId;
  const scRes1 = await app.compileCurrentFile(true);
  const scUnresolved1 = (scRes1?.diagnostics || []).filter((d) => /undefined/i.test(d.message)).length;
  await sleep(1300);

  // Verify real PDF hyperlink hover preview (equation + multiline align + theorem + cite + night), click-jump+back, multi-page Find cycle, and TextLayer selection pill
  const pdfHoverByHint: Record<string, any> = {};
  const pdfFindSteps: any[] = [];
  let pdfTextSelStat: any = null, pdfJumpStat: any = null, pdfBackStat: any = null, pdfFindClearStat: any = null;
  const unsubPdfVerify = bridge.on('pdf.stateChanged', (ev: any) => {
    if (ev?.verifyKind === 'linkHover') pdfHoverByHint[String(ev.hint || '')] = ev;
    else if (ev?.verifyKind === 'textSelect') pdfTextSelStat = ev;
    else if (ev?.verifyKind === 'linkJump') pdfJumpStat = ev;
    else if (ev?.verifyKind === 'linkBack') pdfBackStat = ev;
    else if (ev?.verifyKind === 'pdfFind') pdfFindSteps.push(ev);
    else if (ev?.verifyKind === 'pdfFindClear') pdfFindClearStat = ev;
  });
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoGoPage: 2 });
  await sleep(340);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoLinkHover: 'equation.1.1' });
  await sleep(750);
  await capture('v2_pdf_link_hover.png', 'pdf', 200);
  app.settings.pdfPaperColor = 'night'; app.saveSettings(); await sleep(420);
  await capture('v2_pdf_link_hover_night.png', 'pdf', 200);
  app.settings.pdfPaperColor = 'white'; app.saveSettings(); await sleep(320);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoLinkHover: 'equation.1.2' });
  await sleep(650);
  await capture('v2_pdf_multi_eq_hover.png', 'pdf', 200);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoLinkHover: 'theorem' });
  await sleep(650);
  await capture('v2_pdf_thm_hover.png', 'pdf', 200);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoLinkHover: 'cite' });
  await sleep(650);
  await capture('v2_pdf_cite_hover.png', 'pdf', 200);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoLinkHover: false });
  await sleep(160);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoTextSelect: true });
  await sleep(340);
  await capture('v2_pdf_text_sel_pill.png', 'pdf', 200);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoTextSelect: false });
  await sleep(160);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoClickLink: 'equation.1.1' });
  await sleep(780);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoGoBack: true });
  await sleep(780);
  // Verify multi-page PDF Find cycling + TextLayer highlights + clean clear
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoFind: 'spectral' });
  await sleep(360);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoFind: 'spectral' });
  await sleep(360);
  await capture('v2_pdf_find_hit.png', 'pdf', 180);
  await bridge.invoke('window.pdfForwardSync', { page: 0, x: 0, y: 0, w: 0, h: 0, demoFind: false });
  await sleep(160);
  unsubPdfVerify();

  // Verify prose edit stays 1 pass
  app.editor.setText(scBody.replace('As established in', 'Updated prose: as established in'), false, false);
  const scRes2 = await app.compileCurrentFile(false);
  await app.closeBuffer(scBufId);
  if (app.activeBufferId !== mainBufId) {
    const idx = app.openBuffers.findIndex((b) => b.id === mainBufId);
    if (idx >= 0) app.switchToBuffer(mainBufId);
  }
  if (compileEv?.pdfPath) await app.openSeparatePdfWindow(false);
  await sleep(700);

  // Verify Editor \eqref KaTeX hover resolution + cross-file label resolution
  const resetToSingleTab = async (filePath: string) => {
    await app.openFileByPath(filePath);
    const keepId = (app as any).activeBufferId;
    const extras = app.openBuffers.filter((b) => b.id !== keepId).map((b) => b.id);
    for (const bid of extras) {
      const idx = app.openBuffers.findIndex((b) => b.id === bid);
      if (idx >= 0) app.openBuffers.splice(idx, 1);
    }
    (app as any).renderBufferTabs?.();
    await sleep(160);
  };
  await loadKatex();
  const eqRes = resolveLabelInText(app.editor.getText(), 'eq:ihara');
  const eqTestEl = document.createElement('div');
  if (eqRes?.mathTex) renderMathToElement(eqTestEl, { tex: eqRes.mathTex, displayMode: true, from: 0, to: 0 });
  const editorEqrefKatexOk = Boolean(eqRes?.kind === 'equation' && eqRes.mathTex && eqTestEl.querySelector('.katex'));
  const subLabelPath = joinWinPath(verifyDir, 'paper_sub_eq.tex');
  await bridge.invoke('debug.writeText', { path: subLabelPath, text: '\\begin{equation}\\label{eq:cross_file_demo}\n  E = m c^2\n\\end{equation}\n' });
  (app as any).projectEntries.push({ name: 'paper_sub_eq.tex', relPath: 'paper_sub_eq.tex', fullPath: subLabelPath, isDir: false, depth: 0 });
  const crossRes = await app.resolveLabelAcrossProject('eq:cross_file_demo');
  const crossFileLabelOk = Boolean(crossRes?.kind === 'equation' && crossRes.mathTex?.includes('E = m c^2'));

  report.tests.smartCompile = {
    firstClickOk: Boolean(scRes1?.ok), firstClickPasses: scRes1?.passes || 0, firstClickBibTool: scRes1?.bibTool || '',
    zeroUnresolvedOnFirstClick: scUnresolved1 === 0,
    proseEditSinglePassOk: Boolean(scRes2?.ok && scRes2?.passes === 1 && !scRes2?.bibTool),
    proseEditPasses: scRes2?.passes || 0, proseEditBibTool: scRes2?.bibTool || '',
  };
  const eq1 = pdfHoverByHint['equation.1.1'], eq2 = pdfHoverByHint['equation.1.2'], thmH = pdfHoverByHint['theorem'], citeH = pdfHoverByHint['cite'];
  const pdfFindCycleOk = Boolean(
    pdfFindSteps.length >= 2 && pdfFindSteps[0]?.matches === 2 && pdfFindSteps[0]?.currentIdx === 1 && pdfFindSteps[0]?.currentPage === 1
    && pdfFindSteps[1]?.currentIdx === 2 && pdfFindSteps[1]?.currentPage === 2
    && (pdfFindSteps[1]?.hitsCount || 0) >= 2 && pdfFindClearStat?.hitsLeft === 0
  );
  report.tests.pdfLinksAndTextLayer = {
    pdfLinkCount: eq1?.linkCount || 0,
    pdfEqHoverShown: Boolean(eq1?.shown),
    pdfMultiEqHoverShown: Boolean(eq2?.shown),
    pdfThmHoverShown: Boolean(thmH?.shown),
    pdfCiteHoverShown: Boolean(citeH?.shown),
    pdfLinkJumpAndBackOk: Boolean(pdfJumpStat?.clicked && pdfJumpStat?.beforePage === 2 && pdfJumpStat?.afterPage === 1 && pdfJumpStat?.navBackDisabled === false && pdfBackStat?.ok && pdfBackStat?.afterPage === 2),
    pdfJumpDebug: pdfJumpStat,
    pdfBackDebug: pdfBackStat,
    pdfFindCycleOk,
    pdfTextLayerSpans: pdfTextSelStat?.textLayerSpans || 0,
    pdfSelPillVisible: Boolean(pdfTextSelStat?.selPillVisible),
    pdfSelectedText: pdfTextSelStat?.selectedText || '',
    editorEqrefKatexOk, crossFileLabelOk,
  };

  // 3. Pinned Reference PDF Crop (exact target theorem bounding check + zero DPI offset)
  if (thmIdx0 >= 0) {
    app.editor.view.dispatch({ selection: EditorSelection.cursor(thmIdx0 + 10) });
    await app.pinAtCursor(); await sleep(650); await capture('v2_pinned_reference.png', 'editor', 200);
    const pinCard = document.querySelector<HTMLElement>('.pinned-ref-card');
    const cropPage = Number(pinCard?.dataset.cropPage || '0');
    const cropYtop = Number(pinCard?.dataset.cropYtop || '0');
    const cropYbot = Number(pinCard?.dataset.cropYbot || '0');
    report.tests.pinnedReference = {
      open: Boolean(app.pinnedRef?.isOpen()),
      badge: document.getElementById('pinned-ref-badge')?.textContent || '',
      cropPage, cropYtop, cropYbot,
      cropTargetedTheoremOk: cropPage === 1 && cropYtop >= 375 && cropYbot > cropYtop + 40 && cropYbot <= 475,
    };
    app.pinnedRef?.close();
  }

  // 4. Forward & Inverse SyncTeX
  if (compileEv?.ok && app.currentFilePath && app.currentPdfPath && alignEqIdx >= 0) {
    const fwd = await bridge.invoke<any>('synctex.forward', { texPath: app.currentFilePath, pdfPath: app.currentPdfPath, line: docText.slice(0, alignEqIdx).split('\n').length, col: 2 });
    const inv = fwd.ok && fwd.page ? await bridge.invoke<any>('synctex.inverse', { pdfPath: app.currentPdfPath, page: fwd.page, x: fwd.x || 120, y: fwd.y || 200 }) : { ok: false };
    report.tests.synctex = { forward: fwd, inverse: inv };
  }

  // 5. Inline Diagnostics + Modules Logic + v2.3 Engines
  app.editor.setDiagnostics([{ file: app.currentFilePath, line: 16, severity: 'error', message: 'Missing $ inserted.' }]);
  await sleep(120);
  report.tests.inlineDiagnostics = { diagDotPresent: Boolean(document.querySelector('.tl-diag-dot.is-error')), hasPlainHintZh: Boolean(explainTexDiagnostic('Missing $ inserted.', 'zh')) };
  app.editor.setDiagnostics([]);

  {
    const { parseBibEntries, patchBibEntryInSource } = await import('./features/collaboration/bibModal');
    const { parseSpreadsheetClipboard, generateLatexTable } = await import('./features/visual/tableEditor');
    const sn1 = parseSnippetBody('\\textbf{${1:${TM_SELECTED_TEXT}}}$0', 'literal $1 text');
    const sn2 = parseSnippetBody('\\begin{${1:align}}\n  $2\n\\end{$1}$0', '');
    const tsv = parseSpreadsheetClipboard('A\tB\n10%\t$x_1$');
    const tblTex = tsv ? generateLatexTable({ rows: tsv, aligns: ['l', 'c'], booktabs: true, wrapTableEnv: false, caption: '', label: '', escapeCells: true }) : '';
    const bibSample = `% Keep this comment\n@article{Key2025,\n  title = {Old Title},\n  author = {Doe, Jane},\n  customfield = {preserve_me}\n}\n`;
    const bibE = parseBibEntries(bibSample);
    const patchedBib = bibE.length ? patchBibEntryInSource(bibSample, bibE[0], { title: 'New Title' }) : '';
    report.tests.modulesLogic = {
      snippetSelectedLiteralOk: sn1.text === '\\textbf{literal $1 text}' && sn1.stops.length === 2,
      snippetLinkedMirrorOk: sn2.text.includes('\\begin{align}') && sn2.text.includes('\\end{align}') && sn2.stops.filter((s) => s.index === 1).length === 2,
      excelTableEscapeOk: tblTex.includes('10\\% & $x_1$ \\\\') && tblTex.includes('\\toprule'),
      bibLosslessPatchOk: patchedBib.includes('% Keep this comment') && patchedBib.includes('customfield = {preserve_me}') && patchedBib.includes('title = {New Title}'),
    };

    const mExt = extractLatexMacros('\\newcommand{\\ip}[2]{\\langle #1, #2 \\rangle}\n\\DeclareMathOperator{\\Spec}{Spec}\n\\newcommand{\\bad}{\\def\\x{1}}');
    const hSum = computeLineDiffHunks('A\nk\nB', 'a\nk\nb', 1);
    const mergedBoth = buildMergedFromHunks(hSum, new Map<number, HunkChoice>(hSum.hunks.map((h) => [h.id, 'both'])));
    const emptyBoth = buildMergedFromHunks(computeLineDiffHunks('', 'A', 1), new Map([[1, 'both']]));
    const pfFixes = analyzeManuscriptPreflight({ texSource: '\\begin{document}\nThe "quoted $x$ math" and "plain" with $sin(x)$ and \\verb|$cos(y)$|.\n\\end{document}' }).issues.map((i) => i.fix).filter(Boolean);
    const docDir = app.currentFilePath ? app.currentFilePath.replace(/[\\/][^\\/]+$/, '') : '';
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=';
    const clipOk = docDir ? await bridge.invoke<any>('file.saveClipboardImage', { docDir, base64Data: png1x1, ext: 'png' }).catch(() => ({ ok: false })) : { ok: false };
    const clipBad = docDir ? await bridge.invoke<any>('file.saveClipboardImage', { docDir, base64Data: btoa('not-a-png'), ext: 'png' }).catch(() => ({ ok: false })) : { ok: false };
    let latexDiffRes: any = { ok: false, skipped: true };
    if (app.currentFilePath) {
      const oldTexPath = joinWinPath(verifyDir, 'old_baseline.tex');
      await bridge.invoke('debug.writeText', { path: oldTexPath, text: docText.replace('非回溯矩阵', '经典旧版非回溯算子') });
      latexDiffRes = await bridge.invoke<any>('tex.runLatexDiff', { workDir: docDir, newPath: app.currentFilePath, oldPath: oldTexPath, gitRef: '', engine: 'xelatex' }).catch((e: any) => ({ ok: false, error: String(e) }));
    }
    report.tests.v23Engines = {
      macroExtractOk: mExt['\\ip'] === '\\langle #1, #2 \\rangle' && mExt['\\Spec'] === '\\operatorname{Spec}' && !('\\bad' in mExt),
      hunkBothNoDupOk: mergedBoth === 'A\na\nk\nB\nb' && emptyBoth === 'A',
      preflightSafeFixesOk: pfFixes.some((f) => f!.replacement === '\\sin' && f!.expectedOriginal === 'sin') && pfFixes.some((f) => f!.replacement === "``plain''" && f!.expectedOriginal === '"plain"') && !pfFixes.some((f) => f!.expectedOriginal.includes('$x$')) && !pfFixes.some((f) => f!.replacement === '\\cos'),
      clipboardImageOk: Boolean(clipOk?.ok) && String(clipOk?.relPath || '').startsWith('figures/fig-'),
      clipboardBadRejected: !clipBad?.ok,
      latexDiffOk: Boolean(latexDiffRes?.ok) && String(latexDiffRes?.pdfPath || '').includes('.texline-cache'),
      latexDiffMs: latexDiffRes?.durationMs || 0,
    };
  }

  // 5c. 2,000-line benchmark
  {
    const saved = app.editor.getText();
    app.editor.setText('\\section{基准测试章节}\n\\begin{theorem}[测试]\\label{thm:bench}\n设 $x > 0$，参考 \\cite{a2024}：\n\\begin{align}\n  f(x) = x^2 + 1.\n\\end{align}\n\\end{theorem}\n\\begin{proof}\n由定义得证\u3002\n\\end{proof}\n\n'.repeat(185), false, false);
    const full2kMs = Math.round(getLastManuscriptBuildMs(app.editor.view) * 100) / 100;
    app.editor.view.dispatch({ changes: { from: 25, to: 25, insert: 'a' } });
    report.tests.manuscriptPerf2k = { lines: app.editor.view.state.doc.lines, fullBuildMs: full2kMs, editMs: Math.round(getLastManuscriptBuildMs(app.editor.view) * 100) / 100 };
    app.editor.setText(saved, true, app.settings.autoFoldPreamble);
  }

  // 6. Priority 1 & 3 Editing Ops
  const backupText = app.editor.getText();
  {
    const v = app.editor.view;
    app.editor.setText('alpha abc omega\nline two\nline three', false, false);
    v.dispatch({ selection: EditorSelection.range(6, 9) }); wrapSelectionWithBracket(v, '{');
    const afterBrace = app.editor.getText(), selAfterBrace = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
    wrapSelectionWithBracket(v, '('); wrapSelectionWithBracket(v, '['); const afterChain = app.editor.getText();
    undo(v); const afterOneUndo = app.editor.getText();
    app.editor.setText('let x+1 be', false, false); v.dispatch({ selection: EditorSelection.range(4, 7) }); wrapSelectionWithBracket(v, '$');
    const afterDollarWrap = app.editor.getText(), selAfterDollar = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
    app.editor.setText('\\begin{theorem}', false, false); v.dispatch({ selection: EditorSelection.cursor(15) }); smartLatexEnter(v, '  ', true);
    const afterAutoEnv = app.editor.getText();
    app.editor.setText('see $a^2+b^2=c^2$ end', false, false); v.dispatch({ selection: EditorSelection.cursor(7) }); toggleInlineDisplayMath(v);
    const afterToggleDisplay = app.editor.getText();
    app.editor.setText('$(x+y)$', false, false); v.dispatch({ selection: EditorSelection.cursor(3) });
    cycleLatexDelimiterSize(v, 1); const d1 = app.editor.getText(); cycleLatexDelimiterSize(v, 1); const d2 = app.editor.getText(); undo(v); const dUndo = app.editor.getText();
    app.editor.setText('$x|y$ and $z|w$', false, false); v.dispatch({ selection: EditorSelection.cursor(7) }); const crossMath = cycleLatexDelimiterSize(v, -1);
    app.editor.setText('$|a+|xx|+b|$', false, false); v.dispatch({ selection: EditorSelection.cursor(6) }); cycleLatexDelimiterSize(v, 1); const nestedBar = app.editor.getText();
    app.editor.setText('line A\nline B\nline C', false, false); v.dispatch({ selection: EditorSelection.range(0, 13) });
    toggleLatexComment(v); const afterCmt = app.editor.getText(); toggleLatexComment(v); const afterUncmt = app.editor.getText();
    v.dispatch({ selection: EditorSelection.cursor(0) }); duplicateLines(v, 'down'); deleteSelectedLines(v); undo(v); const afterDelUndo = app.editor.getText();
    report.tests.editingOps = {
      autoWrapBraceOk: afterBrace.startsWith('alpha {abc} omega') && selAfterBrace === 'abc',
      autoWrapDollarOk: afterDollarWrap === 'let $x+1$ be' && selAfterDollar === 'x+1',
      autoWrapChainOk: afterChain.startsWith('alpha {([abc])} omega'), autoWrapOneStepUndoOk: afterOneUndo.startsWith('alpha {(abc)} omega'),
      autoCloseEnvOk: afterAutoEnv === '\\begin{theorem}\n  \n\\end{theorem}', toggleMathModeOk: afterToggleDisplay.includes('\\[\n  a^2+b^2=c^2\n\\]'),
      delimiterCycleOk: d1 === '$\\bigl(x+y\\bigr)$' && d2 === '$\\Bigl(x+y\\Bigr)$' && dUndo === '$\\bigl(x+y\\bigr)$',
      delimiterCrossMathBlocked: !crossMath.cycled, delimiterNestedBarOk: nestedBar === '$|a+\\bigl|xx\\bigr|+b|$',
      commentToggleOk: afterCmt === '% line A\n% line B\nline C' && afterUncmt === 'line A\nline B\nline C',
      duplicateDeleteUndoOk: afterDelUndo === 'line A\nline A\nline B\nline C',
    };
  }

  // 7. Beamer Mode
  const sampleBeamer = `% !TEX program = xelatex\n\\documentclass[aspectratio=169]{ctexbeamer}\n\\title{谱方法报告}\n\\begin{document}\n\\begin{frame}\n  \\titlepage\n\\end{frame}\n\\section{理论分析}\n\\begin{frame}{核心定理}\n  \\begin{itemize}\n    \\item<1-> 第一步\n    \\item<2-> 第二步\n  \\end{itemize}\n  \\note{讲者备注草稿}\n\\end{frame}\n\\end{document}\n`;
  app.editor.setText(sampleBeamer, false, false); await app.setBeamerMode(true); await capture('v2_beamer_mode.png', 'editor', 320);
  report.tests.beamer = { active: Boolean(app.beamerCtrl?.isActive()), framesCount: parseBeamerFrames(sampleBeamer).length, scopeButtonHidden: document.getElementById('btn-scope')?.style.display === 'none' };
  await app.setBeamerMode(false); app.editor.setText(backupText, true, app.settings.autoFoldPreamble);

  // 8. Workbenches & v2.3 Modals
  const capModal = async (openFn: () => Promise<void> | void, img: string, closeSel: string, wait = 240) => {
    await openFn(); await capture(img, 'editor', wait); document.querySelector(closeSel)?.dispatchEvent(new MouseEvent('click'));
  };
  await capModal(() => app.openTikzEditor(), 'v2_tikz_workbench.png', '#tk-cancel', 260);
  await capModal(() => app.openFormulaEditor(), 'v2_formula_workbench.png', '#fm-cancel', 240);
  await capModal(() => app.openTableEditor(), 'v2_table_workbench.png', '#tb-cancel', 220);
  await capModal(() => app.openPreflightCheck(), 'v2_preflight_modal.png', '#pf-close', 320);
  await capModal(() => app.openLatexDiff(), 'v2_latexdiff_modal.png', '#ld-close', 280);
  const { openExternalMergeModal } = await import('./features/collaboration/gitModal');
  await capModal(() => openExternalMergeModal({ fileName: 'sample.tex', currentText: '\\section{收敛性分析}\n设学习率 $\\eta_k = c / k$\u3002\n其余推导保持不变\u3002', diskText: '\\section{收敛性分析}\n设学习率 $\\eta_k = c / \\sqrt{k}$ 满足 Robbins--Monro 条件\u3002\n补充引理~\\ref{lem:step}\u3002\n其余推导保持不变\u3002', mode: 'review-synced', onApplyMerged: () => {} }), 'v2_external_diff_modal.png', '#em-cancel', 240);

  // 9. Env Diagnostics
  const envDiag = await bridge.invoke<any>('tex.diagnoseEnv').catch(() => null);
  report.tests.envDiag = { binDir: envDiag?.binDir || '', foundTools: (envDiag?.tools || []).filter((t: any) => t.found).map((t: any) => t.name) };

  // 10. Focus Mode
  app.setFocusMode(true); await capture('v2_focus_collapsed.png', 'editor', 260);
  const scroller = document.querySelector('#editor-host .cm-scroller') as HTMLElement | null;
  if (scroller) scroller.scrollTop = 445;
  app.setFocusBarVisible(true); await capture('v2_focus_island.png', 'editor', 340);
  const focusBg = getComputedStyle(document.querySelector('.shell.focus-mode')!).backgroundColor;
  const focusRgb = (focusBg.match(/\d+/g) || []).map(Number);
  report.tests.focusMode = {
    pillTooltip: document.getElementById('focus-island-pill')?.title || '',
    warmLampActive: focusRgb.length >= 3 && focusRgb[0] > focusRgb[2], focusBg,
    snellLiquidLensActive: (document.getElementById('focus-island-pill')?.style.getPropertyValue('--lg-lens-url') || '').startsWith('url(#tl-lg-lens-'),
  };
  if (scroller) scroller.scrollTop = 0;
  app.setFocusMode(false);

  // 11-12. Bilingual & Bib/External Banner frames
  app.settings.language = 'en'; app.applyLanguageUi();
  const wvEn = await app.ensureWelcomeView(); wvEn.show('en', sampleRecent, true); await capture('v2_welcome_en.png', 'editor', 200); wvEn.hide();
  if (alignEqIdx >= 0) { app.editor.view.dispatch({ selection: EditorSelection.cursor(alignEqIdx + 3) }); await capture('v2_math_preview_en.png', 'editor', 220); }
  if (thmIdx0 >= 0) { app.editor.view.dispatch({ selection: EditorSelection.cursor(thmIdx0 + 10) }); await app.pinAtCursor(); await sleep(500); await capture('v2_pinned_reference_en.png', 'editor', 200); app.pinnedRef?.close(); }
  app.setFocusMode(true); await capture('v2_focus_collapsed_en.png', 'editor', 220); app.setFocusBarVisible(true); await capture('v2_focus_island_en.png', 'editor', 260); app.setFocusMode(false);
  await app.setBeamerMode(true); await capture('v2_beamer_mode_en.png', 'editor', 260); await app.setBeamerMode(false);
  app.settings.language = 'zh'; app.applyLanguageUi();
  await capModal(() => app.openBibliography(), 'v2_bib_modal.png', '#bib-close', 260);
  document.querySelectorAll('.modal-backdrop').forEach((n) => { if (n.id !== 'palette-backdrop' && n.id !== 'settings-backdrop') n.remove(); });
  document.getElementById('external-banner')?.classList.add('visible'); await capture('v2_external_banner.png', 'editor', 200); document.getElementById('external-banner')?.classList.remove('visible');

  // 13. Submenu Portal Liquid Glass + Checked Menu Alignment
  document.getElementById('btn-main-menu')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await sleep(180);
  const subTriggers = Array.from(document.querySelectorAll<HTMLButtonElement>('#popover-menu .submenu-wrap > .menu-item'));
  subTriggers[3]?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await sleep(220);
  const viewSubPortal = document.getElementById('submenu-portal');
  const checkedItem = viewSubPortal?.querySelector<HTMLElement>('.menu-item.active-check') || null;
  const uncheckedItem = viewSubPortal?.querySelector<HTMLElement>('.menu-item:not(.active-check)') || null;
  const checkedSpan = checkedItem?.querySelector<HTMLElement>('span:first-child') || null;
  const uncheckedSpan = uncheckedItem?.querySelector<HTMLElement>('span:first-child') || null;
  const menuCheckRightAlignedOk = Boolean(
    checkedItem && checkedSpan &&
    getComputedStyle(checkedItem, '::before').content === 'none' &&
    getComputedStyle(checkedItem, '::after').content !== 'none' &&
    (!uncheckedSpan || Math.abs(checkedSpan.getBoundingClientRect().left - uncheckedSpan.getBoundingClientRect().left) <= 1.5),
  );
  await capture('v2_view_submenu.png', 'editor', 160);
  subTriggers[subTriggers.length - 1]?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await sleep(280);
  const subPortal = document.getElementById('submenu-portal');
  const subItems = subPortal ? Array.from(subPortal.querySelectorAll<HTMLElement>('.menu-item')) : [];
  const maxItemHeight = subItems.reduce((m, el) => Math.max(m, Math.round(el.getBoundingClientRect().height)), 0);
  await capture('v2_submenu_glass.png', 'editor', 200);
  const portalOnBody = Boolean(subPortal && subPortal.parentElement === document.body);
  const portalVisible = Boolean(subPortal && subPortal.classList.contains('visible'));
  const subSnellLensAttached = (subPortal ? getComputedStyle(subPortal).getPropertyValue('--lg-lens-url').trim() : '').startsWith('url(#tl-lg-lens-');
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); await sleep(100);
  report.tests.submenuPortalGlass = {
    mountedOnBody: portalOnBody && portalVisible, portalOnBody, portalVisible,
    snellLensAttached: subSnellLensAttached, menuCheckRightAlignedOk,
    itemCount: subItems.length, maxItemHeight, singleLineOk: maxItemHeight > 0 && maxItemHeight <= 36,
  };

  // 14. Onboarding Showcase (2.0 Animated 6+1 Steps + Quick Setup)
  const guide = await app.openOnboardingGuide(); await sleep(400);
  const obNoCreditStamp = !document.getElementById('ob-credit');
  const obTabCount = document.querySelectorAll('.ob-tab-btn').length;
  const obThumbPresent = Boolean(document.getElementById('ob-tab-thumb'));
  let obAllZhNoPeriod = true;
  let obAllMediaLoaded = true;
  for (let i = 0; i < 6; i++) {
    guide.setStep(i); await sleep(340);
    const t = (document.getElementById('ob-title')?.textContent || '') + (document.getElementById('ob-body')?.textContent || '');
    if (t.includes('\u3002')) obAllZhNoPeriod = false;
    const activeSvg = document.querySelector<SVGSVGElement>('.ob-media-layer.active svg.ob-svg-scene');
    const svgRect = activeSvg?.getBoundingClientRect();
    const svgText = activeSvg?.textContent || '';
    if (svgText.includes('\u3002')) obAllZhNoPeriod = false;
    const mediaReady = Boolean(activeSvg && activeSvg.getAttribute('viewBox') && svgRect && svgRect.width > 120 && svgRect.height > 80);
    if (!mediaReady) obAllMediaLoaded = false;
    if (i === 0) await capture('v2_onboarding_zh.png', 'editor', 160);
    else if (i === 1) await capture('v2_onboarding_ai.png', 'editor', 160);
    else if (i === 2) await capture('v2_onboarding_sync.png', 'editor', 160);
    else if (i === 3) await capture('v2_onboarding_tables.png', 'editor', 160);
    else if (i === 4) await capture('v2_onboarding_beamer.png', 'editor', 160);
    else if (i === 5) await capture('v2_onboarding_focus.png', 'editor', 160);
  }
  guide.setStep(6); await sleep(320);
  const setupTabZh = document.querySelectorAll<HTMLElement>('.ob-tab-btn')[6]?.textContent?.trim() || '';
  const setupCopyHidden = getComputedStyle(document.getElementById('ob-copy')!).display === 'none';
  const obNoBodyEl = !document.getElementById('ob-body');
  const setupTitleZh = (document.getElementById('ob-title')?.textContent || '');
  if (setupTitleZh.includes('\u3002')) obAllZhNoPeriod = false;
  const obSetupCardsCount = document.querySelectorAll('.ob-choice-card').length;
  await capture('v2_onboarding_setup_light.png', 'editor', 180);
  // Test live Dark Mode toggle inside Step 7 and restore
  document.querySelector<HTMLButtonElement>('[data-ob-theme="dark"]')?.click(); await sleep(280);
  const obLiveDarkOk = document.documentElement.classList.contains('theme-dark');
  await capture('v2_onboarding_setup_dark.png', 'editor', 180);
  document.querySelector<HTMLButtonElement>('[data-ob-theme="light"]')?.click(); await sleep(220);
  guide.setStep(0); document.querySelector<HTMLButtonElement>('.ob-lang-btn[data-lang="en"]')?.click(); await sleep(320);
  await capture('v2_onboarding_en.png', 'editor', 180);
  document.querySelector<HTMLButtonElement>('.ob-lang-btn[data-lang="zh"]')?.click(); await sleep(140); guide.close(); await sleep(220);
  report.tests.onboardingGuide = {
    opened: true, stepCount: obTabCount, slidingThumbOk: obThumbPresent,
    imgLoaded: obAllMediaLoaded, zhHasNoPeriod: obAllZhNoPeriod,
    noCreditStamp: obNoCreditStamp, setupCardsOk: obSetupCardsCount === 4, liveDarkOk: obLiveDarkOk,
    setupTabRenamedOk: setupTabZh === '快速开始', noSecondaryBodyOk: obNoBodyEl && setupCopyHidden,
  };

  // 16. v2.4 Collaboration, Track Changes, Undo/Redo, Milestones, DPAPI & Agent Hub
  const dpapiTest = await bridge.invoke<{ ok: boolean; ciphertextDiffers?: boolean }>('agent.dpapiSelfTest').catch(() => ({ ok: false, ciphertextDiffers: false }));
  const credSetOk = await bridge.invoke<{ ok: boolean }>('agent.credSet', { profileId: 'verify_ephemeral', secret: 'sk-verify-sentinel-999', origin: 'https://api.openai.com/v1' }).then((r) => Boolean(r?.ok)).catch(() => false);
  const credSt1 = await bridge.invoke<{ statuses?: Record<string, boolean> }>('agent.credStatus', { profileIds: ['verify_ephemeral'] }).catch(() => null);
  await bridge.invoke('agent.credDelete', { profileId: 'verify_ephemeral' }).catch(() => {});
  const credSt2 = await bridge.invoke<{ statuses?: Record<string, boolean> }>('agent.credStatus', { profileIds: ['verify_ephemeral'] }).catch(() => null);
  const badGitBlocked = (await Promise.all([
    bridge.invoke('git.run', { workDir: verifyDir, args: ['-c', 'core.fsmonitor=calc', 'status'] }).then(() => false).catch(() => true),
    bridge.invoke('git.run', { workDir: verifyDir, args: ['config', 'core.fsmonitor', 'calc'] }).then(() => false).catch(() => true),
    bridge.invoke('git.run', { workDir: verifyDir, args: ['reset', '--hard', 'HEAD'] }).then(() => false).catch(() => true),
  ])).every(Boolean);

  const { resolveTextAnchor, createTextAnchor } = await import('./features/collaboration/reviewModel');
  const dupBefore = 'Alpha preface: target phrase here! End one.\n\nBeta preface: target phrase here! End two.';
  const idx2 = dupBefore.lastIndexOf('target phrase');
  const dupAnchor = createTextAnchor(dupBefore, idx2, idx2 + 13, 'main.tex');
  const dupSwapped = 'Beta preface: target phrase here! End two.\n\nAlpha preface: target phrase here! End one.';
  const dupRes = resolveTextAnchor(dupSwapped, dupAnchor);
  const anchorMovedDupOk = dupRes.status === 'anchored' && dupRes.from === dupSwapped.indexOf('target phrase');
  const emptyDocAnchorOk = resolveTextAnchor('', createTextAnchor('', 0, 0, 'main.tex')).status === 'anchored';

  const beforeRevText = app.editor.getText();
  const { extractVerifiedAgentEdits } = await import('./features/agent/agentProtocol');
  const { reviewStateField } = await import('./editor/reviewExtension');
  const mockOut = `建议补充说明\u3002\n\`\`\`texline-edits\n${JSON.stringify({ edits: [{ old: 'Ihara--Bass 恒等式', replacement: '经典 Ihara--Bass 行列式恒等式', note: '补充术语' }, { old: 'o_{\\mathbb{P}}(1)', replacement: 'O_{\\mathbb{P}}(n^{-1/3})', note: '紧致收敛阶' }] })}\n\`\`\``;
  const collab = await app.ensureCollabDrawer();
  const parsedAgent = extractVerifiedAgentEdits(mockOut, beforeRevText, 0, beforeRevText.length);
  await collab.addBatchSuggestions(parsedAgent.patches, 'agent', { id: 'agent', display: 'Codex CLI' });
  await sleep(220); await capture('v2_collab_track_changes.png', 'editor', 220);

  const readDiskSug = async (id: string) => {
    const r = await bridge.invoke<{ exists: boolean; content: string }>('collab.readJson', { docDir: collab.store.getDocDir(), relPath: 'suggestions.json' }).catch(() => null);
    try { return r?.exists ? (JSON.parse(r.content).suggestions?.find((s: any) => s.id === id)?.status || '') : ''; } catch { return ''; }
  };
  const firstSug = collab.store.suggestions.find((s) => s.status === 'pending');
  const accRes = firstSug ? app.editor.acceptSuggestion(firstSug.id) : { ok: false };
  if (firstSug && accRes.ok) { firstSug.status = 'accepted'; await collab.store.saveSuggestions(); }
  const textAfterAccept = app.editor.getText();
  app.editor.undo(); await sleep(240);
  const textAfterUndo = app.editor.getText();
  const inEdAfterUndo = Boolean(firstSug && app.editor.view.state.field(reviewStateField, false)?.suggestions.some((s) => s.id === firstSug.id));
  const diskAfterUndo = firstSug ? await readDiskSug(firstSug.id) : '';
  app.editor.redo(); await sleep(240);
  const textAfterRedo = app.editor.getText(), diskAfterRedo = firstSug ? await readDiskSug(firstSug.id) : '';
  app.editor.undo(); await sleep(240);

  const msRes = await collab.store.createMilestone('main.tex', '投稿终稿基线', { id: 'local-author', display: 'Jieyang' });
  await app.openCollabDrawer('timeline'); await sleep(220); await capture('v2_collab_timeline.png', 'editor', 200);
  await app.openCollabDrawer('sync'); await sleep(220); await capture('v2_collab_sync.png', 'editor', 200);
  app.setFocusMode(true); await sleep(160); const focusClosedDrawers = !collab.isVisible() && !app.agentDrawer?.isVisible(); app.setFocusMode(false); await sleep(120);
  app.editor.rejectAllSuggestions(); collab.store.suggestions = []; await collab.store.saveSuggestions(); collab.syncDecorations();

  const cliDisc = await bridge.invoke<{ clis?: { id: string; installed: boolean; authState: string; capabilities?: { models?: unknown[]; fromPlanCache?: boolean } }[] }>('agent.discoverClis').catch(() => ({ clis: [] }));
  await app.openAgentDrawer('assist');
  await app.agentDrawer?.refreshConnections(true);
  await capture('v2_agent_assist.png', 'editor', 220);
  const inlineModelCount = document.querySelectorAll('#ag-inline-model option').length;
  const inlineEffortCount = document.querySelectorAll('#ag-inline-effort option').length;
  const inlineTierPresent = Boolean(document.getElementById('ag-inline-tier'));
  const codexInfo = (cliDisc?.clis || []).find((c) => c.id === 'codex');
  const cliPlanCatalogOk = Boolean((codexInfo?.capabilities?.models?.length || 0) > 0 && inlineModelCount > 0 && inlineEffortCount > 0);
  const agAny = app.agentDrawer as any;
  let agentStartedStreamOk = false;
  if (agAny) {
    const prevEntries = agAny.entries.slice();
    agAny.entries = [{ id: 't_bot', role: 'assistant', text: '', backendLabel: 'Codex CLI', docPath: app.currentFilePath, docGen: (app as any).docGeneration, docVersion: app.editor.getDocVersion(), scopeFrom: 0, scopeTo: 0 }];
    agAny.activeJobId = 't_job'; agAny.activeEntryId = 't_bot';
    agAny.handleStreamEvent({ jobId: 't_job', kind: 'started' });
    const aliveAfterStarted = agAny.activeJobId === 't_job';
    agAny.handleStreamEvent({ jobId: 't_job', kind: 'delta', text: 'OK' });
    agAny.handleStreamEvent({ jobId: 't_job', kind: 'done', text: 'OK' });
    agentStartedStreamOk = aliveAfterStarted && agAny.activeJobId === null && agAny.entries[0]?.text === 'OK';
    agAny.entries = prevEntries; agAny.render();
  }
  await app.openAgentDrawer('accounts'); await sleep(550);
  const provVals = Array.from(document.querySelectorAll<HTMLOptionElement>('#ag-http-prov option')).map((o) => o.value);
  const cnProvidersOk = ['deepseek', 'qwen', 'kimi', 'glm'].every((p) => provVals.includes(p));
  document.querySelector<HTMLButtonElement>('[data-cli-install="gemini"]')?.click(); await sleep(100);
  const geminiInstallGuideOk = (document.querySelector('.ag-cli-cmd')?.textContent || '').includes('@google/gemini-cli');
  const defaultHttpModelVal = (document.getElementById('ag-http-model') as HTMLInputElement | null)?.value || '';
  const presetOpts = Array.from(document.querySelectorAll<HTMLOptionElement>('#ag-model-presets option')).map((o) => o.value);
  await capture('v2_agent_accounts.png', 'editor', 220); app.agentDrawer?.close();

  const winCloseBtn = document.getElementById('win-close');
  const winCloseSt = winCloseBtn ? getComputedStyle(winCloseBtn) : null;
  const winCloseRoundedOk = Boolean(winCloseBtn && winCloseSt && parseFloat(winCloseSt.borderRadius) >= 6 && Math.round(winCloseBtn.getBoundingClientRect().height) <= 30);
  const welcomeEmblemMatchesIconOk = Boolean(document.querySelector('.welcome-emblem #tl-w-paper'));

  // Regression: dirty editor + unchanged disk SHA must NOT trigger false external-change banner
  const preExtText = app.editor.getText();
  app.editor.replaceRangeAtomic(0, 0, '% local-accepted-edit\n');
  document.getElementById('external-banner')?.classList.remove('visible');
  await (app as any).handleExternalChange();
  const noFalseExtOnSameShaOk = !document.getElementById('external-banner')?.classList.contains('visible');
  app.editor.undo();
  if (app.editor.getText() !== preExtText) app.editor.setText(preExtText, true, false);

  // Regression: project file popover items must NOT shrink vertically when many files exist
  const pfTmp = document.createElement('button'); pfTmp.className = 'project-file-item';
  document.getElementById('popover-project')?.appendChild(pfTmp);
  const projItemNoShrinkOk = getComputedStyle(pfTmp).flexShrink === '0';
  pfTmp.remove();

  report.tests.v24CollabAndAgent = {
    dpapiSelfTestOk: Boolean(dpapiTest?.ok && dpapiTest?.ciphertextDiffers),
    credRoundTripOk: Boolean(credSetOk && credSt1?.statuses?.verify_ephemeral === true && credSt2?.statuses?.verify_ephemeral === false),
    badGitOverrideBlocked: badGitBlocked, anchorMovedDupOk, emptyDocAnchorOk,
    agentPatchParsedCount: parsedAgent.patches.length, agentStartedStreamOk, cnProvidersOk, geminiInstallGuideOk,
    cliPlanCatalogOk, inlineModelCount, inlineEffortCount, inlineTierPresent,
    winCloseRoundedOk, welcomeEmblemMatchesIconOk, noFalseExtOnSameShaOk, projItemNoShrinkOk,
    trackChangeAcceptOk: Boolean(accRes.ok),
    trackChangeOneStepUndoOk: textAfterUndo === beforeRevText && textAfterAccept !== beforeRevText && inEdAfterUndo && diskAfterUndo === 'pending',
    trackChangeRedoAcceptedDiskOk: textAfterRedo === textAfterAccept && diskAfterRedo === 'accepted',
    milestoneSavedOk: Boolean(msRes.ok), milestoneError: msRes.error || '', focusClosedDrawers,
    detectedClis: (cliDisc?.clis || []).filter((c) => c.installed).map((c) => `${c.id}:${c.authState}`),
  };

  // 17. v2.5 Multi-Buffer Tabs + Formatter + LSP + F12 + 2026 Models + v2.6 StartupPerf
  const tabsEl = document.getElementById('buffer-tabs');
  const singleFileTabHidden = Boolean(tabsEl && getComputedStyle(tabsEl).display === 'none' && app.openBuffers.length === 1);
  const extraTexPath = joinWinPath(verifyDir, 'sections_extra.tex');
  await bridge.invoke('debug.writeText', { path: extraTexPath, text: '% !TEX root = main.tex\n\\section{补充引理与数值细节}\n\\begin{lemma}[集中界]\\label{lem:conc}\n对于稀疏随机图，定义特征值扰动界 $\\delta_n = n^{-1/3}$\u3002\n\\end{lemma}\n参见引理~\\ref{lem:conc}\u3002\n' });
  const buf1Orig = app.editor.getText(), buf1Marker = '% unsaved-buffer-1-marker\n';
  app.editor.replaceRangeAtomic(0, 0, buf1Marker);
  const buf1Id = app.activeBufferId;
  await app.openFileByPath(extraTexPath); await sleep(220);
  const buf2Id = app.activeBufferId, twoTabsVisible = Boolean(tabsEl && getComputedStyle(tabsEl).display === 'flex' && app.openBuffers.length === 2);
  const tabRect = tabsEl?.getBoundingClientRect();
  const tabBarHeight = tabRect ? Math.round(tabRect.height) : 0, tabBarTop = tabRect ? Math.round(tabRect.top) : 0;
  await capture('v2_multi_tabs.png', 'editor', 200);
  app.setFocusMode(true); await sleep(140); const focusHidesMultiTabs = Boolean(tabsEl && getComputedStyle(tabsEl).display === 'none'); app.setFocusMode(false); await sleep(140);
  app.editor.replaceRangeAtomic(0, 0, '% unsaved-buffer-2-marker\n');
  app.cycleBuffer(1); await sleep(200);
  const switchedBackToBuf1 = app.activeBufferId === buf1Id && app.editor.getText().startsWith(buf1Marker) && app.editor.isDirty();
  app.editor.undo(); await sleep(120); const buf1UndoPreserved = app.editor.getText() === buf1Orig;

  const checkGoto = async (needle: string, offset: number, expectLine: string) => {
    const pos = app.editor.getText().indexOf(needle);
    if (pos < 0) return false;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(pos + offset) });
    return Boolean((await app.gotoDefinitionAtCursor(pos + offset)) && app.editor.view.state.doc.line(app.editor.getCurrentLineCol().line).text.includes(expectLine));
  };
  const gotoDefOk = await checkGoto('\\eqref{eq:ihara}', 8, '\\label{eq:ihara}');
  const gotoMacroDefOk = await checkGoto('\\ip{u}{v}', 1, '\\newcommand{\\ip}');
  await app.closeBuffer(buf2Id); await sleep(140);
  const closedBackToSingleHidden = Boolean(tabsEl && getComputedStyle(tabsEl).display === 'none' && app.openBuffers.length === 1);

  const { formatLatexBuiltin } = await import('./features/lsp/latexFormatter');
  const builtinFormatted = formatLatexBuiltin('\\begin{theorem}\n$a+b=c$\n\\begin{verbatim}\nraw  keep\n\\end{verbatim}\n\\end{theorem}\n', 2);
  const unindented = '\\documentclass{article}\n\\begin{document}\n\\begin{theorem}\n$x^2 + y^2 = z^2$\n\\end{theorem}\n\\end{document}\n';
  app.editor.setText(unindented, false, false);
  const fmtRes = await app.formatCurrentDocument();
  const extFmtIndentedOk = fmtRes.ok && fmtRes.changed && app.editor.getText().includes('  $x^2 + y^2 = z^2$');
  app.editor.undo(); await sleep(100);
  const fmtOneStepUndoOk = app.editor.getText() === unindented;
  app.editor.setText(buf1Orig, true, false);

  const lspStat = await (await app.ensureTexlab()).probeStatus();
  const diagNames: string[] = (envDiag?.tools || []).map((t: any) => t.name);
  const warmA = joinWinPath(verifyDir, 'warm_a.tex'), warmB = joinWinPath(verifyDir, 'warm_b.tex');
  await Promise.all([
    bridge.invoke('debug.writeText', { path: warmA, text: '\\documentclass{article}\n\\begin{document}Warm A\\end{document}\n' }),
    bridge.invoke('debug.writeText', { path: warmB, text: '\\documentclass{article}\n\\begin{document}Warm B\\end{document}\n' }),
  ]);
  const [wOkA, wOkB] = await Promise.all([app.enqueueForwardedOpen(warmA), app.enqueueForwardedOpen(warmB)]);
  const bothWarmOpened = wOkA && wOkB && app.openBuffers.some((b) => b.filePath.toLowerCase() === warmA.toLowerCase()) && app.openBuffers.some((b) => b.filePath.toLowerCase() === warmB.toLowerCase());
  for (const p of [warmB, warmA]) {
    const tb = app.openBuffers.find((b) => b.filePath.toLowerCase() === p.toLowerCase());
    if (tb) await app.closeBuffer(tb.id);
  }
  report.tests.startupPerf = { ...app.startupMetrics, firstPaintMeasuredOk: app.startupMetrics.firstEditorPaintMs > 0, rapidWarmOpenSerializedOk: bothWarmOpened };
  report.tests.v25TabsLspModels = {
    singleFileTabHidden, twoTabsVisible, tabBarHeight, tabBarTop, tabBarInline: tabsEl?.parentElement?.id === 'chrome-top' && tabBarHeight === 30 && tabBarTop < 30,
    focusHidesMultiTabs, switchedBackToBuf1, buf1UndoPreserved, closedBackToSingleHidden, gotoDefOk, gotoMacroDefOk,
    latexindentUsedExternal: fmtRes.usedExternal, extFmtIndentedOk, fmtOneStepUndoOk,
    builtinFmtOk: builtinFormatted.includes('  $a+b=c$') && builtinFormatted.includes('\nraw  keep\n'),
    lspAvailable: lspStat.available, lspRunning: lspStat.running,
    envDiagHasFormatAndLsp: diagNames.includes('latexindent') && diagNames.includes('texlab'),
    defaultHttpModelVal, updated2026ModelsOk: defaultHttpModelVal === 'gpt-6.2-sol' && presetOpts.includes('gpt-6.2-sol') && presetOpts.includes('gpt-6.2-astra'),
  };

  // 18. v2.7.5 Maturity & Ultra-Modern Polish Checks
  const pfMain = analyzeManuscriptPreflight({ texSource: buf1Orig });
  const preflightRefCountOk = pfMain.stats.refs >= 1 && pfMain.stats.labels >= 2;
  // Verify Settings capsule switch radius, indent searchability, empty search state & v2.7 version
  await app.openSettings('general'); await sleep(120);
  const swEl = document.querySelector<HTMLInputElement>('.toggle-row input[type="checkbox"]');
  const capsuleSwitchRadiusOk = Boolean(swEl && parseFloat(getComputedStyle(swEl).borderTopLeftRadius || '0') >= 9);
  const setSearch = document.getElementById('settings-search') as HTMLInputElement | null;
  let settingsIndentSearchOk = false, settingsEmptySearchOk = false, settingsVersion27Ok = false;
  if (setSearch) {
    setSearch.value = '缩进'; setSearch.dispatchEvent(new Event('input')); await sleep(60);
    settingsIndentSearchOk = (document.getElementById('settings-page')?.textContent || '').includes('缩进');
    setSearch.value = 'zzzz_no_setting_match'; setSearch.dispatchEvent(new Event('input')); await sleep(60);
    settingsEmptySearchOk = Boolean(document.querySelector('#settings-page .settings-empty'));
    setSearch.value = ''; setSearch.dispatchEvent(new Event('input'));
  }
  app.settingsModal?.setTab('advanced'); await sleep(60);
  settingsVersion27Ok = /TeXline 2\.0\.0/.test(document.getElementById('settings-page')?.textContent || '');
  app.closeSettings();
  // Verify modal Escape layering (Esc closes top modal ONLY, leaving underlying drawer open)
  const { mountModal } = await import('./ui/dom');
  const cdLayer = await app.ensureCollabDrawer();
  cdLayer.open('comments'); await sleep(80);
  const topM = mountModal({ boxStyle: 'width:320px;height:120px', html: '<div style="padding:14px">Layer Test</div>' });
  await sleep(60);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(60);
  const modalClosedOnlyOk = !topM.isOpen() && topM.backdrop.inert && cdLayer.isVisible();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await sleep(60);
  const secondEscClosedDrawerOk = !cdLayer.isVisible();
  // Verify unified AI composer & dirty dot marker
  const agLayer = await app.ensureAgentDrawer();
  agLayer.open('assist'); await sleep(100);
  const agentUnifiedComposerOk = Boolean(document.querySelector('.ag-composer-shell #ag-prompt-in') && document.querySelector('.ag-composer-shell #ag-send'));
  agLayer.close();
  const dirtyDotUiOk = Boolean(document.getElementById('file-dirty')?.classList.contains('dirty-dot') && (document.getElementById('file-dirty')?.textContent || '') === '');

  report.tests.v275MaturityPolish = {
    preflightRefCountOk, capsuleSwitchRadiusOk, settingsIndentSearchOk, settingsEmptySearchOk, settingsVersion27Ok,
    modalEscapeLayeringOk: modalClosedOnlyOk && secondEscClosedDrawerOk,
    agentUnifiedComposerOk, dirtyDotUiOk,
  };

  // 19. v2.7.6 Deep Debug Regression Checks
  const vhostTexResp = app.currentFilePath
    ? await fetch(`https://texline.pdf/file?path=${encodeURIComponent(app.currentFilePath)}&t=${Date.now()}`).catch(() => null)
    : null;
  const vhostPdfResp = app.currentPdfPath
    ? await fetch(`https://texline.pdf/file?path=${encodeURIComponent(app.currentPdfPath)}&t=${Date.now()}`).catch(() => null)
    : null;
  const virtualHostExtBlockedOk = Boolean(vhostTexResp && vhostTexResp.status === 403 && vhostPdfResp && vhostPdfResp.status === 200);

  const crefLine = 'See \\cref{eq:first, eq:second} here.';
  const hitFirst = pickRefLabelAtColumn(crefLine, crefLine.indexOf('eq:first') + 3);
  const hitSecond = pickRefLabelAtColumn(crefLine, crefLine.indexOf('eq:second') + 4);
  const multiLabelHoverOk = Boolean(hitFirst?.label === 'eq:first' && hitSecond?.label === 'eq:second');

  // Verify clean-buffer compile does NOT rewrite .tex to disk (preserves mtime)
  let cleanCompileNoRewriteOk = false;
  if (app.currentFilePath && !app.editor.isDirty()) {
    const stBefore = await bridge.invoke<{ exists: boolean; mtimeMs?: number }>('file.stat', { path: app.currentFilePath }).catch(() => ({ exists: false, mtimeMs: 0 }));
    await sleep(60);
    const cleanComp = await app.compileCurrentFile(false);
    const stAfter = await bridge.invoke<{ exists: boolean; mtimeMs?: number }>('file.stat', { path: app.currentFilePath }).catch(() => ({ exists: false, mtimeMs: -1 }));
    cleanCompileNoRewriteOk = Boolean(cleanComp?.ok && stBefore.exists && stAfter.exists && stBefore.mtimeMs === stAfter.mtimeMs);
  }

  // Verify PdfAnnotationManager deletedStack isolation + English pdflatex annotated PDF build
  const { PdfAnnotationManager } = await import('./features/annotations/annotationManager');
  const annMgr = new PdfAnnotationManager(() => {});
  const enTexPath = joinWinPath(verifyDir, 'en_ann_test.tex');
  const enPdfPath = joinWinPath(verifyDir, 'en_ann_test.pdf');
  const otherPdfPath = joinWinPath(verifyDir, 'other_ann_test.pdf');
  await bridge.invoke('debug.writeText', {
    path: enTexPath,
    text: '\\documentclass[11pt]{article}\n\\begin{document}\nHello English paper with $x^2 + y^2 = 1$.\n\\end{document}\n',
  });
  await annMgr.loadForPdf(enPdfPath);
  const addedEn = await annMgr.addAnnotation({ page: 1, xPt: 72, yPt: 72, wPt: 80, hPt: 14, excerpt: 'Hello English', comment: 'Verify $x^2 + y^2 = 1$' });
  const enBuildRes = addedEn ? await annMgr.buildAnnotatedPdf('pdflatex') : { ok: false };
  const annEnglishPdflatexOk = Boolean(enBuildRes.ok && enBuildRes.pdfPath);
  if (addedEn) await annMgr.deleteAnnotation(addedEn.id);
  const hadUndoBeforeSwitch = annMgr.canUndoDelete();
  await annMgr.loadForPdf(otherPdfPath);
  const annDeletedStackIsolatedOk = hadUndoBeforeSwitch && !annMgr.canUndoDelete();

  // Verify clean external sync updates buffer meta across tab switch (no stale re-prompt)
  const extTabPath = joinWinPath(verifyDir, 'ext_meta_sync.tex');
  await bridge.invoke('debug.writeText', { path: extTabPath, text: '\\documentclass{article}\n\\begin{document}V1\\end{document}\n' });
  await app.openFileByPath(extTabPath);
  const extBufId = app.activeBufferId;
  await bridge.invoke('debug.writeText', { path: extTabPath, text: '\\documentclass{article}\n\\begin{document}V2-Synced\\end{document}\n' });
  await (app as any).handleExternalChange();
  const extSyncedV2 = app.editor.getText().includes('V2-Synced');
  const prevMainId = app.openBuffers.find((b) => b.id !== extBufId)?.id;
  if (prevMainId) {
    app.switchToBuffer(prevMainId);
    app.switchToBuffer(extBufId);
  }
  await (app as any).handleExternalChange();
  const cleanExtSyncPreservesMetaOk = extSyncedV2 && !document.getElementById('external-banner')?.classList.contains('visible');
  await app.closeBuffer(extBufId);

  const cliDiscoverRes = await bridge.invoke<{ clis?: unknown[]; ollamaModels?: unknown[] }>('agent.discoverClis').catch(() => null);
  const ollamaDiscoverRpcOk = Boolean(cliDiscoverRes && Array.isArray(cliDiscoverRes.clis) && Array.isArray(cliDiscoverRes.ollamaModels));

  report.tests.v276DeepDebug = {
    virtualHostExtBlockedOk,
    multiLabelHoverOk,
    cleanCompileNoRewriteOk,
    annEnglishPdflatexOk,
    annDeletedStackIsolatedOk,
    cleanExtSyncPreservesMetaOk,
    ollamaDiscoverRpcOk,
  };

  // 20. v2.7.7 Vetted GPT Audit Regression Checks
  const vhostNulResp = app.currentFilePath
    ? await fetch(`https://texline.pdf/file?path=${encodeURIComponent(app.currentFilePath)}%00.pdf&t=${Date.now()}`).catch(() => null)
    : null;
  const vhostNulBypassBlockedOk = Boolean(vhostNulResp && vhostNulResp.status === 403);
  const multiLabelTokenRangeOk = Boolean(hitFirst && hitSecond && hitFirst.end < hitSecond.start);

  const { parseExistingTabular } = await import('./features/visual/tableEditor');
  const txParsed = parseExistingTabular('\\begin{tabularx}{\\linewidth}{lX}\n\\toprule\nMethod & Note \\\\\n\\midrule\nOurs & Fast \\\\\n\\bottomrule\n\\end{tabularx}');
  const tabularxParsedOk = Boolean(txParsed && txParsed.rows.length === 2 && txParsed.rows[1][0] === 'Ours');

  // Verify active snippet session on longer Tab A does NOT corrupt dirty tracking on shorter Tab B
  const shortTabPath = joinWinPath(verifyDir, 'short_snip_tab.tex');
  await bridge.invoke('debug.writeText', { path: shortTabPath, text: 'Short' });
  const lenA = app.editor.getText().length;
  app.editor.completion.insertSnippetAt(lenA, lenA, '\\textbf{$1}$0');
  const prevTabAId = app.activeBufferId;
  await app.openFileByPath(shortTabPath);
  const shortBufId = app.activeBufferId;
  app.editor.view.dispatch({ changes: { from: 0, to: 0, insert: 'X' } });
  const snippetSwitchDirtySafeOk = app.editor.isDirty() && !app.editor.completion.hasActiveSnippet();
  await app.closeBuffer(shortBufId);
  if (app.activeBufferId !== prevTabAId) await app.switchToBuffer(prevTabAId);
  // Restore clean undo on Tab A
  undo(app.editor.view);

  // Verify English pdflatex annotated build with commented % \usepackage{ctex} and note on final line before \end{document}
  const enCmtTex = joinWinPath(verifyDir, 'en_cmt_ann.tex');
  const enCmtPdf = joinWinPath(verifyDir, 'en_cmt_ann.pdf');
  await bridge.invoke('debug.writeText', {
    path: enCmtTex,
    text: '\\documentclass[11pt]{article}\n% \\usepackage{ctex}\n\\begin{document}\nFinal paragraph line.\n\\end{document}\n',
  });
  const annMgr2 = new PdfAnnotationManager(() => {});
  await annMgr2.loadForPdf(enCmtPdf);
  await annMgr2.addAnnotation({ page: 1, xPt: 72, yPt: 72, wPt: 80, hPt: 14, excerpt: 'Final', comment: 'End note $a+b$' });
  const enCmtRes = await annMgr2.buildAnnotatedPdf('pdflatex');
  const annCommentedCtexAndEndDocOk = Boolean(enCmtRes.ok && enCmtRes.pdfPath);

  report.tests.v277VettedGptAudit = {
    vhostNulBypassBlockedOk,
    multiLabelTokenRangeOk,
    tabularxParsedOk,
    snippetSwitchDirtySafeOk,
    annCommentedCtexAndEndDocOk,
  };

  // 21. v2.8.0 Compact Book-Scale Performance & Safety Regression Guard
  {
    const savedDoc = app.editor.getText();
    const block20k: string[] = ['\\documentclass[11pt]{book}', '\\begin{document}'];
    for (let i = 1; i <= 1500; i++) {
      if (i % 10 === 1) block20k.push(`\\section{Book Section ${i}}`);
      block20k.push(`\\begin{theorem}\\label{thm:perf_${i}} For $n=${i}$ we have $\\lambda_2(B) \\le \\sqrt{\\rho(B)}$.\\end{theorem}`);
      for (let p = 0; p < 12; p++) {
        block20k.push(`Prose line ${p + 1} for item ${i} discussing spectral gaps and resolvent bounds $f_${i}(x) = x^2 + ${p}$ in sparse random graphs.`);
      }
      block20k.push('');
    }
    block20k.push('\\end{document}');
    app.editor.resetDocument(block20k.join('\n'), false);
    await sleep(50);
    const lines20k = app.editor.getLineCount();
    const midOff = app.editor.view.state.doc.line(Math.floor(lines20k / 2)).from + 12;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(midOff) });
    const ks20k: number[] = [];
    for (let i = 0; i < 25; i++) {
      const p = app.editor.view.state.selection.main.head;
      const t0 = performance.now();
      app.editor.view.dispatch({ changes: { from: p, to: p, insert: 'k' }, selection: EditorSelection.cursor(p + 1) });
      ks20k.push(performance.now() - t0);
    }
    const prevTab = app.settings.sidebarTab;
    app.settings.sidebarTab = 'labels';
    const tSb0 = performance.now();
    app.renderSidebar();
    const sbRenderMs = Math.round((performance.now() - tSb0) * 100) / 100;
    const sbStats = app.getSidebarDomStats();
    const sbListEl = document.getElementById('sidebar-list');
    let sidebarScrollReachEndOk = false;
    if (sbListEl) {
      sbListEl.scrollTop = sbListEl.scrollHeight;
      sbListEl.dispatchEvent(new Event('scroll'));
      await sleep(50);
      const texts = Array.from(sbListEl.querySelectorAll('.sidebar-item')).map((n) => n.textContent || '');
      sidebarScrollReachEndOk = sbListEl.scrollHeight >= sbStats.totalItems * 28 && texts.includes('thm:perf_1500');
      sbListEl.scrollTop = 0;
    }
    app.settings.sidebarTab = prevTab;

    // 20k single unwrapped paragraph guard
    const unit20k = 'Analyzing spectral gap bounds $\\ip{u}{v} = \\sum_{i=1}^n u_i v_i$ and $\\Spec(B)$ in sparse networks. ';
    const hugeLine = unit20k.repeat(205);
    app.editor.resetDocument(`\\documentclass{article}\n\\begin{document}\n${hugeLine}\n\\end{document}\n`, false);
    await sleep(50);
    const lp = app.editor.view.state.doc.line(3).from + 10000;
    app.editor.view.dispatch({ selection: EditorSelection.cursor(lp) });
    const ksSingle: number[] = [];
    for (let i = 0; i < 15; i++) {
      const p = app.editor.view.state.selection.main.head;
      const t0 = performance.now();
      app.editor.view.dispatch({ changes: { from: p, to: p, insert: 'q' }, selection: EditorSelection.cursor(p + 1) });
      ksSingle.push(performance.now() - t0);
    }

    // Large-doc Unicode case-folding Replace All safety guard (U+0130 İ expands on toLowerCase)
    app.editor.resetDocument(`İ abc! ${'z'.repeat(210000)}`, false);
    await app.openFindBar(true);
    const fInp = document.getElementById('tl-find-input') as HTMLInputElement | null;
    const rInp = document.getElementById('tl-replace-input') as HTMLInputElement | null;
    const rAll = document.getElementById('tl-replace-all') as HTMLButtonElement | null;
    let replaceAllUnicodeSafeOk = false;
    if (fInp && rInp && rAll) {
      fInp.value = 'abc'; fInp.dispatchEvent(new Event('input'));
      rInp.value = 'X'; rInp.dispatchEvent(new Event('input'));
      rAll.click();
      replaceAllUnicodeSafeOk = app.editor.view.state.doc.sliceString(0, 6) === 'İ X! z';
    }
    app.findBar?.close();

    app.editor.resetDocument(savedDoc, false);
    const ks20kStats = statsMs(ks20k), ksSingleStats = statsMs(ksSingle);
    report.tests.v280BookScalePerf = {
      lines20k,
      keystroke20kP95Ms: ks20kStats.p95Ms,
      singleLine20kP95Ms: ksSingleStats.p95Ms,
      sidebarLabelsTotal: sbStats.totalItems,
      sidebarLiveButtons: sbStats.renderedButtons,
      sidebarVirtualized: sbStats.virtualized,
      sidebarRenderMs: sbRenderMs,
      sidebarScrollReachEndOk,
      replaceAllUnicodeSafeOk,
      allPerfGuardsOk: Boolean(
        lines20k >= 20000 && ks20kStats.p95Ms < 16 && ksSingleStats.p95Ms < 16
        && sbStats.virtualized && sbStats.renderedButtons <= 100 && sbRenderMs < 20
        && sidebarScrollReachEndOk && replaceAllUnicodeSafeOk
      ),
    };
  }

  // 22. TeXline 2.0.0 Defaults (AI & Beamer Default-ON; Custom Commands, Snippet Packs & Appearance Themes Default-OFF), Motion & Debug Guards
  {
    const mathDefaultOff = app.settings.mathPreviewEnabled === false;
    const chipsDefaultOff = app.settings.contextChipsEnabled === false;
    const autoSlidesDefaultOn = app.settings.autoDetectSlides === true;
    const texlabDefaultOff = app.settings.texlabEnabled === false;
    const aiBtnEl = document.querySelector('#chrome-top #btn-agent-top');
    const statusAiDefaultOn = app.settings.showStatusAi === true && Boolean(aiBtnEl) && getComputedStyle(aiBtnEl!).display !== 'none';
    const newExtsDefaultOff = !app.isExtEnabled('customCommands') && !app.isExtEnabled('snippetPacks') && !app.isExtEnabled('appearanceThemes');

    // Settings -> Extensions tab & global search for disabled extensions
    await app.openSettings('extensions');
    await sleep(160);
    await capture('v2_settings_extensions.png', 'editor', 160);
    const extRowsCount = document.querySelectorAll('#settings-page .ext-row-head').length;
    const sInp = document.getElementById('settings-search') as HTMLInputElement | null;
    let searchDisabledExtOk = false;
    if (sInp) {
      sInp.value = '片段包'; sInp.dispatchEvent(new Event('input')); await sleep(60);
      searchDisabledExtOk = (document.getElementById('settings-page')?.textContent || '').includes('片段包');
      sInp.value = ''; sInp.dispatchEvent(new Event('input'));
    }
    app.closeSettings();

    // Capture the 3 new extension configuration modals cleanly for visual QA
    await app.openAppearanceThemes();
    await sleep(180);
    await capture('v2_modal_appearance.png', 'editor', 160);
    document.querySelector<HTMLButtonElement>('.workbench-foot [data-close]')?.click();
    await sleep(100);

    await app.openSnippetPacks();
    await sleep(220);
    await capture('v2_modal_snippets.png', 'editor', 160);
    document.querySelector<HTMLButtonElement>('.workbench-foot [data-close]')?.click();
    await sleep(100);

    await app.openCustomCommands();
    await sleep(180);
    document.querySelector<HTMLButtonElement>('#cc-preset')?.click();
    await sleep(80);
    await capture('v2_modal_commands.png', 'editor', 160);
    document.querySelector<HTMLButtonElement>('.workbench-foot [data-close]')?.click();
    await sleep(100);

    // Opt-in Appearance Themes (Obsidian Dark + Nord Frost clean captures, then @import block + real :root --accent-cool override + full OFF cleanup)
    app.settings.enabledExtensions = { ...app.settings.enabledExtensions, appearanceThemes: true };
    app.settings.themePalette = 'dark-obsidian';
    app.settings.darkTheme = true;
    app.settings.customCss = '';
    app.applySettingsToDom();
    await capture('v2_editor_dark.png', 'editor', 180);
    const darkBg = getComputedStyle(document.getElementById('shell')!).backgroundColor;

    app.settings.themePalette = 'nord-frost';
    app.applySettingsToDom();
    await capture('v2_theme_nord.png', 'editor', 160);
    const nordBg = getComputedStyle(document.getElementById('shell')!).backgroundColor;

    app.settings.customCss = '@import url("//blocked.example.com/x.css");\n:root { --accent-cool: rgb(234, 88, 12); }\n';
    app.applySettingsToDom();
    const cssTagText = document.getElementById('texline-custom-css')?.textContent || '';
    const externalImportBlocked = !cssTagText.includes('blocked.example.com');
    const overriddenAccent = getComputedStyle(document.getElementById('shell')!).getPropertyValue('--accent-cool').trim();
    const customCssOverridesPaletteOk = overriddenAccent === 'rgb(234, 88, 12)';

    // Turning appearanceThemes OFF must remove theme-dark, palette-* and #texline-custom-css cleanly
    app.settings.enabledExtensions = { ...app.settings.enabledExtensions, appearanceThemes: false };
    app.applySettingsToDom();
    const cleanedOffOk = !document.documentElement.classList.contains('theme-dark')
      && !document.documentElement.classList.contains('palette-nord-frost')
      && !document.getElementById('texline-custom-css');
    app.settings.themePalette = 'light-classic';
    app.settings.darkTheme = false;
    app.settings.customCss = '';
    const appearanceThemesOk = darkBg === 'rgb(22, 25, 31)' && nordBg === 'rgb(33, 40, 54)'
      && customCssOverridesPaletteOk && externalImportBlocked && cleanedOffOk;

    // Importable & Per-Project Snippet Packs (VS Code JSONC with comments + cases brace safety + per-project overrides + live popup close on OFF)
    const { parseImportedSnippetPackJson, resolveActivePackSnippets, BUILTIN_SNIPPET_PACKS } = await import('./features/extensions/snippetPacks');
    const vscodeJsonc = `{\n  // VS Code snippet comment\n  "Hilbert Norm": { "prefix": ["hnorm", "hn"], "body": ["\\\\|\${1:x}\\\\|_{H}\$0"], "description": "Hilbert 范数", },\n}`;
    const parsedVsc = parseImportedSnippetPackJson(vscodeJsonc, 'VSCodePack');
    const casesSnip = BUILTIN_SNIPPET_PACKS[0].snippets.find((s) => s.prefix === 'cases');
    const casesNoNestedBraceOk = Boolean(casesSnip && !/\$\{\d+:[^}]*\{/.test(casesSnip.body));
    const storeMock = {
      version: 1 as const,
      packs: [
        { ...BUILTIN_SNIPPET_PACKS[0], enabledGlobal: false },
        ...(parsedVsc.packs.map((p) => ({ ...p, enabledGlobal: true }))),
      ],
      projectOverrides: {
        'c:\\proj\\alpha': { [BUILTIN_SNIPPET_PACKS[0].id]: 'enable' as const },
        'c:\\proj\\beta': { [parsedVsc.packs[0]?.id || '']: 'disable' as const },
      },
    };
    const alphaSnips = resolveActivePackSnippets(storeMock, 'C:/Proj/Alpha/');
    const betaSnips = resolveActivePackSnippets(storeMock, 'C:\\proj\\beta');
    const alphaHasThm = alphaSnips.some((s) => s.prefix === 'thm') && alphaSnips.some((s) => s.prefix === 'hnorm');
    const betaDisabledVsc = !betaSnips.some((s) => s.prefix === 'hnorm') && !betaSnips.some((s) => s.prefix === 'thm');
    // Verify CompletionController integration + live popup auto-close when packs are cleared
    app.editor.completion.setPackSnippets(alphaSnips);
    const prevCompMode = app.editor.completion.getMode();
    app.editor.completion.setMode('manual');
    const origTextForSp = app.editor.getText();
    app.editor.view.dispatch({ changes: { from: 0, to: origTextForSp.length, insert: 'hnorm' }, selection: EditorSelection.cursor(5) });
    app.editor.completion.trigger(true);
    const packPopupShown = app.editor.completion.isPopupVisible();
    // Clearing packs while popup is visible must immediately close the stale popup
    app.editor.completion.setPackSnippets([]);
    const packAutoClosedPopupOk = !app.editor.completion.isPopupVisible();
    app.editor.completion.trigger(true);
    const packClearedOff = !app.editor.completion.isPopupVisible();
    app.editor.completion.setMode(prevCompMode);
    app.editor.view.dispatch({ changes: { from: 0, to: 5, insert: origTextForSp }, selection: EditorSelection.cursor(0) });
    const snippetPacksOk = parsedVsc.ok && parsedVsc.packs[0]?.snippets.length === 2 && casesNoNestedBraceOk
      && alphaHasThm && betaDisabledVsc && packPopupShown && packAutoClosedPopupOk && packClearedOff;

    // Verify all other extension engines + GPT-audit edge-case guards
    const { computeLatexWordCount } = await import('./features/extensions/wordCount');
    const wcRes = computeLatexWordCount('\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nHello world \\(a+b\\) $x+y=z$ 测试字数𠀀 % ignored\n\\end{document}');
    const wordCountEngineOk = wcRes.words === 3 && wcRes.cjkChars === 5 && wcRes.sections.length === 1;

    const { parseUnifiedDiff, matchUnifiedHunksToDoc } = await import('./features/extensions/patchImport');
    const pDoc = 'line 1\nalpha old\nline 3\n';
    const pHunks = parseUnifiedDiff('--- a/main.tex\n+++ b/main.tex\n@@ -1,3 +1,3 @@\n line 1\n-alpha old\n+alpha new\n line 3\n--- a/other.tex\n+++ b/other.tex\n@@ -1,0 +2,1 @@\n+extra\n');
    const pMatch = matchUnifiedHunksToDoc(pDoc, pHunks, 'zh', 'main.tex');
    const pInsHunks = parseUnifiedDiff('@@ -1,0 +2,1 @@\n+inserted\n');
    const pInsMatch = matchUnifiedHunksToDoc('A\nB\n', pInsHunks, 'zh');
    const patchImportParseMatchOk = pMatch.length === 2 && pMatch[0].ok && !pMatch[1].ok
      && Boolean(pMatch[0].patch?.replacement.includes('alpha new'))
      && pInsMatch.length === 1 && pInsMatch[0].ok && pInsMatch[0].patch?.from === 2;

    const { extractLabelAtCursor, findLabelOccurrencesInText, applyOccurrencesToText } = await import('./features/extensions/labelRefactor');
    const lrSample = '\\begin{equation}\\label{eq:old}\\end{equation}\n% \\begin{verbatim}\n% \\eqref{eq:old}\nSee \\cref{eq:keep, eq:old, eq:old2} and \\hyperref[eq:old]{Eq}.\n';
    const extractedKey = extractLabelAtCursor('See \\cref{eq:keep, eq:old, eq:old2}.', 22);
    const lrHits = findLabelOccurrencesInText(lrSample, 'eq:old', 'a.tex', 'a.tex');
    const lrApplied = applyOccurrencesToText(lrSample, lrHits, 'eq:new', 'eq:old') || '';
    const labelRefactorMultiKeyOk = extractedKey === 'eq:old' && lrHits.length === 3
      && lrApplied.includes('\\label{eq:new}') && lrApplied.includes('\\cref{eq:keep, eq:new, eq:old2}')
      && lrApplied.includes('\\hyperref[eq:new]{Eq}') && lrApplied.includes('% \\eqref{eq:old}');

    const { collectSubmissionDependencies, stripLatexCommentsSafe } = await import('./features/extensions/submissionBundle');
    const subDeps = await collectSubmissionDependencies(app.currentFilePath, app.editor.getText());
    const safeStrip = stripLatexCommentsSafe('\\url{https://a.org/x%20y}\n\\verb|50%|\nfoo%\nbar % real comment\n% full comment\n');
    const submissionDepCollectOk = subDeps.length >= 1 && subDeps[0].kind === 'tex'
      && safeStrip.includes('\\url{https://a.org/x%20y}') && safeStrip.includes('\\verb|50%|')
      && safeStrip.includes('foo%\nbar') && !safeStrip.includes('real comment') && !safeStrip.includes('full comment');

    // Native tool.runCustomCommand: test extensionless `python` trim preset with stdin & preserved trailing newline!
    type CmdRes = { ok?: boolean; exitCode?: number; stdout?: string; stdoutUtf8Valid?: boolean };
    const cmdRes: CmdRes = await bridge.invoke<CmdRes>('tool.runCustomCommand', {
      executable: 'python',
      args: ['-X', 'utf8', '-c', 'import re, sys; sys.stdin.reconfigure(encoding="utf-8", newline=""); sys.stdout.reconfigure(encoding="utf-8", newline=""); sys.stdout.write(re.sub(r"[ \\t]+(?=\\r?\\n|$)", "", sys.stdin.read()))'],
      workDir: '',
      stdin: 'alpha   \n中文\t\n',
      timeoutMs: 8000,
    }).catch((): CmdRes => ({ ok: false }));
    const customCommandNativeRunOk = Boolean(cmdRes?.ok && cmdRes.exitCode === 0 && cmdRes.stdoutUtf8Valid !== false && cmdRes.stdout === 'alpha\n中文\n');

    const origBounds = await bridge.invoke<any>('window.getBounds', { target: 'editor' }).catch(() => null);
    let smoothWindowGlideOk = false;
    if (origBounds?.open) {
      await bridge.invoke('window.setBounds', { target: 'editor', x: origBounds.x + 24, y: origBounds.y + 12, width: origBounds.width, height: origBounds.height, animate: true });
      await sleep(360);
      const movedBounds = await bridge.invoke<any>('window.getBounds', { target: 'editor' }).catch(() => null);
      smoothWindowGlideOk = Boolean(movedBounds?.open && Math.abs(movedBounds.x - (origBounds.x + 24)) <= 4);
      await bridge.invoke('window.setBounds', { target: 'editor', x: origBounds.x, y: origBounds.y, width: origBounds.width, height: origBounds.height, animate: false });
    }

    const patchRes = await bridge.invoke<any>('settings.save', { __patch: { pdfPaperColor: 'cool' } }).catch(() => null);
    const patchRes2 = await bridge.invoke<any>('settings.save', { __patch: { pdfFitMode: 'fitPage' } }).catch(() => null);
    const settingsPatchMergeOk = Boolean(patchRes2 && patchRes2.pdfPaperColor === 'cool' && patchRes2.pdfFitMode === 'fitPage');
    await bridge.invoke('settings.save', { __patch: { pdfPaperColor: 'white', pdfFitMode: 'fitWidth' } }).catch(() => {});

    report.tests.v200ReleaseMotionAndExtensions = {
      defaultsBalancedOk: Boolean(mathDefaultOff && chipsDefaultOff && autoSlidesDefaultOn && texlabDefaultOff && statusAiDefaultOn && newExtsDefaultOff),
      extensionsTabRenderedOk: extRowsCount >= 15 && searchDisabledExtOk,
      appearanceThemesOk,
      snippetPacksOk,
      wordCountEngineOk,
      patchImportParseMatchOk,
      labelRefactorMultiKeyOk,
      submissionDepCollectOk,
      customCommandNativeRunOk,
      smoothWindowGlideOk,
      settingsPatchMergeOk,
      allV200Ok: Boolean(
        mathDefaultOff && chipsDefaultOff && autoSlidesDefaultOn && texlabDefaultOff && statusAiDefaultOn && newExtsDefaultOff
        && extRowsCount >= 15 && searchDisabledExtOk && appearanceThemesOk && snippetPacksOk
        && wordCountEngineOk && patchImportParseMatchOk && labelRefactorMultiKeyOk
        && submissionDepCollectOk && customCommandNativeRunOk && smoothWindowGlideOk && settingsPatchMergeOk
      ),
    };
  }

  // 23. Cloud-Sync Collaboration Workflow (Zero-pollution private build cache, cloud badge, zero-recompile publish, conflict copies, last-published diff, remote SSH guard)
  {
    const origPath = app.currentFilePath;
    const syncDir = joinWinPath(verifyDir, 'Dropbox\\sync_paper');
    const syncTex = joinWinPath(syncDir, 'main.tex');
    const syncSourceV1 = [
      '% !TEX program = pdflatex',
      '\\documentclass{article}',
      '\\begin{document}',
      '\\section{Cloud Sync Baseline}',
      'Zero pollution local preview test with equation $a^2 + b^2 = c^2$.',
      '\\end{document}',
      '',
    ].join('\n');
    await bridge.invoke('debug.writeText', { path: syncTex, text: syncSourceV1 });
    await app.openFileByPath(syncTex);
    await sleep(220);

    const dbxInfo = await bridge.invoke<any>('file.isDropboxPath', { path: syncTex }).catch(() => null);
    const syncDetectedOk = Boolean(dbxInfo?.isSync && dbxInfo?.provider === 'dropbox');

    // Compile in default local-only mode -> private cache under userDataDir/build-cache, ZERO .texline-cache & ZERO main.pdf in Dropbox!
    const syncComp = await app.compileCurrentFile(false);
    const cacheInDropbox = await bridge.invoke<any>('file.stat', { path: joinWinPath(syncDir, '.texline-cache') }).catch(() => ({ exists: true }));
    const pdfInDropboxBefore = await bridge.invoke<any>('file.stat', { path: joinWinPath(syncDir, 'main.pdf') }).catch(() => ({ exists: true }));
    const zeroPollutionOk = Boolean(syncComp?.ok && syncComp.localPdfPath?.toLowerCase().includes('build-cache') && !cacheInDropbox?.exists && !pdfInDropboxBefore?.exists);

    // SyncTeX forward & inverse against private-cache PDF (also assert resolved target file identity!)
    const fwdSync = syncComp?.localPdfPath
      ? await bridge.invoke<any>('synctex.forward', { texPath: syncTex, pdfPath: syncComp.localPdfPath, line: 5, col: 0 }).catch(() => null)
      : null;
    const invSync = (syncComp?.localPdfPath && fwdSync?.ok)
      ? await bridge.invoke<any>('synctex.inverse', { pdfPath: syncComp.localPdfPath, page: fwdSync.page || 1, x: fwdSync.x || 72, y: fwdSync.y || 72, fallbackDocDir: syncDir }).catch(() => null)
      : null;
    const privateSynctexOk = Boolean(fwdSync?.ok && invSync?.ok && invSync.line >= 4 && String(invSync.file || '').toLowerCase().endsWith('main.tex'));

    // Quiet status publish action visible in local-only pending state
    const pubBtn = document.getElementById('status-publish-btn') as HTMLButtonElement | null;
    const publishStatusVisibleOk = Boolean(pubBtn && pubBtn.style.display !== 'none' && pubBtn.textContent?.trim() === '待发布');

    // Switch to auto-writeback -> verify strictly 2-option cloud sync menu, cloud play icon on #btn-compile-main & capture visual QA screenshot
    document.getElementById('status-engine-btn')?.click();
    await sleep(120);
    const syncModeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#popover-engine .menu-item[data-sync-mode]'));
    const engineMenuText = document.getElementById('popover-engine')?.textContent || '';
    const cloudMenuTwoOptOk = Boolean(
      syncModeBtns.length === 2
      && syncModeBtns.some((b) => b.dataset.syncMode === 'local-only')
      && syncModeBtns.some((b) => b.dataset.syncMode === 'auto-writeback')
      && !engineMenuText.includes('立即发布')
      && !engineMenuText.includes('同时写回')
      && !engineMenuText.includes('对比上次发布')
    );
    const wbMenuBtn = document.querySelector<HTMLButtonElement>('#popover-engine .menu-item[data-sync-mode="auto-writeback"]');
    wbMenuBtn?.click();
    await sleep(120);
    const cloudBadgeOk = Boolean(cloudMenuTwoOptOk && document.querySelector('#btn-compile-main .compile-glyph-cloud'));
    await capture('v2_sync_cloud_badge.png', 'editor', 140);

    // Switch back to local-only and verify real Pre-Publish Guard + zero-recompile publish (PDF only, no .synctex.gz) + durable last-published snapshot survives Clean Cache!
    document.getElementById('status-engine-btn')?.click();
    await sleep(100);
    const locMenuBtn = document.querySelector<HTMLButtonElement>('#popover-engine .menu-item[data-sync-mode="local-only"]');
    locMenuBtn?.click();
    await sleep(100);
    // Edit buffer to trigger Pre-Publish Guard, then click "Publish Anyway"
    const origSyncDocLen = app.editor.getText().length;
    app.editor.view.dispatch({ changes: { from: origSyncDocLen, to: origSyncDocLen, insert: '% dirty-check\n' } });
    const pubPromise = app.publishCurrentPdf(false);
    await sleep(120);
    const guardBtn = document.getElementById('pub-force') as HTMLButtonElement | null;
    const publishGuardTriggeredOk = Boolean(guardBtn);
    guardBtn?.click();
    const pubOk = await pubPromise;
    app.editor.view.dispatch({ changes: { from: origSyncDocLen, to: app.editor.getText().length, insert: '' } });

    const pdfInDropboxAfter = await bridge.invoke<any>('file.stat', { path: joinWinPath(syncDir, 'main.pdf') }).catch(() => ({ exists: false }));
    const synctexInDropbox = await bridge.invoke<any>('file.stat', { path: joinWinPath(syncDir, 'main.synctex.gz') }).catch(() => ({ exists: true }));
    // Clean Cache must NOT delete durable last-published snapshot under sync-history!
    await bridge.invoke('tex.cleanCache', { docDir: syncDir }).catch(() => null);
    const snapInfo = await bridge.invoke<any>('tex.getLastPublishedSnapshot', { rootTexPath: syncTex, isolateCache: true }).catch(() => null);
    const publishBtnHiddenAfter = Boolean(pubBtn && pubBtn.style.display === 'none');
    const publishZeroRecompileOk = Boolean(publishGuardTriggeredOk && pubOk && pdfInDropboxAfter?.exists && !synctexInDropbox?.exists && snapInfo?.exists && publishBtnHiddenAfter);

    // Conflicted copy detection via real FileWatcher (ignores main-v2.tex and main (conflict of interest).tex, detects Dropbox & Syncthing copies) + SHA-verified durable archive
    const conflictPath = joinWinPath(syncDir, "main (Alice's conflicted copy 2026-12-11).tex");
    const benignPath = joinWinPath(syncDir, 'main-v2.tex');
    const benignTitlePath = joinWinPath(syncDir, 'main (conflict of interest).tex');
    await bridge.invoke('debug.writeText', { path: benignPath, text: syncSourceV1 });
    await bridge.invoke('debug.writeText', { path: benignTitlePath, text: syncSourceV1 });
    await bridge.invoke('debug.writeText', { path: conflictPath, text: syncSourceV1.replace('Baseline', 'Alice Edit') });
    await sleep(650); // Allow FileWatcher settling debounce to fire file.conflictDetected automatically
    const conflictBannerVisible = document.getElementById('external-banner')?.classList.contains('visible')
      && (document.getElementById('ext-banner-text')?.textContent || '').includes('冲突副本');
    const foundConflicts = await app.checkConflictCopiesForActiveDoc(false);
    const confRead = await bridge.invoke<any>('file.read', { path: conflictPath }).catch(() => null);
    const archRes = await bridge.invoke<any>('file.archiveConflictCopy', {
      conflictPath, workDir: syncDir, activeTexPath: syncTex, expectedSha256: confRead?.sha256 || '',
    }).catch(() => null);
    const conflictRemovedStat = await bridge.invoke<any>('file.stat', { path: conflictPath }).catch(() => ({ exists: true }));
    const archivedSurvivesClean = archRes?.archivedPath
      ? (await bridge.invoke<any>('file.stat', { path: archRes.archivedPath }).catch(() => ({ exists: false })))?.exists
      : false;
    const conflictCopyOk = Boolean(foundConflicts.length === 1 && foundConflicts[0].name.includes('conflicted copy') && conflictBannerVisible && archRes?.ok && !conflictRemovedStat?.exists && archivedSurvivesClean);

    // Latexdiff against durable last-published snapshot with isolateCache -> builds PDF AND still ZERO .texline-cache in Dropbox!
    await bridge.invoke('debug.writeText', { path: syncTex, text: syncSourceV1.replace('Zero pollution', 'Updated zero pollution') });
    const diffRes = await bridge.invoke<any>('tex.runLatexDiff', {
      workDir: syncDir, newPath: syncTex, oldPath: snapInfo?.snapshotPath || '', gitRef: '', engine: 'pdflatex', isolateCache: true,
    }).catch(() => null);
    const cacheInDropboxAfterDiff = await bridge.invoke<any>('file.stat', { path: joinWinPath(syncDir, '.texline-cache') }).catch(() => ({ exists: true }));
    const diffIsolatedOk = Boolean(diffRes?.ok && diffRes.pdfPath && !cacheInDropboxAfterDiff?.exists);

    // Remote SSH extension default OFF (native opt-in gate blocks RPC!) + modal visual capture + strict SSH host/root injection rejection when enabled
    const remoteDefaultOffOk = !app.isExtEnabled('remoteCompile');
    const blockedWhenDisabledRes = await bridge.invoke<any>('tex.remoteTest', { host: 'lab-server', port: 22, remoteRoot: '~/paper', engine: 'xelatex' }).catch(() => null);
    await app.openRemoteCompileConfig();
    await sleep(160);
    await capture('v2_modal_remote.png', 'editor', 140);
    document.querySelector<HTMLButtonElement>('.workbench-foot [data-close]')?.click();
    await sleep(100);
    // Temporarily enable remoteCompile natively to test actual host/root injection validation
    await bridge.invoke('settings.save', { __patch: { enabledExtensions: { ...(app.settings.enabledExtensions || {}), remoteCompile: true } } }).catch(() => {});
    const badHostRes = await bridge.invoke<any>('tex.remoteTest', { host: '-oProxyCommand=calc', port: 22, remoteRoot: '~/paper', engine: 'xelatex' }).catch(() => null);
    const badRootRes = await bridge.invoke<any>('tex.remoteTest', { host: 'lab-server', port: 22, remoteRoot: '~/paper;rm -rf /', engine: 'xelatex' }).catch(() => null);
    await bridge.invoke('settings.save', { __patch: { enabledExtensions: { ...(app.settings.enabledExtensions || {}), remoteCompile: false } } }).catch(() => {});
    const remoteValidationOk = Boolean(
      remoteDefaultOffOk && blockedWhenDisabledRes?.ok === false
      && badHostRes?.ok === false && String(badHostRes?.error || '').includes('host')
      && badRootRes?.ok === false && String(badRootRes?.error || '').includes('directory')
    );

    // Restore original document cleanly
    if (origPath) await app.openFileByPath(origPath);

    report.tests.v210CloudSyncWorkflow = {
      syncDetectedOk,
      zeroPollutionOk,
      privateSynctexOk,
      publishStatusVisibleOk,
      cloudBadgeOk,
      publishZeroRecompileOk,
      conflictCopyOk,
      diffIsolatedOk,
      remoteValidationOk,
      allSyncWorkflowOk: Boolean(
        syncDetectedOk && zeroPollutionOk && privateSynctexOk && publishStatusVisibleOk
        && cloudBadgeOk && publishZeroRecompileOk && conflictCopyOk && diffIsolatedOk && remoteValidationOk
      ),
    };
  }

  // 24. v2.2.0 Dual-Window Default + Natural Single-Window Split Layout & Visual Redesign
  {
    const embPaneEl = document.getElementById('embedded-pdf-pane');
    const resizerEl = document.getElementById('split-resizer');
    const defaultDualLazyOk = Boolean(
      (app.settings.windowLayoutMode || 'dual') === 'dual'
      && app.embeddedPdf === null
      && embPaneEl && embPaneEl.offsetWidth === 0
    );

    // Settings -> General visual layout picker capture
    await app.openSettings('general');
    await sleep(160);
    const dualCard = document.querySelector<HTMLElement>('.layout-card[data-layout="dual"]');
    const singleCard = document.querySelector<HTMLElement>('.layout-card[data-layout="single"]');
    const settingsPickerOk = Boolean(dualCard?.classList.contains('selected') && singleCard && !singleCard.classList.contains('selected'));
    await capture('v2_settings_general.png', 'editor', 150);
    app.closeSettings();
    await sleep(100);

    // Ensure clean compiled state & single clean tab so single-window captures show real studio state
    while (app.openBuffers.length > 1) {
      const other = app.openBuffers.find((b) => b.id !== app.activeBufferId);
      if (!other) break;
      await app.closeBuffer(other.id);
    }
    await app.compileCurrentFile(false);
    const prevEdBounds = await bridge.invoke<any>('window.getBounds', { target: 'editor' }).catch(() => null);
    await bridge.invoke('window.setBounds', { target: 'editor', x: 60, y: 40, width: 1360, height: 840, maximized: false, animate: false }).catch(() => {});
    await sleep(220);

    await app.setWindowLayoutMode('single', true);
    await sleep(500);
    const pdfWinAfterSingle = await bridge.invoke<any>('window.getBounds', { target: 'pdf' }).catch(() => ({ open: true }));
    const singleTopbarsCount = document.querySelectorAll('.chrome-top').length;
    const embW = embPaneEl?.offsetWidth || 0;
    const embCanvas = document.querySelector<HTMLCanvasElement>('#emb-pdf-scroll .pdf-page-wrap canvas');
    const dockEl = document.getElementById('emb-pdf-dock');
    const topbarEl = document.getElementById('chrome-top');
    const edPaneEl = document.getElementById('editor-pane');
    const embRect = embPaneEl?.getBoundingClientRect();
    const dockRect = dockEl?.getBoundingClientRect();
    const topbarRect = topbarEl?.getBoundingClientRect();
    const edRect = edPaneEl?.getBoundingClientRect();
    const noTopbarOverlapOk = Boolean(topbarRect && edRect && embRect && edRect.top >= topbarRect.bottom - 1 && embRect.top >= topbarRect.bottom - 1);
    const twinTopAlignedOk = Boolean(edRect && embRect && Math.abs(edRect.top - embRect.top) <= 1);
    const twinBottomAlignedOk = Boolean(edRect && embRect && Math.abs(edRect.bottom - embRect.bottom) <= 1);
    const twinEqualWidthOk = Boolean(edRect && embRect && Math.abs(edRect.width - embRect.width) <= 2);
    const twinRadiusMatchOk = Boolean(
      edPaneEl && embPaneEl
      && getComputedStyle(edPaneEl).borderRadius === '14px'
      && getComputedStyle(embPaneEl).borderRadius === '14px'
    );
    const embPageWrap = document.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-page-wrap');
    const embPageFlushTopOk = Boolean(embRect && embPageWrap && Math.abs(embPageWrap.getBoundingClientRect().top - embRect.top) <= 1);
    const dockInsidePaneOk = Boolean(embRect && dockRect && dockRect.left >= embRect.left - 1 && dockRect.right <= embRect.right + 1);
    const singleRenderOk = Boolean(
      !pdfWinAfterSingle?.open
      && singleTopbarsCount === 1
      && noTopbarOverlapOk
      && twinTopAlignedOk && twinBottomAlignedOk && twinEqualWidthOk && twinRadiusMatchOk && embPageFlushTopOk
      && embW >= 320
      && embCanvas && embCanvas.width > 0
      && dockInsidePaneOk
    );
    await capture('v2_single_window_light.png', 'editor', 180);

    // Wide desktop 3-column single-window studio capture (inline sidebar + floating source sheet + floating PDF gallery)
    await bridge.invoke('window.setBounds', { target: 'editor', x: 20, y: 20, width: 1760, height: 920, maximized: false, animate: false }).catch(() => {});
    await sleep(160);
    if (document.getElementById('sidebar')?.classList.contains('hidden')) {
      document.getElementById('btn-sidebar')?.click();
      await sleep(260);
    }
    await app.embeddedPdf?.refit();
    await sleep(240);
    await capture('v2_single_window_wide_sidebar.png', 'editor', 180);
    // Return to compact 2-column width for subsequent dark capture
    await bridge.invoke('window.setBounds', { target: 'editor', x: 60, y: 40, width: 1360, height: 840, maximized: false, animate: false }).catch(() => {});
    if (!document.getElementById('sidebar')?.classList.contains('hidden')) {
      document.getElementById('btn-sidebar')?.click();
      await sleep(220);
    }
    await app.embeddedPdf?.refit();
    await sleep(200);

    // Forward SyncTeX directly into embedded pane without spawning separate PDF window
    app.editor.jumpToLine(Math.min(18, app.editor.getLineCount()), false);
    const fwdOk = await app.triggerForwardSync();
    await sleep(160);
    const pdfWinAfterSync = await bridge.invoke<any>('window.getBounds', { target: 'pdf' }).catch(() => ({ open: true }));
    const syncHlInEmb = Boolean(document.querySelector('#emb-pdf-scroll .pdf-synctex-highlight'));
    const embeddedSyncOk = Boolean(fwdOk && syncHlInEmb && !pdfWinAfterSync?.open);

    // Split ratio drag/update + pointer capture cancel cleanup + double-click reset to 0.50
    app.setSplitRatio(0.42, true);
    await sleep(80);
    const ratioCustom = app.settings.singleWindowSplitRatio;
    resizerEl?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 500 }));
    resizerEl?.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }));
    await sleep(40);
    const pointerDragResetOk = Boolean(
      resizerEl && !resizerEl.classList.contains('dragging')
      && !document.getElementById('workspace')?.classList.contains('is-resizing-split')
    );
    resizerEl?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await sleep(80);
    const splitResizeOk = Math.abs(ratioCustom - 0.42) < 0.01 && Math.abs(app.settings.singleWindowSplitRatio - 0.50) < 0.01 && pointerDragResetOk;

    // Focus Mode cleanly hides embedded split and restores + resyncs on exit
    app.setFocusMode(true);
    await sleep(120);
    const hiddenInFocus = (embPaneEl?.offsetWidth || 0) === 0;
    app.setFocusMode(false);
    await sleep(180);
    const restoredAfterFocus = (embPaneEl?.offsetWidth || 0) >= 320;
    const focusPdfSyncedOk = Boolean(!app.currentPdfPath || app.embeddedPdf?.getCurrentPdfPath() === app.currentPdfPath);
    const focusCoexistOk = Boolean(hiddenInFocus && restoredAfterFocus && focusPdfSyncedOk);

    // Toggle PDF split closed and back open via topbar toggle
    await app.toggleSingleWindowPdf(false);
    await sleep(120);
    const hiddenByToggle = (embPaneEl?.offsetWidth || 0) === 0;
    await app.toggleSingleWindowPdf(true);
    await sleep(220);
    const reopenedByToggle = (embPaneEl?.offsetWidth || 0) >= 320;
    const toggleSplitOk = Boolean(hiddenByToggle && reopenedByToggle);

    // Dark Obsidian palette capture in Single-Window Mode
    const prevExt = { ...(app.settings.enabledExtensions || {}) };
    const prevDark = app.settings.darkTheme;
    const prevPal = app.settings.themePalette;
    app.settings.enabledExtensions = { ...prevExt, appearanceThemes: true };
    app.settings.darkTheme = true;
    app.settings.themePalette = 'dark-obsidian';
    app.applySettingsToDom();
    await sleep(200);
    const darkDeskBg = getComputedStyle(document.getElementById('shell')!).backgroundColor;
    const editorSheetRadius = getComputedStyle(document.getElementById('editor-pane')!).borderRadius;
    await capture('v2_single_window_dark.png', 'editor', 180);
    app.settings.enabledExtensions = prevExt;
    app.settings.darkTheme = prevDark;
    app.settings.themePalette = prevPal;
    app.applySettingsToDom();
    await sleep(120);

    // Switch cleanly back to Dual-Window default and verify zero dual-window regressions
    await app.setWindowLayoutMode('dual', true);
    await sleep(180);
    if (prevEdBounds?.open) {
      await bridge.invoke('window.setBounds', {
        target: 'editor', x: prevEdBounds.x, y: prevEdBounds.y, width: prevEdBounds.width, height: prevEdBounds.height,
        maximized: Boolean(prevEdBounds.maximized), animate: false,
      }).catch(() => {});
    }
    await sleep(120);
    await app.openFindBar(false);
    await sleep(60);
    const dualFindRect = document.querySelector<HTMLElement>('.tl-find-bar')?.getBoundingClientRect();
    const dualTopRect = document.getElementById('chrome-top')?.getBoundingClientRect();
    const dualFindBarNonOverlapOk = Boolean(
      dualFindRect && dualTopRect && dualFindRect.top >= dualTopRect.bottom - 1
      && document.getElementById('diag-drawer')?.parentElement?.id === 'shell'
    );
    app.findBar?.close();
    const switchBackDualOk = Boolean(app.settings.windowLayoutMode === 'dual' && (embPaneEl?.offsetWidth || 0) === 0 && dualFindBarNonOverlapOk);

    report.tests.v220WindowLayoutModes = {
      defaultDualLazyOk,
      settingsPickerOk,
      singleTopbarsCount,
      edWidthPx: Math.round(edRect?.width || 0),
      embWidthPx: embW,
      edHeightPx: Math.round(edRect?.height || 0),
      embHeightPx: Math.round(embRect?.height || 0),
      twinTopAlignedOk,
      twinBottomAlignedOk,
      twinEqualWidthOk,
      twinRadiusMatchOk,
      embPageFlushTopOk,
      dockInsidePaneOk,
      singleRenderOk,
      embeddedSyncOk,
      pointerDragResetOk,
      splitResizeOk,
      focusCoexistOk,
      toggleSplitOk,
      darkDeskBg,
      editorSheetRadius,
      dualFindBarNonOverlapOk,
      switchBackDualOk,
      allWindowLayoutOk: Boolean(
        defaultDualLazyOk && settingsPickerOk && singleRenderOk && embeddedSyncOk
        && splitResizeOk && focusCoexistOk && toggleSplitOk && switchBackDualOk
      ),
    };
  }

  // 25. English UI Zero-CJK-Leak & Pinned Reference Non-Wrapping Guard
  {
    const cjkRe = /[\u4e00-\u9fff]/;
    const prevLang = app.settings.language;
    app.settings.language = 'en';
    app.applyLanguageUi();
    await sleep(160);

    const statusBarText = document.querySelector('.statusbar')?.textContent || '';
    const sidebarTabsText = document.getElementById('btn-sidebar-mode')?.textContent || '';
    const chromeNoCjk = !cjkRe.test(statusBarText) && !cjkRe.test(sidebarTabsText)
      && !cjkRe.test(document.getElementById('scope-label')?.textContent || '');

    // Pinned Reference in EN mode: zero CJK + single-line non-wrapping buttons
    const curTxt = app.editor.getText();
    const thmPos = curTxt.indexOf('\\begin{theorem}');
    if (thmPos >= 0) app.editor.view.dispatch({ selection: EditorSelection.cursor(thmPos + 12) });
    await app.pinAtCursor();
    await sleep(500);
    const pinHeadEl = document.querySelector<HTMLElement>('.pinned-ref-head');
    const pinHeadText = pinHeadEl?.textContent || '';
    const pinJumpR = document.getElementById('pinned-ref-jump')?.getBoundingClientRect();
    const pinCloseR = document.getElementById('pinned-ref-close')?.getBoundingClientRect();
    const pinEnOk = Boolean(
      app.pinnedRef?.isOpen()
      && pinHeadText.startsWith('Ref ·')
      && !cjkRe.test(document.getElementById('pinned-ref-jump')?.textContent || '')
      && !cjkRe.test(document.getElementById('pinned-ref-close')?.textContent || '')
      && pinJumpR && pinJumpR.height > 0 && pinJumpR.height <= 30
      && pinCloseR && pinCloseR.height > 0 && pinCloseR.height <= 30
    );
    await capture('v2_en_pinned_ref.png', 'editor', 160);
    app.pinnedRef?.close();
    await sleep(100);

    // Settings -> Extensions in EN mode
    app.openSettings('extensions');
    await sleep(180);
    const settingsText = document.getElementById('settings-backdrop')?.textContent || '';
    const settingsEnNoCjk = !cjkRe.test(settingsText);
    await capture('v2_en_settings_ext.png', 'editor', 160);
    document.getElementById('settings-done')?.click();
    await sleep(100);

    // Check lazy modals in EN mode (ignoring user document text / language selector)
    const checkModalClean = async (openFn: () => Promise<void> | void): Promise<{ ok: boolean; leak: string }> => {
      await openFn();
      await sleep(220);
      const box = document.querySelector<HTMLElement>('.modal-backdrop.visible:not(#settings-backdrop):not(#palette-backdrop) .workbench-box, .modal-backdrop.visible:not(#settings-backdrop):not(#palette-backdrop) .modal-card');
      const txt = (box?.textContent || '').replace(/中文/g, '');
      const m = cjkRe.exec(txt);
      const leak = m ? txt.slice(Math.max(0, m.index - 16), m.index + 24) : '';
      box?.querySelector<HTMLButtonElement>('[id$="-close"], [id$="-cancel"], [data-close]')?.click();
      await sleep(140);
      return { ok: Boolean(box) && !m, leak };
    };

    const modalsEn: Record<string, { ok: boolean; leak: string }> = {
      table: await checkModalClean(() => app.openTableEditor()),
      formula: await checkModalClean(() => app.openFormulaEditor()),
      figure: await checkModalClean(() => app.openFigureEditor()),
      git: await checkModalClean(() => app.openGitModal()),
      bib: await checkModalClean(() => app.openBibliography()),
      templates: await checkModalClean(() => app.openTemplates()),
      projectFiles: await checkModalClean(() => app.openProjectFiles()),
      envDiag: await checkModalClean(() => app.openEnvDiagnostics()),
      latexdiff: await checkModalClean(() => app.openLatexDiff()),
      snippets: await checkModalClean(() => app.openSnippetManager()),
    };

    // Onboarding Step 7 in EN mode
    const gEn = await app.openOnboardingGuide();
    await sleep(260);
    gEn.setStep(6);
    await sleep(260);
    const obEnText = (document.querySelector('.onboarding-box')?.textContent || '').replace(/中文/g, '');
    const obEnNoCjk = !cjkRe.test(obEnText);
    await capture('v2_en_onboarding_setup.png', 'editor', 160);
    gEn.close();
    await sleep(180);

    // Restore original language
    app.settings.language = prevLang;
    app.applyLanguageUi();
    await sleep(120);

    const allModalsClean = Object.values(modalsEn).every((r) => r.ok);
    report.tests.englishUiZeroLeak = {
      chromeNoCjk,
      pinEnOk,
      pinJumpHeightPx: Math.round(pinJumpR?.height || 0),
      pinCloseHeightPx: Math.round(pinCloseR?.height || 0),
      settingsEnNoCjk,
      obEnNoCjk,
      modalsEn,
      allEnglishCleanOk: Boolean(chromeNoCjk && pinEnOk && settingsEnNoCjk && obEnNoCjk && allModalsClean),
    };
  }

  await bridge.invoke('debug.writeText', { path: joinWinPath(verifyDir, 'verify_report.json'), text: JSON.stringify(report, null, 2) });
  await sleep(120);
  await bridge.invoke('window.close');
}

async function verifyGeometryInvariants(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  const results: Record<string, any> = {
    dpi: window.devicePixelRatio,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    invariants: {},
    allPassed: false,
  };
  const capture = async (name: string, waitMs = 220) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, name), target: 'editor' });
  };

  try {
    // Ensure clean single-window studio mode with real compiled PDF visible
    await app.setWindowLayoutMode('single', true);
    await sleep(300);

    // ------------------------------------------------------------------
    // Invariant 1: Topbar Icon-Button Geometry Uniformity
    // ------------------------------------------------------------------
    const btnIds = ['btn-sidebar', 'btn-find', 'btn-agent-top', 'btn-compile-main', 'btn-pdf-window', 'btn-main-menu'];
    const btnMetrics = btnIds.map((id) => {
      const el = document.getElementById(id);
      if (!el) return { id, missing: true };
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        id,
        missing: false,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
        centerY: Math.round((r.top + r.height / 2) * 10) / 10,
        left: Math.round(r.left * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        radius: cs.borderTopLeftRadius,
        borderTopW: parseFloat(cs.borderTopWidth || '0'),
      };
    });
    const present = btnMetrics.filter((b) => !b.missing) as Array<{
      id: string; width: number; height: number; centerY: number; left: number; right: number; radius: string; borderTopW: number;
    }>;
    const heights = present.map((b) => b.height);
    const centers = present.map((b) => b.centerY);
    const heightSpread = heights.length ? Math.round((Math.max(...heights) - Math.min(...heights)) * 10) / 10 : 999;
    const centerSpread = centers.length ? Math.round((Math.max(...centers) - Math.min(...centers)) * 10) / 10 : 999;
    const radiiUniform = present.length === btnIds.length && present.every((b) => b.radius === '7px');
    const zeroPlasticBorders = present.every((b) => b.borderTopW === 0);
    const sortedByLeft = present.slice().sort((a, b) => a.left - b.left);
    let anyBtnOverlap = false;
    for (let i = 0; i + 1 < sortedByLeft.length; i++) {
      if (sortedByLeft[i].right > sortedByLeft[i + 1].left + 0.5) anyBtnOverlap = true;
    }
    const topbarOk = Boolean(
      present.length === btnIds.length
      && present.every(b => b.width === 28 && b.height === 28)
      && centerSpread === 0
      && radiiUniform
      && zeroPlasticBorders
      && !anyBtnOverlap
    );
    results.invariants.topbarUniformity = {
      ok: topbarOk,
      heightSpreadPx: heightSpread,
      centerSpreadPx: centerSpread,
      radiiUniform,
      zeroPlasticBorders,
      anyBtnOverlap,
      buttons: btnMetrics,
    };

    // ------------------------------------------------------------------
    // Invariant 2: PDF "Fit Content" Zero-Clipping & Symmetry
    // ------------------------------------------------------------------
    const compiled = await app.compileCurrentFile(false);
    await sleep(600);
    const embPane = await app.ensureEmbeddedPdfPane();
    const pdfViewer = (embPane as any)?.viewer;
    if (pdfViewer) {
      await pdfViewer.setFitMode('fitContent');
      await sleep(750);
    }

    const scrollEl = document.querySelector<HTMLElement>('.embedded-pdf-pane .pdf-scroll');
    const canvas = document.querySelector<HTMLCanvasElement>('.embedded-pdf-pane .pdf-page-wrap canvas');
    let leftMarginPx = -999;
    let rightMarginPx = -999;
    let symmetryDeltaPx = 999;
    let horizScrollbarHeightPx = 999;
    let hasFitContentClass = false;
    let inkPixelsFound = false;

    if (scrollEl && canvas && canvas.width > 0 && canvas.height > 0) {
      hasFitContentClass = scrollEl.classList.contains('pdf-fit-content');
      horizScrollbarHeightPx = Math.max(0, scrollEl.offsetHeight - scrollEl.clientHeight);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let minX = canvas.width;
        let maxX = -1;
        const stepY = Math.max(1, Math.floor(canvas.height / 400));
        for (let y = 0; y < canvas.height; y += stepY) {
          const rowOff = y * canvas.width * 4;
          for (let x = 0; x < canvas.width; x++) {
            const p = rowOff + x * 4;
            if (img[p + 3] > 20 && (img[p] < 242 || img[p + 1] < 242 || img[p + 2] < 242)) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        if (maxX >= minX) {
          inkPixelsFound = true;
          const cRect = canvas.getBoundingClientRect();
          const sRect = scrollEl.getBoundingClientRect();
          const scaleX = cRect.width / canvas.width;
          const inkLeftViewport = cRect.left + minX * scaleX;
          const inkRightViewport = cRect.left + (maxX + 1) * scaleX;
          leftMarginPx = Math.round((inkLeftViewport - sRect.left) * 10) / 10;
          rightMarginPx = Math.round((sRect.right - inkRightViewport) * 10) / 10;
          symmetryDeltaPx = Math.round(Math.abs(leftMarginPx - rightMarginPx) * 10) / 10;
        }
      }
    }
    const maxSymTol = Math.max(24, (scrollEl?.clientWidth || 500) * 0.12);
    const pdfFitOk = Boolean(
      compiled?.ok
      && inkPixelsFound
      && hasFitContentClass
      && leftMarginPx >= 8
      && rightMarginPx >= 8
      && symmetryDeltaPx <= maxSymTol
      && horizScrollbarHeightPx <= 1
    );
    results.invariants.pdfFitContentZeroClipping = {
      ok: pdfFitOk,
      compiledOk: Boolean(compiled?.ok),
      inkPixelsFound,
      hasFitContentClass,
      leftMarginPx,
      rightMarginPx,
      symmetryDeltaPx,
      maxSymTol: Math.round(maxSymTol * 10) / 10,
      horizScrollbarHeightPx,
    };

    // Capture Light Classic + Dark Obsidian + Paper Sepia for blind visual review
    const syncLine = 137; // tools/verify_geometry_invariants.py
    app.editor.jumpToLine(syncLine);
    await capture('geo_light_classic.png', 220);

    const prevThemeState = {
      enabledExtensions: { ...(app.settings.enabledExtensions || {}) },
      themePalette: app.settings.themePalette,
      darkTheme: app.settings.darkTheme,
    };
    app.settings.enabledExtensions = { ...(app.settings.enabledExtensions || {}), appearanceThemes: true };
    app.settings.themePalette = 'dark-obsidian';
    app.settings.darkTheme = true;
    applyAppearanceToDocument(app.settings, document.getElementById('shell'));
    await capture('geo_dark_obsidian.png', 260);

    app.settings.themePalette = 'paper-sepia';
    app.settings.darkTheme = false;
    applyAppearanceToDocument(app.settings, document.getElementById('shell'));
    await capture('geo_paper_sepia.png', 260);

    // Restore light classic
    app.settings.enabledExtensions = prevThemeState.enabledExtensions;
    app.settings.themePalette = prevThemeState.themePalette;
    app.settings.darkTheme = prevThemeState.darkTheme;
    applyAppearanceToDocument(app.settings, document.getElementById('shell'));
    await sleep(160);

    const ux: Record<string, boolean | number> = {};
    const tabs = document.getElementById('buffer-tabs')!;
    ux.tabs = tabs.parentElement?.id === 'chrome-top' && getComputedStyle(tabs).display === 'none';
    const footer = document.querySelector<HTMLElement>('.statusbar')!;
    const pane = document.getElementById('editor-pane')!;
    const position = document.getElementById('status-pos')!, engine = document.getElementById('status-engine-btn')!;
    const posStyle = getComputedStyle(position), engineStyle = getComputedStyle(engine);
    ux.footer = footer.parentElement === pane && getComputedStyle(footer).position === 'absolute' &&
      Math.abs(document.getElementById('workspace')!.getBoundingClientRect().bottom - innerHeight) < 1 &&
      posStyle.fontSize === engineStyle.fontSize && posStyle.lineHeight === engineStyle.lineHeight &&
      Math.abs(position.getBoundingClientRect().top - engine.getBoundingClientRect().top) < 0.5 &&
      !document.getElementById('status-agent-btn');
    const shell = document.getElementById('shell')!;
    const active = () => document.querySelector<HTMLElement>('#editor-host .cm-lineNumbers .cm-activeLineGutter')!;
    const pulse = () => document.querySelector<HTMLElement>('#editor-host .cm-lineNumbers .cm-synctex-pulse');
    const overlay = () => document.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-synctex-highlight');
    const square = (s: CSSStyleDeclaration, width: number) =>
      s.width === width + 'px' && s.height === '2px' && s.borderRadius === '0px' && s.pointerEvents === 'none'
      && s.backgroundImage === 'none' && s.display !== 'none' && s.opacity === '1';
    const registered = (dir: string) => {
      const line = pulse(), box = overlay();
      if (!line || !box || !line.classList.contains('cm-synctex-' + dir) || box.dataset.syncDir !== dir) return false;
      const src = getComputedStyle(line, '::before'), pdf = getComputedStyle(box);
      const scale = new DOMMatrixReadOnly(src.transform === 'none' ? undefined : src.transform).a;
      return square(src, 16) && Math.abs(scale - (src.animationName === 'none' ? 1 : 0.25)) < 0.01
        && pdf.width === '12px' && pdf.height === '2px' && pdf.pointerEvents === 'none'
        && pdf.borderRadius === '0px' && pdf.display !== 'none' && src.backgroundColor === pdf.backgroundColor
        && getComputedStyle(line, '::after').content === 'none' && getComputedStyle(box, '::after').content === 'none';
    };
    const numeral = active(), rule = getComputedStyle(numeral, '::before');
    const row = document.querySelector<HTMLElement>('#editor-host .cm-activeLine')!;
    const textStart = row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft);
    const ruleStart = numeral.getBoundingClientRect().left + parseFloat(rule.left);
    ux.underscore = square(rule, 16) && rule.animationName === 'none' && getComputedStyle(numeral).fontWeight === '600'
      && numeral.textContent === String(syncLine) && Math.abs(textStart - ruleStart - 22) < 0.1
      && Math.abs(parseFloat(rule.top) - parseFloat(getComputedStyle(numeral).lineHeight) / 2 - 4) < 0.1
      && getComputedStyle(row).backgroundColor === 'rgba(0, 0, 0, 0)';
    shell.classList.add('no-hl-line');
    ux.highlightOff = getComputedStyle(numeral, '::before').display === 'none';
    shell.classList.remove('no-hl-line');
    app.editor.setLineNumbersVisible(false);
    ux.numbersOff = !active();
    app.editor.setLineNumbersVisible(true);
    await sleep(80);
    const optics = () => Array.from(shell.querySelectorAll<HTMLElement>('.sync-optics'));
    const clean = () => !pulse() && !overlay() && !optics().length && !shell.querySelector('.has-synctex-pulse');
    const opticalPath = (dir: 'forward' | 'inverse') => {
      const parts = optics(), forward = dir === 'forward';
      const source = shell.querySelector<HTMLElement>('.optical-source .optical-track');
      const entry = shell.querySelector<HTMLElement>('.optical-pdf .optical-track');
      const sweep = shell.querySelector<HTMLElement>('.optical-pdf .optical-sweep');
      const prism = shell.querySelector<HTMLElement>('#split-resizer .optical-prism');
      const animations = parts.flatMap(el => el.getAnimations({ subtree: true }));
      return parts.length === 3 && parts.every(el => el.dataset.syncDir === dir && getComputedStyle(el).pointerEvents === 'none')
        && !!source && !!entry && source.offsetWidth > 0 && entry.offsetWidth > 0
        && (source.style.transform === 'scaleX(-1)') === !forward && (entry.style.transform === 'scaleX(-1)') === !forward
        && (forward ? !!sweep && sweep.offsetWidth >= 12 : !sweep)
        && !!prism && prism.offsetWidth === 2 && prism.offsetHeight === 48
        && animations.length >= 5 && animations.every(animation =>
          (animation.effect as KeyframeEffect).getKeyframes().every(frame =>
            Object.keys(frame).every(prop => ['offset', 'computedOffset', 'easing', 'composite', 'transform', 'opacity'].includes(prop))));
    };
    const didSync = await app.triggerForwardSync({ line: syncLine, col: 1 });
    ux.opticalForward = opticalPath('forward');
    // Pin the sweep at a known frame for capture even on slower hidden desktops.
    const shot = [...optics().flatMap(el => el.getAnimations({ subtree: true })),
      ...(overlay()?.getAnimations() ?? []), ...(pulse()?.getAnimations({ subtree: true }) ?? [])];
    for (const anim of shot) { anim.pause(); anim.currentTime = 460; }
    await sleep(48);
    const sweep = shell.querySelector<HTMLElement>('.optical-sweep');
    ux.sync = didSync && registered('forward') && pulse()?.textContent === String(syncLine)
      && !!sweep && Number(getComputedStyle(sweep).opacity) > 0 && Number(getComputedStyle(overlay()!).opacity) === 1;
    await capture('geo_sync.png', 0);
    for (const anim of shot) anim.play();
    const mark = overlay();
    if (mark) {
      const page = Number(mark.parentElement!.dataset.page);
      const scale = pdfViewer.getPageMeta(page).scale;
      const rect = mark.getBoundingClientRect(), paper = mark.parentElement!.getBoundingClientRect();
      const x = (rect.right - paper.left + 6) / scale, y = (rect.bottom - paper.top) / scale;
      shell.classList.add('focus-mode');
      ux.focus = !!pulse() && getComputedStyle(pulse()!, '::before').display === 'none' && getComputedStyle(mark).display === 'none'
        && optics().every(el => getComputedStyle(el).display === 'none');
      (app as any).cancelSync();
      ux.opticalCancel = clean();
      await pdfViewer.highlightSyncBox(page, x, y, 0, 0, false, 'forward');
      ux.opticalFocus = clean();
      shell.classList.remove('focus-mode');
      shell.classList.add('reduce-motion');
      await app.triggerForwardSync({ line: syncLine, col: 1 });
      ux.reduced = registered('forward') && getComputedStyle(pulse()!, '::before').animationName === 'none'
        && getComputedStyle(overlay()!).animationName === 'none' && optics().length === 0;
      shell.classList.toggle('reduce-motion', app.settings.reduceMotion);
      const previous = overlay();
      await (embPane as any).handleInverseSync(page, x, y);
      await sleep(100);
      ux.inverse = !!previous && !previous.isConnected && registered('inverse');
      ux.opticalInverse = opticalPath('inverse');
      await sleep(650);
      ux.cleanup = clean() && square(getComputedStyle(active(), '::before'), 16);
      await app.triggerForwardSync({ line: syncLine, col: 1 });
      const restarted = opticalPath('forward');
      await sleep(1280);
      ux.opticalTimeout = restarted && clean();
    } else ux.inverse = false;
    const { mountModal, afterSurfaceExit } = await import('./ui/dom');
    const opacityTransition = (el: HTMLElement) =>
      el.getAnimations().find(a => 'transitionProperty' in a && a.transitionProperty === 'opacity');
    const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches && !app.settings.reduceMotion;
    const marker = (node: HTMLElement) => node.getAnimations({ subtree: true }).find(a => a.id === 'tl-selection');
    const inkX = (node: HTMLElement) => {
      const bounds = node.getBoundingClientRect(), m = getComputedStyle(node, '::after').transform;
      return bounds.left + bounds.width / 2 + (m === 'none' ? 0 : new DOMMatrixReadOnly(m).e);
    };
    // Isolate tab presentation from the editor, file watcher and undo stacks.
    const originalBuffers = app.openBuffers, originalId = app.activeBufferId;
    try {
      app.openBuffers = ['main.tex', 'spectrum.tex', 'appendix.tex'].map((filePath, i) =>
        ({ ...originalBuffers[0], id: 'qa-' + i, filePath }));
      const selectDoc = (index: number) => {
        app.activeBufferId = app.openBuffers[index].id;
        app.renderBufferTabs();
        return tabs.querySelector<HTMLElement>('.buffer-tab.active')!;
      };
      const firstTab = selectDoc(0), start = inkX(firstTab), second = selectDoc(1);
      const move = marker(second);
      if (move) { move.pause(); move.currentTime = 0; }
      ux.tabGlide = getComputedStyle(second).transform === 'none' && (!motion ||
        (!!move && Math.abs(inkX(second) - start) < 1));
      if (move) move.currentTime = 64;
      const middle = inkX(second);
      app.renderBufferTabs();
      ux.tabReuse = tabs.children[1] === second && marker(second) === move;
      const back = selectDoc(0), returning = marker(back);
      if (returning) { returning.pause(); returning.currentTime = 0; }
      ux.tabReverse = back === firstTab && (!motion || (!!returning && middle > start + 1 &&
        Math.abs(inkX(back) - middle) < 1 && !marker(second)));
      returning?.finish();
      for (let i = 0; i < 24; ++i) selectDoc(i % 3);
      await sleep(260);
      ux.tabSettled = !tabs.getAnimations({ subtree: true }).some(a => a.id === 'tl-selection')
        && tabs.querySelectorAll('[aria-selected=true]').length === 1 && tabs.children.length === 3;
    } finally {
      app.openBuffers = originalBuffers;
      app.activeBufferId = originalId;
      app.renderBufferTabs();
    }
    const dialog = mountModal({ html: '<button>OK</button>' });
    dialog.box.querySelector('button')!.focus();
    await sleep(230);
    dialog.close();
    ux.modalExit = !dialog.isOpen() && dialog.backdrop.inert
      && (!motion || (!!opacityTransition(dialog.backdrop) && getComputedStyle(dialog.backdrop).pointerEvents === 'none'));
    const modalFade = opacityTransition(dialog.backdrop);
    if (modalFade) await Promise.race([modalFade.finished.catch(() => {}), sleep(500)]);
    ux.modalRemoved = !dialog.backdrop.isConnected && Number(modalFade?.effect?.getTiming().duration ?? 0) <= 200;
    await app.openFindBar(false);
    const find = document.querySelector<HTMLElement>('.tl-find-bar')!;
    await sleep(210);
    app.findBar!.close();
    const exit = opacityTransition(find);
    ux.findExit = getComputedStyle(find).pointerEvents === 'none' && (!motion || !!exit);
    if (exit) exit.currentTime = 40;
    const midway = parseFloat(getComputedStyle(find).opacity);
    let cleaned = false;
    afterSurfaceExit(find, () => { cleaned = true; });
    await app.openFindBar(false);
    const reversed = parseFloat(getComputedStyle(find).opacity);
    await sleep(210);
    ux.findReverse = app.findBar!.isOpen() && (!motion || (!cleaned && midway > 0 && midway < 1
      && Math.abs(midway - reversed) < .25)) && getComputedStyle(find).opacity === '1';
    // Sample the real painted outlines with the animation clock paused. A
    // second resize must start at the interpolated size, with unscaled ink.
    const resize = async (host: HTMLElement, change: () => void) => {
      const skin = host.querySelector<HTMLElement>('.bubble-glass')!;
      const before = skin.getBoundingClientRect();
      const previous = skin.getAnimations()[0];
      change();
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const anim = skin.getAnimations().find(a => a !== previous);
      if (anim) { anim.pause(); anim.currentTime = 0; }
      const start = skin.getBoundingClientRect();
      const end = host.getBoundingClientRect();
      const continuous = !!anim && Math.abs(start.width - before.width) < 1 && Math.abs(start.height - before.height) < 1;
      return { anim, skin, before, start, end, continuous };
    };
    const expand = find.querySelector<HTMLButtonElement>('#tl-find-toggle-rep')!;
    const up = await resize(find, () => expand.click());
    const field = find.querySelector<HTMLInputElement>('#tl-find-input')!;
    const fieldRect = field.getBoundingClientRect();
    ux.replaceGrow = up.end.height > up.before.height + 20 && Math.abs(up.start.top - up.end.top) < 1
      && (!motion || up.continuous);
    if (up.anim) up.anim.currentTime = 42;
    const down = await resize(find, () => expand.click());
    ux.replaceReverse = !motion || (down.continuous && down.before.height > down.end.height
      && Math.abs(field.getBoundingClientRect().width - fieldRect.width) < 1);
    down.anim?.finish();
    await app.openFindBar(true);
    const replace = find.querySelector<HTMLInputElement>('#tl-replace-input')!;
    ux.findIme = ['Enter', 'Escape'].every(key => replace.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, isComposing: true, cancelable: true })
    )) && app.findBar!.isOpen();
    app.findBar!.close();
    await sleep(160);
    ux.findGone = getComputedStyle(find).display === 'none';
    const root = document.documentElement;
    const reducedBefore = root.classList.contains('reduce-motion');
    root.classList.add('reduce-motion');
    await app.openFindBar(false);
    ux.findReduced = find.getAnimations().every(a => Number(a.effect?.getTiming().duration) <= 1);
    ux.bubbleReduced = !(await resize(find, () => expand.click())).anim;
    app.findBar!.close();
    root.classList.toggle('reduce-motion', reducedBefore);
    const dock = document.getElementById('emb-pdf-dock')!;
    const pageInput = dock.querySelector<HTMLInputElement>('.pdf-page-input')!;
    await sleep(260);
    const openDock = await resize(dock, () => pageInput.focus({ preventScroll: true }));
    ux.dockGrow = openDock.end.width > openDock.before.width + 80 && (!motion || (openDock.continuous
      && Math.abs(openDock.start.bottom - openDock.end.bottom) < 1
      && Math.abs(openDock.start.left + openDock.start.width / 2 - openDock.end.left - openDock.end.width / 2) < 1));
    openDock.anim?.finish();
    await capture('geo_dock.png', 225);
    const closeDock = await resize(dock, () => pageInput.blur());
    ux.dockContract = closeDock.end.width === 94 && (!motion || closeDock.continuous);
    closeDock.anim?.finish();
    const toast = document.getElementById('toast')!;
    const note = document.querySelector<HTMLElement>('.status-note')!;
    app.showToast('Saved');
    (app as any).setStatus(() => 'Ready to edit');
    await sleep(260);
    const hint = await resize(toast, () => app.showToast('Saved to the project folder'));
    const progress = await resize(note, () => (app as any).setStatus(() => 'Updating the PDF preview'));
    ux.messageGrow = hint.end.width > hint.before.width && progress.end.width > progress.before.width
      && (!motion || (hint.continuous && progress.continuous && Math.abs(progress.start.left - progress.end.left) < 1));
    hint.anim?.finish();
    progress.anim?.finish();
    toast.classList.remove('visible');
    (app as any).setStatus(() => '');

    const oldSize = app.settings.editorFontSize;
    await app.openSettings('writing');
    const input = document.querySelector<HTMLInputElement>('#settings-page input[type=number]')!;
    input.value = String(oldSize + 1);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(220);
    ux.live = app.settings.editorFontSize === oldSize + 1 && !document.getElementById('settings-revert')!.hidden;
    await capture('geo_writing.png', 0);
    document.getElementById('settings-revert')?.click();
    ux.revert = app.settings.editorFontSize === oldSize && document.getElementById('settings-revert')!.hidden;
    const search = document.querySelector<HTMLInputElement>('#settings-search')!;
    const frame = document.querySelector('.settings-box');
    for (const query of ['P', 'PD', 'PDF', '']) {
      search.value = query;
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const pageEl = document.getElementById('settings-page')!;
    ux.settingsStable = !pageEl.getAnimations({subtree: true}).some(a =>
      'animationName' in a && a.animationName === 'settingsPageIn');
    app.settingsModal!.setTab('general');
    const rail = document.querySelector<HTMLElement>('#settings-rail .active')!;
    ux.railMove = rail.dataset.tab === 'general' && (!motion || !!marker(rail)) && getComputedStyle(rail).transform === 'none';
    const selectedOption = pageEl.querySelector<HTMLButtonElement>('.seg-control .active')!;
    const otherOption = pageEl.querySelector<HTMLButtonElement>('.seg-control button:not(.active)')!;
    otherOption.click();
    ux.choiceMove = otherOption.getAttribute('aria-checked') === 'true' && selectedOption.getAttribute('aria-checked') === 'false'
      && (!motion || !!marker(otherOption)) && getComputedStyle(otherOption).transform === 'none';
    root.classList.add('reduce-motion');
    selectedOption.click();
    ux.choiceReduced = !marker(selectedOption) && !marker(otherOption) && selectedOption.classList.contains('active');
    root.classList.toggle('reduce-motion', reducedBefore);
    app.settingsModal!.setTab('pdf');
    const swatches = pageEl.querySelectorAll<HTMLInputElement>('input[name=pdfPaperColor]');
    const current = Array.from(swatches).find(s => s.checked)!;
    Array.from(swatches).find(s => s !== current)!.click();
    ux.settingsSwatch = !!frame?.isConnected && current.isConnected && !current.checked;
    current.click();
    document.getElementById('settings-done')?.click();

    const oldStruct = app.articleStruct;
    const oldMode = app.settings.sidebarTab, oldOutline = app.settings.showOutline;
    const { analyzeArticleStructure } = await import('./features/article/articleManager');
    const book = Array.from({ length: 1000 }, (_, i) => [
      '\\section{Bound ' + i + (i ? '' : ' · 谱半径估计与长标题下的上下行距 Spectral radius and eigenvalues') + '}',
      '\\begin{lemma}\\label{lem:' + i + '}', 'x', '\\end{lemma}',
      '\\begin{proof}', 'y', '\\end{proof}', '\\ref{lem:' + i + '}', ...Array(42).fill('text'),
    ].join('\n')).join('\n');
    const list = document.getElementById('sidebar-list')!;
    const noSquash = (virtual: boolean) => {
      const rows = Array.from(list.querySelectorAll<HTMLElement>('.sidebar-item'));
      const bounds = list.getBoundingClientRect();
      let prev = -Infinity, visible = 0;
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
        ++visible;
        if (rect.height < 26 || (virtual && rect.height !== 29) || rect.top < prev - 0.1 || row.scrollHeight > row.clientHeight) return false;
        prev = rect.bottom;
        const label = row.querySelector<HTMLElement>('.ol-title');
        if (!label || label.scrollHeight > label.clientHeight || getComputedStyle(label).textOverflow !== 'ellipsis') return false;
        const range = document.createRange();
        range.selectNodeContents(label);
        const ink = range.getBoundingClientRect(), clip = label.getBoundingClientRect();
        if (!ink.height || ink.top < clip.top - 0.5 || ink.bottom > clip.bottom + 0.5 || clip.top < rect.top || clip.bottom > rect.bottom) return false;
        const arrow = row.querySelector('.ol-expand')?.getBoundingClientRect();
        if (arrow && (arrow.right > clip.left || Math.abs(arrow.top + arrow.height / 2 - rect.top - rect.height / 2) > 0.5)) return false;
        if (arrow && row.classList.contains('ol-sec') && (clip.left - arrow.right > 10 || Math.abs(ink.left - clip.left) > 1.5)) return false;
      }
      return visible > 1 && list.clientHeight > 0 && list.scrollHeight > list.clientHeight;
    };
    const noTeardown = async (refresh = false) => {
      const first = list.querySelector('.sidebar-item');
      let changed = false;
      const observer = new MutationObserver(() => { changed = true; });
      observer.observe(list, { childList: true, subtree: true });
      app.renderSidebar();
      if (refresh) await app.refreshArticleAndSymbols();
      changed ||= observer.takeRecords().length > 0;
      observer.disconnect();
      return !changed && !!first && first === list.querySelector('.sidebar-item');
    };
    const sample = book.split('\\section').slice(1, 31).map(s => '\\section' + s).join('');
    app.settings.showOutline = true;
    app.settings.sidebarTab = 'sections';
    (app as any).sidebarAutoHiddenBySingle = false;
    (app as any).updateSidebarVisibility();
    app.renderSidebar();
    await app.refreshArticleAndSymbols();
    app.renderSidebar();
    const keptReal = await noTeardown(true);
    // The original geometry fixture checks all 2,000 rows, including closed sections.
    (app as any).fullOutline = true;
    app.articleStruct = await analyzeArticleStructure(app.currentFilePath, sample);
    app.renderSidebar();
    await sleep(220);
    const small = app.getSidebarDomStats();
    ux.sidebarNonVirtNoSquash = !small.virtualized && small.totalItems === 60 && small.renderedButtons === 60 && noSquash(false);
    const firstTitle = list.querySelector<HTMLElement>('.ol-title');
    ux.sidebarEllipsis = !!firstTitle && firstTitle.scrollWidth > firstTitle.clientWidth;
    // Same headings, destinations and ref counts, different source excerpts.
    app.articleStruct = await analyzeArticleStructure(app.currentFilePath, sample.replaceAll('\nx\n', '\nx + 1\n'));
    const keptSmall = await noTeardown();
    app.articleStruct = await analyzeArticleStructure(app.currentFilePath, book);
    app.renderSidebar();
    const stats = app.getSidebarDomStats();
    ux.sidebarVirtualNoSquash = noSquash(true);
    const waitScroll = async (top: number) => {
      list.scrollTop = top;
      list.dispatchEvent(new Event('scroll'));
      await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      await sleep(32);
    };
    await waitScroll(29000);
    const middle = list.querySelector<HTMLElement>('[data-sb-idx="1000"]');
    const keptMiddle = await noTeardown();
    ux.sidebarScrolled = !!middle && Math.abs(list.scrollTop - 29000) < 1 && noSquash(true);
    ux.sidebarNoopSkip = keptReal && keptSmall && keptMiddle;
    const filter = document.getElementById('sidebar-filter-input') as HTMLInputElement;
    const filterBtn = document.getElementById('btn-sidebar-filter')!;
    const baseTop = list.getBoundingClientRect().top;
    filterBtn.click();
    await sleep(245);
    const closeGlyph = getComputedStyle(filterBtn.lastElementChild!);
    ux.filterOpen = closeGlyph.stroke !== 'none' && closeGlyph.opacity === '1'
      && document.activeElement === filter && filterBtn.getAttribute('aria-expanded') === 'true'
      && list.getBoundingClientRect().top > baseTop + 26 && Math.abs(list.scrollTop - 29000) < 1 && noSquash(true);
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
    ux.filterIme = filterBtn.getAttribute('aria-expanded') === 'true';
    filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(200);
    ux.filterClose = filter.parentElement!.inert && filterBtn.getAttribute('aria-expanded') === 'false'
      && document.activeElement === filterBtn && Math.abs(list.getBoundingClientRect().top - baseTop) < 1
      && Math.abs(list.scrollTop - 29000) < 1 && noSquash(true);
    await waitScroll(0);
    ux.virtual = stats.virtualized && stats.totalItems === 2000 && stats.renderedButtons < 160;
    const firstExpand = list.querySelector<HTMLElement>('[data-sb-idx="1"] .ol-expand');
    firstExpand?.click();
    ux.expand = !!firstExpand && app.getSidebarDomStats().totalItems === 2002 && noSquash(true);
    await capture('geo_outline_map.png', 160);
    const timings: number[] = [];
    for (let run = 0; run < 15; ++run) {
      const start = performance.now();
      app.renderSidebar();
      timings.push(performance.now() - start);
    }
    ux.renderMedianMs = timings.sort((a, b) => a - b)[7];
    app.articleStruct = oldStruct;
    app.settings.sidebarTab = oldMode;
    app.settings.showOutline = oldOutline;
    (app as any).sidebarAutoHiddenBySingle = true;
    (app as any).updateSidebarVisibility();
    app.renderSidebar();
    const agent = await app.ensureAgentDrawer();
    agent.open('assist');
    const prompt = document.querySelector<HTMLTextAreaElement>('#ag-prompt-in')!;
    prompt.focus();
    prompt.dispatchEvent(new CompositionEvent('compositionstart'));
    prompt.value = '中文改稿';
    prompt.dispatchEvent(new Event('input'));
    agent.render();
    const preserved = prompt.isConnected && prompt.value === '中文改稿';
    prompt.dispatchEvent(new CompositionEvent('compositionend'));
    await sleep(120);
    const updated = document.querySelector<HTMLTextAreaElement>('#ag-prompt-in')!;
    ux.composition = preserved && updated.value === prompt.value && updated !== prompt;
    updated.value = '';
    updated.dispatchEvent(new Event('input'));
    const chat = agent as any;
    const savedEntries = chat.entries;
    try {
      chat.entries = Array.from({length: 50}, (_, i) => ({id: String(i), role: 'user', text: 'Row ' + i}));
      agent.render();
      const feed = document.querySelector<HTMLElement>('#ag-feed')!;
      feed.scrollTop = 45;
      const top = feed.scrollTop;
      agent.render();
      const refreshed = document.querySelector<HTMLElement>('#ag-feed')!;
      ux.chatReading = top > 0 && Math.abs(refreshed.scrollTop - top) < 1;
    } finally {
      chat.entries = savedEntries;
      agent.close();
    }
    const uxOk = Object.values(ux).every(value => typeof value === 'number' ? value < 2 : value);
    results.invariants.uxCraft = { ok: uxOk, ...ux };

    // Capture AI Drawer (Connect tab) & Continue-Writing Welcome Space
    await app.openAgentDrawer('connect');
    await capture('geo_ai_connect.png', 240);
    app.agentDrawer?.close();
    await sleep(120);

    const prevRecent = [...(app.settings.recentFiles || [])];
    app.settings.recentFiles = [app.currentFilePath, 'D:\\Papers\\RandomMatrix\\main.tex', 'D:\\Papers\\Notes\\revision.tex'];
    (app as any).workspaceMemory?.patch(app.currentFilePath, { lastSectionTitle: 'Spectral Radius Bound', cursorLine: 10, pdfPage: 1 });
    await app.showWelcome();
    await capture('geo_welcome.png', 240);
    app.welcomeView?.hide();
    app.settings.recentFiles = prevRecent;
    await sleep(120);

    // Capture Settings (Shortcuts tab driven by commandRegistry)
    await app.openSettings('shortcuts');
    await capture('geo_settings_shortcuts.png', 240);
    document.getElementById('settings-done')?.click();
    await sleep(160);

    // ------------------------------------------------------------------
    // Invariant 3: 6-Scene Bilingual Vector Onboarding Zero Overflow / Overlap
    // ------------------------------------------------------------------
    const prevLang = app.settings.language;
    const obIssues: Array<{ lang: string; step: number; kind: string; detail: string }> = [];
    const obSummary: Array<{ lang: string; step: number; textCount: number; overflows: number; overlaps: number }> = [];

    for (const lang of ['zh', 'en'] as const) {
      app.settings.language = lang;
      app.applyLanguageUi();
      await sleep(120);
      const guide = await app.openOnboardingGuide();
      await sleep(240);

      for (let step = 0; step < 6; step++) {
        guide.setStep(step);
        await sleep(200);
        const svg = document.querySelector<SVGSVGElement>('.ob-media-layer.active svg.ob-svg-scene');
        if (!svg) {
          obIssues.push({ lang, step, kind: 'missing-svg', detail: 'Active onboarding SVG not found' });
          continue;
        }
        const stageR = svg.getBoundingClientRect();
        const nodes = Array.from(svg.querySelectorAll<SVGTextElement>('text'));
        const boxes: Array<{ text: string; rect: DOMRect; layer: 'backdrop' | 'fg' }> = [];
        let overflows = 0;
        let overlaps = 0;

        for (const node of nodes) {
          const txt = (node.textContent || '').trim();
          if (!txt) continue;
          const cs = getComputedStyle(node);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) continue;
          const r = node.getBoundingClientRect();
          if (r.width <= 0.5 || r.height <= 0.5) continue;
          const layer: 'backdrop' | 'fg' = node.closest('.ob-v-backdrop') ? 'backdrop' : 'fg';
          boxes.push({ text: txt.slice(0, 32), rect: r, layer });
          if (
            r.left < stageR.left - 2.5
            || r.right > stageR.right + 2.5
            || r.top < stageR.top - 2.5
            || r.bottom > stageR.bottom + 2.5
          ) {
            overflows++;
            obIssues.push({
              lang,
              step,
              kind: 'overflow',
              detail: `"${txt.slice(0, 28)}" rect=[${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)}] outside stage=[${Math.round(stageR.left)},${Math.round(stageR.top)},${Math.round(stageR.right)},${Math.round(stageR.bottom)}]`,
            });
          }
        }

        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            if (boxes[i].layer !== boxes[j].layer) continue;
            const a = boxes[i].rect;
            const b = boxes[j].rect;
            const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ix > 3 && iy > 3) {
              overlaps++;
              obIssues.push({
                lang,
                step,
                kind: 'overlap',
                detail: `"${boxes[i].text}" overlaps "${boxes[j].text}" by ${Math.round(ix)}x${Math.round(iy)}px`,
              });
            }
          }
        }

        obSummary.push({ lang, step, textCount: boxes.length, overflows, overlaps });
        if (step === 0) {
          await capture(lang === 'zh' ? 'geo_onboarding_zh.png' : 'geo_onboarding_en.png', 160);
        }
      }

      guide.close();
      await sleep(180);
    }

    app.settings.language = prevLang;
    app.applyLanguageUi();

    const onboardingOk = obSummary.length === 12 && obIssues.length === 0;
    results.invariants.onboardingVectorGeometry = {
      ok: onboardingOk,
      scenesChecked: obSummary.length,
      issueCount: obIssues.length,
      issues: obIssues.slice(0, 20),
      scenes: obSummary,
    };

    results.allPassed = Boolean(topbarOk && pdfFitOk && onboardingOk && uxOk);
  } catch (err) {
    results.error = String(err);
  } finally {
    await bridge.invoke('debug.writeText', {
      path: joinWinPath(verifyDir, 'geometry_invariants_report.json'),
      text: JSON.stringify(results, null, 2),
    });
    await sleep(120);
    await bridge.invoke('window.close');
  }
}

async function verifyMcpTakeover(app: TeXlineAppInstance, verifyDir: string): Promise<void> {
  const results: Record<string, any> = {
    dpi: window.devicePixelRatio,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    checks: {},
    allPassed: false,
  };
  const capture = async (name: string, target: 'editor' | 'pdf' = 'editor', waitMs = 180) => {
    if (waitMs > 0) await sleep(waitMs);
    await bridge.invoke('debug.capturePng', { path: joinWinPath(verifyDir, name), target });
  };
  const isAiDomClean = () => {
    const hasRootAttr = document.documentElement.hasAttribute('data-ai-pilot');
    const capsule = document.getElementById('ai-pilot-capsule');
    const scanLayer = document.getElementById('ai-scan-layer');
    const reticle = document.querySelector('.pdf-ai-reticle');
    const cmAi = document.querySelector('.cm-ai-pilot-gutter, .cm-ai-scope-line, .cm-ai-ghost-caret');
    return !hasRootAttr && !capsule && !scanLayer && !reticle && !cmAi;
  };
  const isAiBtnNeutral = () => {
    const btn = document.getElementById('btn-agent-top');
    if (!btn) return false;
    const cs = getComputedStyle(btn);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-cool').trim().toLowerCase();
    const probe = document.createElement('span');
    probe.style.color = accent || 'rgb(37, 99, 235)';
    document.body.appendChild(probe);
    const accentRgb = getComputedStyle(probe).color;
    probe.remove();
    return btn.dataset.aiState !== 'busy' && cs.color !== accentRgb;
  };
  const pinAnimations = (els: Array<Element | null>, timeMs: number) => {
    const anims: Animation[] = [];
    for (const el of els) {
      if (!el) continue;
      for (const a of el.getAnimations({ subtree: true })) {
        try {
          a.pause();
          a.currentTime = timeMs;
          anims.push(a);
        } catch { /* ignore */ }
      }
    }
    return anims;
  };

  let cfg: Record<string, any> = {};
  try {
    const modeFile = await bridge.invoke<any>('file.read', { path: joinWinPath(verifyDir, 'MCP_TAKEOVER_MODE.json') }).catch(() => null);
    if (modeFile?.content) cfg = JSON.parse(modeFile.content);
  } catch { /* ignore */ }

  try {
    // 0. Deterministic clean studio setup (Light Classic, zh, single-window, compiled PDF on line 137)
    app.settings.language = 'zh';
    app.settings.darkTheme = false;
    app.settings.themePalette = 'light-classic';
    app.settings.reduceMotion = false;
    app.settings.showOutline = false;
    app.applyLanguageUi();
    app.applySettingsToDom();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 60, y: 40, width: 1440, height: 860, maximized: false, animate: false }).catch(() => {});
    await app.setWindowLayoutMode('single', true);
    (app as any).sidebarAutoHiddenBySingle = true;
    (app as any).updateSidebarVisibility?.();
    await sleep(260);

    const compiled = await app.compileCurrentFile(false);
    await sleep(500);
    const embPane = await app.ensureEmbeddedPdfPane();
    const pdfViewer = (embPane as any)?.viewer;
    if (pdfViewer) {
      await pdfViewer.setFitMode('fitContent');
      await sleep(600);
    }

    const syncLine = 137;
    app.editor.jumpToLine(syncLine, false);
    await sleep(180);

    const fwd = app.currentPdfPath
      ? await bridge.invoke<any>('synctex.forward', {
          texPath: app.currentFilePath,
          pdfPath: app.currentPdfPath,
          line: syncLine,
          col: 1,
        }).catch(() => null)
      : null;

    // 1. Idle 0px Delta + Neutral #btn-agent-top
    const idleClean = isAiDomClean();
    const idleBtnNeutral = isAiBtnNeutral();
    await capture('mcp_01_idle.png', 'editor', 160);
    results.checks.idleZeroDelta = {
      ok: Boolean(compiled?.ok && idleClean && idleBtnNeutral),
      compiledOk: Boolean(compiled?.ok),
      idleClean,
      idleBtnNeutral,
    };

    // 2. Cloud Sync 2-Option Right-Click Menu (strictly 2 modes, zero clutter)
    const prevIsDropbox = (app as any).isDropboxDoc;
    const prevWriteBack = (app as any).dropboxWriteBack;
    (app as any).isDropboxDoc = true;
    (app as any).dropboxWriteBack = false;
    const compileBtn = document.getElementById('btn-compile-main');
    compileBtn?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await sleep(180);
    const popover = document.getElementById('popover-engine');
    const syncBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('#popover-engine .menu-item[data-sync-mode]'));
    const popText = popover?.textContent || '';
    const cloudMenuOk = Boolean(
      popover?.classList.contains('visible')
      && syncBtns.length === 2
      && syncBtns.some((b) => b.dataset.syncMode === 'local-only')
      && syncBtns.some((b) => b.dataset.syncMode === 'auto-writeback')
      && popText.includes('本地预览')
      && popText.includes('直接写入云端')
      && !popText.includes('立即发布')
      && !popText.includes('同时写回')
      && !popText.includes('对比上次发布')
      && !popText.includes('取消标记同步目录')
    );
    await capture('mcp_cloud_menu_2opt.png', 'editor', 120);
    popover?.classList.remove('visible');
    (app as any).isDropboxDoc = prevIsDropbox;
    (app as any).dropboxWriteBack = prevWriteBack;
    await sleep(100);
    results.checks.cloudMenuTwoOpt = {
      ok: cloudMenuOk,
      syncModeCount: syncBtns.length,
      modes: syncBtns.map((b) => b.dataset.syncMode),
    };

    // 3. Enable Isolated Native Local-Agent Listener & Run Real --mcp Stdio Probe
    const enableRes = await bridge.invoke<any>('localAgent.setEnabled', { enabled: true, allowAutoWrite: false }).catch(() => null);
    (app as any).localAgentBridge?.syncWorkspaceToNative?.(true);
    await sleep(180);
    const connectedIdleNeutral = isAiBtnNeutral() && isAiDomClean();

    let probeResult: Record<string, any> = { ok: false, status: 'NOT_RUN', skipped: true };
    if (!cfg.skipProbe) {
      await bridge.invoke('debug.writeText', {
        path: joinWinPath(verifyDir, 'MCP_READY.json'),
        text: JSON.stringify({
          ready: true,
          texPath: app.currentFilePath,
          pdfPath: app.currentPdfPath,
          line: syncLine,
          port: enableRes?.port || 0,
        }),
      });
      const deadline = performance.now() + 45000;
      let doneContent = '';
      while (performance.now() < deadline) {
        const doneFile = await bridge.invoke<any>('file.read', { path: joinWinPath(verifyDir, 'MCP_PROBE_DONE.json') }).catch(() => null);
        if (doneFile?.content) {
          doneContent = doneFile.content;
          break;
        }
        await sleep(120);
      }
      if (doneContent) {
        try {
          probeResult = JSON.parse(doneContent);
        } catch (err) {
          probeResult = { ok: false, error: `Invalid MCP_PROBE_DONE.json: ${String(err)}` };
        }
      } else {
        probeResult = { ok: false, error: 'Timed out waiting for MCP_PROBE_DONE.json' };
      }
      await sleep(240);
    }
    const reviewBarHiddenAfterRevert = !document.querySelector('.review-micro-bar:not([hidden])');
    // Dismiss transient toast from live probe before clean visual choreography captures
    document.getElementById('toast')?.classList.remove('show', 'visible');
    results.checks.liveMcpProbe = {
      ok: Boolean(enableRes?.enabled && connectedIdleNeutral && probeResult?.ok && reviewBarHiddenAfterRevert),
      enabled: Boolean(enableRes?.enabled),
      connectedIdleNeutral,
      reviewBarHiddenAfterRevert,
      probe: probeResult,
    };

    // Helper: read controlEpoch passively from localAgent.status (NEVER mutates epoch)
    const getEpoch = async (): Promise<number> => {
      const st = await bridge.invoke<any>('localAgent.status').catch(() => null);
      return typeof st?.controlEpoch === 'number' ? st.controlEpoch : 1;
    };
    const emitActivity = async (activity: Record<string, unknown>) => {
      const res = await bridge.invoke<any>('localAgent.control', { op: 'telemetry', activity }).catch(() => null);
      if (!res?.ok) {
        const hook = (window as any).__texlineVerifyMcp;
        if (hook && typeof hook.emit === 'function') hook.emit(activity);
      }
    };

    // Ensure clean idle after live probe before deterministic visual choreography
    let epoch = await getEpoch();
    const doc = app.editor.view.state.doc;
    const lineObj = doc.line(Math.min(syncLine, doc.lines));
    const caretPos = Math.min(lineObj.to, lineObj.from + 12);

    // 4. Source Pilot Choreography (mcp_02_source_pilot.png)
    await emitActivity({
      reqId: 'verify-src-1',
      operationId: 'verify-op-src',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'editing',
      tool: 'propose_edit',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: syncLine,
      endLine: Math.min(doc.lines, syncLine + 3),
      caretPos,
      summary: 'Refine spectral bound',
    });
    await sleep(160);

    const capsule = document.getElementById('ai-pilot-capsule');
    const scanLayer = document.getElementById('ai-scan-layer');
    const cmGutter = document.querySelector('#editor-host .cm-lineNumbers .cm-ai-pilot-gutter');
    const cmScopeLines = document.querySelectorAll('#editor-host .cm-ai-scope-line');
    const cmGhostCaret = document.querySelector<HTMLElement>('#editor-host .cm-ai-ghost-caret');
    const aiBtn = document.getElementById('btn-agent-top');
    const capsuleText = capsule?.textContent || '';
    const sourcePilotOk = Boolean(
      document.documentElement.dataset.aiPilot === 'editing'
      && capsule && capsule.getBoundingClientRect().height >= 20
      && capsuleText.includes('Antigravity')
      && !/读取结构|定位文稿|修订文稿|编译检查|检视第|核验排版|光学检视|区域检视/.test(capsuleText)
      && !capsuleText.includes('。')
      && capsule.querySelectorAll('.kbd-cap').length === 0
      && scanLayer && getComputedStyle(scanLayer).pointerEvents === 'none'
      && cmGutter
      && cmScopeLines.length >= 1
      && cmGhostCaret && (cmGhostCaret.textContent || '').trim() === ''
      && aiBtn?.dataset.aiState === 'busy'
    );
    const srcAnims = pinAnimations([capsule, scanLayer], 240);
    await capture('mcp_02_source_pilot.png', 'editor', 60);
    for (const a of srcAnims) { try { a.play(); } catch { /* ignore */ } }
    results.checks.sourcePilot = {
      ok: sourcePilotOk,
      rootAttr: document.documentElement.dataset.aiPilot || '',
      capsuleText: capsuleText.trim(),
      hasScanLayer: Boolean(scanLayer),
      hasCmGutter: Boolean(cmGutter),
      scopeLineCount: cmScopeLines.length,
      hasGhostCaret: Boolean(cmGhostCaret),
      ghostCaretHasNoLabel: Boolean(cmGhostCaret && (cmGhostCaret.textContent || '').trim() === ''),
      aiBtnState: aiBtn?.dataset.aiState || '',
    };

    // 5. PDF Optical Reticle + "The Paper Answers" Inverse Beam (mcp_03_pdf_reticle.png)
    const eqFwd = app.currentPdfPath
      ? await bridge.invoke<any>('synctex.forward', {
          texPath: app.currentFilePath,
          pdfPath: app.currentPdfPath,
          line: 139,
          col: 1,
        }).catch(() => null)
      : null;
    const pdfTarget = eqFwd?.ok ? eqFwd : fwd;
    const pdfPage = Number(pdfTarget?.page || 1);
    const pdfX = Number(pdfTarget?.x || 72);
    const pdfY = Number(pdfTarget?.y || 240);
    const pdfW = Math.max(120, Number(pdfTarget?.w || 320));
    const pdfH = Math.max(18, Number(pdfTarget?.h || 24));
    await emitActivity({
      reqId: 'verify-pdf-1',
      operationId: 'verify-op-pdf',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'inspecting_pdf',
      tool: 'inspect_pdf_region',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: 139,
      pdf: {
        action: 'inspect',
        page: pdfPage,
        x: pdfX,
        y: pdfY,
        w: pdfW,
        h: pdfH,
        cropYFrac: 0.22,
        cropHFrac: 0.28,
        scroll: false,
      },
    });
    await sleep(160);
    // Follow with "The Paper Answers" inverse filament to source line 139
    await emitActivity({
      reqId: 'verify-ans-1',
      operationId: 'verify-op-ans',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'verifying',
      tool: 'trace_impact',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: 139,
      pdf: {
        action: 'answer',
        page: pdfPage,
        x: pdfX,
        y: pdfY,
        w: pdfW,
        h: pdfH,
        cropYFrac: 0.22,
        cropHFrac: 0.28,
        scroll: false,
      },
    });
    await sleep(80);

    const reticle = document.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-ai-reticle');
    const corners = reticle ? reticle.querySelectorAll('.pdf-ai-reticle-corner') : [];
    const filament = reticle?.querySelector<HTMLElement>('.pdf-ai-reticle-filament');
    const sweep = reticle?.querySelector<HTMLElement>('.pdf-ai-reticle-sweep');
    const ticks = document.querySelectorAll('#emb-pdf-scroll .pdf-ai-reticle-tick');
    const embBadge = document.getElementById('emb-lt-badge');
    const reticleCs = reticle ? getComputedStyle(reticle) : null;
    const reticleText = (reticle?.textContent || '').trim();
    const borderless = Boolean(reticleCs && parseFloat(reticleCs.borderTopWidth || '0') === 0 && parseFloat(reticleCs.borderLeftWidth || '0') === 0);
    const embBadgeHidden = !embBadge || !embBadge.classList.contains('is-ai-pilot');
    const pdfReticleOk = Boolean(
      reticle
      && corners.length === 0
      && ticks.length === 0
      && borderless
      && reticleText === ''
      && reticleCs?.pointerEvents === 'none'
      && filament
      && sweep
      && embBadgeHidden
    );
    const pdfAnims = pinAnimations([reticle, ...Array.from(document.querySelectorAll('.sync-optics'))], 160);
    await capture('mcp_03_pdf_reticle.png', 'editor', 60);
    for (const a of pdfAnims) { try { a.play(); } catch { /* ignore */ } }
    results.checks.pdfReticle = {
      ok: pdfReticleOk,
      hasReticle: Boolean(reticle),
      borderless,
      zeroCorners: corners.length === 0,
      zeroTicks: ticks.length === 0,
      wordlessReticle: reticleText === '',
      hasFilament: Boolean(filament),
      hasSweep: Boolean(sweep),
      embBadgeWordless: embBadgeHidden,
    };

    // 6. Dark Obsidian Pilot Theme Contrast (mcp_04_obsidian_pilot.png)
    const prevExt = { ...(app.settings.enabledExtensions || {}) };
    app.settings.enabledExtensions = { ...prevExt, appearanceThemes: true };
    app.settings.themePalette = 'dark-obsidian';
    app.settings.darkTheme = true;
    applyAppearanceToDocument(app.settings, document.getElementById('shell'));
    await emitActivity({
      reqId: 'verify-dark-1',
      operationId: 'verify-op-dark',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'editing',
      tool: 'propose_edit',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: syncLine,
      endLine: Math.min(doc.lines, syncLine + 3),
      caretPos,
      pdf: {
        action: 'inspect',
        page: pdfPage,
        x: pdfX,
        y: pdfY,
        w: pdfW,
        h: pdfH,
        cropYFrac: 0.22,
        cropHFrac: 0.28,
        scroll: false,
      },
    });
    await sleep(240);
    const darkPilotOk = Boolean(
      document.documentElement.classList.contains('theme-dark')
      && document.getElementById('ai-pilot-capsule')
      && document.querySelector('#emb-pdf-scroll .pdf-ai-reticle')
    );
    await capture('mcp_04_obsidian_pilot.png', 'editor', 80);
    results.checks.darkObsidianPilot = { ok: darkPilotOk };

    // Restore Light Classic
    app.settings.enabledExtensions = prevExt;
    app.settings.themePalette = 'light-classic';
    app.settings.darkTheme = false;
    applyAppearanceToDocument(app.settings, document.getElementById('shell'));
    await sleep(160);

    // 7. Reduced Motion (Curator #61: static capsule/filament only, zero moving layers) & Focus Mode (F11: 100% hidden)
    const hiddenOrGone = (el: Element | null) => !el || getComputedStyle(el).display === 'none';
    document.documentElement.classList.add('reduce-motion');
    await emitActivity({
      reqId: 'verify-rm-1',
      operationId: 'verify-op-rm',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'editing',
      tool: 'inspect_pdf_region',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: syncLine,
      pdf: {
        action: 'capture',
        page: pdfPage,
        x: pdfX,
        y: pdfY,
        w: pdfW,
        h: pdfH,
        scroll: false,
      },
    });
    await sleep(140);
    const rmCapsule = document.getElementById('ai-pilot-capsule');
    const rmReticle = document.querySelector<HTMLElement>('#emb-pdf-scroll .pdf-ai-reticle');
    const rmFilament = rmReticle?.querySelector<HTMLElement>('.pdf-ai-reticle-filament') || null;
    const rmNoScanLayer = hiddenOrGone(document.getElementById('ai-scan-layer'));
    const rmNoSweep = hiddenOrGone(document.querySelector('#emb-pdf-scroll .pdf-ai-reticle-sweep'));
    const rmNoCaptureSlit = hiddenOrGone(document.querySelector('#emb-pdf-scroll .pdf-ai-capture-slit'));
    const rmStaticCapsuleOk = Boolean(rmCapsule && getComputedStyle(rmCapsule).display !== 'none' && getComputedStyle(rmCapsule).animationName === 'none');
    const rmStaticReticleOk = Boolean(rmReticle && rmFilament && getComputedStyle(rmReticle).animationName === 'none' && getComputedStyle(rmFilament).animationName === 'none');
    const reducedMotionOk = Boolean(rmNoScanLayer && rmNoSweep && rmNoCaptureSlit && rmStaticCapsuleOk && rmStaticReticleOk);
    document.documentElement.classList.remove('reduce-motion');

    app.setFocusMode(true);
    app.setFocusBarVisible(false);
    await sleep(160);
    await emitActivity({
      reqId: 'verify-focus-1',
      operationId: 'verify-op-focus',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'editing',
      tool: 'propose_edit',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: syncLine,
    });
    await sleep(140);
    const focusHiddenOk = Boolean(
      hiddenOrGone(document.getElementById('ai-pilot-capsule'))
      && hiddenOrGone(document.getElementById('ai-scan-layer'))
      && hiddenOrGone(document.querySelector('.pdf-ai-reticle'))
    );
    const focusSuppressedOk = Boolean(reducedMotionOk && focusHiddenOk);
    await capture('mcp_05_focus_suppressed.png', 'editor', 100);
    app.setFocusMode(false);
    await sleep(180);
    results.checks.focusAndReducedMotion = {
      ok: focusSuppressedOk,
      reducedMotionOk,
      rmNoScanLayer,
      rmNoSweep,
      rmNoCaptureSlit,
      rmStaticCapsuleOk,
      rmStaticReticleOk,
      focusHiddenOk,
    };

    // 8. Instant Esc Human Takeover -> 0px Idle Dissolve (mcp_06_yielded_idle.png)
    epoch = await getEpoch();
    await emitActivity({
      reqId: 'verify-yield-1',
      operationId: 'verify-op-yield',
      controlEpoch: epoch,
      stage: 'progress',
      phase: 'editing',
      tool: 'propose_edit',
      client: { name: 'Antigravity', version: '1.0.0', transport: 'mcp' },
      file: app.currentFilePath,
      line: syncLine,
      caretPos,
      pdf: {
        action: 'inspect',
        page: pdfPage,
        x: pdfX,
        y: pdfY,
        w: pdfW,
        h: pdfH,
        scroll: false,
      },
    });
    await sleep(160);
    const activeBeforeEsc = Boolean(document.getElementById('ai-pilot-capsule'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await sleep(180);
    const epochAfterEsc = await getEpoch();
    const cleanAfterEsc = isAiDomClean();
    const btnNeutralAfterEsc = isAiBtnNeutral();
    await capture('mcp_06_yielded_idle.png', 'editor', 100);
    results.checks.escYieldToIdle = {
      ok: Boolean(activeBeforeEsc && cleanAfterEsc && btnNeutralAfterEsc && epochAfterEsc > epoch),
      activeBeforeEsc,
      cleanAfterEsc,
      btnNeutralAfterEsc,
      epochBefore: epoch,
      epochAfter: epochAfterEsc,
    };

    results.allPassed = Object.values(results.checks).every((c: any) => Boolean(c?.ok));
  } catch (err) {
    results.error = String(err);
  } finally {
    await bridge.invoke<any>('localAgent.setEnabled', { enabled: false }).catch(() => {});
    await bridge.invoke('debug.writeText', {
      path: joinWinPath(verifyDir, 'mcp_takeover_report.json'),
      text: JSON.stringify(results, null, 2),
    });
    await sleep(120);
    await bridge.invoke('window.close');
  }
}
