import './scene.css';
import { nativePaper, projectMap } from '../../ui/applePaper';
import { tr } from '../../ui/i18n';
import { mountMapLens } from './staticLens';
import { layoutScene, mapFontSize, mapTitle, type MapItem, type MapLayout } from './layout';
import { nodeLabel } from './nodeLabel';
import { mountObjectContent } from './objectContent';
import type { PaperGraph, PaperLang, PaperLevel, PaperNode } from './types';

export interface SceneOptions {
  graph: PaperGraph;
  selected: PaperNode;
  level: PaperLevel;
  lang: PaperLang;
  width: number;
  height: number;
  page: number;
  onSelect(node: PaperNode): void;
  onActivate(node: PaperNode): void;
  onPage(delta: number): void;
}

const span = (host: HTMLElement, cls: string, text = '') => {
  const child = document.createElement('span');
  child.className = cls;
  child.textContent = text;
  host.append(child);
  return child;
};
const svg = <K extends keyof SVGElementTagNameMap>(tag: K) =>
  document.createElementNS('http://www.w3.org/2000/svg', tag);

function connectors(plan: MapLayout) {
  const root = svg('svg');
  root.setAttribute('aria-hidden', 'true');
  root.classList.add('pm-connections');
  for (const { path, tone, primary, edge, from = edge?.from, to = edge?.to, spine } of plan.wires) {
    const link = svg('path');
    link.setAttribute('d', path);
    if (primary) link.dataset.pmLink = '';
    if (from) link.dataset.pmFrom = from;
    if (to) link.dataset.pmTo = to;
    if (spine) link.dataset.pmSpine = '';
    if (edge) {
      link.dataset.pmEdge = edge.kind;
      link.dataset.origin = edge.origin;
      if (edge.origin === 'inferred') link.setAttribute('stroke-dasharray', '3 5');
    }
    link.classList.add('pm-' + tone);
    root.append(link);
  }
  for (const { x, y, tone, joint } of plan.dots) {
    const dot = svg('circle');
    dot.setAttribute('cx', String(x));
    dot.setAttribute('cy', String(y));
    dot.setAttribute('r', joint ? '5' : tone === 'quiet' ? '2.9' : '4');
    dot.classList.add('pm-' + tone);
    if (joint) dot.classList.add('pm-joint');
    root.append(dot);
  }
  return root;
}

function caption(button: HTMLElement, item: MapItem, lang: PaperLang) {
  const { node, role, edge } = item;
  const kind = nodeLabel(node, lang);
  const direct = ['section', 'document', 'reference'].includes(node.kind);
  const title = mapTitle(node, role === 'focus', kind);
  const showKind = !direct && title !== kind;
  const inferred = edge?.origin === 'inferred';
  const detail = inferred ? tr(lang, 'map.inferred') : '';
  const label = [detail, showKind ? kind : '', title].filter(Boolean).join(' ');
  button.title = label + ' · ' + node.filePath.split(/[\\/]/).pop() + ' ' + node.startLine;
  button.setAttribute('aria-label', label + ' · ' + tr(lang, 'preflight.line', { line: node.startLine }));
  const head = span(button, 'pm-caption');
  if (inferred) span(head, 'pm-qualifier', detail);
  const excerpt = role === 'focus' && item.media && (node.kind === 'footnote' ||
    node.kind === 'quote' || (node.kind === 'reference' && !node.bib));
  const short = role === 'focus' && showKind && (item.w < 202 ||
    (node.kind === 'theorem' && (node.number || item.w < 315)));
  if (excerpt || short || (role === 'branch' && node.kind === 'footnote')) {
    span(head, 'pm-name', kind);
  } else if (role === 'heading' || role === 'context' || role === 'compact' || !showKind ||
      (role === 'focus' && item.w < 264 && item.lines === 2)) {
    span(head, 'pm-name', title);
  } else {
    span(head, 'pm-kind', kind);
    span(head, 'pm-subject', title);
  }
  if (/[\u3040-\u30ff\u3400-\u9fff]/.test(title)) head.classList.add('pm-cjk');
  if (item.lines && item.lines > 1 && !inferred) {
    head.classList.add('pm-wrap');
    if (item.lines === 3) head.classList.add('pm-long');
  }
  return head;
}

function gutter(button: HTMLElement, head: HTMLElement, plan: MapLayout) {
  const { focus, origin } = plan;
  const line = String(focus.node.startLine);
  const right = focus.x + focus.w - origin.x;
  const top = origin.y - focus.y;
  const number = span(button, 'pm-number', line);
  number.style.right = right + 'px';
  number.style.top = top - 18 + 'px';
  head.style.top = top - 19 - (focus.lines === 2 ? (focus.footer ? 23 : !focus.media ? 11 : 0) : 0) + 'px';
  head.style.right = right + 9 + line.length * 11 + 'px';
  const mark = span(button, 'pm-mark');
  mark.dataset.pmLine = '';
  mark.style.right = right + 'px';
  mark.style.top = top - 1 + 'px';
  return mark;
}

function pager(plan: MapLayout, opts: SceneOptions) {
  const bar = document.createElement('div');
  bar.className = 'pm-scenes-pages';
  for (const delta of [-1, 1]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.pmPage = delta > 0 ? 'next' : 'prev';
    button.setAttribute('aria-label', tr(opts.lang, delta > 0 ? 'map.nextGroup' : 'map.prevGroup'));
    button.addEventListener('click', () => opts.onPage(delta));
    bar.append(button);
    if (delta < 0) span(bar, '', (plan.page + 1) + ' / ' + plan.pages);
  }
  return bar;
}

export function mountScene(host: HTMLElement, opts: SceneOptions) {
  const { graph, selected, level, width, height, page, lang } = opts;
  const plan = layoutScene(graph, selected, level, width, height, page);
  const root = document.createElement('div');
  root.className = 'pm-scene';
  if (level === 'source') root.dataset.pmRail = '';
  root.style.setProperty('--pm-size', mapFontSize(width) + 'px');
  const controller = new AbortController();
  let focus!: HTMLButtonElement;
  let origin!: HTMLElement;
  for (const item of plan.items) {
    const { node, role, x, y, w, h } = item;
    const active = role === 'focus';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pm-node pm-' + role;
    button.dataset.pmNode = node.id;
    button.dataset.kind = node.kind;
    Object.assign(button.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    if (item.align) button.style.textAlign = item.align;
    if (item.align === 'right') button.dataset.end = '';
    if (item.footer) button.dataset.footer = '';
    root.append(button);
    const head = caption(button, item, lang);
    if (active) {
      focus = button;
      focus.classList.add('selected');
      focus.setAttribute('aria-current', 'true');
      origin = gutter(focus, head, plan);
      if (level === 'source') span(focus, 'pm-port').dataset.pmPort = '';
    }
    if (item.media) {
      const media = span(button, 'pm-media');
      if (nativePaper && active && level === 'source' && node.kind === 'equation') {
        const identity = node.label ?? node.labels?.[0] ?? node.tag;
        if (identity) media.dataset.sourceKey = identity;
      }
      const inset = active ? node.kind === 'reference' ? 18 : 14 : 0;
      const mediaWidth = Math.floor(w - 2 * inset);
      Object.assign(media.style, {
        top: (active && !item.footer ? h - inset - item.media : inset) + 'px',
        left: inset + 'px', width: mediaWidth + 'px', height: item.media + 'px',
      });
      mountObjectContent(media, node, {
        signal: controller.signal, mode: active ? 'focus' : 'satellite', lang,
        rootPath: graph.rootPath, graphicsPaths: graph.graphicsPaths, width: mediaWidth, height: item.media,
      });
      if (!active) head.style.top = item.media + 6 + 'px';
    }
    button.addEventListener('click', () => active ? opts.onActivate(node) : opts.onSelect(node));
    button.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      opts.onActivate(node);
    });
  }
  root.append(connectors(plan));
  if (plan.pages > 1) root.append(pager(plan, opts));
  host.append(root);
  const release = nativePaper ? projectMap(focus, () => mountMapLens(root, focus)) : mountMapLens(root, focus);
  return {
    selected: focus, origin, pages: plan.pages,
    dispose() {
      release();
      controller.abort();
      root.remove();
    },
  };
}
