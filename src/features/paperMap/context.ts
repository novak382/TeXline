import { closeHoverTooltips, type Tooltip } from '@codemirror/view';
import type { HoverPeekProvider } from '../../editor/hoverPeek';
import { attachPreviewGlass } from '../../ui/liquidGlass';
import { tr } from '../../ui/i18n';
import { nodeLabel } from './nodeLabel';
import { mountObjectContent } from './objectContent';
import { installCompiledFigures } from './compiledFigure';
import type { PaperNode } from './types';
import './context.css';

const branch = '<svg aria-hidden="true" viewBox="0 0 18 16" fill="none" stroke="currentColor" stroke-width="1.35">' +
  '<path d="M3 8h3c4 0 3-5 7-5m-8 5c5 0 4 5 8 5"/><circle cx="2" cy="8" r="1.3"/>' +
  '<circle cx="14.5" cy="3" r="1.6"/><circle cx="14.5" cy="13" r="1.6"/></svg>';

export function makeObjectTooltip(
  pos: number, end: number, node: PaperNode, rootPath: string, graphicsPaths: string[] | undefined,
  provider: HoverPeekProvider, anchor: number,
): Tooltip {
  return {
    pos, end, above: true,
    create(view) {
      const lang = provider.getLang(), label = nodeLabel(node, lang);
      const life = new AbortController(), { signal } = life;
      const dom = document.createElement('div');
      dom.className = 'paper-object-peek';
      dom.dataset.kind = node.kind;
      dom.setAttribute('role', 'group');
      dom.setAttribute('aria-label', label);
      const glass = document.createElement('div');
      glass.className = 'po-glass';
      const head = document.createElement('div');
      head.className = 'po-head';
      const content = document.createElement('div');
      content.className = 'po-content';
      dom.append(glass, head, content);

      const close = () => {
        if (!signal.aborted) view.dispatch({ effects: closeHoverTooltips });
      };
      function button(cls: string, title: string, text: string, action: () => void) {
        const el = document.createElement('button');
        el.className = cls;
        el.type = 'button';
        el.title = title;
        el.setAttribute('aria-label', title);
        el.textContent = text;
        el.addEventListener('mousedown', e => e.preventDefault(), { signal });
        el.addEventListener('click', () => { close(); action(); }, { signal });
        head.append(el);
        return el;
      }
      if (provider.onOpenPaperMap) {
        const map = button('po-map', tr(lang, 'map.open') + ' · ' + label, label, () => provider.onOpenPaperMap?.(node.id));
        map.insertAdjacentHTML('beforeend', branch);
      } else head.textContent = label;
      const file = node.filePath.split(/[\\/]/).pop();
      button('po-jump', [tr(lang, 'peekJump'), file, node.startLine].join(' '),
        String(node.startLine), () => provider.onJumpToLine(provider.getPath?.() ? node.filePath : '', node.startLine));

      let disposeContent: (() => void) | undefined;
      let disposeCompiled: (() => void) | undefined;
      let releaseGlass: (() => void) | undefined;
      let timer: number | undefined;
      let observer: ResizeObserver | undefined;
      // Let the entrance and any late math layout settle before allocating
      // a single transient lens. Rapid sweeps never generate a displacement map.
      const fitGlass = () => {
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (signal.aborted || !dom.isConnected) return;
          releaseGlass?.();
          releaseGlass = attachPreviewGlass(glass, document.documentElement.classList.contains('theme-dark'));
        }, 170);
      };

      return {
        dom, offset: { x: 0, y: 3 },
        getCoords() {
          const first = view.coordsAtPos(pos), last = view.coordsAtPos(end, -1);
          const wraps = !first || !last || last.top >= first.bottom;
          const start = wraps ? view.coordsAtPos(anchor) : first;
          if (!start) return { left: -10000, right: -10000, top: -10000, bottom: -10000 };
          const bounds = view.scrollDOM.getBoundingClientRect();
          const center = wraps ? start.left : (start.left + last.right) / 2;
          const width = dom.offsetWidth;
          const contentLeft = Math.max(bounds.left + 8, view.contentDOM.getBoundingClientRect().left);
          const left = Math.min(bounds.right - width - 8, Math.max(contentLeft, center - width / 2));
          return { top: start.top, bottom: start.bottom, left, right: left + width };
        },
        mount() {
          dom.style.setProperty('--po-available', Math.max(1, view.scrollDOM.clientWidth - 18) + 'px');
          window.addEventListener('blur', close, { signal });
          window.addEventListener('resize', close, { signal });
          document.addEventListener('keydown', e => {
            if (e.key === 'Escape') close();
          }, { signal, capture: true });
          view.scrollDOM.addEventListener('scroll', close, { signal, passive: true });
          if ((node.kind === 'figure' || node.kind === 'table') && provider.getObjectBuild)
            disposeCompiled = installCompiledFigures(provider.getObjectBuild);
          disposeContent = mountObjectContent(content, node, { mode: 'peek', rootPath, graphicsPaths, lang, signal });
          observer = new ResizeObserver(fitGlass);
          observer.observe(dom);
        },
        destroy() {
          observer?.disconnect();
          clearTimeout(timer);
          releaseGlass?.();
          disposeContent?.();
          disposeCompiled?.();
          life.abort();
        },
      };
    },
  };
}
