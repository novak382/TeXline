import { maskTex } from '../paperMap/texScan';

type Kind = 'tikz' | 'table' | 'figure' | 'formula';
interface Target {
  kind: Kind;
  span: { from: number; to: number; env: string; raw: string };
}

function visualKind(name: string): Kind | undefined {
  if (name === 'tikzpicture') return 'tikz';
  if (/^(?:table|sidewaystable|wraptable|threeparttable|ThreePartTable|tabular[xy]?|xltabular|longtable|longtblr|talltblr|tblr|array|longtabu|tabu|NiceTabular[XW]?)\*?$/.test(name)) return 'table';
  if (/^(?:figure|sidewaysfigure|wrapfigure)\*?$/.test(name)) return 'figure';
  if (/^(?:[pbBvV]?matrix|smallmatrix|d?cases|aligned(?:at)?|align(?:at)?|gather(?:ed)?|multline|split)\*?$/.test(name)) return 'formula';
}

/** Same-length masking keeps source offsets exact. Pair nested environments
 * with a stack, never across malformed end tags or between adjacent objects. */
export function visualTarget(source: string, position: number): Target | null {
  if (position < 0 || position > source.length || !source.includes('\\begin')) return null;
  const visible = maskTex(source);
  const tokens = /\\(?:\\|(begin|end)\s*\{\s*([A-Za-z@]+\*?)\s*\}|.)/g;
  const stack: { from: number; env: string }[] = [];
  let best: Omit<Target['span'], 'raw'> & { kind: Kind } | undefined;
  for (let m; (m = tokens.exec(visible)); ) {
    if (!m[1]) continue;
    if (m.index > position && !stack.length) break;
    const env = m[2];
    if (m[1] === 'begin') {
      if (stack.length >= 512) return null;
      stack.push({ from: m.index, env });
      continue;
    }
    const open = stack.pop();
    if (!open || open.env !== env) {
      if (m.index >= position) return null;
      stack.length = 0;
      continue;
    }
    if (open.from > position || position > tokens.lastIndex ||
        position === tokens.lastIndex && visible.startsWith('\\begin', position)) continue;
    const kind = visualKind(env);
    if (!kind) continue;
    // Keep captions, notes, placement and labels with their enclosing float.
    // A matrix or a TikZ diagram nested inside another object remains editable.
    if (!best || (kind === best.kind && (kind === 'table' || kind === 'figure'))) {
      best = { ...open, to: tokens.lastIndex, kind };
    }
    if (!stack.some(parent => visualKind(parent.env))) break;
  }
  if (!best || stack.some(parent => visualKind(parent.env))) return null;
  const { kind, ...span } = best;
  return { kind, span: { ...span, raw: source.slice(span.from, span.to) } };
}
