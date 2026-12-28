import { nodeLabel } from './nodeLabel';
import type { PaperGraph, PaperLang } from './types';

export type PeekLink = {
  incoming: boolean;
  text: string;
  filePath: string;
  line: number;
  column?: number;
  nodeId?: string;
};

// Two short branches, never the whole project. Follow an incoming edge to
// the actual citation site, and an outgoing one to its definition.
export function peekLinks(graph: PaperGraph, id: string, lang: PaperLang, exact = false): PeekLink[] {
  const sites: Array<{ id: string; filePath: string; line: number; column?: number }> = [];
  const definitions = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.origin !== 'explicit' || edge.from === edge.to || edge.kind === 'contains') continue;
    // Multiple references in a single paragraph can have the same owning
    // node and line. Keep distinct command sites, even across input files.
    if (edge.to === id && sites.length < 3 && edge.filePath && edge.line > 0 &&
        !sites.some(s => s.filePath === edge.filePath && s.line === edge.line && s.column === edge.column)) {
      sites.push({ id: edge.from, filePath: edge.filePath, line: edge.line, column: edge.column });
    }
    if (edge.from === id && definitions.size < 3) definitions.add(edge.to);
    if (sites.length + definitions.size === 6) break;
  }
  const count = sites.length + definitions.size;
  if (!count) return [];
  const links: PeekLink[] = [];
  for (const node of graph.nodes) {
    const outgoing = definitions.has(node.id);
    if (!outgoing && !sites.some(site => site.id === node.id)) continue;
    const name = nodeLabel(node, lang);
    const title = node.title || node.label || node.key;
    const text = node.number || !title || title === name ? name : title.slice(0, 128);
    const add = (incoming: boolean, filePath: string, line: number, column?: number) => {
      if (!filePath || !Number.isSafeInteger(line) || line < 1) return;
      const link: PeekLink = { incoming, filePath, line, text };
      if (exact) {
        link.nodeId = node.id;
        if (column && Number.isSafeInteger(column) && column > 0) link.column = column;
      }
      links.push(link);
    };
    for (const site of sites) if (site.id === node.id) add(true, site.filePath, site.line, site.column);
    if (outgoing) add(false, node.filePath, node.startLine, node.startColumn);
    if (links.length === count) break;
  }
  return links;
}

type Rect = { left: number; top: number; right: number; bottom: number };

// A single hairline from the line number to the real source token. Route
// around the card, keeping the two ends horizontal in either placement.
export function peekPath(card: Rect, jump: Rect, text: Rect): string {
  const up = text.bottom <= card.top;
  if (!up && text.top < card.bottom) return '';
  // The hidden CSS underline occupies 8 px plus 3 px of button padding.
  const sx = jump.right - card.left - 11, sy = (jump.top + jump.bottom) / 2 - card.top + 5;
  const x = card.right - card.left, y = up ? -3 : card.bottom - card.top + 3;
  const tx = text.right - card.left, ty = text.bottom - card.top - 1;
  const extent = Math.min(22, Math.max(5, text.right - text.left));
  const d = up ? -1 : 1;
  const elbow = Math.min(18, Math.abs(y - sy) / 2);
  if (tx + 20 >= x) {
    const bend = Math.max(tx + 14, x + 8);
    return `M${sx} ${sy} C${bend} ${sy} ${bend} ${ty} ${tx} ${ty} h-${extent}`;
  }
  const run = Math.min(22, (x - tx) / 2);
  return `M${sx} ${sy} Q${x + 3} ${sy} ${x + 3} ${sy + d * elbow} V${y - d * elbow} Q${x + 3} ${y} ${x - run} ${y}` +
    ` H${tx + run} C${tx + run / 2} ${y} ${tx + run / 2} ${ty} ${tx} ${ty} h-${extent}`;
}
