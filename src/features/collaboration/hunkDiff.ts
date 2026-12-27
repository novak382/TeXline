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

// Most external revisions change a few lines far apart. Walk Myers'
// diagonals before allocating an LCS table. A bounded trace handles repeated
// lines too, and a wholesale rewrite still has a linear fallback.
function sparseEdits(a: string[], b: string[], prefix: number, n: number, m: number): EditOp[] | null {
  const limit = Math.min(192, n + m), zero = limit + 1;
  if (Math.abs(n - m) > limit) return null;
  const reach = new Int32Array(2 * limit + 3);
  const history: Int32Array[] = [];
  let budget = 12 * (n + m) + 65536;
  for (let d = 0; d <= limit; d++) {
    history.push(reach.slice());
    for (let k = -d; k <= d; k += 2) {
      const i = k + zero;
      let x = k === -d || (k !== d && reach[i - 1] < reach[i + 1]) ? reach[i + 1] : reach[i - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[prefix + x] === b[prefix + y]) {
        if (--budget < 0) return null;
        x++; y++;
      }
      reach[i] = x;
      if (x !== n || y !== m) continue;
      const reversed: EditOp[] = [];
      for (let depth = d; depth > 0; depth--) {
        const prev = history[depth], diag = x - y, j = zero + diag;
        const insert = diag === -depth || (diag !== depth && prev[j - 1] < prev[j + 1]);
        const px = prev[j + (insert ? 1 : -1)], py = px - (diag + (insert ? 1 : -1));
        const baseIdx = prefix + px, nextIdx = prefix + py;
        // One separator suffices for any unchanged run. Context comes
        // directly from baseLines, never from the edit script.
        if (x > px + (insert ? 0 : 1)) reversed.push({ type: 'eq', baseIdx: prefix + x - 1, nextIdx: prefix + y - 1, line: a[prefix + x - 1] });
        reversed.push({ type: insert ? 'ins' : 'del', baseIdx, nextIdx, line: insert ? b[nextIdx] : a[baseIdx] });
        x = px; y = py;
      }
      return reversed.reverse();
    }
  }
  return null;
}

function diffLinesRaw(a: string[], b: string[]): EditOp[] {
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const n = a.length - prefix - suffix, m = b.length - prefix - suffix;
  if (n * m > 65536) {
    const script = sparseEdits(a, b, prefix, n, m);
    if (script) return script;
  }
  const ops: EditOp[] = [];
  const aMid = a.slice(prefix, prefix + n), bMid = b.slice(prefix, prefix + m);
  if (!n) {
    for (let j = 0; j < m; j++) ops.push({ type: 'ins', baseIdx: prefix, nextIdx: prefix + j, line: bMid[j] });
  } else if (!m) {
    for (let i = 0; i < n; i++) ops.push({ type: 'del', baseIdx: prefix + i, nextIdx: prefix, line: aMid[i] });
  } else if (n * m <= 4_500_000) {
    // min(n, m) <= 2121 under the product bound.
    const cols = m + 1, dp = new Uint16Array((n + 1) * cols);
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
  return ops;
}

const splitLines = (s: string): string[] => { const n = s.replace(/\r\n?/g, '\n'); return n ? n.split('\n') : []; };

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
  // A large untouched prefix can exceed the JavaScript argument limit
  // even if the actual edit is just one line. Avoid slices and spread.
  const append = (lines: string[], start: number, end: number) => {
    for (let i = start; i < end; ++i) out.push(lines[i]);
  };
  let cursor = 0;
  for (const h of summary.hunks) {
    append(summary.baseLines, cursor, h.baseFromIdx);
    const ch = choices.get(h.id) || 'next';
    if (ch !== 'next') append(summary.baseLines, h.baseFromIdx, h.baseToIdx);
    if (ch !== 'base') append(summary.nextLines, h.nextFromIdx, h.nextToIdx);
    cursor = h.baseToIdx;
  }
  append(summary.baseLines, cursor, summary.baseLines.length);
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
