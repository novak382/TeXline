import { bridge, previewRpc, type PreviewDone } from '../../bridge/nativeBridge';
import { dirnamePath, joinPlatformPath } from '../../bridge/platform';
import { t } from '../../ui/i18n';
import { estimateCounters, extractPreamble } from '../preview/liveTexPreview';
import { maskTex } from '../paperMap/texScan';

export interface FigureTexHost {
  path: string;
  rootHint?: string;
  engine: string;
  from: number;
  isolateCache: boolean;
  current(): boolean;
  profile(): Promise<{ rootPath: string; engine: string } | null>;
  buffer(path: string): string | undefined;
  claim(): { generation: number; revision: number; current(): boolean; release(): void };
}

type Lease = ReturnType<FigureTexHost['claim']>;

function projectRoot(path: string, root?: string): string {
  if (!root) return path;
  if (/^[\\/]|[:\x00-\x1F]/.test(root) || !/\.tex$/i.test(root)) throw Error('Unsafe root');
  let dir = dirnamePath(path);
  for (const part of root.split(/[\\/]/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!dir || dirnamePath(dir) === dir) throw Error('Invalid root');
      dir = dirnamePath(dir);
    } else dir = joinPlatformPath(dir, part);
  }
  return dir;
}

const unsafe = /\\(?:catcode|write\s*18|openout|directlua|latelua|immediate\s*\\write|read|endofdump)\b|\\begin\s*\{filecontents\*?\}/;

// Keep the estimate local to this one fragment. A subcaption does not advance
// the outer counter. Scan once even when a long draft has unclosed floats.
function figureCount(prefix: string) {
  const event = /\\(?:(begin|end)\s*\{(subfigure|figure)\*?\}|(setcounter|addtocounter)\s*\{figure\}\s*\{(-?\d{1,7})\}|caption(?![a-zA-Z*]))/g;
  let outer = false, sub = false, count: number | undefined;
  for (const [, boundary, env, op, number] of maskTex(prefix).matchAll(event)) {
    if (op) count = (op === 'setcounter' ? 0 : count ?? 0) + Number(number);
    else if (env === 'figure') { outer = boundary === 'begin'; sub = false; }
    else if (env === 'subfigure') sub = boundary === 'begin';
    else if (outer && !sub) count = (count ?? 0) + 1;
  }
  return count;
}

export async function figureJob(ctx: FigureTexHost, latex: string) {
  if (!ctx.current() || !/\.tex$/i.test(ctx.path) || latex.length > 262144 ||
      !/^\s*\\begin\s*\{figure\*?\}/.test(latex) || unsafe.test(latex)) return;
  const profile = await ctx.profile();
  if (!ctx.current()) return;
  const active = ctx.buffer(ctx.path);
  if (!active) return;
  const magic = active.slice(0, 8192).split(/\r?\n/, 25).join('\n');
  const root = /^[ \t]*%[ \t]*!tex[ \t]+root[ \t]*=[ \t]*(.+)$/im.exec(magic)?.[1]?.trim();
  const filePath = profile?.rootPath || (root ? projectRoot(ctx.path, root) : ctx.rootHint) || ctx.path;
  if (!/\.tex$/i.test(filePath)) return;
  const input = filePath === ctx.path ? active : ctx.buffer(filePath) ??
    (await bridge.invoke<{ content: string }>('file.read', { path: filePath })).content;
  if (!input || !ctx.current()) return;
  const header = extractPreamble(input);
  if (!header) return;
  // Preserve package options and local definitions before \documentclass as well.
  const preamble = input.slice(0, header.bodyStart).replace(/\\begin\s*\{document\}$/, '');
  if (unsafe.test(preamble)) return;
  const prefix = active.slice(0, ctx.from);
  const counters = estimateCounters(prefix);
  const count = figureCount(prefix);
  if (count !== undefined) counters.figure = count;
  let engine = profile?.engine || ctx.engine;
  if (engine === 'auto' || engine === 'latexmk') {
    const program = /^[ \t]*%[ \t]*!tex[ \t]+(?:ts-)?program[ \t]*=[ \t]*(xelatex|lualatex|pdflatex)[ \t]*$/im;
    const directive = (!profile && program.exec(magic)) || program.exec(input.slice(0, 8192).split(/\r?\n/, 25).join('\n'));
    // The named wrapper is unavailable for one-shot fragments. Prefer the
    // current in-memory root over the last saved document class.
    engine = directive ? directive[1].toLowerCase() :
      /luacode|luatexja|lualatex/.test(preamble) ? 'lualatex' :
      /xeCJK|\{ctex|ctexart|ctexrep|ctexbook|\{fontspec\}/.test(preamble) ? 'xelatex' : 'pdflatex';
  }
  const source = header.slides ? '\\begin{frame}\n' + latex + '\n\\end{frame}' : latex;
  return { filePath, engine, preamble, source, counters, slides: header.slides };
}

type Job = NonNullable<Awaited<ReturnType<typeof figureJob>>>;

async function typeset(job: Job, isolateCache: boolean, lease: Lease, signal: AbortSignal): Promise<PreviewDone> {
  const { generation, revision } = lease;
  const { filePath, engine, preamble, source, slides, counters } = job;
  const prepared = await bridge.invoke<{ ok: boolean; preambleHash: string }>(previewRpc.prepare,
    { filePath, engine, preamble, slides, generation, isolateCache });
  if (signal.aborted || !lease.current() || !prepared?.ok) throw Error('Preview unavailable');
  const preambleHash = prepared.preambleHash;
  return new Promise((resolve, reject) => {
    const stop = () => {
      off();
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => { stop(); reject(Error('Preview cancelled')); };
    const off = bridge.on(previewRpc.done, (ev: PreviewDone) => {
      if (ev.generation !== generation || ev.revision !== revision || ev.preambleHash !== preambleHash) return;
      stop();
      if (lease.current() && ev.outcome === 'ok' && ev.pdfPath && ev.previewPage >= 2) resolve(ev);
      else reject(Error('Typesetting failed'));
    });
    signal.addEventListener('abort', cancel, { once: true });
    void bridge.invoke<{ ok: boolean }>(previewRpc.request, { generation, revision, preambleHash, source, counters })
      .then(res => { if (!res?.ok) cancel(); }, cancel);
  });
}

async function paint(ev: PreviewDone, signal: AbortSignal) {
  const [{ openAuthenticPdfTask }, { computeInkedCropBounds }] = await Promise.all([
    import('../../pdf/pdfViewer'), import('../../pdf/pdfPreviewLens'),
  ]);
  if (signal.aborted) return;
  const loading = openAuthenticPdfTask(ev.pdfPath, true);
  let rendering: import('pdfjs-dist').RenderTask | undefined;
  const pageCanvas = document.createElement('canvas');
  let destroyed: Promise<void> | undefined;
  const cleanup = () => {
    rendering?.cancel();
    destroyed ??= loading.destroy().catch(() => {});
  };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    const pdf = await loading.promise;
    if (signal.aborted || pdf.numPages < ev.previewPage) return;
    // A deferred two-column float can land after an empty page.
    for (let no = ev.previewPage; no <= Math.min(ev.previewPage + 1, pdf.numPages); ++no) {
      const page = await pdf.getPage(no);
      if (signal.aborted) return;
      const { width, height } = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 3072 / Math.max(width, height), Math.sqrt(2400000 / (width * height)));
      if (!Number.isFinite(scale) || scale <= 0) return;
      const viewport = page.getViewport({ scale });
      pageCanvas.width = Math.ceil(viewport.width);
      pageCanvas.height = Math.ceil(viewport.height);
      const ctx = pageCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) return;
      rendering = page.render({ canvasContext: ctx, viewport });
      await rendering.promise;
      rendering = undefined;
      if (signal.aborted) return;
      const pixels = ctx.getImageData(0, 0, pageCanvas.width, pageCanvas.height).data;
      const crop = computeInkedCropBounds(pixels, pageCanvas.width, pageCanvas.height, { padding: 15 * scale });
      if (!crop) continue;
      const result = document.createElement('canvas');
      result.setAttribute('aria-label', t('figure.texPreview'));
      result.width = crop.width;
      result.height = crop.height;
      result.dataset.page = String(no);
      const ink = result.getContext('2d', { alpha: false });
      if (!ink) return;
      ink.drawImage(pageCanvas, -crop.x, -crop.y);
      result.style.cssText = 'max-width:100%;max-height:100%;object-fit:contain;border-radius:10px;box-shadow:var(--shadow-card)';
      return result;
    }
  } finally {
    signal.removeEventListener('abort', cleanup);
    cleanup();
    pageCanvas.width = pageCanvas.height = 0;
    await destroyed;
  }
}

export function mountFigureTex(box: HTMLElement, ctx: FigureTexHost | undefined, source: () => string | null): () => void {
  const toolbar = box.querySelector<HTMLElement>('.wb-toolbar');
  const grid = box.querySelector<HTMLElement>('#fig-grid');
  if (!ctx || !toolbar || !grid || !bridge.isNative) return () => {};
  const button = document.createElement('button');
  button.id = 'fig-tex';
  button.type = 'button';
  button.className = 'btn-subtle';
  button.textContent = t('figure.texPreview');
  button.setAttribute('aria-pressed', 'false');
  toolbar.prepend(button);
  const surface = document.createElement('div');
  surface.id = 'fig-tex-view';
  surface.setAttribute('role', 'status');
  surface.style.cssText = 'display:flex;align-items:center;justify-content:center;flex:1;min-height:0;color:var(--ink-muted);font-size:13px';
  const events = new AbortController();
  let job: AbortController | undefined, shown: HTMLCanvasElement | undefined;
  const reset = () => {
    job?.abort();
    job = undefined;
    if (shown) shown.width = shown.height = 0;
    shown = undefined;
    surface.replaceChildren();
    surface.remove();
    grid.style.removeProperty('display');
    button.textContent = t('figure.texPreview');
    button.setAttribute('aria-pressed', 'false');
  };
  const run = async () => {
    if (job) { reset(); return; }
    const task = job = new AbortController();
    const signal = task.signal;
    const active = () => !signal.aborted && box.isConnected && !box.closest('[inert]');
    grid.style.display = 'none';
    grid.after(surface);
    button.textContent = t('figure.backToLayout');
    button.setAttribute('aria-pressed', 'true');
    surface.textContent = t('previewPreparing');
    const timer = window.setTimeout(() => {
      if (active()) surface.textContent = t('previewFailed');
      task.abort();
    }, 110000);
    let lease: Lease | undefined;
    const release = () => { clearTimeout(timer); lease?.release(); lease = undefined; };
    signal.addEventListener('abort', release, { once: true });
    try {
      const latex = source();
      if (!ctx.current()) { surface.textContent = t('figure.stale'); return; }
      if (!latex) { surface.textContent = t(grid.querySelector('.fig-card') ? 'figure.invalid' : 'figure.noImages'); return; }
      if (!ctx.path) { surface.textContent = t('figure.saveFirst'); return; }
      const input = await figureJob({ ...ctx, current: () => active() && ctx.current() }, latex);
      if (!active()) return;
      if (!input || !ctx.current()) { surface.textContent = t('figure.noPreamble'); return; }
      lease = ctx.claim();
      surface.textContent = t('previewWaiting');
      const result = await typeset(input, ctx.isolateCache, lease, signal);
      if (!active()) return;
      surface.textContent = t('previewDrawing');
      const canvas = await paint(result, signal);
      if (!canvas) throw Error('No rendered figure');
      if (!active() || !lease?.current() || source() !== latex) {
        canvas.width = canvas.height = 0;
        if (active()) reset();
        return;
      }
      shown = canvas;
      surface.replaceChildren(canvas);
    } catch {
      if (active()) surface.textContent = t('previewFailed');
    } finally {
      signal.removeEventListener('abort', release);
      release();
    }
  };
  const options = { signal: events.signal };
  button.addEventListener('click', run, options);
  const onChange = () => { if (job) reset(); };
  box.addEventListener('input', onChange, options);
  box.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('#fig-add,#fs-prev,#fs-next,#fs-del,#fs-replace')) onChange();
  }, { ...options, capture: true });
  const offCompile = bridge.on('compile.state', (ev: { compiling?: boolean }) => { if (ev.compiling) onChange(); });
  const offExternal = bridge.on('file.externalChanged', onChange);
  const offConflict = bridge.on('file.conflictDetected', onChange);
  const dispose = () => {
    events.abort();
    offCompile();
    offExternal();
    offConflict();
    reset();
    button.remove();
  };
  return dispose;
}
