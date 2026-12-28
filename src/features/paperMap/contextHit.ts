import { citeCommand, codeBody, environments, group, refCommand, skipOptions, spaces } from './texScan';
import type { PaperGraph, PaperKind, PaperNode } from './types';

export type ObjectHit = {
  type: 'ref' | 'label' | 'citation' | 'direct';
  from: number;
  to: number;
  key?: string;
  kind?: PaperKind;
  atStart?: boolean;
};

const peekKinds = new Set<PaperKind>(['figure', 'table', 'algorithm', 'code', 'footnote', 'reference', 'quote', 'object']);

function keyHit(
  text: string, column: number, from: number, at: number, name: string, type: ObjectHit['type'],
): ObjectHit | undefined {
  const multi = name.endsWith('cites') || name.endsWith('range');
  let next = multi ? skipOptions(text, at, '(') : at;
  do {
    let arg = name === 'hyperref' ? group(text, next, '[') : group(text, skipOptions(text, next));
    if (arg && name.startsWith('volcite')) arg = group(text, skipOptions(text, arg.end));
    if (!arg) break;
    // A reference inside a prenote has its own target.
    if (column >= at && column < arg.start) return;
    if (column <= arg.end) {
      // Stop at the comma so CodeMirror releases a previous key.
      const start = Math.max(arg.start + 1, text.lastIndexOf(',', column - 1) + 1);
      const comma = text.indexOf(',', start);
      const end = arg.end - 1;
      const finish = comma < 0 ? end : Math.min(comma, end);
      const key = text.slice(start, finish).trim();
      if (!key || /[{}\\]/.test(key)) break;
      return { type, key, from: start === arg.start + 1 ? from : start, to: finish === end ? arg.end : finish };
    }
    from = next = arg.end;
  } while (multi);
}

// A position-preserving line with comments and \verb masked. No project
// scan until the pointer is actually over an object or reference.
export function objectHit(text: string, column: number): ObjectHit | undefined {
  if (text.length > 16384 || column < 0 || column > text.length) return;
  const command = /\\\\|\\([a-zA-Z@]+)\*?/g;
  let match: RegExpExecArray | null;
  while ((match = command.exec(text)) && match.index <= column) {
    if (!match[1]) continue;
    const cmd = match[1], name = cmd.toLowerCase(), from = match.index;
    const linked = name === 'label' ? 'label' : refCommand.test(cmd) ? 'ref' :
      citeCommand.test(cmd) || name === 'bibentry' || name === 'bibitem' ? 'citation' : null;
    if (linked) {
      const hit = keyHit(text, column, from, command.lastIndex, name, linked);
      if (hit) return hit;
      continue;
    }
    const environment = name === 'begin' || name === 'end';
    const caption = /^(?:caption|captionof|subcaption|figcaption|tblcaption|tablecaption|subfloat|subfigure|subtable|subcaptionbox|captionbox)$/.test(name);
    const image = name === 'includegraphics' || name === 'includesvg';
    const foot = /^(?:footnote(?:text)?|sidenote(?:text)?|endnote|thanks|marginpar)$/.test(name);
    const quote = /^(?:enquote|epigraph|(?:foreign|hyphen)?(?:text|block)c?quote|(?:foreign|hyphen)quote)$/.test(name);
    if (!(environment || caption || image || foot || quote)) continue;
    const at = foot || image ? group(text, command.lastIndex, '<')?.end ?? command.lastIndex : command.lastIndex;
    const open = spaces(text, skipOptions(text, at));
    if (text[open] !== '{') continue;
    let kind: PaperKind | undefined;
    let to = open + 1;
    let citedQuote = quote && name.endsWith('cquote') ? name : '';
    if (environment || image) {
      const arg = group(text, open);
      if (!arg) continue;
      if (environment) {
        const base = arg.text.trim().replace(/\*$/, '');
        kind = environments.find(([re]) => re.test(base))?.[1];
        if (!kind || !peekKinds.has(kind)) continue;
        if (name === 'begin' && kind === 'quote' && base.endsWith('cquote')) citedQuote = base;
      } else kind = 'figure';
      to = arg.end;
    } else if (foot) kind = 'footnote';
    else if (quote) kind = 'quote';
    else if (/^(?:figcaption|subfigure)$/.test(name)) kind = 'figure';
    else if (/^(?:tblcaption|tablecaption|subtable)$/.test(name)) kind = 'table';
    if (citedQuote) {
      let pos = environment ? to : at;
      if (/^(?:foreign|hyphen)/.test(citedQuote)) pos = group(text, pos)?.end ?? pos;
      const key = group(text, skipOptions(text, pos));
      if (key && column > key.start && column < key.end) {
        return keyHit(text, column, key.start, key.start, '', 'citation');
      }
    }
    // Body text stays quiet. Nested references remain independently hoverable.
    if (column < to || (column === to && (image || environment) && text[column] !== '\\')) {
      return { type: 'direct', from, to, kind, atStart: foot || quote };
    }
  }
}

function pathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase().replace(/(?:^|\/)\.\//g, m => m === './' ? '' : '/');
}

// null suppresses ambiguous jumps. undefined keeps existing math/theorem,
// unresolved citation and LSP fallbacks available.
export function resolveObjectHit(graph: PaperGraph, path: string, line: number, hit: ObjectHit, peekLabels = false): PaperNode | undefined | null {
  const local = pathKey(path);
  if (hit.key && graph.unresolved?.some(e => e.reason === 'ambiguous' && e.key === hit.key &&
      (hit.type === 'citation' ? e.kind === 'cite' : e.kind === 'ref' || e.kind === 'proof'))) return null;
  let result: PaperNode | undefined;
  for (const node of graph.nodes) {
    // Literal examples can spell real citation keys from the same file.
    if (node.kind === 'code' && node.startLine < line && line < node.endLine &&
        codeBody.test((node.env || '').replace(/\*$/, '')) &&
        pathKey(node.filePath) === local) return null;
    if (hit.type === 'direct') {
      if (node.startLine > line || node.endLine < line || !peekKinds.has(node.kind)) continue;
      if (hit.kind ? node.kind !== hit.kind : !/^(?:figure|algorithm|code|table|object)$/.test(node.kind)) continue;
      if (pathKey(node.filePath) !== local) continue;
      if (node.startLine === line && node.startColumn && node.startColumn > hit.from + 1) continue;
      if (node.endLine === line && node.endColumn && node.endColumn <= hit.from + 1) continue;
      if (node.startLine === line && node.startColumn === hit.from + 1) return node;
      if (hit.atStart && (node.startLine !== line || node.startColumn)) continue;
      if (!result || node.endLine - node.startLine < result.endLine - result.startLine ||
          node.startLine === result.startLine && node.endLine === result.endLine &&
            (node.startColumn || 1) > (result.startColumn || 1)) result = node;
      continue;
    }
    const match = hit.type === 'citation'
      ? node.kind === 'reference' && node.key === hit.key
      : node.label === hit.key || node.labels?.includes(hit.key!);
    if (!match) continue;
    if (result) return null;
    result = node;
  }
  return result && (peekLabels || peekKinds.has(result.kind)) ? result : undefined;
}
