// Hidden-desktop verification only. The editor and both auxiliary windows are
// real WebView2 surfaces in the same isolated test process.
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';
import type { Companion } from './features/paperMap/companion';

type Target = 'editor' | 'pdf' | 'map';
type Box = { x: number; y: number; width: number; height: number; open: boolean };
const query = (selector: string) => document.querySelector<HTMLElement>(selector);
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const action = (name: string) => '[data-pm-action="' + name + '"]';
const bounds = (target: Target) => bridge.invoke('window.getBounds', { target });
const resize = (target: Target, width: number, height: number) => bridge.invoke('window.setBounds',
  { target, width, height, x: 40, y: 40, maximized: false, animate: false });
const selected = '.pm-node[aria-current=true]';

function tiled(boxes: Box[]) {
  return boxes.every((a, i) => a.open && a.width > 0 && a.height > 0 && boxes.every((b, j) => i === j ||
    Math.min(a.x + a.width, b.x + b.width) <= Math.max(a.x, b.x) + 1 ||
    Math.min(a.y + a.height, b.y + b.height) <= Math.max(a.y, b.y) + 1));
}

async function until(ready: () => unknown, reason: string, ms = 9300) {
  const end = performance.now() + ms;
  while (!await ready()) {
    if (performance.now() >= end) throw Error('Timeout ' + reason);
    await sleep(60);
  }
}

export async function verifyMapCompanion(app: TeXlineAppInstance, dir: string): Promise<void> {
  const folder = dir.replace(/[\\/]+$/, '') + '\\';
  const checks: Record<string, boolean> = {}, errors: string[] = [], details: Record<string, unknown> = {};
  const check = (name: string, ok: unknown) => {
    checks[name] = !!ok;
    if (!ok) errors.push(name);
  };
  const save = (name: string, data: object = {}) => bridge.invoke('debug.writeText', {
    path: folder + name + '.json', text: JSON.stringify(data),
  });
  const capture = (name: string, target: Target = 'editor') =>
    bridge.invoke('debug.capturePng', { target, path: folder + name + '.png' });
  const error = (e: ErrorEvent) => errors.push(e.message);
  const rejected = (e: PromiseRejectionEvent) => errors.push(String(e.reason));
  const host = app as unknown as { mapCompanion?: Companion; lastReportedPdfState: {
    open: boolean; pdfPath: string; page: number; totalPages: number } };
  const pdfReports: unknown[] = [];
  const offState = bridge.on('pdf.stateChanged', st => { if (pdfReports.length < 8) pdfReports.push(st); });
  const peer = () => host.mapCompanion;
  const state = () => peer()?.state;
  const probe = async (selector: string) => {
    if (!await peer()?.probe(selector)) throw Error('Map probe rejected ' + selector);
  };
  const click = (name: string) => {
    const button = query(action(name));
    if (!button || !button.getClientRects().length) throw Error('Missing action ' + name);
    button.click();
  };
  const ed = app.editor, original = ed.getText();
  const line = () => ed.getCurrentLineCol().line;
  const triple = async () => Promise.all([bounds('editor'), bounds('pdf'), bounds('map')]);
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejected);
  try {
    if (!app.currentFilePath.toLowerCase().endsWith('\\spectral.tex') || !original.includes('thm:weyl'))
      throw Error('Expected the isolated spectral fixture');
    app.settings.autoCompileMode = 'manual';
    app.settings.reduceMotion = false;
    app.settings.language = 'en';
    app.applyLanguageUi();
    app.applySettingsToDom();
    await resize('editor', 1660, 1040);
    if (app.settings.showOutline) app.toggleSidebar();
    await app.setWindowLayoutMode('single', false);
    const result = await app.compileCurrentFile(false, 'pdflatex');
    if (!result?.ok || !app.currentPdfPath) throw Error('Could not compile fixture');
    await until(() => app.embeddedPdf?.getCurrentViewSummary().totalPages, 'embedded PDF', 18000);
    const graph = await app.getPaperGraph();
    const theorem = graph.nodes.find(n => n.label === 'thm:weyl');
    const definition = graph.nodes.find(n => n.label === 'def:matrix');
    if (!theorem || theorem.startLine !== 137 || !definition) throw Error('Unexpected fixture graph');
    ed.jumpToLine(137);
    await save('baseline');
    await sleep(980);
    check('embedded', app.settings.windowLayoutMode === 'single' && line() === 137 && !peer());
    await capture('single-editor');
    await save('functional');
    await app.openPaperMap(theorem.id, 'relations');
    await sleep(650);
    const focus = query(selected);
    if (!focus) throw Error('No in-editor map');
    check('plainCanvas', getComputedStyle(query('.pm-panel')!).backgroundImage === 'none');
    check('depthNames', !query('.pm-dock') && document.querySelectorAll('[data-pm-depth]').length === 3);
    check('selected', focus.dataset.pmNode === theorem.id);
    await capture('single-map');
    const hovered = query('.pm-node:not([aria-current=true])')!;
    hovered.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await sleep(280);
    check('trace', hovered.matches('.pm-linked') && query('.pm-tracing path.pm-traced'));
    await capture('single-trace');
    hovered.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
    check('traceReleased', !query('.pm-tracing, .pm-traced'));
    focus.focus();
    focus.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    await sleep(340);
    check('menu', query('.pm-actions [data-pm-menu=copy]') && query('.pm-actions [data-pm-menu=pdf]'));
    await capture('single-menu');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    check('escapeMenu', !query('.pm-actions') && document.activeElement === focus && focus.isConnected);
    const glass = query('canvas.pm-lens') as HTMLCanvasElement;
    const evidence = query('.pm-evidence title');
    check('relationEvidence', evidence?.textContent?.includes('spectral.tex'));
    hovered.click();
    const newGlass = query('canvas.pm-lens') as HTMLCanvasElement;
    check('singleLens', document.querySelectorAll('.pm-lens').length === 1 &&
      !!newGlass && (newGlass === glass || !glass.width) && query(selected)?.dataset.pmNode === hovered.dataset.pmNode);
    check('glide', !!query('.pm-surface')?.getAnimations().length || matchMedia('(prefers-reduced-motion: reduce)').matches);
    await sleep(430);
    const back = [...document.querySelectorAll<HTMLElement>('.pm-node')].find(n => n.dataset.pmNode === theorem.id);
    back?.click();
    await sleep(430);
    check('glideReturn', query(selected)?.dataset.pmNode === theorem.id && !query('.pm-in-flight'));
    click('search');
    const input = query('.pm-input') as HTMLInputElement;
    input.value = 'spectral.tex';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const firstResult = () => query('.pm-results button')?.title;
    const firstTitle = firstResult();
    const press = (key: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    press('PageDown');
    const nextTitle = firstResult();
    const pageSize = document.querySelectorAll('.pm-results button').length;
    press('PageUp');
    check('searchPages', firstTitle && nextTitle && firstTitle !== nextTitle && firstResult() === firstTitle && pageSize <= 9);
    press('Escape');
    click('detach');
    await until(() => state()?.id === theorem.id && !query('.paper-map'), 'detached map', 20000);
    await sleep(680);
    check('detached', state()?.level === 'relations' && (await bounds('map')).open);
    check('embeddedKept', app.embeddedPdf?.getCurrentViewSummary().totalPages && !query('#editor-host[inert]'));
    await capture('detached-map', 'map');
    await capture('detached-editor');

    await probe(action('pin'));
    await until(() => state()?.pinned, 'pin');
    ed.jumpToLine(definition.startLine);
    await sleep(480);
    check('pin', line() === definition.startLine && state()?.pinned && state()?.id === theorem.id);
    await capture('detached-pin', 'map');
    await probe(action('source'));
    await until(() => line() === 137, 'map to editor');
    check('source', state()?.pinned && state()?.id === theorem.id);
    await probe(action('pin'));
    await until(() => !state()?.pinned && state()?.id === theorem.id, 'unpin');
    ed.jumpToLine(definition.startLine);
    await until(() => state()?.id === definition.id, 'follow definition');
    check('follow', !state()?.pinned);
    await sleep(410);
    await capture('detached-follow', 'map');
    ed.jumpToLine(137);
    await until(() => state()?.id === theorem.id, 'follow back');
    check('return', state()?.id === theorem.id);

    async function syncPdf(name: string) {
      const sync = app.triggerForwardSync;
      let linked: boolean | undefined;
      app.triggerForwardSync = async opts => {
        const ok = await sync.call(app, opts);
        linked = !!ok && opts?.line === 137 && opts.texPath === theorem!.filePath;
        return ok;
      };
      try {
        await probe(action('pdf'));
        await until(() => linked !== undefined, name + ' SyncTeX', 15000);
        check(name, linked && state()?.id === theorem!.id);
      } finally { app.triggerForwardSync = sync; }
    }
    await syncPdf('embeddedSync');
    await sleep(780);
    await capture('detached-linked');
    await probe('[data-pm-depth=overview]');
    await until(() => state()?.level === 'overview', 'overview');
    await sleep(420);
    await capture('detached-overview', 'map');
    await probe('[data-pm-depth=relations]');
    await until(() => state()?.level === 'relations', 'relations');
    await save('stress');
    await probe(action('tile'));
    await until(async () => app.settings.windowLayoutMode === 'dual' && tiled(await triple() as Box[]), 'tile');
    const group = await triple();
    details.triple = { editor: group[0], pdf: group[1], map: group[2] };
    check('tiled', tiled(group as Box[]));
    await until(() => host.lastReportedPdfState.open && host.lastReportedPdfState.totalPages > 0, 'separate PDF', 18000);
    await syncPdf('separateSync');
    await sleep(1040);
    details.pdf = { ...host.lastReportedPdfState };
    check('pdfVisible', host.lastReportedPdfState.page > 0 && host.lastReportedPdfState.pdfPath === app.currentPdfPath);
    for (const target of ['editor', 'pdf', 'map'] as const) await capture('triple-' + target, target);
    await probe('[data-pm-depth=overview]');
    await until(() => state()?.level === 'overview', 'tiled overview');
    await sleep(510);
    await capture('triple-overview', 'map');
    await resize('map', 468, 980);
    await sleep(740);
    const narrow = await bounds('map');
    details.narrow = narrow;
    check('narrow', narrow.open && Number(narrow.height) > Number(narrow.width));
    await capture('narrow-overview', 'map');
    await probe('[data-pm-depth=relations]');
    await until(() => state()?.level === 'relations', 'narrow relations');
    await sleep(440);
    await capture('narrow-relations', 'map');
    const before = state()!.revision;
    const pos = ed.view.state.doc.line(137).from;
    ed.replaceRangeAtomic(pos, pos, '\n');
    try {
      await until(() => (state()?.revision ?? 0) > before, 'refresh after edit');
      check('updated', ed.isDirty() && line() === 138 && !!state()?.id);
      await sleep(480);
      await capture('narrow-updated', 'map');
    } finally { ed.undo(); }
    await until(() => (state()?.revision ?? 0) > before + 1 && state()?.id === theorem.id, 'refresh after undo');
    check('undo', line() === 137 && ed.getText() === original && !ed.isDirty());
    // Both AMS rows occupy one physical source line. Column offsets are
    // independently known from the literal, not supplied by the graph.
    const pair = '\\begin{align}a &= 1 \\label{probeA} \\\\[3pt] b &= 2 \\label{probeB}\\end{align}\n';
    const first = pair.indexOf('a &'), second = pair.indexOf('b &');
    const oldRevision = state()!.revision;
    ed.replaceRangeAtomic(pos, pos, pair, pos + first);
    try {
      const withRows = await app.getPaperGraph();
      const a = withRows.nodes.find(n => n.label === 'probeA');
      const b = withRows.nodes.find(n => n.label === 'probeB');
      if (!a || !b || a.id === b.id) throw Error('Expected two distinct equation rows');
      check('rowLocations', a.startLine === 137 && b.startLine === 137 &&
        a.startColumn === first + 1 && b.startColumn === second + 1);
      await until(() => (state()?.revision ?? 0) > oldRevision && state()?.id === a.id, 'first row');
      ed.setCursorPosition(137, second);
      await until(() => state()?.id === b.id, 'same-line second row');
      check('sameLineFollow', line() === 137 && ed.getCurrentLineCol().col === second);
      await sleep(460);
      await capture('narrow-row-b', 'map');
      await probe(action('pin'));
      await until(() => state()?.pinned, 'pin second row');
      ed.setCursorPosition(137, first);
      await sleep(210);
      check('sameLinePinned', state()?.pinned && state()?.id === b.id);
      const pinnedRevision = state()!.revision;
      ed.replaceRangeAtomic(pos + pair.indexOf('\\\\[3pt]'), pos + pair.indexOf('\\end'), '', pos + first);
      try {
        await until(() => (state()?.revision ?? 0) > pinnedRevision && !state()?.pinned, 'deleted pin');
        check('removedPin', state()?.id === a.id && !ed.getText().includes('probeB'));
      } finally { ed.undo(); }
    } finally { ed.undo(); }
    await until(() => (state()?.revision ?? 0) > oldRevision && state()?.id === theorem.id, 'undo row edits');
    check('rowUndo', line() === 137 && ed.getText() === original && !ed.isDirty());
    await probe(action('more'));
    await sleep(130);
    await capture('narrow-tools','map');
    await probe(action('dock'));
    await until(async () => !peer() && query(selected)?.dataset.pmNode === theorem.id && !(await bounds('map')).open, 'dock');
    check('docked', query('.paper-map')?.dataset.level === 'relations' && (await bounds('pdf')).open);
    await sleep(630);
    await capture('docked');
    app.closePaperMap();
    await until(() => !query('.paper-map'), 'close embedded map');
    await app.separatePaperMap(theorem.id, 'relations');
    await until(() => state()?.id === theorem.id, 'reopen', 19000);
    check('reopened', !state()?.pinned && (await bounds('map')).open);
    await save('closing');
    await bridge.invoke('window.closeMap');
    await until(async () => !peer() && !(await bounds('map')).open, 'map released');
    check('independentClose', (await bounds('pdf')).open && (await bounds('editor')).open);
    await app.setWindowLayoutMode('single', false);
    await resize('editor', 1660, 1040);
    await until(() => app.embeddedPdf?.getCurrentViewSummary().totalPages, 'return embedded');
    await sleep(940);
    check('clean', !query('.paper-map, .pm-actions, .pm-flight, .pm-tracing, .pm-tab') && !peer());
    check('sourcePreserved', original === ed.getText() && !ed.isDirty());
    await save('idle');
    await sleep(2300);
    check('completed', true);
  } catch (err) {
    errors.push(String(err));
    details.lastState = state();
    details.lastPdf = host.lastReportedPdfState;
    details.activePdf = app.currentPdfPath;
    details.pdfReports = pdfReports;
    details.lastBounds = await triple().catch(() => null);
    await capture('companion-failed').catch(() => {});
    if ((await bounds('pdf')).open) await capture('companion-failed-pdf', 'pdf').catch(() => {});
    if (peer()) await capture('companion-failed-map', 'map').catch(() => {});
    await bridge.invoke('window.closeMap').catch(() => {});
  } finally {
    offState();
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejected);
    try { await save('paper-map', { checks, errors, details, frames: [], metrics: {} }); }
    finally { await bridge.invoke('window.close'); }
  }
}
