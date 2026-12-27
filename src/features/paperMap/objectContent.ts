import './objectContent.css';
import { nativePaper } from '../../ui/applePaper';
import { tr } from '../../ui/i18n';
import type { ContentOptions, MountContent, PaperNode } from './types';
import { nodeLabel } from './nodeLabel';
import { algorithmExcerpt, canCompose, codeExcerpt, columnWeights, excerptText, graphicPanels, mathRuns, noteText, plainTex, previewTable } from './objectModel';
import { enqueue, fillFigure } from './objectMedia';

type CompiledFigureProvider = (node: PaperNode, opts: ContentOptions) => Promise<HTMLCanvasElement | undefined>;
// A transient tooltip can open on top of a live map. Removing its provider
// must not orphan the map's current or subsequent rendering requests.
const providers = new Set<CompiledFigureProvider>();
let compiledFigure: CompiledFigureProvider | undefined;

export function setCompiledFigureProvider(provider: CompiledFigureProvider) {
  providers.add(provider);
  compiledFigure = provider;
  return () => {
    providers.delete(provider);
    if (compiledFigure === provider) compiledFigure = [...providers].at(-1);
  };
}

function append<K extends keyof HTMLElementTagNameMap>(host: HTMLElement, tag: K, cls = '', text = '') {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (text) item.textContent = text;
  host.append(item);
  return item;
}

// Emit usable text immediately. Replace just the mathematical runs once KaTeX
// is ready, leaving the editor's independent formula bubble untouched.
function compose(signal: AbortSignal) {
  let slots = 14;
  const math = async (host: HTMLElement, tex: string, displayMode: boolean) => {
    const span = append(host, 'span', 'po-math', tex);
    if (slots-- <= 0 || tex.length > 1024) return;
    try {
      const { loadKatex, getMergedKatexMacros } = await import('../../editor/mathPreview');
      if (signal.aborted) return;
      const katex = await loadKatex();
      if (signal.aborted) return;
      katex.render(tex, span, {
        displayMode, throwOnError: true, trust: false, maxExpand: 500, maxSize: 10, strict: false,
        macros: getMergedKatexMacros(),
      });
      if (displayMode) {
        if (nativePaper && host.closest('.pm-focus')) {
          // Fit the KaTeX run itself. An intrinsic grid track can report the
          // clipped size, and older WebKit snapshots can miss a translation.
          host.style.position = 'relative';
          host.style.height = 'var(--po-h)';
          const run = span.querySelector<HTMLElement>('.katex');
          if (!run) return;
          Object.assign(span.style, {position:'absolute', left:'0', top:'0', transformOrigin:'center'});
          const fit = () => {
            if (signal.aborted || !span.isConnected) return;
            const before = span.style.cssText + run.style.fontSize;
            run.style.removeProperty('font-size');
            span.style.transform = 'none';
            const ratio = () => Math.min(1, (host.clientWidth-6)/span.offsetWidth, (host.clientHeight-8)/span.offsetHeight);
            const k = ratio();
            if (k > 0 && k < 1) {
              const size = parseFloat(getComputedStyle(run).fontSize);
              run.style.fontSize = Math.floor(size*k*10)/10 + 'px';
              const residual = ratio();
              if (residual > 0 && residual < 1) span.style.transform = 'scale(' + residual + ')';
            }
            span.style.left = (host.clientWidth-span.offsetWidth)/2 + 'px';
            span.style.top = (host.clientHeight-span.offsetHeight)/2 + 'px';
            if (before !== span.style.cssText + run.style.fontSize && host.closest('[data-paper-ink]')) {
              host.dispatchEvent(new Event('texline-math-fit',{bubbles:true}));
            }
          };
          fit();
          if (document.fonts.status === 'loading') void document.fonts.ready.then(fit);
          return;
        }
        const scale = Math.min(1, host.clientWidth / span.offsetWidth, host.clientHeight / span.offsetHeight);
        if (scale > 0 && scale < 1) span.style.transform = 'scale(' + scale + ')';
      }
    } catch { span.textContent = tex; }
  };
  const prose = (host: HTMLElement, text: string) => {
    let pos = 0;
    const write = (part: string) => {
      const words = plainTex(part);
      if (pos && /^[\s~]/.test(part)) host.append(' ');
      host.append(words);
      if (words && /[\s~]$/.test(part)) host.append(' ');
    };
    for (const m of text.matchAll(mathRuns)) {
      if (m[0] === '\\$') continue;
      write(text.slice(pos, m.index));
      void math(host, m[1] ?? m[2] ?? m[3] ?? m[4], false);
      pos = m.index! + m[0].length;
    }
    write(text.slice(pos));
  };
  return { prose, math };
}

type Prose = ReturnType<typeof compose>['prose'];

function sourceExcerpt(root: HTMLElement, raw: string, opts: ContentOptions) {
  const pre = append(root, 'pre', 'po-raw', raw.trim().slice(0, 1200));
  pre.setAttribute('aria-label', tr(opts.lang, 'map.flow.source'));
}

function table(root: HTMLElement, raw: string, width: number, height: number, opts: ContentOptions, prose: Prose) {
  const compact = opts.mode === 'satellite';
  const line = compact ? 15 : 19;
  const columns = Math.max(2, Math.min(10, Math.floor(width / (compact ? 30 : 33))));
  const data = previewTable(raw, Math.max(2, Math.min(8, Math.floor((height - 4) / line))), columns);
  if (!data) return false;
  const table = append(root, 'table');
  const note = !compact && data.note && height - 22 >= data.rows.length * 16 ? data.note : '';
  const spacing = Math.min(compact ? 17 : 23, Math.floor((height - (note ? 22 : 4)) / data.rows.length));
  table.style.setProperty('--po-cell', spacing + 'px');
  const dense = data.rows.some(row => row.length > 6);
  if (dense) table.classList.add('po-dense');
  table.style.setProperty('--po-table', Math.min(compact ? 11 : dense ? 12 : 13, Math.floor(spacing * .74)) + 'px');
  const cols = append(table, 'colgroup');
  const weights = columnWeights(data);
  const total = weights.reduce((a, b) => a + b, 0);
  for (const weight of weights) append(cols, 'col').style.width = 100 * weight / total + '%';
  const body = append(table, 'tbody');
  for (const [i, cells] of data.rows.entries()) {
    const row = append(body, 'tr');
    for (const item of cells) {
      const header = i < data.headerRows;
      const td = append(row, header ? 'th' : 'td');
      td.colSpan = item.columns;
      td.rowSpan = item.rows;
      if (header && i + item.rows >= data.headerRows) td.classList.add('po-divider');
      else if (item.ruled) td.classList.add('po-rule');
      td.style.textAlign = item.align;
      td.title = item.text;
      prose(td, item.text);
    }
    if (data.wide) append(row, 'td', 'po-more', '…').setAttribute('aria-label', tr(opts.lang, 'map.preview.columns'));
  }
  if (data.more) {
    table.classList.add('po-truncated');
    table.setAttribute('aria-description', tr(opts.lang, 'map.preview.rows'));
  }
  if (note) {
    const caption = append(table, 'caption', 'po-table-note');
    caption.title = note;
    prose(caption, note);
  }
  return true;
}

function listing(root: HTMLElement, raw: string, height: number, code: boolean, opts: ContentOptions, prose: Prose) {
  const compact = opts.mode === 'satellite';
  const rows = code ? codeExcerpt(raw).map(text => ({ indent: 0, keyword: '' as const, text })) : algorithmExcerpt(raw);
  if (!rows.length || rows.length === 1 && !rows[0].text && !rows[0].keyword) {
    if (!raw.trim()) return false;
    sourceExcerpt(root, raw, opts);
    return true;
  }
  const block = append(root, 'div', 'po-listing');
  const count = Math.max(1, Math.min(8, Math.floor(height / (compact ? 15 : 20))));
  for (const [i, row] of rows.slice(0, count).entries()) {
    const line = append(block, 'div', 'po-step');
    append(line, 'span', 'po-index', String(i + 1));
    const text = append(line, 'span');
    if (code) text.textContent = row.text;
    else {
      text.style.paddingInlineStart = row.indent + 'em';
      if (row.keyword) append(text, 'strong', '', tr(opts.lang, `map.preview.step.${row.keyword}`) + ' ');
      prose(text, row.text);
    }
  }
  if (rows.length > count) {
    block.classList.add('po-truncated');
    block.setAttribute('aria-description', tr(opts.lang, 'map.preview.rows'));
  }
  return true;
}

function bibliography(root: HTMLElement, node: PaperNode, opts: ContentOptions) {
  const { author, year, venue, doi } = node.bib ?? {};
  if (!author && !year && !venue && !doi) return false;
  const byline = author ? plainTex(author).replace(/\s+and\s+/gi, ' · ') : '';
  if (byline) append(root, 'div', 'po-author', !venue && year ? byline + ' · ' + year : byline);
  const source = venue || !byline ? [venue, year].filter(Boolean).join(' · ') : '';
  if (source) append(root, 'div', 'po-source', plainTex(source));
  if (doi && (opts.mode === 'peek' || !root.textContent)) append(root, 'div', 'po-doi', doi);
  return !!root.textContent;
}

function illustration(root: HTMLElement, node: PaperNode, raw: string, opts: ContentOptions & { width: number; height: number },
                      staticTable?: (host: HTMLElement) => boolean) {
  const { width, height, signal } = opts;
  let panels = node.kind === 'figure' ? graphicPanels(raw, node.images) : [];
  // The position of a missing panel is significant: never compact B/C into A/B.
  if ((raw && (node.images?.length || 0) > panels.length) ||
      /\\(?:rotatebox|reflectbox|adjustbox|scalebox|resizebox)\b/.test(raw)) panels = [];
  const layer = append(root, 'div', 'po-images');
  const h = opts.mode === 'peek' && node.kind === 'figure' ? (panels.length === 2 ? 109 : 148) : height;
  layer.style.height = h + 'px';
  const fallback = () => {
    if (signal.aborted || staticTable?.(layer)) return;
    if (!panels.length) {
      if (raw.trim()) sourceExcerpt(layer, raw, opts);
      else append(layer, 'div', 'po-frame', node.label || nodeLabel(node, opts.lang));
      return;
    }
    const count = panels.length;
    const cols = count === 8 && width > 2 * h ? 4 : count > 4 || count === 3 && width > 3 * h ? 3 : Math.min(count, 2);
    const rows = Math.ceil(count / cols);
    layer.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
    layer.style.gridTemplateRows = 'repeat(' + rows + ', minmax(0, 1fr))';
    for (const [i, panel] of panels.entries()) {
      const frame = append(layer, 'div', 'po-frame');
      const split = count === 3 && cols === 2 && i === 0;
      if (split) frame.style.gridRow = 'span 2';
      fillFigure(frame, panel.file, node, opts, signal,
        { width: Math.ceil(width / cols), height: split ? h : Math.ceil(h / rows) }, panel.page);
    }
  };
  const provider = compiledFigure;
  if (!provider) {
    fallback();
    return;
  }
  const accepted = enqueue(signal, async () => {
    let canvas: HTMLCanvasElement | undefined;
    try {
      if (providers.has(provider)) canvas = await provider(node, { ...opts, height: h });
    } catch { /* A missing or stale PDF cannot replace the source preview. */ }
    if (!canvas || !canvas.width || !canvas.height || signal.aborted || !providers.has(provider)) {
      if (canvas) canvas.width = canvas.height = 0;
      fallback();
      return;
    }
    canvas.dataset.compiled ||= 'true';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', node.title || nodeLabel(node, opts.lang));
    append(layer, 'div', 'po-frame').append(canvas);
  });
  if (!accepted) fallback();
}

export const mountObjectContent: MountContent = (host, node, opts) => {
  if (opts.signal.aborted) return () => {};
  const ctrl = new AbortController();
  const root = append(host, 'div', 'paper-object');
  const close = () => {
    opts.signal.removeEventListener('abort', close);
    ctrl.abort();
    for (const canvas of root.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
    root.remove();
  };
  opts.signal.addEventListener('abort', close, { once: true });
  const { prose, math } = compose(ctrl.signal);
  const compact = opts.mode === 'satellite';
  const raw = (node.snippet || '').slice(0, 8192);
  const width = Math.max(1, Math.min(opts.width || (compact ? 148 : 304), 700));
  const height = Math.max(1, Math.min(opts.height || (compact ? 88 : 160), 320));
  root.dataset.kind = node.kind;
  root.dataset.mode = opts.mode;
  if (/[\u3400-\u9fff]/.test((node.title || '') + (node.bib?.venue || ''))) root.classList.add('po-cjk');
  root.style.setProperty('--po-h', height + 'px');
  root.style.setProperty('--po-lines', String(Math.min(5, Math.max(1, Math.floor(height / (compact ? 18 : 21))))));
  if (opts.width) root.style.width = width + 'px';

  let shown = false;
  if (node.kind === 'figure' || node.kind === 'table') {
    const typeset = node.kind === 'table' && compiledFigure;
    if (node.kind === 'figure' || typeset || !table(root, raw, width, height, opts, prose)) {
      illustration(root, node, raw, { ...opts, width, height, signal: ctrl.signal },
        typeset ? layer => table(layer, raw, width, height, opts, prose) : undefined);
    }
    shown = true;
  } else if (node.kind === 'algorithm' || node.kind === 'code') {
    shown = listing(root, raw, height, node.kind === 'code', opts, prose);
  } else if (node.kind === 'reference') {
    shown = bibliography(root, node, opts);
  } else if (node.mathTex?.trim()) {
    void math(append(root, 'div', 'po-display'), node.mathTex.slice(0, 1400), true);
    shown = true;
  }
  if (!shown) {
    const body = node.kind === 'footnote' || node.kind === 'quote' && !/^\s*\\begin\s*\{(?:quote|quotation|verse|poem|epigraph|blockquote)\*?\}/.test(raw)
      ? noteText(raw) : excerptText(raw) || node.summary || '';
    const excerpt = plainTex(body) && !/^\s*@\w+\s*[{(]/.test(body) ? body : '';
    const text = (excerpt || node.summary || node.key || node.label || node.title || nodeLabel(node, opts.lang)).slice(0, 800);
    if (canCompose(text)) prose(append(root, 'div', 'po-prose'), text);
    else sourceExcerpt(root, raw || text, opts);
  }
  if (opts.mode === 'peek' && node.title && node.env !== 'bibitem' && node.kind !== 'footnote' && node.kind !== 'quote' &&
      ![nodeLabel(node, opts.lang), nodeLabel({ ...node, number: '' }, opts.lang), root.textContent].includes(node.title)) {
    const title = append(root, 'div', 'po-title');
    prose(title, node.title.slice(0, 260));
    if (node.kind !== 'figure' && node.kind !== 'table') root.prepend(title);
  }
  return close;
};
