import type { PaperGraph, PaperNode } from './types';

export type Cursor = { file: string; line: number; col: number };

export function sameCursor(a: Cursor | undefined, b: Cursor) {
  return !!a && a.file === b.file && a.line === b.line && a.col === b.col;
}

function pathKey(file: string) {
  return file.startsWith('/') ? file : file.replace(/\\/g, '/');
}

export function containsCursor(node: PaperNode, cursor: Cursor) {
  // Editor columns are zero based. PaperGraph columns are one based and half open.
  const column = cursor.col + 1;
  return cursor.line >= node.startLine && cursor.line <= node.endLine &&
    (cursor.line !== node.startLine || column >= (node.startColumn ?? 1)) &&
    (cursor.line !== node.endLine || column < (node.endColumn ?? Infinity));
}

function order(a: PaperNode, b: PaperNode) {
  const priority = (n: PaperNode) => n.kind === 'document' ? 2 : n.kind === 'section' ? 1 : 0;
  return priority(a) - priority(b) || b.startLine - a.startLine ||
    (b.startColumn ?? 1) - (a.startColumn ?? 1) || a.endLine - b.endLine ||
    (a.endColumn ?? Infinity) - (b.endColumn ?? Infinity) || Number(!!b.row) - Number(!!a.row);
}

// Keep only the candidates intersecting the current line, never an index per
// source character. Moving one column should not rescan the document.
export function cursorLine(graph: PaperGraph, cursor: Cursor) {
  const { file, line } = cursor, path = pathKey(file);
  const candidates: PaperNode[] = [];
  const labels: { node: PaperNode; start: number; end: number }[] = [];
  for (const node of graph.nodes) {
    for (const site of node.labelSites ?? []) {
      const end = site.endLine ?? site.line;
      if (line >= site.line && line <= end && pathKey(site.filePath ?? node.filePath) === path)
        labels.push({ node, start: line === site.line ? site.column : 1,
          end: line === end ? site.endColumn ?? site.column + 1 : Infinity });
    }
    if (line >= node.startLine && line <= node.endLine && pathKey(node.filePath) === path)
      candidates.push(node);
  }
  candidates.sort(order);
  return { graph, file, line, at(pos: Cursor) {
    const col = pos.col + 1;
    return labels.find(l => col >= l.start && col < l.end)?.node ??
      candidates.find(n => containsCursor(n, pos)) ?? graph.nodes[0];
  } };
}

// A recycled snapshot ID, coordinate, or the mere fact that a title is empty
// cannot establish identity. Ambiguity in *either* snapshot releases a pin.
export function retainedNode(previous: PaperGraph, next: PaperGraph, old: PaperNode) {
  if (pathKey(previous.rootPath) !== pathKey(next.rootPath)) return;
  const file = pathKey(old.filePath);
  function matches(n: PaperNode): boolean {
    if (old.label) return n.label === old.label || !!n.labels?.includes(old.label);
    if (old.key) return n.key === old.key;
    if (n.kind !== old.kind || n.env !== old.env || pathKey(n.filePath) !== file) return false;
    if (old.kind === 'document') return true;
    if (old.title) return n.title === old.title;
    return !!old.snippet && old.snippet.length < 8192 && n.snippet === old.snippet;
  }
  if (previous.nodes.some(n => n !== old && matches(n))) return;
  let found: PaperNode | undefined;
  for (const n of next.nodes) {
    if (!matches(n)) continue;
    if (found || n.kind !== old.kind || !!n.row !== !!old.row || pathKey(n.filePath) !== file) return;
    found = n;
  }
  return found;
}
