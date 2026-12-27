// Imported only by --verify-dir. Exercise actual scenes from precompiled fixtures.
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';
import type { PaperNode } from './features/paperMap/types';

type Level = 'overview' | 'relations';
type Sample = { id: string; file: string; expect: string; kind: string; level: Level; lang: 'zh' | 'en'; sourceFallback?: boolean };
type Scenario = { gallery?: boolean; samples?: Sample[]; width?: number; height?: number; dark?: boolean };
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()));
const query = (q: string) => document.querySelector<HTMLElement>(q);
const selected = '[data-pm-node][aria-current=true]';
const round = (v: number) => Math.round(100 * v) / 100;

async function waitUntil(ready: () => boolean, ms = 4000) {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) return false;
    await sleep(45);
  }
  return true;
}

function canvasReady(canvas: HTMLCanvasElement) {
  const r = canvas.getBoundingClientRect();
  return canvas.width > 8 && canvas.height > 8 && r.width > 5 && r.height > 5;
}

function mediaReady(node: PaperNode) {
  const focus = query(selected);
  if (!focus) return false;
  const images = [...focus.querySelectorAll('canvas')].filter(canvasReady);
  if (node.kind === 'figure')
    return images.some(c => c.dataset.compiled) || images.length >= Math.max(1, Math.min(node.images?.length || 1, 4));
  if (node.kind === 'table')
    return images.length > 0 || !!focus.querySelector('table')?.textContent?.trim();
  if (node.kind === 'code' || node.kind === 'algorithm') return !!focus.querySelector('.po-step')?.textContent;
  if (node.mathTex) return !!focus.querySelector('.katex');
  return true;
}

function inspect(target: PaperNode, errors: string[]) {
  const nodes = [...document.querySelectorAll<HTMLElement>('[data-pm-node]')].filter(el => el.getClientRects().length);
  const rects = nodes.map(n => n.getBoundingClientRect());
  if (nodes.filter(n => n.matches(selected)).length !== 1 || query(selected)?.dataset.pmNode !== target.id)
    errors.push('Incorrect selection');
  if (nodes.length < 2) errors.push('Missing neighbours');
  const clipped: string[] = [];
  const data = nodes.map((n, index) => {
    const r = rects[index];
    if (r.left < -1 || r.top < -1 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1)
      errors.push('Offscreen node ' + index);
    for (let j = index + 1; j < rects.length; ++j) {
      const b = rects[j];
      if (Math.min(r.right, b.right) - Math.max(r.left, b.left) > 3 &&
          Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 3)
        errors.push('Overlapping nodes ' + index + '/' + j);
    }
    const caption = n.querySelector<HTMLElement>('.pm-caption');
    const text = caption?.textContent || '';
    if (caption && [caption, ...caption.querySelectorAll<HTMLElement>('span')].some(el =>
        el.clientWidth > 0 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2))) {
      clipped.push(text);
      if (n.dataset.kind === 'reference' && /[\u3400-\u9fff]/.test(text)) errors.push('Clipped Chinese reference ' + text);
    }
    const pictures = [...n.querySelectorAll('canvas')].map(c => ({
      width: c.width, height: c.height, visible: canvasReady(c),
      compiled: c.dataset.compiled, page: c.dataset.page, bounds: c.dataset.bounds,
    }));
    return { kind: n.dataset.kind, text, current: n.matches(selected),
      rect: [r.x, r.y, r.width, r.height].map(round), pictures,
      tableRows: n.querySelectorAll('tr').length, steps: n.querySelectorAll('.po-step').length };
  });
  const path = document.querySelector<SVGPathElement>('path[data-pm-link]');
  const transform = path?.getScreenCTM();
  const mark = query('[data-pm-line]')?.getBoundingClientRect();
  let joinError: number | null = null;
  if (path && transform && mark) {
    const start = path.getPointAtLength(0).matrixTransform(transform);
    joinError = round(Math.hypot(start.x - mark.right, start.y - mark.top - mark.height / 2));
  }
  if (joinError === null || joinError > 1) errors.push('Line junction ' + joinError);
  if (query('.pm-panel') && getComputedStyle(query('.pm-panel')!).backgroundImage !== 'none')
    errors.push('Unexpected canvas pattern');
  return { nodes: data, clipped, joinError, paths: document.querySelectorAll('.pm-connections path').length };
}

export async function verifyMapGallery(app: TeXlineAppInstance, dir: string, cfg: Scenario) {
  const folder = dir.replace(/[\\/]+$/, '') + '\\';
  const cases: Record<string, object> = {};
  const errors: string[] = [];
  let current = 'startup';
  const error = (e: ErrorEvent) => errors.push(current + ' ' + e.message);
  const rejected = (e: PromiseRejectionEvent) => errors.push(current + ' ' + String(e.reason));
  const report = (complete: boolean) => bridge.invoke('debug.writeText', {
    path: folder + 'gallery-run.json',
    text: JSON.stringify({ cases, errors, complete, dpr: devicePixelRatio, viewport: [innerWidth, innerHeight] }),
  });
  const capture = (name: string) => bridge.invoke('debug.capturePng', {
    target: 'editor', path: folder + name + '.png',
  });
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejected);
  let complete = false;
  try {
    if (!cfg.gallery || !cfg.samples?.length || cfg.samples.length > 100) throw Error('Expected 1–100 synthetic samples');
    app.settings.autoCompileMode = 'manual';
    app.settings.autoDetectSlides = false;
    app.settings.reduceMotion = false;
    app.settings.darkTheme = !!cfg.dark;
    app.applySettingsToDom();
    if (app.settings.showOutline) app.toggleSidebar();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 44, y: 42, width: cfg.width ?? 1680,
      height: cfg.height ?? 1080, maximized: false, animate: false });
    await sleep(500);
    for (const sample of cfg.samples) {
      const { id, file, expect, kind, level, lang } = sample;
      if (!/^[\w-]{1,80}$/.test(id) || !/\\main\.tex$/i.test(file) || !['overview', 'relations'].includes(level))
        throw Error('Invalid sample');
      current = id;
      const issues: string[] = [];
      const scenes: Record<string, object> = {};
      const info: Record<string, unknown> = cases[id] = { expect, kind, scenes, errors: issues };
      try {
        app.settings.language = lang;
        app.applyLanguageUi();
        if (!await app.openFileByPath(file)) throw Error('Open failed');
        for (const tab of document.querySelectorAll<HTMLElement>('.buffer-tab:not(.active)[data-buffer-id]'))
          await app.closeBuffer(tab.dataset.bufferId!);
        const original = app.editor.getText();
        info.pdfAssociated = app.currentPdfPath.toLowerCase() === file.replace(/\.tex$/i, '.pdf').toLowerCase();
        if (!info.pdfAssociated) issues.push('Expected sibling PDF');
        const graph = await app.getPaperGraph();
        info.graph = { nodes: graph.nodes.length, edges: graph.edges.length, unresolved: graph.unresolved.length,
          truncated: graph.truncated, types: [...new Set(graph.nodes.map(n => n.kind))] };
        if (graph.truncated || graph.edges.some(e => e.origin === 'inferred')) issues.push('Incomplete or inferred graph');
        const matches = graph.nodes.filter(n => n.label === expect || n.labels?.includes(expect) || n.key === expect);
        const target = matches.find(n => n.kind === kind);
        if (!target) throw Error('Missing ' + kind + ' ' + expect + ', got ' + matches.map(n => n.kind).join(', '));
        if (target.filePath.toLowerCase() === file.toLowerCase()) app.editor.jumpToLine(target.startLine);
        await frame();
        for (const stage of [level, level === 'relations' ? 'overview' : 'relations'] as const) {
          const name = id + '-' + stage;
          const faults: string[] = [];
          const rendered: HTMLCanvasElement[] = [];
          try {
            const t = performance.now();
            await app.openPaperMap(target.id, stage);
            if (!await waitUntil(() => query(selected)?.dataset.pmNode === target.id &&
              query('.paper-map')?.dataset.level === stage)) throw Error('Selected object missing');
            await frame();
            const openMs = round(performance.now() - t);
            await sleep(540);
            if (!await waitUntil(() => mediaReady(target), 4200)) {
              const raw = query(selected)?.querySelector<HTMLElement>('pre.po-raw');
              const source = target.snippet?.trim().slice(0, 1200);
              if (!sample.sourceFallback || !source || !raw?.getClientRects().length || raw.textContent !== source)
                faults.push('Missing selected ' + kind + ' content');
              else info[stage + 'SourceExcerpt'] = true;
            }
            await document.fonts.ready;
            await frame();
            await frame();
            rendered.push(...document.querySelectorAll<HTMLCanvasElement>('.pm-scene canvas'));
            scenes[stage] = { openMs, ...inspect(target, faults), errors: faults };
            await capture(name);
          } catch (e) {
            faults.push(String(e));
            await capture(name + '-failed').catch(() => {});
          } finally {
            app.closePaperMap();
            if (!await waitUntil(() => !query('.paper-map, svg.pm-flight, .pm-lens'))) faults.push('Map remained mounted');
            await frame();
            if (rendered.some(c => c.width || c.height)) faults.push('Canvas retained after close');
            issues.push(...faults.map(reason => stage + ' ' + reason));
          }
        }
        if (app.editor.isDirty() || app.editor.getText() !== original) issues.push('Source changed');
      } catch (e) {
        issues.push(String(e));
        await capture(id + '-failed').catch(() => {});
        app.closePaperMap();
      }
      errors.push(...issues.map(reason => id + ' ' + reason));
      await report(false);
    }
    complete = true;
  } catch (e) {
    errors.push(String(e));
  } finally {
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejected);
    try { await report(complete); }
    finally { await bridge.invoke('window.close'); }
  }
}
