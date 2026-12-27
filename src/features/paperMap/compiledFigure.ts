import type { PDFDocumentLoadingTask, PDFPageProxy } from 'pdfjs-dist';
import { bridge } from '../../bridge/nativeBridge';
import { IS_MACOS, basenamePath, dirnamePath, joinPlatformPath, normalizePathForCompare as key } from '../../bridge/platform';
import { setCompiledFigureProvider } from './objectContent';
import { locateTypesetBox, type TypesetBox } from './compiledBox';
import { imageChoices } from './objectImages';
import type { ContentOptions, PaperNode } from './types';

interface Build { rootPath: string; pdfPath: string; sourceGeneration?: string }
type Resolve = () => Build | undefined;

const MiB = 1024 * 1024;
function local(path: string) {
  if (IS_MACOS) return /^\/[^/\\\0]/.test(path) && !/[\\\0]/.test(path) && !path.split('/').includes('..');
  return /^[a-z]:[\\/][^:\0]+$/i.test(path) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path);
}

async function snapshot(build: Build, node: PaperNode, opts: ContentOptions) {
  const { rootPath, pdfPath } = build;
  const sidecar = pdfPath.slice(0, -4) + '.synctex';
  const folder = dirnamePath(rootPath);
  const relative = key(dirnamePath(node.filePath)).slice(key(folder).length).replace(/^\//, '');
  const assets = (node.images || []).map(name => imageChoices(name, opts.graphicsPaths || [], relative));
  const paths = assets.flat().map(file => joinPlatformPath(folder, file));
  if (paths.length > 91 || assets.some(a => !a.length)) return;
  const stats: { exists?: boolean; mtimeMs?: number; size?: number }[] = await bridge.invoke('file.statMany', {
    paths: [rootPath, node.filePath, pdfPath, sidecar + '.gz', sidecar, ...paths],
  });
  const [root, source, pdf, gzip, plain] = stats;
  const compressed = (gzip?.mtimeMs ?? 0) >= (plain?.mtimeMs ?? 0);
  const sync = compressed ? gzip : plain;
  if (!sync?.exists || !sync.size || sync.size > (compressed ? 2 : 6) * MiB ||
      !pdf?.exists || !pdf.size || pdf.size > 32 * MiB || !root?.exists || !source?.exists ||
      !root.mtimeMs || !source.mtimeMs || !pdf.mtimeMs || !sync.mtimeMs ||
      Math.max(root.mtimeMs, source.mtimeMs) > Math.min(pdf.mtimeMs, sync.mtimeMs) ||
      Math.abs(sync.mtimeMs - pdf.mtimeMs) > 120_000) return;
  // Don't show a pre-replacement plate when the TeX source hasn't changed.
  // Ambiguous graphicspaths must not select an unrelated file by basename.
  let at = 5;
  for (const choices of assets) {
    const hits = stats.slice(at, at + choices.length).filter(file => file?.exists);
    if (hits.length !== 1 || !hits[0].mtimeMs || !hits[0].size ||
        hits[0].mtimeMs > Math.min(pdf.mtimeMs, sync.mtimeMs)) return;
    at += choices.length;
  }
  const name = basenamePath(sidecar) + (compressed ? '.gz' : '');
  const sourceStamp = [root, source, ...stats.slice(5)].map(f => [f?.size, f?.mtimeMs].join(',')).join('|');
  return { sourceStamp, stamp: [pdfPath, pdf.size, pdf.mtimeMs, name, sync.size, sync.mtimeMs, build.sourceGeneration].join('|'),
    directory: dirnamePath(pdfPath), name, compressed, size: sync.size };
}

async function readSidecar(docDir: string, relPath: string, size: number, signal: AbortSignal) {
  const file = await bridge.invoke('collab.readFileBase64', { docDir, relPath });
  signal.throwIfAborted();
  if (file.ok && file.bytesBase64 && file.size === size && file.bytesBase64.length === Math.ceil(size / 3) * 4) {
    const raw = atob(file.bytesBase64);
    if (raw.length !== size) return;
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i++) data[i] = raw.charCodeAt(i);
    return data;
  }
}

// Render only the box, never a full page-sized intermediate bitmap.
async function paint(page: PDFPageProxy, box: TypesetBox, opts: ContentOptions, table: boolean) {
  const { signal } = opts;
  const base = page.getViewport({ scale: 1 });
  if (base.rotation || base.viewBox[0] || base.viewBox[1] || page.userUnit !== 1 ||
      !(box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0) ||
      box.height > base.height * .85 || box.width > base.width) return;
  // In tabularx the caption can touch the first horizontal rule.
  const pad = table ? 0 : 2;
  const x = Math.max(0, box.x - pad), y = Math.max(0, box.y - pad);
  const width = box.width + 2 * pad, height = box.height + 2 * pad;
  if (x + width > base.width + 2 * pad || y + height > base.height + 2 * pad) return;
  const pixels = opts.mode === 'satellite' ? 88_000 : 350_000;
  const dpr = Math.min(2, Math.max(1.25, window.devicePixelRatio || 1));
  const scale = Math.min(4, (opts.width || 320) * dpr / width, (opts.height || 160) * dpr / height,
    Math.sqrt(pixels / (width * height)));
  if (!(scale > 0) || height * scale < 4) return;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) { canvas.width = canvas.height = 0; return; }
  let keep = false;
  try {
    const render = page.render({ canvasContext: ctx, viewport, transform: [1, 0, 0, 1, -x * scale, -y * scale] });
    const cancel = () => render.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try { await render.promise; }
    finally { signal.removeEventListener('abort', cancel); }
    signal.throwIfAborted();
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 0; i < data.length && ink < 8; i += 4)
      if (Math.min(data[i], data[i + 1], data[i + 2]) < 230) ink++;
    if (ink < 8) return;
    canvas.dataset.compiled = 'synctex';
    if (box.caption) canvas.dataset.caption = 'true';
    canvas.dataset.page = String(box.page);
    canvas.dataset.bounds = [box.x, box.y, box.width, box.height].map(v => v.toFixed(2)).join(',');
    keep = true;
    return canvas;
  } finally {
    if (!keep) canvas.width = canvas.height = 0;
  }
}

// Share work between visible nodes only. As soon as the last request ends,
// neither the PDF worker nor the compressed source index has an owner.
export function installCompiledFigures(resolve: Resolve): () => void {
  interface Session {
    count: number;
    controller: AbortController;
    bytes: ReturnType<typeof readSidecar>;
    task?: PDFDocumentLoadingTask;
  }
  const sessions = new Map<string, Session>();
  let closed = false;
  const stop = (stamp: string, s: Session) => {
    if (sessions.get(stamp) !== s) return;
    sessions.delete(stamp);
    s.controller.abort();
    void s.task?.destroy().catch(() => {});
  };
  const remove = setCompiledFigureProvider(async (node, opts) => {
    const build = resolve();
    if (closed || !build || (bridge.transport !== 'webview2' && !(IS_MACOS && bridge.transport === 'webkit')) || opts.signal.aborted ||
        ![build.rootPath, build.pdfPath, node.filePath].every(local) || !/\.pdf$/i.test(build.pdfPath) ||
        key(build.rootPath) !== key(opts.rootPath) ||
        !key(node.filePath).startsWith(key(dirnamePath(build.rootPath)).replace(/\/?$/, '/'))) return;
    const current = () => {
      const now = resolve();
      return !closed && !opts.signal.aborted && now?.pdfPath === build.pdfPath && now.rootPath === build.rootPath &&
        now.sourceGeneration === build.sourceGeneration;
    };
    const snap = await snapshot(build, node, opts);
    if (!snap || !current()) return;
    const { stamp } = snap;
    let session = sessions.get(stamp);
    if (!session) {
      const controller = new AbortController();
      const bytes = readSidecar(snap.directory, snap.name, snap.size, controller.signal);
      sessions.set(stamp, session = { controller, count: 0, bytes });
    }
    const shared = session;
    shared.count++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--shared.count === 0) stop(stamp, shared);
    };
    opts.signal.addEventListener('abort', release, { once: true });
    let canvas: HTMLCanvasElement | undefined;
    try {
      const bytes = await shared.bytes;
      if (!bytes || !current()) return;
      const box = await locateTypesetBox(bytes, snap.compressed, node, build.rootPath, opts.signal);
      if (!box || !current()) return;
      const { openAuthenticPdfTask } = await import('../../pdf/pdfViewer');
      if (!current()) return;
      const task = shared.task ??= openAuthenticPdfTask(build.pdfPath);
      const pdf = await task.promise;
      if (box.page > pdf.numPages || !current()) return;
      const page = await pdf.getPage(box.page);
      if (!current()) return;
      canvas = await paint(page, box, opts, node.kind === 'table');
      if (!canvas || !current()) return;
      const fresh = await snapshot(build, node, opts);
      if (fresh?.stamp !== stamp || fresh.sourceStamp !== snap.sourceStamp || !current()) return;
      const completed = canvas;
      canvas = undefined;
      return completed;
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
      opts.signal.removeEventListener('abort', release);
      release();
    }
  });
  return () => {
    closed = true;
    remove();
    for (const [stamp, session] of sessions) stop(stamp, session);
  };
}
