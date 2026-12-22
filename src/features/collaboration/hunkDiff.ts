export interface DiffHunk {
  id: number;
  baseStart: number;
  baseCount: number;
  nextStart: number;
  nextCount: number;
  beforeContext: string[];
  removed: string[];
  added: string[];
  afterContext: string[];
  baseFromIdx: number;
  baseToIdx: number;
  nextFromIdx: number;
  nextToIdx: number;
}

export interface LineDiffSummary {
  hunks: DiffHunk[];
  addedLines: number;
  removedLines: number;
  baseLines: string[];
  nextLines: string[];
}

export type HunkChoice = 'next' | 'base' | 'both';
interface EditOp { type: 'eq' | 'del' | 'ins'; baseIdx: number; nextIdx: number; line: string; }

function diffLinesRaw(a: string[], b: string[]): EditOp[] {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const ops: EditOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ type: 'eq', baseIdx: i, nextIdx: i, line: a[i] });

  const aMid = a.slice(prefix, a.length - suffix), bMid = b.slice(prefix, b.length - suffix);
  const n = aMid.length, m = bMid.length;
  if (!n) {
    for (let j = 0; j < m; j++) ops.push({ type: 'ins', baseIdx: prefix, nextIdx: prefix + j, line: bMid[j] });
  } else if (!m) {
    for (let i = 0; i < n; i++) ops.push({ type: 'del', baseIdx: prefix + i, nextIdx: prefix, line: aMid[i] });
  } else if (n * m <= 4_500_000) {
    const cols = m + 1, dp = new Uint32Array((n + 1) * cols);
    for (let i = n - 1; i >= 0; i--) {
      const row = i * cols, nextRow = (i + 1) * cols, ai = aMid[i];
      for (let j = m - 1; j >= 0; j--) {
        dp[row + j] = ai === bMid[j] ? dp[nextRow + j + 1] + 1 : Math.max(dp[nextRow + j], dp[row + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) { ops.push({ type: 'eq', baseIdx: prefix + i, nextIdx: prefix + j, line: aMid[i] }); i++; j++; }
      else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) { ops.push({ type: 'del', baseIdx: prefix + i, nextIdx: prefix + j, line: aMid[i] }); i++; }
      else { ops.push({ type: 'ins', baseIdx: prefix + i, nextIdx: prefix + j, line: bMid[j] }); j++; }
    }
    while (i < n) { ops.push({ type: 'del', baseIdx: prefix + i, nextIdx: prefix + j, line: aMid[i] }); i++; }
    while (j < m) { ops.push({ type: 'ins', baseIdx: prefix + i, nextIdx: prefix + j, line: bMid[j] }); j++; }
  } else {
    for (let i = 0; i < n; i++) ops.push({ type: 'del', baseIdx: prefix + i, nextIdx: prefix, line: aMid[i] });
    for (let j = 0; j < m; j++) ops.push({ type: 'ins', baseIdx: prefix + n, nextIdx: prefix + j, line: bMid[j] });
  }
  for (let k = 0; k < suffix; k++) {
    const ai = a.length - suffix + k;
    ops.push({ type: 'eq', baseIdx: ai, nextIdx: b.length - suffix + k, line: a[ai] });
  }
  return ops;
}

const splitLines = (s: string): string[] => { const n = s.replace(/\r\n/g, '\n'); return n ? n.split('\n') : []; };

export function computeLineDiffHunks(baseText: string, nextText: string, contextLines = 2): LineDiffSummary {
  const baseLines = splitLines(baseText), nextLines = splitLines(nextText);
  const ops = diffLinesRaw(baseLines, nextLines);
  const hunks: DiffHunk[] = [];
  let addedLines = 0, removedLines = 0;

  for (let i = 0; i < ops.length;) {
    if (ops[i].type === 'eq') { i++; continue; }
    const start = i;
    while (i < ops.length && ops[i].type !== 'eq') i++;
    const removed: string[] = [], added: string[] = [];
    const baseFrom = ops[start].baseIdx, nextFrom = ops[start].nextIdx;
    let baseTo = baseFrom, nextTo = nextFrom;
    for (let k = start; k < i; k++) {
      const op = ops[k];
      if (op.type === 'del') { removed.push(op.line); removedLines++; baseTo = op.baseIdx + 1; }
      else if (op.type === 'ins') { added.push(op.line); addedLines++; nextTo = op.nextIdx + 1; }
    }
    hunks.push({
      id: hunks.length + 1, baseStart: baseFrom + 1, baseCount: baseTo - baseFrom, nextStart: nextFrom + 1, nextCount: nextTo - nextFrom,
      beforeContext: baseLines.slice(Math.max(0, baseFrom - contextLines), baseFrom), removed, added,
      afterContext: baseLines.slice(baseTo, Math.min(baseLines.length, baseTo + contextLines)),
      baseFromIdx: baseFrom, baseToIdx: baseTo, nextFromIdx: nextFrom, nextToIdx: nextTo,
    });
  }
  return { hunks, addedLines, removedLines, baseLines, nextLines };
}

export function buildMergedFromHunks(summary: LineDiffSummary, choices: Map<number, HunkChoice>): string {
  const out: string[] = [];
  let cursor = 0;
  for (const h of summary.hunks) {
    out.push(...summary.baseLines.slice(cursor, h.baseFromIdx));
    const ch = choices.get(h.id) || 'next';
    if (ch !== 'next') out.push(...summary.baseLines.slice(h.baseFromIdx, h.baseToIdx));
    if (ch !== 'base') out.push(...summary.nextLines.slice(h.nextFromIdx, h.nextToIdx));
    cursor = h.baseToIdx;
  }
  out.push(...summary.baseLines.slice(cursor));
  return out.join('\n');
}

export interface ReviewHunkOrderItem {
  id: string;
  from: number;
  to: number;
}

export function sortReviewHunksByOffset<T extends ReviewHunkOrderItem>(items: readonly T[]): T[] {
  return items.slice().sort((a, b) => a.from - b.from || a.to - b.to || a.id.localeCompare(b.id));
}

export function pickNextReviewHunkId(
  items: readonly ReviewHunkOrderItem[],
  activeId: string | null,
  dir: 1 | -1,
): string | null {
  if (!items.length) return null;
  const ordered = sortReviewHunksByOffset(items);
  const idx = activeId ? ordered.findIndex((it) => it.id === activeId) : -1;
  if (idx < 0) return dir > 0 ? ordered[0].id : ordered[ordered.length - 1].id;
  return ordered[(idx + dir + ordered.length) % ordered.length].id;
}

export function pickAfterResolveHunkId(
  items: readonly ReviewHunkOrderItem[],
  resolvedId: string,
): string | null {
  const ordered = sortReviewHunksByOffset(items);
  const idx = ordered.findIndex((it) => it.id === resolvedId);
  if (idx < 0) return ordered[0]?.id ?? null;
  const remaining = ordered.filter((it) => it.id !== resolvedId);
  if (!remaining.length) return null;
  return remaining[Math.min(idx, remaining.length - 1)].id;
}
