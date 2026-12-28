import { nodeLabel } from './nodeLabel';
import type { PaperGraph, PaperLang } from './types';

export type PeekLink = {
  incoming: boolean;
  text: string;
  filePath: string;
  line: number;
};

// Two short branches, never the whole project. Follow an incoming edge to
// the actual citation site, and an outgoing one to its definition.
export function peekLinks(graph: PaperGraph, id: string, lang: PaperLang): PeekLink[] {
  const order = new Map<string, boolean>();
  const sites = new Map<string, { filePath: string; line: number }>();
  for (const edge of graph.edges) {
    if (edge.origin !== 'explicit' || edge.from === edge.to || edge.kind === 'contains') continue;
    const incoming = edge.to === id;
    if (!incoming && edge.from !== id) continue;
    const other = incoming ? edge.from : edge.to;
    if (order.has(other) || (incoming ? sites.size : order.size - sites.size) >= 3) continue;
    order.set(other, incoming);
    if (incoming) sites.set(other, { filePath: edge.filePath, line: edge.line });
    if (order.size === 6) break;
  }
  if (!order.size) return [];
  const links: PeekLink[] = [];
  for (const node of graph.nodes) {
    const incoming = order.get(node.id);
    if (incoming === undefined) continue;
    const site = sites.get(node.id);
    const line = site?.line ?? node.startLine, filePath = site?.filePath ?? node.filePath;
    if (!filePath || line < 1) continue;
    const name = nodeLabel(node, lang);
    const title = node.title || node.label || node.key;
    const text = node.number || !title || title === name ? name : title.slice(0, 128);
    links.push({ incoming, filePath, line, text });
    if (links.length === order.size) break;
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
    ` H${tx + run} C${tx} ${y} ${tx + run} ${ty} ${tx} ${ty} h-${extent}`;
}
