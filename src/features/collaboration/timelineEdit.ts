import type { Text } from '@codemirror/state';
import type { DiffHunk } from './hunkDiff';

// Half-open, zero-based line intervals. Never infer matching subsets of an
// uneven replacement: require explicit selections on both sides in that case.
export interface LineInterval { start: number; end: number }

export function timelineEdit(doc: Text, h: DiffHunk, left?: LineInterval, right?: LineInterval) {
  const a = { start: h.baseFromIdx, end: h.baseToIdx };
  const b = { start: h.nextFromIdx, end: h.nextToIdx };
  const valid = (x: LineInterval) => Number.isSafeInteger(x.start) && Number.isSafeInteger(x.end)
    && x.start >= 0 && x.start <= x.end;
  const inside = (x: LineInterval, y: LineInterval) => valid(x) && x.start >= y.start && x.end <= y.end && x.start < x.end;
  if (!valid(a) || !valid(b) || a.end > (doc.length ? doc.lines : 0) ||
    a.end - a.start !== h.baseCount || h.removed.length !== h.baseCount ||
    b.end - b.start !== h.nextCount || h.added.length !== h.nextCount) return;
  if ((left && !inside(left, a)) || (right && !inside(right, b))) return;
  if (h.baseCount === h.nextCount) {
    const d = b.start - a.start;
    if (left && !right) right = { start: left.start + d, end: left.end + d };
    if (right && !left) left = { start: right.start - d, end: right.end - d };
  } else if (h.baseCount && h.nextCount) {
    if (left && !right && left.end - left.start !== h.baseCount) return;
    if (right && !left && right.end - right.start !== h.nextCount) return;
  }
  const { start, end } = left ?? a;
  // Even a numerically valid stale range must never replace a newer edit.
  for (let i = start; i < end; i++) if (doc.line(i + 1).text !== h.removed[i - a.start]) return;
  const lines = right ? h.added.slice(right.start - b.start, right.end - b.start) : h.added;
  const hasTail = doc.length > 0 && end < doc.lines;
  const from = start === 0 ? 0 : hasTail ? doc.line(start + 1).from : doc.line(start).to;
  const to = hasTail ? doc.line(end + 1).from : doc.length;
  const text = lines.join('\n');
  const insert = !lines.length ? '' : hasTail ? text + '\n' : start ? '\n' + text : text;
  if (doc.sliceString(from, to) === insert) return;
  return { from, to, insert, line: start + 1, removed: end - start, added: lines.length };
}
