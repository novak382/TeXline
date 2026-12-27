// Loaded only by the native verification entry point on a private desktop.
import { EditorView } from '@codemirror/view';
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';
import type { PdfViewerController } from './pdf/pdfViewer';

interface Conditions {
  lines: number;
  chapters: number;
  pages: number;
  cycles: number;
  durationMs: number;
  restMs: number;
  settleMs: number;
  emptyAfter?: boolean;
  writes: number;
  edits: number;
  jumps: number;
  diagnostics?: boolean;
}

const sleep = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const now = () => performance.now();
function requireCheck(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
async function until(check: () => boolean, message: string, timeout = 15000) {
  const end = now() + timeout;
  while (!check()) {
    requireCheck(now() < end, message);
    await sleep(20);
  }
}

function percentiles(samples: number[]) {
  const count = samples.length;
  samples.sort((a, b) => a - b);
  const rank = (q: number) => Number(samples[Math.ceil(count * q) - 1].toFixed(3));
  return { count, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: rank(1) };
}

export async function verifyPerformance(app: TeXlineAppInstance, dir: string, cfg: Conditions): Promise<void> {
  const started = now();
  const path = (file: string) => dir.replace(/[\\/]+$/, '') + '\\' + file;
  const same = (file: string) => app.currentFilePath.toLowerCase() === path(file).toLowerCase();
  const ed = app.editor;
  const write = (name: string, data: object) =>
    bridge.invoke('debug.writeText', { path: path(name), text: JSON.stringify(data) });
  const series: Record<string, number[]> = {};
  const elapsed = (label: string, begin: number) => (series[label] ??= []).push(now() - begin);
  const errors: string[] = [];
  const addError = (e: unknown) => { if (errors.length < 16) errors.push(String(e).slice(0, 500)); };
  const error = (e: ErrorEvent) => addError(e.message);
  const rejected = (e: PromiseRejectionEvent) => addError(e.reason);
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejected);
  let completed = 0, stage = 'starting';
  const details: Record<string, unknown> = {};
  let observe: ReturnType<typeof import('./verifyScheduledWork').observeScheduledWork> | undefined;
  let restoreIndex: (() => void) | undefined;
  let peakCanvas = 0;
  const signal = (phase: string) => {
    stage = phase;
    const cycle = Math.min(completed + 1, cfg.cycles);
    return write(`phase-${cycle}-${phase}.json`, { phase, cycle });
  };
  const open = async (file: string, metric: string) => {
    const start = now();
    requireCheck(await app.openFileByPath(path(file)) && same(file), 'Open failed ' + file);
    elapsed(metric, start);
  };
  const close = async () => {
    const t = now();
    requireCheck(await app.closeBuffer(), 'Could not close tab');
    elapsed('closeTab', t);
  };
  try {
    requireCheck(same('seed.tex') && ed.getText().startsWith('% TeXline benchmark'), 'Wrong fixture');
    requireCheck([cfg.lines, cfg.chapters, cfg.pages, cfg.cycles, cfg.writes, cfg.edits, cfg.jumps]
      .every(value => Number.isSafeInteger(value) && value > 0) && cfg.cycles <= 1000 &&
      Number.isSafeInteger(cfg.restMs) && cfg.restMs >= 500 && cfg.restMs <= 600000 &&
      Number.isSafeInteger(cfg.settleMs) && cfg.settleMs >= 2500 && cfg.settleMs <= 600000 &&
      Number.isSafeInteger(cfg.durationMs) && cfg.durationMs >= 0 && cfg.durationMs <= 86400000, 'Invalid scenario');
    await app.enableStageVerification();
    const { timelineStore } = await import('./features/collaboration/timelineStore');
    const history = app as unknown as { historyTail: Promise<void> };
    app.settings.autoCompileMode = 'manual';
    await app.setWindowLayoutMode('single', true);
    const pane = await app.ensureEmbeddedPdfPane();
    const viewer = (pane as unknown as { viewer: PdfViewerController }).viewer;
    const resources = viewer as unknown as {
      doc: unknown; pageCache: Map<unknown, unknown>; findTextCache: Map<unknown, unknown>;
    };
    const cleanup: object[] = [];
    details.cleanup = cleanup;
    if (cfg.diagnostics) {
      observe = (await import('./verifyScheduledWork')).observeScheduledWork();
      const refresh = app.refreshArticleAndSymbols;
      app.refreshArticleAndSymbols = async () => {
        const label = same('paper.tex') ? 'articleBook' : same('draft.tex') ? 'articleDraft' : '';
        const t = now();
        await refresh.call(app);
        if (label) elapsed(label, t);
      };
      restoreIndex = () => { app.refreshArticleAndSymbols = refresh; };
      details.scheduledWork = [];
    }
    const sentinel = app.activeBufferId;
    const clean = (blank = false) => (blank ? !app.currentFilePath && !ed.getDocLength() :
      same('seed.tex') && app.activeBufferId === sentinel) && app.openBuffers.length === 1 &&
      !ed.isDirty() && !viewer.getNumPages() && !viewer.getPerfStats().activeCanvases &&
      !resources.doc && !resources.pageCache.size && !resources.findTextCache.size;
    const record = () => {
      const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      cleanup.push({ phase: stage, cycle: Math.min(completed + 1, cfg.cycles),
        activeCanvases: viewer.getPerfStats().activeCanvases, cachedPages: resources.pageCache.size,
        cachedText: resources.findTextCache.size, jsHeapMiB: mem ? +(mem.usedJSHeapSize / 2**20).toFixed(2) : null });
      if (observe) {
        const pending = viewer as unknown as { hydratePromise?: Promise<void>; loupeTask?: unknown };
        (details.scheduledWork as object[]).push({
          phase: stage, cycle: Math.min(completed + 1, cfg.cycles), ...observe.snapshot(),
          pdfHydration: !!pending.hydratePromise, pdfLoupe: !!pending.loupeTask, compiling: app.isCompiling,
        });
      }
    };
    await signal('baseline');
    await sleep(1500);
    record();
    const begin = now();
    let resumeLine = 0;
    for (; completed < cfg.cycles; ++completed) {
      await signal('book');
      await open('paper.tex', 'openBook');
      const book = app.activeBufferId;
      const sections = app.articleStruct?.sections.filter(s => !s.isPreamble) ?? [];
      if (sections.length !== cfg.chapters || sections.some((s, i) => s.title !== 'Chapter ' + (i + 1))) {
        addError(`Cycle ${completed + 1} index incomplete or out of order (${sections.length}/${cfg.chapters})`);
      }
      if (cfg.diagnostics) {
        for (const metric of ['paperMapFirstRequest', 'paperMapRepeatRequest']) {
          const t = now(), graph = await app.getPaperGraph();
          elapsed(metric, t);
          const chapters = graph.nodes.filter(node => node.kind === 'section');
          requireCheck(!graph.truncated && chapters.length === cfg.chapters &&
            chapters.every((chapter, i) => chapter.title === 'Chapter ' + (i + 1) &&
              chapter.filePath.endsWith('leaf' + String(i + 1).padStart(3, '0') + '.tex')),
            'Incorrect Paper Map chapter count, order or file');
        }
      }
      if (!completed) {
        details.visitedFiles = app.articleStruct?.files.length ?? 0;
        details.indexedSections = sections.length;
        await open('agent.tex', 'openAgent');
        const agent = app.activeBufferId;
        await app.switchToBuffer(book);
        await signal('compiling');
        const t = now();
        const building = app.compileCurrentFile(false, 'pdflatex');
        await app.switchToBuffer(agent);
        requireCheck(same('agent.tex') && app.isCompiling, 'No overlapping switch and compile');
        const input = ed.view.contentDOM;
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        // The driver changes the file from another process. Wait for the real
        // directory watcher instead of calling application internals to sync.
        await signal('compose');
        const pending = app as unknown as { pendingExternalRecheck: boolean; dirtyExtState: unknown };
        await until(() => pending.pendingExternalRecheck, 'No external notification during composition');
        requireCheck(ed.getText() === 'agent 0/0\n', 'Composition overwritten');
        ed.view.dispatch({ changes: { from: 0, insert: '中文' }, userEvent: 'input.type.compose' });
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }));
        await until(() => !!pending.dirtyExtState, 'No conflict after composition');
        const result = await building;
        elapsed('compileAndSwitch', t);
        requireCheck(result?.ok && result.pdfPath, 'Build failed ' + result?.log?.slice(-240));
        details.compileMs = result.durationMs;
        details.engine = result.engine;
        details.passes = result.passes;
        requireCheck(same('agent.tex') && !app.currentPdfPath && ed.isDirty() &&
          ed.getText() === '中文agent 0/0\n', 'Cross-tab edit lost');
        const read = await bridge.invoke('file.read', { path: path('agent.tex') });
        requireCheck(read.content === 'agent 0/1\n', 'Conflict silently wrote back');
        // The synthetic, deliberately dirty composition tab is discarded only in verify mode.
        await close();
        requireCheck(app.activeBufferId === book && same('paper.tex'), 'Compile changed tab identity');
      }
      await signal('pdf');
      await until(() => viewer.getNumPages() === cfg.pages, 'Wrong PDF page count', 30000);
      details.pdfPages = viewer.getNumPages();
      if (!completed) {
        const t = now();
        const hit = await viewer.findText('PaperEndMarker');
        elapsed('searchAllPages', t);
        requireCheck(hit.matches === 1 && hit.currentPage === cfg.pages, 'Missing last chapter');
        viewer.clearFindHighlights();
      }
      for (let i = 0; i < cfg.jumps; ++i) {
        const page = i === 0 ? 1 : i === 1 ? cfg.pages : (i * 173 + completed * 41) % cfg.pages + 1;
        const t = now();
        viewer.goToPage(page, true);
        await viewer.ensureVisibleWindowHydrated();
        await until(() => viewer.getCurrentPageNumber() === page && !!viewer.getPageMeta(page)?.hydrated,
          'Cannot reach page ' + page);
        await frame();
        elapsed('pdfJumpToFrame', t);
        const stats = viewer.getPerfStats();
        peakCanvas = Math.max(peakCanvas, stats.activeCanvases);
        requireCheck(stats.activeCanvases > 0 && stats.activeCanvases <= stats.maxHydratedCap, 'Canvas budget exceeded');
        if (cfg.diagnostics) {
          details.canvasCap = stats.maxHydratedCap;
          const rect = viewer.getPageMeta(page)!.wrap.getBoundingClientRect();
          const probe = document.createElement('canvas');
          try {
            const start = now();
            const result = await viewer.renderVectorLoupe(rect.left + rect.width / 2, rect.top + rect.height / 2, probe);
            elapsed('vectorLoupe', start);
            requireCheck(result.ok && result.pageNum === page && probe.width > 0 && probe.height > 0 &&
              probe.getContext('2d')?.getImageData(0, 0, 1, 1).data[3] === 255, 'Vector loupe did not render page ' + page);
          } finally { probe.width = probe.height = 0; }
          const cap = (viewer.constructor as unknown as { MAX_PAGE_CACHE: number }).MAX_PAGE_CACHE;
          requireCheck(resources.pageCache.size <= cap, 'PDF proxy cache budget exceeded');
          details.pageCacheCap = cap;
          details.peakCachedPages = Math.max(Number(details.peakCachedPages ?? 0), resources.pageCache.size);
          details.peakCachedText = Math.max(Number(details.peakCachedText ?? 0), resources.findTextCache.size);
        }
      }
      if (cfg.diagnostics && !completed) {
        const page = viewer.getCurrentPageNumber(), start = now();
        await signal('minimize');
        await bridge.invoke('window.minimize');
        while (true) {
          const result = await bridge.invoke('file.read', { path: path('restored.json') }).catch(() => null);
          if (result?.content && JSON.parse(result.content).restored) break;
          requireCheck(now() - start < 25000, 'No hidden window restore notification');
          await sleep(100);
        }
        await frame();
        await viewer.ensureVisibleWindowHydrated();
        await until(() => viewer.getCurrentPageNumber() === page && !!viewer.getPageMeta(page)?.hydrated,
          'Lost page when restoring hidden host');
        requireCheck(same('paper.tex') && app.activeBufferId === book && !ed.isDirty(), 'Lost active document');
        details.minimizeRestoreMs = Math.round(now() - start);
      }
      const canvases = Array.from({ length: cfg.pages }, (_, i) => viewer.getPageMeta(i + 1)?.canvas);
      await close();
      requireCheck(canvases.every(canvas => canvas && !canvas.width && !canvas.height), 'Retained canvas storage');
      canvases.length = 0;
      requireCheck(clean(), 'Book did not release its pages or tabs');
      await open('agent.tex', 'openAgent');
      const revision = 'agent ' + (completed + 1) + '/' + cfg.writes + '\n';
      const t = now();
      await signal('burst');
      await until(() => ed.getText() === revision && !ed.isDirty(), 'External writes did not converge');
      elapsed('externalBurst', t);
      await history.historyTail;
      const agentPath = path('agent.tex');
      const latest = await timelineStore.latest(agentPath);
      requireCheck(latest?.source === 'external' && await timelineStore.read(agentPath, latest.id) === revision,
        'Timeline lost external revision');
      if (cfg.diagnostics) {
        const versions = await timelineStore.list(agentPath);
        requireCheck(versions.length >= 2 && versions.length <= 64, 'Unexpected version count');
        for (let i = 0; i < 10; ++i) {
          const entry = versions[i % 2 ? versions.length - 1 : 0];
          const t = now(), source = await timelineStore.read(agentPath, entry.id);
          elapsed('readTimeline', t);
          requireCheck(source && /^agent \d+\/\d+\n$/.test(source) &&
            (i % 2 ? source !== revision : source === revision), 'Wrong oldest or latest file revision');
        }
        requireCheck(same('agent.tex') && ed.getText() === revision && !ed.isDirty(), 'History read changed draft');
      }
      details.verifiedRevisions = completed + 1;
      await close();
      await signal('manuscript');
      await open('draft.tex', 'openDraft');
      requireCheck(ed.getLineCount() === cfg.lines, 'Wrong manuscript size');
      if (resumeLine) requireCheck(ed.getCurrentLineCol().line === resumeLine, 'Lost manuscript cursor');
      details.verifiedResumes = completed;
      const view = ed.view;
      const finish = begin + cfg.durationMs * (completed + 1) / cfg.cycles;
      // A sustained run alternates insertion and deletion so that document
      // growth cannot masquerade as a leak. Each pair must restore the text.
      let pairs = 0;
      do {
        const pos = view.state.doc.line(2 + ((pairs * 1009 + completed * 8191) % (cfg.lines - 3))).from;
        const t0 = now();
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
        await frame();
        elapsed('scrollToFrame', t0);
        for (let offset = 0; offset < 2; ++offset) {
          const tag = offset ? 'type' : 'typeAfterJump';
          const from = pos + offset;
          const t1 = now();
          view.dispatch({ changes: { from, insert: offset ? '稿' : '改' },
            selection: { anchor: from + 1 }, userEvent: 'input.type' });
          elapsed(tag + 'Dispatch', t1);
          await frame();
          elapsed(tag + 'ToFrame', t1);
        }
        requireCheck(view.state.sliceDoc(pos, pos + 2) === '改稿', 'Keystroke lost');
        const t2 = now();
        view.dispatch({ changes: { from: pos, to: pos + 2 }, selection: { anchor: pos }, userEvent: 'delete.backward' });
        elapsed('deleteDispatch', t2);
        if (cfg.durationMs) await sleep(240);
      } while (++pairs < cfg.edits || now() < finish);
      requireCheck(!ed.isDirty(), 'Draft differs after inverse edits');
      if (cfg.diagnostics && cfg.lines >= 100000 && completed === 0) {
        const { forceParsing } = await import('@codemirror/language');
        await sleep(250);
        forceParsing(view, view.viewport.to, 2000);
        await frame();
        const line = view.state.doc.lineAt(view.state.selection.main.head);
        const target = line.text.indexOf('$A=Q');
        requireCheck(target >= 0, 'Missing formula in synthesis fixture');
        const dom = view.domAtPos(line.from + target + 1).node;
        const lineEl = (dom instanceof Element ? dom : dom.parentElement)?.closest('.cm-line');
        const delim = lineEl?.querySelector('.tl-tok-delim');
        requireCheck(lineEl && delim && lineEl.querySelector('.tl-tok-mathvar') &&
          lineEl.querySelector('.tl-tok-macro') && lineEl.querySelector('.tl-tok-scaffold'),
          'Missing visible syntax classes after last long jump');
        const theme = view.dom.style;
        const previous = theme.getPropertyValue('--tex-delimiter');
        try {
          theme.setProperty('--tex-delimiter', '#943658');
          requireCheck(getComputedStyle(delim).color === 'rgb(148, 54, 88)', 'Delimiter CSS token lost');
        } finally {
          if (previous) theme.setProperty('--tex-delimiter', previous);
          else theme.removeProperty('--tex-delimiter');
        }
        details.visibleSyntax = { line: line.number, classes: Array.from(lineEl.querySelectorAll('[class*="tl-tok-"]'),
          el => [el.className, el.textContent]) };
        await bridge.invoke('debug.capturePng', { path: path('syntax.png'), target: 'editor' });
      }
      await history.historyTail;
      requireCheck((await timelineStore.list(path('draft.tex'))).length === 1, 'Lost or duplicated draft history');
      resumeLine = ed.getCurrentLineCol().line;
      await app.captureWorkspaceStateNow(true);
      await close();
      requireCheck(clean(), 'Unexpected state after closing draft');
      await signal('rest');
      await sleep(cfg.restMs);
      record();
      requireCheck(clean(), 'Delayed PDF resource after close');
    }
    details.runMs = Math.round(now() - begin);
    if (cfg.emptyAfter) {
      await close();
      requireCheck(clean(true), 'Final document still open');
    }
    if (cfg.settleMs > 2500) {
      await signal('settling');
      await sleep(cfg.settleMs - 2500);
    }
    await signal('released');
    await sleep(2500);
    record();
    requireCheck(clean(cfg.emptyAfter), 'Stale state after idle');
  } catch (e) {
    addError(stage + ' ' + String(e));
  } finally {
    observe?.release();
    restoreIndex?.();
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejected);
    // Capture temporal order before percentile sorting. Keep the benchmark
    // metrics unchanged so earlier shipping builds retain a valid comparison.
    details.startup = Object.fromEntries(Object.entries(series)
      .filter(([, values]) => values.length > 1)
      .map(([name, values]) => [name, { first: +values[0].toFixed(3), rest: percentiles(values.slice(1)) }]));
    const latencyMs = Object.fromEntries(Object.entries(series).map(([name, values]) => [name, percentiles(values)]));
    try {
      await write('performance-window.json', {
        completed, stage, errors, details, elapsedMs: Math.round(now() - started), peakCanvas, latencyMs,
        viewport: [window.innerWidth, window.innerHeight, window.devicePixelRatio],
      });
    } finally { await bridge.invoke('window.close'); }
  }
}
