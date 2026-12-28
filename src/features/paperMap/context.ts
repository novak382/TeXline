import { closeHoverTooltips, type EditorView, type Tooltip } from '@codemirror/view';
import type { HoverPeekProvider } from '../../editor/hoverPeek';
import { attachPreviewGlass } from '../../ui/liquidGlass';
import { tr } from '../../ui/i18n';
import { nodeLabel } from './nodeLabel';
import { mountObjectContent } from './objectContent';
import { installCompiledFigures } from './compiledFigure';
import type { PaperNode } from './types';
import { peekPath, type PeekLink } from './contextLinks';
export { peekLinks } from './contextLinks';
import './context.css';

const branch = '<svg aria-hidden="true" viewBox="0 0 18 16" fill="none" stroke="currentColor" stroke-width="1.35">' +
  '<path d="M3 8h3c4 0 3-5 7-5m-8 5c5 0 4 5 8 5"/><circle cx="2" cy="8" r="1.3"/>' +
  '<circle cx="14.5" cy="3" r="1.6"/><circle cx="14.5" cy="13" r="1.6"/></svg>';

export function makeObjectTooltip(
  pos: number, end: number, node: PaperNode, rootPath: string, graphicsPaths: string[] | undefined,
  provider: HoverPeekProvider, anchor: number,
  interaction?: { lock: (view: EditorView) => boolean; links: PeekLink[]; command: () => boolean },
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
      const jump = () => provider.onJumpToLine(provider.getPath?.() ? node.filePath : '', node.startLine,
        interaction ? node.startColumn : undefined);
      const jumpButton = button('po-jump', [tr(lang, 'peekJump'), file, node.startLine].join(' '),
        String(node.startLine), jump);
      let pinned: { top: number; left: number; bottom: number; right: number } | undefined;
      let line: SVGPathElement | undefined;
      let queued = 0;
      const trace = () => {
        if (!line || queued) return;
        queued = requestAnimationFrame(() => {
          queued = 0;
          if (signal.aborted || !dom.isConnected || !line) return;
          const first = view.coordsAtPos(pos), last = view.coordsAtPos(end, -1);
          const source = first && last && last.top < first.bottom
            ? { left: first.left, right: last.right, top: last.top, bottom: last.bottom } : view.coordsAtPos(anchor);
          const bounds = view.scrollDOM.getBoundingClientRect();
          const d = source && source.top >= bounds.top && source.bottom <= bounds.bottom &&
            source.right <= bounds.right && source.left >= bounds.left
            ? peekPath(dom.getBoundingClientRect(), jumpButton.getBoundingClientRect(), source) : '';
          if (line.getAttribute('d') === d) return;
          line.setAttribute('d', d);
          dom.classList.toggle('po-traced', !!d);
        });
      };
      const coords = () => {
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
      };

      if (interaction) {
        dom.classList.add('pm-peek');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('aria-hidden', 'true');
        svg.classList.add('po-line');
        line = document.createElementNS(svg.namespaceURI!, 'path') as SVGPathElement;
        line.setAttribute('pathLength', '1');
        svg.append(line);
        dom.append(svg);
        dom.addEventListener('animationend', trace, { signal });

        const related = document.createElement('div');
        related.className = 'po-links';
        related.setAttribute('role', 'group');
        related.setAttribute('aria-label', tr(lang, 'map.flow.relations'));
        for (const target of interaction.links) {
          const link = document.createElement('button');
          link.type = 'button';
          const location = target.line + (target.column ? ':' + target.column : '');
          const repeated = interaction.links.some(other => other !== target &&
            other.text === target.text && other.incoming === target.incoming);
          const shortFile = target.filePath.split(/[\\/]/).pop();
          const detail = repeated ? (target.filePath !== node.filePath ? shortFile + ':' : '') + location + ' · ' : '';
          link.textContent = (target.incoming ? '← ' : '→ ') + detail + target.text;
          link.title = [tr(lang, 'peekJump'), target.filePath, location].join(' ');
          if (provider.onOpenPaperMap && target.nodeId) link.title += '\n⌘ ' + tr(lang, 'map.open');
          link.addEventListener('mousedown', e => e.preventDefault(), { signal });
          link.addEventListener('click', e => {
            close();
            if (e.metaKey && provider.onOpenPaperMap && target.nodeId) provider.onOpenPaperMap(target.nodeId);
            else provider.onJumpToLine(provider.getPath?.() ? target.filePath : '', target.line, target.column);
          }, { signal });
          related.append(link);
        }
        related.addEventListener('keydown', e => {
          if (e.isComposing || e.metaKey || e.altKey || e.ctrlKey || !(e.target instanceof HTMLButtonElement)) return;
          const next = e.key === 'ArrowLeft' ? e.target.previousElementSibling :
            e.key === 'ArrowRight' ? e.target.nextElementSibling : null;
          if (next instanceof HTMLButtonElement) {
            e.preventDefault();
            e.stopPropagation();
            next.focus();
          }
        }, { signal });
        if (interaction.links.length) dom.append(related);
        const expand = (down: boolean) => {
          related.hidden = !down && !pinned;
        };
        expand(interaction.command());
        document.addEventListener('keydown', e => {
          if (e.key === 'Meta' && !e.repeat) expand(true);
        }, { capture: true, signal });
        document.addEventListener('keyup', e => {
          if (e.key === 'Meta') expand(false);
        }, { capture: true, signal });
        // Preserve the longer-lived theorem drawer independently of this
        // short-lived reference. Never pin an ambiguous article match.
        if (node.kind === 'theorem' && node.label) {
          const find = () => provider.getArticleStruct()?.theorems.filter(t => t.label === node.label);
          if (find()?.length === 1) {
            const keep = button('po-keep', tr(lang, 'peekPin'), tr(lang, 'peekPin'), () => {
              const matches = find();
              if (matches?.length === 1) provider.onPinTheorem(matches[0]);
            });
            jumpButton.before(keep);
          }
        }
        const pin = () => {
          if (pinned || !interaction.lock(view) || signal.aborted) return;
          pinned = coords();
          dom.classList.add('po-held');
          // Keep the target still for the second click of a double click.
          const reveal = window.setTimeout(() => expand(true), 420);
          signal.addEventListener('abort', () => clearTimeout(reveal), { once: true });
          content.setAttribute('aria-label', tr(lang, 'peekJump'));
          const dismiss = button('po-release', tr(lang, 'map.flow.close'), '×', () => {});
          jumpButton.before(dismiss);
        };
        content.setAttribute('aria-label', tr(lang, 'map.flow.pin'));
        content.tabIndex = 0;
        content.addEventListener('keydown', e => {
          if (e.key !== 'Enter' || e.repeat || e.target !== content || e.isComposing) return;
          e.preventDefault();
          if (pinned) { close(); jump(); }
          else pin();
        }, { signal });
        content.addEventListener('click', e => {
          const selection = document.getSelection();
          if (selection && !selection.isCollapsed && content.contains(selection.anchorNode)) return;
          if (!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey) pin();
        }, { signal });
        content.addEventListener('dblclick', e => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey) return;
          close(); jump();
        }, { signal });
        window.addEventListener('texline-paper-step', e => {
          if ((e as CustomEvent<number>).detail >= 0 || !provider.onOpenPaperMap || provider.isEnabled?.() === false) return;
          close();
          provider.onOpenPaperMap(node.id);
        }, { signal });
      }

      let disposeContent: (() => void) | undefined;
      let disposeCompiled: (() => void) | undefined;
      let releaseGlass: (() => void) | undefined;
      let timer: number | undefined;
      let observer: ResizeObserver | undefined;
      // Let the entrance and any late math layout settle before allocating
      // a single transient lens. Rapid sweeps never generate a displacement map.
      const fitGlass = () => {
        trace();
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (signal.aborted || !dom.isConnected) return;
          releaseGlass?.();
          releaseGlass = attachPreviewGlass(glass, document.documentElement.classList.contains('theme-dark'));
        }, 170);
      };

      return {
        dom, offset: { x: 0, y: 3 },
        getCoords: () => pinned ?? coords(),
        positioned: trace,
        mount() {
          dom.style.setProperty('--po-available', Math.max(1, view.scrollDOM.clientWidth - 18) + 'px');
          window.addEventListener('blur', close, { signal });
          window.addEventListener('resize', close, { signal });
          document.addEventListener('keydown', e => {
            if (e.key === 'Escape') close();
          }, { signal, capture: true });
          view.scrollDOM.addEventListener('scroll', () => {
            if (!pinned) return close();
            trace();
          }, { signal, passive: true });
          if ((node.kind === 'figure' || node.kind === 'table') && provider.getObjectBuild)
            disposeCompiled = installCompiledFigures(provider.getObjectBuild);
          disposeContent = mountObjectContent(content, node, { mode: 'peek', rootPath, graphicsPaths, lang, signal });
          observer = new ResizeObserver(fitGlass);
          observer.observe(dom);
        },
        destroy() {
          cancelAnimationFrame(queued);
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
