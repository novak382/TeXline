// Private, on-demand validation. No benchmark or recorder runs in a normal editor.
import { activateHover, closeHoverTooltips } from '@codemirror/view';
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';
import type { PaperLevel } from './features/paperMap/types';

interface Scenario { gallery?: boolean; companion?: boolean; cycles: number; chapters: number; record: boolean; pdf: boolean; stressOnly?: boolean }

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const now = () => performance.now();
const root = '.paper-map';
const node = '[data-pm-node]';
const current = node + '[aria-current=true]';
const gutter = '#editor-host .cm-lineNumbers .cm-activeLineGutter';
const query = (q: string) => document.querySelector<HTMLElement>(q);
const visible = (q: string) => !!query(q)?.getClientRects().length;
const active = () => query(current)?.dataset.pmNode;
const action = (name: string) => '[data-pm-action="' + name + '"]';

async function until(test: () => unknown, reason: string, budget = 7000) {
  const end = now() + budget;
  while (!test()) {
    if (now() >= end) throw Error('Timeout ' + reason);
    await sleep(25);
  }
}

function point() {
  const row = query(gutter);
  if (!row || row.textContent !== '137') throw Error('Missing current 137_ line');
  const b = row.getBoundingClientRect(), s = getComputedStyle(row, '::before');
  const x = b.left + parseFloat(s.left), y = b.top + parseFloat(s.top) + parseFloat(s.height) / 2;
  const width = parseFloat(s.width);
  if (![x,y,width].every(Number.isFinite) || width < 1) throw Error('Missing line geometry');
  return { x, y, width };
}

function junction(selector: string, origin: ReturnType<typeof point>) {
  const path = document.querySelector<SVGPathElement>(selector);
  const matrix = path?.getScreenCTM();
  if (!path?.getAttribute('d') || !matrix) return;
  // Launch and retraction translate the entire path between the two line
  // heights. Compare the ruler and endpoint in that frame's coordinate space.
  const transform = getComputedStyle(path).transform;
  const dy = transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
  const first = path.getPointAtLength(0).matrixTransform(matrix);
  const last = path.getPointAtLength(origin.width).matrixTransform(matrix);
  const d0 = Math.hypot(first.x - origin.x, first.y - origin.y - dy);
  const d1 = Math.hypot(last.x - origin.x - origin.width, last.y - origin.y - dy);
  const destination = path.getPointAtLength(path.getTotalLength()).matrixTransform(matrix);
  const port = query(selector.includes('flight') ? '[data-pm-line]' : '[data-pm-port]')?.getBoundingClientRect();
  if (!port) return;
  const x = port.right - (selector.includes('flight') ? 0 : port.width / 2);
  const d2 = Math.hypot(destination.x - x, destination.y - port.top - port.height / 2 - dy);
  return { origin, dy, start: [first.x,first.y], end: [last.x,last.y], error: Math.max(d0,d1,d2), destinationError: d2 };
}

function ranks(series: number[]) {
  series.sort((a,b) => a - b);
  const at = (q: number) => +series[Math.ceil(q * series.length)-1].toFixed(2);
  return series.length ? { count: series.length, p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) } : {};
}

export async function verifyPaperMap(app: TeXlineAppInstance, dir: string, cfg: Scenario): Promise<void> {
  if (cfg.gallery) return (await import('./verifyMapGallery')).verifyMapGallery(app, dir, cfg);
  if (cfg.companion) return (await import('./verifyMapCompanion')).verifyMapCompanion(app, dir);
  const ed = app.editor, errors: string[] = [], frames: number[] = [];
  const checks: Record<string, boolean> = {};
  const details: Record<string, unknown> = { dpr: devicePixelRatio };
  const metrics: Record<string, number[]> = {};
  const folder = dir.replace(/[\\/]+$/, '') + '\\';
  const write = (name: string, value: object) => bridge.invoke('debug.writeText', {
    path: folder + name + '.json', text: JSON.stringify(value),
  });
  const capture = async (name: string) => {
    await bridge.invoke('debug.capturePng', { target: 'editor', path: folder + name + '.png' });
  };
  const check = (name: string, ok: unknown) => {
    checks[name] = !!ok;
    if (!ok) errors.push(name);
  };
  const error = (e: ErrorEvent) => errors.push(e.message);
  const rejected = (e: PromiseRejectionEvent) => errors.push(String(e.reason));
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejected);
  const open = async (id: string, level: PaperLevel) => {
    const start = now();
    await app.openPaperMap(id, level);
    await until(() => active() === id && query(root)?.dataset.level === level, 'map ' + level);
    await frame();
    (metrics.openMs ??= []).push(now() - start);
  };
  const close = async () => {
    app.closePaperMap();
    await until(() => !query(root) && !query('svg.pm-flight'), 'map release');
    await frame();
  };
  const click = async (q: string) => {
    await until(() => visible(q) && !query(q)?.matches(':disabled'), q);
    query(q)!.click();
  };
  const key = (value: string, options?: KeyboardEventInit) => (document.activeElement ?? document).dispatchEvent(
    new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }));
  const inspect = async (name: string) => {
    await sleep(530);
    const nodes = [...document.querySelectorAll<HTMLElement>(node)].filter(n => n.getClientRects().length);
    const rects = nodes.map(n => n.getBoundingClientRect());
    const overlaps = rects.flatMap((a,i) => rects.flatMap((b,j) => j > i &&
      Math.min(a.right,b.right) - Math.max(a.left,b.left) > 3 &&
      Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 3 ? [[i,j]] : []));
    const outside = rects.flatMap((r,i) => r.left < -2 || r.top < -2 || r.bottom > innerHeight+2 || r.right > innerWidth+2 ? [i] : []);
    details[name] = { nodes: nodes.map(n => (n.textContent || '').trim().slice(0,60)), overlaps, outside };
    const path = document.querySelector<SVGPathElement>('path[data-pm-link]');
    const matrix = path?.getScreenCTM();
    const mark = query('[data-pm-line]')?.getBoundingClientRect();
    if (path && matrix && mark) {
      const pt = path.getPointAtLength(0).matrixTransform(matrix);
      const error = Math.hypot(pt.x - mark.right, pt.y - mark.top - mark.height / 2);
      details[name + 'Join'] = { x: pt.x, y: pt.y, error };
      check(name + 'Join', error <= 1);
    }
    check(name + 'Selection', nodes.filter(n => n.matches(current)).length === 1);
    check(name + 'Geometry', !overlaps.length && !outside.length);
    await capture(name);
  };
  const resize = async (width: number, height: number) => {
    await bridge.invoke('window.setBounds', { target: 'editor', x: 44, y: 42, width, height, maximized: false, animate: false });
    await sleep(320);
  };

  const stress = async () => {
    if (!await app.openFileByPath(folder + 'survey.tex')) throw Error('Missing survey fixture');
    if (cfg.stressOnly) await sleep(2500);
    await write('stress', {});
    const start = now();
    const survey = await app.getPaperGraph();
    const beginning = survey.nodes.find(n => n.label === 's:0');
    const final = survey.nodes.find(n => n.label === 's:' + (cfg.chapters - 1));
    details.index = { indexMs: now() - start, nodes: survey.nodes.length, edges: survey.edges.length,
      unresolved: survey.unresolved.length, truncated: survey.truncated };
    check('surveyLinks', survey.edges.filter(e => e.kind === 'ref' && e.origin === 'explicit').length === cfg.chapters);
    if (!beginning || !final || survey.truncated || survey.unresolved.length) throw Error('Incomplete survey');
    app.settings.reduceMotion = true;
    app.applySettingsToDom();
    await sleep(330);
    const remaining = '.paper-map,svg.pm-flight,svg.pm-source-link,.pm-scene,.paper-object-peek';
    const pending = app.openPaperMap(beginning.id, 'overview');
    app.closePaperMap();
    await pending;
    await frame();
    check('abortPending', !query(remaining));
    let peak = 0;
    for (let i = 0; i < cfg.cycles; ++i) {
      const t = now();
      await open(i % 2 ? final.id : beginning.id, i % 2 ? 'relations' : 'overview');
      peak = Math.max(peak, document.querySelectorAll(node).length);
      if (i === 0) await inspect('survey');
      await close();
      if (query(remaining)) throw Error('Map still mounted after cycle ' + i);
      if (i > 0) (metrics.surveyCycleMs ??= []).push(now() - t);
    }
    details.peakNodes = peak;
    check('boundedNodes', peak > 0 && peak <= 64);
    await write('closing', {});
    await sleep(1600);
    check('released', !query(remaining) && !document.getAnimations().some(a => a.id.startsWith('pm-')));
    await write('idle', {});
    await sleep(cfg.stressOnly ? 4200 : 1800);
    check('completed', !ed.isDirty());
  };

  try {
    if (!app.currentFilePath.toLowerCase().endsWith('\\spectral.tex') || !ed.getText().includes('thm:weyl') ||
      !Number.isInteger(cfg.cycles) || cfg.cycles < 1 || cfg.cycles > 1000) throw Error('Unexpected verification scenario');
    app.settings.autoCompileMode = 'manual';
    app.settings.reduceMotion = false;
    app.settings.language = 'en';
    app.applyLanguageUi();
    app.applySettingsToDom();
    await resize(1580, 1000);
    if (app.settings.showOutline) app.toggleSidebar();
    ed.jumpToLine(137);
    await write('baseline', {});
    await sleep(1000);
    await write('functional', {});
    if (cfg.stressOnly) return await stress();
    if (cfg.pdf) {
      const compileStart = now();
      const result = await app.compileCurrentFile(false, 'pdflatex');
      details.compileMs = now() - compileStart;
      check('compiled', result?.ok && app.currentPdfPath);
      await sleep(960);
    }
    const original = ed.getText();
    const graphStart = now();
    const graph = await app.getPaperGraph();
    details.graphMs = now() - graphStart;
    const target = graph.nodes.find(n => n.label === 'thm:weyl');
    if (!target || target.startLine !== 137) throw Error('Expected theorem at 137');
    if (cfg.pdf) check('printedLabel', target.number === '3.2');
    check('explicitRefs', graph.edges.filter(e => e.kind === 'ref' && e.from === target.id && e.origin === 'explicit').length === 2);
    check('noAiGuess', !graph.edges.some(e => e.origin === 'inferred'));
    details.start = point();
    await capture('editor');
    const profile = async (name: string, run: () => Promise<unknown> | void) => {
      const series = metrics[name + 'FrameMs'] ??= [];
      const live = metrics[name + 'VisibleFrameMs'] ??= [];
      const longtasks: PerformanceEntry[] = [];
      const supported = PerformanceObserver.supportedEntryTypes.includes('longtask');
      const observer = new PerformanceObserver(list => longtasks.push(...list.getEntries()));
      if (supported) observer.observe({ type: 'longtask' });
      const raf: { at: number; callback: number; stage: number | null }[] = [];
      const start = now();
      let worst: ReturnType<typeof junction>;
      let animationFrame = 0, previous = 0, lastStage = false;
      const sample = (time: number) => {
        if (previous) series.push(time - previous);
        const stage = document.getAnimations().find(a => a.id === 'pm-stage');
        const active = stage?.playState === 'running' && !document.hidden && !stage.pending;
        if (lastStage && active) live.push(time - previous);
        raf.push({ at: +(time-start).toFixed(2), callback: +(now()-start).toFixed(2),
          stage: active ? +Number(stage.currentTime).toFixed(2) : null });
        lastStage = !!active;
        previous = time;
        if (query('svg.pm-flight path[d]')) {
          const geometry = junction('svg.pm-flight path', point());
          if (geometry && (!worst || geometry.error > worst.error)) worst = geometry;
        }
        animationFrame = requestAnimationFrame(sample);
      };
      animationFrame = requestAnimationFrame(sample);
      try { await run(); await sleep(510); await frame(); }
      finally {
        cancelAnimationFrame(animationFrame);
        longtasks.push(...observer.takeRecords());
        observer.disconnect();
      }
      details[name + 'Timeline'] = {
        elapsedMs: now() - start, raf, firstVisibleMs: raf.find(f => f.stage !== null)?.callback,
        longtasks: supported ? longtasks.map(t => ({
          at: t.startTime - start, ms: t.duration, name: t.name,
        })) : null,
      };
      details[name] = worst;
      check(name + 'Connected', (worst?.error ?? Infinity) <= .51);
    };
    await profile('flight', () => open(target.id, 'relations'));
    await inspect('relations');
    check('relations', document.querySelectorAll('path[data-pm-edge]').length > 1);
    await click(action('zoomIn'));
    await until(() => query(root)?.dataset.level === 'source', 'source zoom');
    await sleep(550);
    const source = junction('svg.pm-source-link path', point());
    details.junction = source;
    check('sourceConnected', source && source.error <= .51);
    await inspect('source');
    await click(action('zoomOut'));
    await until(() => query(root)?.dataset.level === 'relations', 'back to relations');
    await sleep(480);
    await click(action('zoomOut'));
    await until(() => query(root)?.dataset.level === 'overview', 'overview');
    await inspect('outline');
    await profile('retract', () => { key('Escape'); });
    check('escape', !query(root) && !query('svg.pm-flight'));
    await close();
    check('sourceKept', original === ed.getText() && !ed.isDirty() && ed.getCurrentLineCol().line === 137);
    await profile('warm', () => open(target.id, 'relations'));
    await close();
    if (cfg.record) {
      // Native PNG capture can take longer than one display frame. Replay the
      // same input in short passes, sampling the actual WAAPI clock. Keep the
      // normal release timeout, frame timing test and production build intact.
      let stamp = 0;
      const take = async (duration: number) => {
        await capture('frames/' + frames.length);
        frames.push(stamp);
        stamp += duration;
      };
      const move = async (run: () => Promise<void> | void, reset: () => Promise<void>) => {
        let t = 0;
        for (;;) {
          await run();
          const motions = document.getAnimations().filter(a => a.id.startsWith('pm-'));
          const end = Math.max(0, ...motions.map(a => Number(a.effect?.getTiming().duration)));
          if (!end || end > 1000) throw Error('Recording expected a timed Line animation');
          for (const a of motions) a.pause();
          for (let i = 0; i < 2 && t < end; i++, t += 40) {
            for (const a of motions) a.currentTime = t;
            await frame(); await frame();
            if (motions.some(a => a.playState !== 'paused')) throw Error('Line left timeline');
            await take(Math.min(40, end - t));
          }
          for (const a of motions) a.finish();
          await frame(); await frame();
          if (t >= end) break;
          await reset();
          await sleep(390);
        }
        await sleep(100);
        await take(520);
      };
      const enter = () => app.openPaperMap(target.id, 'relations');
      const zoomIn = () => click(action('zoomIn'));
      const zoomOut = () => click(action('zoomOut'));
      await take(440);
      await move(enter, close);
      await move(zoomOut, zoomIn);
      await move(zoomIn, zoomOut);
      await move(zoomIn, zoomOut);
      check('recordSource', query(root)?.dataset.level === 'source');
      await move(zoomOut, zoomIn);
      await move(() => app.closePaperMap(), enter);
      await close();
    }

    await open(target.id, 'relations');
    await resize(860, 706);
    await inspect('narrow');
    await close();
    await resize(1580, 1000);
    app.settings.reduceMotion = true;
    app.applySettingsToDom();
    await open(target.id, 'relations');
    check('reduced', !query('svg.pm-flight') && !document.getAnimations().some(a => a.id.startsWith('pm-')));
    app.setFocusMode(true);
    await sleep(470);
    check('focus', !visible(root) && !visible('svg.pm-flight'));
    app.setFocusMode(false);
    await close();
    app.settings.reduceMotion = false;
    app.applySettingsToDom();
    await sleep(350);

    const scenario = async (name: string, run: () => Promise<void>) => {
      try { await run(); }
      catch (e) {
        errors.push(name + ' ' + String(e));
        await capture(name + '-failed');
        await close();
      }
    };
    await scenario('shortcuts', async () => {
      const shortcut = () => key('g', { ctrlKey: true, altKey: true, code: 'KeyG' });
      ed.view.focus();
      shortcut();
      await until(() => active() === target.id && query(root)?.dataset.level === 'overview', 'Ctrl+Alt+G');
      await sleep(450);
      check('english', query(action('source'))?.getAttribute('aria-label') === 'Go to source');
      key('f', { ctrlKey: true, code: 'KeyF' });
      await until(() => visible('.pm-input'), 'search');
      const input = query('.pm-input') as HTMLInputElement;
      input.value = 'lem:minmax';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(250);
      await capture('search');
      const box = input.getBoundingClientRect();
      check('searchReachable', document.elementFromPoint(box.left + 5, box.top + 5) === input);
      key('Enter');
      await until(() => active() === graph.nodes.find(n => n.label === 'lem:minmax')?.id, 'find by label');
      check('findSelected', query(root)?.dataset.level === 'relations');
      shortcut();
      await sleep(500);
      check('shortcutClosed', !query(root));
      await close();
    });
    const extensions = app.settings.enabledExtensions, palette = app.settings.themePalette;
    app.settings.enabledExtensions = { ...extensions, appearanceThemes: true };
    app.settings.themePalette = 'dark-obsidian';
    app.settings.darkTheme = true;
    app.applySettingsToDom();
    await open(target.id, 'relations');
    check('dark', document.documentElement.classList.contains('theme-dark'));
    await inspect('dark');
    await close();
    app.settings.enabledExtensions = extensions;
    app.settings.themePalette = palette;
    app.settings.darkTheme = false;
    app.applySettingsToDom();
    if (cfg.pdf) await scenario('pdf', async () => {
      await app.setWindowLayoutMode('single', false);
      await open(target.id, 'relations');
      await sleep(520);
      const sync = app.triggerForwardSync;
      let resultAtLine: boolean | undefined;
      app.triggerForwardSync = async opts => {
        const linked = await sync.call(app, opts);
        resultAtLine = linked && opts?.line === 137 && opts.texPath === target.filePath;
        return linked;
      };
      try {
        await click(action('pdf'));
        await until(() => resultAtLine !== undefined, 'forward SyncTeX', 14000);
      } finally { app.triggerForwardSync = sync; }
      await until(() => !!app.embeddedPdf?.getCurrentViewSummary().totalPages, 'embedded PDF', 14000);
      await sleep(610);
      await capture('pdf');
      check('pdfLinked', resultAtLine && app.embeddedPdf?.getCurrentViewSummary().page && ed.getCurrentLineCol().line === 137);
      await close();
      await app.setWindowLayoutMode('dual', false);
    });

    await scenario('follow', async () => {
      await open(target.id, 'source');
      await sleep(450);
      const lemma = graph.nodes.find(n => n.label === 'lem:minmax')!;
      ed.jumpToLine(lemma.startLine);
      await until(() => active() === lemma.id, 'follow caret');
      ed.jumpToLine(137);
      await until(() => active() === target.id, 'follow back');
      const pos = ed.view.state.doc.line(137).from;
      const number = () => query(current + ' .pm-number')?.textContent;
      ed.replaceRangeAtomic(pos, pos, '\n');
      try {
        await until(() => number() === '138', 'refresh after unsaved edit');
        check('followEdit', ed.isDirty() && ed.getCurrentLineCol().line === 138);
      } finally { ed.undo(); }
      await until(() => number() === '137', 'refresh after undo');
      check('followUndo', original === ed.getText() && !ed.isDirty());
      await close();
    });

    if (!await app.openFileByPath(folder + 'canopy.tex')) throw Error('Missing ecology fixture');
    if (cfg.pdf) {
      const result = await app.compileCurrentFile(false, 'pdflatex');
      check('ecologyCompiled', result?.ok && app.currentPdfPath);
      await sleep(940);
    }
    const canopy = await app.getPaperGraph();
    const figure = canopy.nodes.find(n => n.label === 'fig:canopy');
    if (!figure) throw Error('Missing labelled figure');
    if (cfg.pdf) check('figureNumber', figure.number === '1');
    ed.jumpToLine(figure.startLine);
    await scenario('ecology', async () => {
      await open(figure.id, 'overview');
      if (cfg.pdf) {
        const selector = current + ' canvas[data-compiled="synctex"]';
        await until(() => visible(selector), 'compiled canopy', 8500);
        const canvas = query(selector) as HTMLCanvasElement;
        const { width, height } = canvas;
        // The two independent green panels in the real crop must be separated
        // by a white gutter. A single visible page or thumbnail is insufficient.
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
        const stripes = Array.from({ length: width }, (_, x) => {
          let n = 0;
          for (let y = Math.floor(height * .15); y < height * .55; y++) {
            const off = (x + y * width) * 4;
            if (pixels[off + 1] > pixels[off + 2] + 10) n++;
          }
          return n;
        });
        const segment = (l: number, r: number) => stripes.slice(Math.floor(width * l), Math.ceil(width * r));
        check('compiledPanels', width > 80 && height > 40 &&
          segment(.1,.39).every(n => n > height * .12) && segment(.61,.90).every(n => n > height * .12) &&
          segment(.46,.54).some(n => n === 0));
        details.twoPanels = { page: canvas.dataset.page, bounds: canvas.dataset.bounds, width, height };
        await inspect('ecology');
        await close();
        check('compiledReleased', !canvas.width && !canvas.height);
        const prior = app['dirtySinceCompile'];
        app['dirtySinceCompile'] = true;
        try {
          await open(figure.id, 'overview');
          await until(() => document.querySelectorAll(current + ' canvas:not([data-compiled])').length >= 2, 'two source figures');
          await inspect('ecologySource');
        } finally { app['dirtySinceCompile'] = prior; }
      } else await inspect('ecology');
      await until(() => document.querySelectorAll(current + ' canvas').length >= 2, 'two figures');
      const rendered = Array.from(document.querySelectorAll<HTMLCanvasElement>(current + ' canvas'));
      check('rendered', rendered.every(c => c.width > 25 && c.height > 25));
      const other = [...document.querySelectorAll<HTMLElement>(node)].find(n => n.dataset.pmNode !== active());
      if (!other) throw Error('Missing neighbours');
      other.click();
      await until(() => active() === other.dataset.pmNode, 'select by click');
      await close();
      check('imagesReleased', rendered.every(c => !c.width && !c.height));
    });

    await scenario('sidebar', async () => {
      if (!app.settings.showOutline) app.toggleSidebar();
      await sleep(290);
      await click('#btn-sidebar-mode');
      await click('[data-tab=theorems]');
      await until(() => visible('.sidebar-item[data-paper-id]'), 'object list');
      await sleep(450);
      await capture('sidebar');
      await click('.sidebar-item[data-paper-id] .ol-map');
      await until(() => query(root)?.dataset.level === 'relations', 'open from sidebar');
      check('sidebarMap', !!active());
      const selected = canopy.nodes.find(n => n.id === active());
      await click(action('source'));
      await until(() => !query(root) && ed.getCurrentLineCol().line === selected?.startLine, 'go to source');
      check('sidebarSource', !ed.isDirty());
    });
    if (app.settings.showOutline) app.toggleSidebar();
    const hover = async (kind: string, token: string, typeset = false) => {
      const selector = '.paper-object-peek[data-kind="' + kind + '"]';
      const pos = ed.getText().indexOf(token) + 3;
      if (pos < 3) throw Error('Missing ' + token);
      ed.jumpToLine(ed.view.state.doc.lineAt(pos).number);
      await sleep(370);
      activateHover(ed.view, pos, 1);
      try {
        await until(() => visible(selector), 'preview ' + kind, 3000);
        const body = selector + ' .paper-object';
        if (kind === 'figure') await until(() => visible(body + ' canvas'), 'hover figure');
        await sleep(480);
        if (typeset) {
          await until(() => visible(body + ' canvas[data-compiled]'), 'typeset table', 6500);
          const c = query(body + ' canvas[data-compiled]') as HTMLCanvasElement;
          details.tableCrop = { page: c.dataset.page, bounds: c.dataset.bounds };
          check('typesetTable', c.width > 50 && c.height > 30);
        }
        await capture('hover-' + kind + (typeset ? '-tex' : ''));
        const box = query(selector)!.getBoundingClientRect();
        check('peek-' + kind, box.left >= -1 && box.top >= -1 && box.bottom <= innerHeight+1 && box.right <= innerWidth+1);
        if (kind === 'table' && !typeset) check('tableContent', !!query(body + ' table')?.textContent?.includes('87.4'));
        if (kind === 'footnote') check('footnoteContent', !!query(body)?.textContent?.includes('hectare'));
      } finally {
        ed.view.dispatch({ effects: closeHoverTooltips });
        await sleep(280);
        check('dismiss-' + kind, !visible(selector));
      }
    };
    const tokens = { figure: '\\begin{figure}', table: '\\begin{table}', algorithm: '\\begin{algorithm}',
      footnote: '\\footnote', reference: '\\cite' };
    for (const [kind, token] of Object.entries(tokens)) await scenario(kind, async () => {
      if (kind === 'table' && cfg.pdf) await hover(kind, token, true);
      const prior = app['dirtySinceCompile'];
      if (kind === 'table') app['dirtySinceCompile'] = true;
      try { await hover(kind, token); } finally { app['dirtySinceCompile'] = prior; }
    });

    app.settings.language = 'zh';
    app.applyLanguageUi();
    if (!await app.openFileByPath(folder + 'garden.tex')) throw Error('Missing garden fixture');
    const citing = await app.getPaperGraph();
    const book = citing.nodes.find(n => n.kind === 'reference' && n.key === 'yuan');
    check('bibliography', book && citing.edges.filter(e => e.kind === 'cite' && e.to === book.id && e.origin === 'explicit').length === 3);
    if (book) await scenario('literature', async () => {
      await open(book.id, 'relations');
      check('chinese', query(action('source'))?.getAttribute('aria-label') === '定位源码');
      await inspect('citations');
      await close();
    });

    await stress();
  } catch (e) {
    errors.push(String(e));
    await capture('failure').catch(() => {});
  } finally {
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejected);
    try {
      await write('paper-map', { checks, errors, details, frames, metrics: Object.fromEntries(
        Object.entries(metrics).map(([key, series]) => [key, ranks(series)])) });
    } finally { await bridge.invoke('window.close'); }
  }
}
