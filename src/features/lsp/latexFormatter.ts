import { bridge } from '../../bridge/nativeBridge';

const ENV_VERBATIM = 1;
const ENV_ALIGN = 2;
const ENV_MATH_ALIGN = 6; // includes ENV_ALIGN bit (2 | 4)

const ENV_FLAGS = new Map<string, number>([
  ['verbatim', ENV_VERBATIM], ['verbatim*', ENV_VERBATIM], ['Verbatim', ENV_VERBATIM],
  ['Verbatim*', ENV_VERBATIM], ['BVerbatim', ENV_VERBATIM], ['LVerbatim', ENV_VERBATIM],
  ['SaveVerbatim', ENV_VERBATIM], ['lstlisting', ENV_VERBATIM], ['minted', ENV_VERBATIM],
  ['comment', ENV_VERBATIM], ['filecontents', ENV_VERBATIM], ['filecontents*', ENV_VERBATIM],
  ['alltt', ENV_VERBATIM],
  ['align', ENV_MATH_ALIGN], ['align*', ENV_MATH_ALIGN], ['aligned', ENV_MATH_ALIGN],
  ['alignat', ENV_MATH_ALIGN], ['alignat*', ENV_MATH_ALIGN], ['flalign', ENV_MATH_ALIGN],
  ['flalign*', ENV_MATH_ALIGN], ['eqnarray', ENV_MATH_ALIGN], ['eqnarray*', ENV_MATH_ALIGN],
  ['split', ENV_MATH_ALIGN],
  ['cases', ENV_ALIGN], ['dcases', ENV_ALIGN], ['rcases', ENV_ALIGN],
  ['cases*', ENV_ALIGN], ['dcases*', ENV_ALIGN], ['rcases*', ENV_ALIGN],
  ['tabular', ENV_ALIGN], ['tabular*', ENV_ALIGN], ['tabularx', ENV_ALIGN],
  ['tabulary', ENV_ALIGN], ['longtable', ENV_ALIGN], ['array', ENV_ALIGN],
  ['matrix', ENV_ALIGN], ['pmatrix', ENV_ALIGN], ['bmatrix', ENV_ALIGN],
  ['Bmatrix', ENV_ALIGN], ['vmatrix', ENV_ALIGN], ['Vmatrix', ENV_ALIGN],
  ['smallmatrix', ENV_ALIGN], ['pmatrix*', ENV_ALIGN], ['bmatrix*', ENV_ALIGN],
  ['Bmatrix*', ENV_ALIGN], ['vmatrix*', ENV_ALIGN], ['Vmatrix*', ENV_ALIGN],
]);

const VERBATIM_END_MARKERS = new Map<string, string>();
for (const [env, flag] of ENV_FLAGS) {
  if (flag === ENV_VERBATIM) VERBATIM_END_MARKERS.set(env, `\\end{${env}}`);
}

export interface FormatLatexOptions {
  indentWidth?: number;
  alignColumns?: boolean;
}

interface MultiAlignRow {
  chunkIndex: number;
  indent: string;
  cells: string[];
  widths: number[];
  tight: boolean[];
  comment: string;
  commentGap: string;
}

interface AlignBlock {
  count: number;
  hasMulti: boolean;
  chunkIdx: number[];
  indent: string[];
  c0: string[];
  c1: string[];
  w0: number[];
  tight0: boolean[];
  comment: string[];
  commentGap: string[];
  multi: (MultiAlignRow | null)[];
}

interface FormatterState {
  width: number;
  alignColumns: boolean;
  eol: '\r\n' | '\n';
  eolLen: number;
  chunks: string[];
  copyStart: number;
  stackEnvs: string[];
  stackIsAlign: boolean[];
  stackMathAlign: boolean[];
  alignPool: AlignBlock[];
  depth: number;
  tokKinds: number[];
  tokEnvs: string[];
  nextStructural: number;
  nextAmp: number;
}

const TOK_BEGIN = 1;
const TOK_END = 2;
const TOK_OPEN_MATH = 3;
const TOK_CLOSE_MATH = 4;

const SPACE_CACHE: string[] = [''];
function spaces(n: number): string {
  if (n <= 0) return '';
  if (n < 64) {
    while (SPACE_CACHE.length <= n) SPACE_CACHE.push(SPACE_CACHE[SPACE_CACHE.length - 1] + ' ');
    return SPACE_CACHE[n];
  }
  return ' '.repeat(n);
}

function createAlignBlock(): AlignBlock {
  return {
    count: 0, hasMulti: false,
    chunkIdx: [], indent: [], c0: [], c1: [], w0: [], tight0: [], comment: [], commentGap: [], multi: [],
  };
}

function resetAlignPoolLevel(alignPool: AlignBlock[], level: number): void {
  while (alignPool.length <= level) alignPool.push(createAlignBlock());
  const b = alignPool[level];
  b.count = 0;
  b.hasMulti = false;
}

function isWsCode(c: number): boolean {
  // U+3000, non-breaking spaces, etc. are content in XeTeX/LuaTeX.
  return c === 32 || c === 9;
}

function fastTrim(s: string): string {
  const len = s.length;
  if (len === 0) return '';
  const c0 = s.charCodeAt(0);
  const cLast = s.charCodeAt(len - 1);
  if (c0 > 32 && c0 < 127 && cLast > 32 && cLast < 127) return s;
  let a = 0, b = len;
  while (a < b && isWsCode(s.charCodeAt(a))) a++;
  while (b > a && isWsCode(s.charCodeAt(b - 1))) b--;
  return s.slice(a, b);
}

function allAsciiSpaces(text: string, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    if (text.charCodeAt(i) !== 32) return false;
  }
  return true;
}

function countPrecedingBackslashes(s: string, pos: number): number {
  let n = 0;
  for (let i = pos - 1; i >= 0 && s.charCodeAt(i) === 92; i--) n++;
  return n;
}

function skipVerbCommand(s: string, pos: number): number {
  const len = s.length;
  let i = pos + 5;
  if (i < len && s.charCodeAt(i) === 42) i++;
  if (i >= len) return pos + 5;
  const delim = s.charCodeAt(i);
  if ((delim >= 65 && delim <= 90) || (delim >= 97 && delim <= 122)) return pos + 5;
  const close = s.indexOf(s[i], i + 1);
  return close === -1 ? len : close + 1;
}

function findCommentStart(s: string, pct: number): number {
  const firstBs = s.indexOf('\\');
  if (firstBs === -1 || firstBs > pct) return pct;
  if (s.indexOf('\\verb') === -1) {
    let p = pct;
    while (p !== -1) {
      if ((countPrecedingBackslashes(s, p) & 1) === 0) return p;
      p = s.indexOf('%', p + 1);
    }
    return -1;
  }
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 92) {
      if (s.startsWith('\\verb', i) && (countPrecedingBackslashes(s, i) & 1) === 0) {
        const next = skipVerbCommand(s, i);
        if (next > i + 5) { i = next - 1; continue; }
      }
      i++;
      continue;
    }
    if (ch === 37) return i;
  }
  return -1;
}

function isMathRelationPrefix(cell: string): boolean {
  if (!cell) return false;
  const c0 = cell.charCodeAt(0);
  if (c0 === 61 || c0 === 60 || c0 === 62 || c0 === 43 || c0 === 45) return true;
  if (c0 !== 92) return false;
  let end = 1;
  const len = cell.length;
  while (end < len) {
    const c = cell.charCodeAt(end);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) end++;
    else break;
  }
  switch (cell.slice(1, end)) {
    case 'le': case 'leq': case 'leqslant': case 'ge': case 'geq': case 'geqslant':
    case 'ne': case 'neq': case 'approx': case 'sim': case 'simeq': case 'equiv':
    case 'cong': case 'propto': case 'subset': case 'subseteq': case 'supset': case 'supseteq':
    case 'in': case 'ni': case 'notin': case 'to': case 'mapsto': case 'rightarrow': case 'leftarrow':
    case 'Rightarrow': case 'Leftarrow': case 'Leftrightarrow': case 'implies': case 'iff':
    case 'pm': case 'mp': case 'cdot': case 'times': case 'll': case 'gg': case 'prec': case 'succ':
    case 'coloneqq': case 'eqqcolon': case 'triangleq': case 'overset': case 'stackrel':
      return true;
    default:
      return false;
  }
}

function displayWidth(s: string): number {
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x1100) {
      w += 1;
    } else if (
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe19) ||
      (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6)
    ) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

function pushAlignRow(
  block: AlignBlock,
  chunkIndex: number,
  indent: string,
  code: string,
  firstAmp: number,
  mathAlign: boolean,
  comment: string,
  commentGap: string,
  firstBs: number,
): boolean {
  const codeLen = code.length;
  const hasRealBs = firstBs !== -1 && firstBs < codeLen && !(firstBs === codeLen - 2 && code.charCodeAt(codeLen - 1) === 92);
  if (hasRealBs && code.indexOf('\\multicolumn{', firstBs) !== -1) return false;

  if (code.indexOf('&', firstAmp + 1) === -1 && (!hasRealBs || code.indexOf('\\verb', firstBs) === -1)) {
    const bsBeforeAmp = hasRealBs && firstBs < firstAmp;
    if (bsBeforeAmp && firstAmp > 0 && code.charCodeAt(firstAmp - 1) === 92 && (countPrecedingBackslashes(code, firstAmp) & 1) === 1) {
      return false;
    }
    let bd = 0;
    let ed = 0;
    let hasWide = false;
    for (let i = 0; i < firstAmp; i++) {
      const ch = code.charCodeAt(i);
      if (ch >= 0x1100) hasWide = true;
      else if (bsBeforeAmp && ch === 92) {
        const nch = code.charCodeAt(i + 1);
        if (nch === 98 && code.startsWith('\\begin{', i)) {
          const cl = code.indexOf('}', i + 7);
          if (cl !== -1 && cl < firstAmp) { ed++; i = cl; continue; }
        } else if (nch === 101 && code.startsWith('\\end{', i)) {
          const cl = code.indexOf('}', i + 5);
          if (cl !== -1 && cl < firstAmp) { if (ed > 0) ed--; i = cl; continue; }
        }
        i++;
        continue;
      } else if (ch === 123) bd++;
      else if (ch === 125 && bd > 0) bd--;
    }
    if (bd !== 0 || ed !== 0) return false;

    let c0End = firstAmp;
    while (c0End > 0 && code.charCodeAt(c0End - 1) <= 32) c0End--;
    let c1Start = firstAmp + 1;
    const rawTight = c1Start < codeLen && code.charCodeAt(c1Start) > 32;
    while (c1Start < codeLen && code.charCodeAt(c1Start) <= 32) c1Start++;
    let c1End = codeLen;
    while (c1End > c1Start && code.charCodeAt(c1End - 1) <= 32) c1End--;

    const c0 = code.slice(0, c0End);
    const c1 = code.slice(c1Start, c1End);
    const tight0 = mathAlign && rawTight && isMathRelationPrefix(c1);
    const idx = block.count++;
    if (idx < block.chunkIdx.length) {
      block.chunkIdx[idx] = chunkIndex;
      block.indent[idx] = indent;
      block.c0[idx] = c0;
      block.c1[idx] = c1;
      block.w0[idx] = hasWide ? displayWidth(c0) : c0.length;
      block.tight0[idx] = tight0;
      block.comment[idx] = comment;
      block.commentGap[idx] = commentGap;
      if (block.hasMulti) block.multi[idx] = null;
    } else {
      block.chunkIdx.push(chunkIndex);
      block.indent.push(indent);
      block.c0.push(c0);
      block.c1.push(c1);
      block.w0.push(hasWide ? displayWidth(c0) : c0.length);
      block.tight0.push(tight0);
      block.comment.push(comment);
      block.commentGap.push(commentGap);
      if (block.hasMulti) block.multi.push(null);
    }
    return true;
  }

  return pushMultiAlignRow(block, chunkIndex, indent, code, mathAlign, comment, commentGap, hasRealBs, firstBs);
}

function pushMultiAlignRow(
  block: AlignBlock,
  chunkIndex: number,
  indent: string,
  code: string,
  mathAlign: boolean,
  comment: string,
  commentGap: string,
  hasRealBs: boolean,
  firstBs: number,
): boolean {
  const hasVerb = hasRealBs && code.indexOf('\\verb', firstBs) !== -1;
  const len = code.length;
  let braceDepth = 0;
  let inlineEnvDepth = 0;
  let segStart = 0;
  let segHasWide = false;
  const cells: string[] = [];
  const cellWidths: number[] = [];
  const rawAfterAmp: boolean[] = [];

  for (let i = 0; i < len; i++) {
    const ch = code.charCodeAt(i);
    if (ch >= 0x1100) segHasWide = true;
    if (ch === 92) {
      if (hasVerb && code.startsWith('\\verb', i) && (countPrecedingBackslashes(code, i) & 1) === 0) {
        const next = skipVerbCommand(code, i);
        if (next > i + 5) { i = next - 1; continue; }
      }
      const nch = code.charCodeAt(i + 1);
      if (nch === 98 && code.startsWith('\\begin{', i)) {
        const close = code.indexOf('}', i + 7);
        if (close !== -1) { inlineEnvDepth++; i = close; continue; }
      } else if (nch === 101 && code.startsWith('\\end{', i)) {
        const close = code.indexOf('}', i + 5);
        if (close !== -1) { if (inlineEnvDepth > 0) inlineEnvDepth--; i = close; continue; }
      }
      i++;
      continue;
    }
    if (ch === 123) { braceDepth++; continue; }
    if (ch === 125) { if (braceDepth > 0) braceDepth--; continue; }
    if (ch === 38 && braceDepth === 0 && inlineEnvDepth === 0) {
      const cell = fastTrim(code.slice(segStart, i));
      cells.push(cell);
      cellWidths.push(segHasWide ? displayWidth(cell) : cell.length);
      const nextCh = i + 1 < len ? code.charCodeAt(i + 1) : 32;
      rawAfterAmp.push(nextCh !== 32 && nextCh !== 9);
      segStart = i + 1;
      segHasWide = false;
    }
  }

  if (cells.length === 0) return false;
  const lastCell = fastTrim(code.slice(segStart));
  cells.push(lastCell);
  cellWidths.push(segHasWide ? displayWidth(lastCell) : lastCell.length);

  const tightAfter: boolean[] = new Array(rawAfterAmp.length);
  for (let k = 0; k < rawAfterAmp.length; k++) {
    tightAfter[k] = mathAlign && rawAfterAmp[k] && isMathRelationPrefix(cells[k + 1]);
  }

  const idx = block.count++;
  if (idx < block.chunkIdx.length) {
    block.chunkIdx[idx] = chunkIndex;
    block.indent[idx] = indent;
    block.c0[idx] = cells[0];
    block.c1[idx] = cells[1];
    block.w0[idx] = cellWidths[0];
    block.tight0[idx] = tightAfter[0];
    block.comment[idx] = comment;
    block.commentGap[idx] = commentGap;
  } else {
    block.chunkIdx.push(chunkIndex);
    block.indent.push(indent);
    block.c0.push(cells[0]);
    block.c1.push(cells[1]);
    block.w0.push(cellWidths[0]);
    block.tight0.push(tightAfter[0]);
    block.comment.push(comment);
    block.commentGap.push(commentGap);
  }
  if (cells.length > 2) {
    if (!block.hasMulti) {
      block.hasMulti = true;
      block.multi.length = 0;
      for (let p = 0; p < idx; p++) block.multi.push(null);
    }
    const rowObj: MultiAlignRow = { chunkIndex, indent, cells, widths: cellWidths, tight: tightAfter, comment, commentGap };
    if (idx < block.multi.length) block.multi[idx] = rowObj;
    else block.multi.push(rowObj);
  } else if (block.hasMulti) {
    if (idx < block.multi.length) block.multi[idx] = null;
    else block.multi.push(null);
  }
  return true;
}

function flushAlignBlock(block: AlignBlock, chunks: string[]): void {
  const rowCount = block.count;
  if (rowCount === 0) return;

  if (!block.hasMulti) {
    let maxW0 = 0;
    const w0Arr = block.w0;
    for (let r = 0; r < rowCount; r++) {
      if (w0Arr[r] > maxW0) maxW0 = w0Arr[r];
    }
    const ampSep = maxW0 === 0 ? '&' : ' &';
    const chunkIdxArr = block.chunkIdx;
    const indentArr = block.indent;
    const c0Arr = block.c0;
    const c1Arr = block.c1;
    const tight0Arr = block.tight0;
    const commentArr = block.comment;
    const gapArr = block.commentGap;

    for (let r = 0; r < rowCount; r++) {
      const pad = maxW0 - w0Arr[r];
      const c1 = c1Arr[r];
      const cmt = commentArr[r];
      const sep = c1.length > 0 ? (tight0Arr[r] ? ampSep : (ampSep + ' ')) : ampSep;
      const base = pad > 0
        ? (indentArr[r] + c0Arr[r] + spaces(pad) + sep + c1)
        : (indentArr[r] + c0Arr[r] + sep + c1);
      chunks[chunkIdxArr[r]] = cmt.length > 0 ? (base + gapArr[r] + cmt) : base;
    }
    block.count = 0;
    return;
  }

  flushMultiAlignBlock(block, chunks);
}

function flushMultiAlignBlock(block: AlignBlock, chunks: string[]): void {
  const rowCount = block.count;
  let maxCols = 2;
  for (let r = 0; r < rowCount; r++) {
    const m = block.multi[r];
    if (m !== null && m.cells.length > maxCols) maxCols = m.cells.length;
  }

  const colWidths = new Array<number>(maxCols - 1).fill(0);
  for (let r = 0; r < rowCount; r++) {
    const m = block.multi[r];
    if (m === null) {
      if (block.w0[r] > colWidths[0]) colWidths[0] = block.w0[r];
      continue;
    }
    const cells = m.cells;
    const widths = m.widths;
    const tight = m.tight;
    const lastIdx = cells.length - 1;
    for (let c = 0; c < lastIdx; c++) {
      const prefix = c > 0 && !tight[c - 1] && cells[c].length > 0 ? 1 : 0;
      const eff = prefix + widths[c];
      if (eff > colWidths[c]) colWidths[c] = eff;
    }
  }

  for (let r = 0; r < rowCount; r++) {
    const m = block.multi[r];
    const cells = m ? m.cells : [block.c0[r], block.c1[r]];
    const widths = m ? m.widths : [block.w0[r], 0];
    const tight = m ? m.tight : [block.tight0[r]];
    const lastIdx = cells.length - 1;
    let line = block.indent[r];

    for (let c = 0; c < lastIdx; c++) {
      const cell = cells[c];
      const prefix = c > 0 && !tight[c - 1] && cell.length > 0 ? 1 : 0;
      if (prefix) line += ' ';
      line += cell;
      const pad = colWidths[c] - (prefix + widths[c]);
      if (pad > 0) line += spaces(pad);
      line += (c === 0 && colWidths[0] === 0) ? '&' : ' &';
    }

    const lastCell = cells[lastIdx];
    if (lastCell.length > 0) {
      if (!tight[lastIdx - 1]) line += ' ';
      line += lastCell;
    }

    const cmt = block.comment[r];
    if (cmt.length > 0) line += block.commentGap[r] + cmt;
    chunks[block.chunkIdx[r]] = line;
  }
  block.count = 0;
  block.hasMulti = false;
}

// Keep one forward cursor for environment and display-math boundaries.
// Each search starts at the first unprocessed line, including after verbatim.
const structural = /\\(?:begin\{|end\{|\[|\])/g;
function hasStructuralOnLine(st: FormatterState, text: string, tStart: number, tEnd: number): boolean {
  if (st.nextStructural === -1) return false;
  if (st.nextStructural < tStart) {
    structural.lastIndex = tStart;
    st.nextStructural = structural.exec(text)?.index ?? -1;
  }
  return st.nextStructural !== -1 && st.nextStructural < tEnd;
}

function scanLineTokens(code: string, kinds: number[], envs: string[]): number {
  let count = 0;
  const hasVerb = code.indexOf('\\verb') !== -1;
  const len = code.length;
  let i = code.indexOf('\\');

  while (i !== -1 && i < len) {
    if (hasVerb && code.startsWith('\\verb', i)) {
      const next = skipVerbCommand(code, i);
      if (next > i + 5) { i = code.indexOf('\\', next); continue; }
    }
    const nextCh = i + 1 < len ? code.charCodeAt(i + 1) : 0;
    if (nextCh === 92) { i = code.indexOf('\\', i + 2); continue; }
    if (nextCh === 91) {
      kinds[count] = TOK_OPEN_MATH;
      envs[count] = '\\[';
      count++;
      i = code.indexOf('\\', i + 2);
      continue;
    }
    if (nextCh === 93) {
      kinds[count] = TOK_CLOSE_MATH;
      envs[count] = '\\]';
      count++;
      i = code.indexOf('\\', i + 2);
      continue;
    }
    if (nextCh === 98 && code.startsWith('\\begin{', i)) {
      const close = code.indexOf('}', i + 7);
      if (close > i + 7) {
        kinds[count] = TOK_BEGIN;
        envs[count] = fastTrim(code.slice(i + 7, close));
        count++;
        i = code.indexOf('\\', close + 1);
        continue;
      }
    } else if (nextCh === 101 && code.startsWith('\\end{', i)) {
      const close = code.indexOf('}', i + 5);
      if (close > i + 5) {
        kinds[count] = TOK_END;
        envs[count] = fastTrim(code.slice(i + 5, close));
        count++;
        i = code.indexOf('\\', close + 1);
        continue;
      }
    }
    i = code.indexOf('\\', i + 1);
  }
  return count;
}

function emitLineChange(
  st: FormatterState,
  text: string,
  pos: number,
  rawEnd: number,
  nextPos: number,
  eolMismatch: boolean,
  outLine: string,
): void {
  const { chunks, copyStart, eol, eolLen } = st;
  if (pos > copyStart && pos - copyStart === eolLen) {
    chunks.push(eolMismatch ? (eol + outLine + eol) : (eol + outLine));
  } else {
    if (pos > copyStart) chunks.push(text.slice(copyStart, pos));
    chunks.push(eolMismatch ? (outLine + eol) : outLine);
  }
  st.copyStart = eolMismatch ? nextPos : rawEnd;
}

function pushEnvFrame(st: FormatterState, env: string, flag: number): void {
  const isAlign = st.alignColumns && (flag & ENV_ALIGN) !== 0;
  const d = st.depth;
  if (d < st.stackEnvs.length) {
    st.stackEnvs[d] = env;
    st.stackIsAlign[d] = isAlign;
    st.stackMathAlign[d] = isAlign && flag === ENV_MATH_ALIGN;
  } else {
    st.stackEnvs.push(env);
    st.stackIsAlign.push(isAlign);
    st.stackMathAlign.push(isAlign && flag === ENV_MATH_ALIGN);
  }
  if (isAlign) resetAlignPoolLevel(st.alignPool, d);
  st.depth = d + 1;
}

function popMatchingEnv(st: FormatterState, env: string): void {
  let matchIdx = -1;
  for (let s = st.depth - 1; s >= 0; s--) {
    if (st.stackEnvs[s] === env) { matchIdx = s; break; }
  }
  if (matchIdx !== -1) {
    while (st.depth > matchIdx) {
      st.depth--;
      if (st.stackIsAlign[st.depth]) flushAlignBlock(st.alignPool[st.depth], st.chunks);
    }
  } else if (st.depth > 0) {
    st.depth--;
    if (st.stackIsAlign[st.depth]) flushAlignBlock(st.alignPool[st.depth], st.chunks);
  }
}

function flushAllFrames(st: FormatterState): void {
  while (st.depth > 0) {
    st.depth--;
    if (st.stackIsAlign[st.depth]) flushAlignBlock(st.alignPool[st.depth], st.chunks);
  }
}

function skipVerbatimBlock(text: string, marker: string, startPos: number, len: number): number {
  const endMarkerIdx = startPos <= len ? text.indexOf(marker, startPos) : -1;
  if (endMarkerIdx === -1) return len + 1;
  const endLf = text.indexOf('\n', endMarkerIdx + marker.length);
  return endLf === -1 ? len + 1 : endLf + 1;
}

function processComplexLine(
  st: FormatterState,
  text: string,
  pos: number,
  rawEnd: number,
  tStart: number,
  tEnd: number,
  nextPos: number,
  eolMismatch: boolean,
  hasStructural: boolean,
  ampPos: number,
): number {
  const trimmed = text.slice(tStart, tEnd);
  const pctPos = trimmed.indexOf('%');
  const commentPos = pctPos !== -1 ? findCommentStart(trimmed, pctPos) : -1;
  const code = commentPos === -1 ? trimmed : trimmed.slice(0, commentPos).trimEnd();
  const comment = commentPos === -1 ? '' : trimmed.slice(commentPos);
  const commentGap = commentPos > 0 && (trimmed.charCodeAt(commentPos - 1) === 32 || trimmed.charCodeAt(commentPos - 1) === 9) ? ' ' : '';

  const tokCount = hasStructural ? scanLineTokens(code, st.tokKinds, st.tokEnvs) : 0;

  let leadingCloses = 0;
  let resetsToZero = false;
  if (tokCount > 0) {
    if (st.tokEnvs[0] === 'document' && (code.startsWith('\\begin{document}') || code.startsWith('\\end{document}'))) {
      resetsToZero = true;
    } else if (code.startsWith('\\end{') || code.startsWith('\\]')) {
      for (let t = 0; t < tokCount; t++) {
        const kind = st.tokKinds[t];
        if (kind === TOK_END && st.tokEnvs[t] !== 'document' && (ENV_FLAGS.get(st.tokEnvs[t]) ?? 0) !== ENV_VERBATIM) {
          leadingCloses++;
        } else if (kind === TOK_CLOSE_MATH) {
          leadingCloses++;
        } else {
          break;
        }
      }
    }
  }

  const lineDepth = resetsToZero ? 0 : Math.max(0, st.depth - leadingCloses);
  const indentStr = spaces(lineDepth * st.width);

  let deferredAlign = false;
  if (ampPos !== -1 && !resetsToZero && leadingCloses === 0 && (commentPos === -1 || ampPos < code.length)) {
    const gapEol = pos > st.copyStart && pos - st.copyStart === st.eolLen;
    const slot = st.chunks.length + (!gapEol && pos > st.copyStart ? 1 : 0);
    deferredAlign = pushAlignRow(
      st.alignPool[st.depth - 1],
      slot,
      gapEol ? (st.eol + indentStr) : indentStr,
      code,
      ampPos,
      st.stackMathAlign[st.depth - 1],
      comment,
      commentGap,
      code.indexOf('\\'),
    );
    if (deferredAlign) {
      if (!gapEol && pos > st.copyStart) st.chunks.push(text.slice(st.copyStart, pos));
      st.chunks.push('');
      if (eolMismatch) { st.chunks.push(st.eol); st.copyStart = nextPos; }
      else st.copyStart = rawEnd;
    }
  }

  if (!deferredAlign) {
    const needed = lineDepth * st.width;
    const alreadyOk = !eolMismatch && tEnd === rawEnd && (tStart - pos === needed) && (needed === 0 || allAsciiSpaces(text, pos, tStart));
    if (!alreadyOk) {
      emitLineChange(st, text, pos, rawEnd, nextPos, eolMismatch, lineDepth === 0 ? trimmed : (indentStr + trimmed));
    }
  }

  let enteredVerbatimMarker: string | null = null;
  for (let t = 0; t < tokCount; t++) {
    const kind = st.tokKinds[t];
    const env = st.tokEnvs[t];
    if (kind === TOK_BEGIN) {
      if (env === 'document') { flushAllFrames(st); continue; }
      const flag = ENV_FLAGS.get(env) ?? 0;
      if (flag === ENV_VERBATIM) {
        let closedSameLine = false;
        for (let k = t + 1; k < tokCount; k++) {
          if (st.tokKinds[k] === TOK_END && st.tokEnvs[k] === env) { closedSameLine = true; break; }
        }
        if (!closedSameLine) { enteredVerbatimMarker = VERBATIM_END_MARKERS.get(env)!; break; }
        continue;
      }
      pushEnvFrame(st, env, flag);
    } else if (kind === TOK_END) {
      if (env === 'document') { flushAllFrames(st); continue; }
      if ((ENV_FLAGS.get(env) ?? 0) === ENV_VERBATIM) continue;
      popMatchingEnv(st, env);
    } else if (kind === TOK_OPEN_MATH) {
      pushEnvFrame(st, '\\[', 0);
    } else if (kind === TOK_CLOSE_MATH) {
      for (let s = st.depth - 1; s >= 0; s--) {
        if (st.stackEnvs[s] === '\\[') {
          while (st.depth > s) {
            st.depth--;
            if (st.stackIsAlign[st.depth]) flushAlignBlock(st.alignPool[st.depth], st.chunks);
          }
          break;
        }
      }
    }
  }

  return enteredVerbatimMarker !== null
    ? skipVerbatimBlock(text, enteredVerbatimMarker, nextPos, text.length)
    : nextPos;
}

function detectEol(text: string): '\r\n' | '\n' {
  const lf = text.indexOf('\n');
  return lf > 0 && text.charCodeAt(lf - 1) === 13 ? '\r\n' : '\n';
}

function emitIndentOnly(
  st: FormatterState,
  text: string,
  pos: number,
  tStart: number,
  tEnd: number,
  rawEnd: number,
  nextPos: number,
  eolMismatch: boolean,
  needed: number,
): void {
  const { chunks, copyStart, eol } = st;
  if (pos > copyStart) chunks.push(text.slice(copyStart, pos));
  if (needed > 0) chunks.push(spaces(needed));
  if (tEnd === rawEnd && !eolMismatch) {
    // Keep text[tStart..rawEnd] + original EOL untouched as part of the next zero-copy span!
    st.copyStart = tStart;
  } else {
    chunks.push(text.slice(tStart, tEnd));
    if (eolMismatch) {
      chunks.push(eol);
      st.copyStart = nextPos;
    } else {
      st.copyStart = rawEnd;
    }
  }
}

const alignmentSpecial = /%|\\(?:verb|multicolumn\{)/;
function pushSimpleAlignRowDirect(
  st: FormatterState,
  text: string,
  pos: number,
  rawEnd: number,
  tStart: number,
  tEnd: number,
  nextPos: number,
  eolMismatch: boolean,
  absAmp: number,
): boolean {
  const block = st.alignPool[st.depth - 1];
  const mathAlign = st.stackMathAlign[st.depth - 1];

  // Only these alignment candidates need the slower comment/macro parser.
  if (alignmentSpecial.test(text.slice(tStart, tEnd))) return false;

  // Advance monotonic '&' cursor once to detect any second '&' on this line
  st.nextAmp = text.indexOf('&', absAmp + 1);
  if (st.nextAmp !== -1 && st.nextAmp < tEnd) return false;

  // Check if '&' is escaped (\& vs \\&)
  if (absAmp > tStart && text.charCodeAt(absAmp - 1) === 92 && (countPrecedingBackslashes(text, absAmp) & 1) === 1) {
    return false;
  }

  let bd = 0;
  let hasWide = false;
  for (let i = tStart; i < absAmp; i++) {
    const ch = text.charCodeAt(i);
    if (ch >= 0x1100) hasWide = true;
    else if (ch === 92) {
      i++; // skip escaped next char (handles \{, \}, \\; hasStructural is already false so no \begin/\end)
      continue;
    } else if (ch === 123) bd++;
    else if (ch === 125 && bd > 0) bd--;
  }
  if (bd !== 0) return false;

  let c0End = absAmp;
  while (c0End > tStart && text.charCodeAt(c0End - 1) <= 32) c0End--;
  let c1Start = absAmp + 1;
  const rawTight = c1Start < tEnd && text.charCodeAt(c1Start) > 32;
  while (c1Start < tEnd && text.charCodeAt(c1Start) <= 32) c1Start++;

  const c0 = text.slice(tStart, c0End);
  const c1 = text.slice(c1Start, tEnd);
  const tight0 = mathAlign && rawTight && isMathRelationPrefix(c1);

  if (pos > st.copyStart) st.chunks.push(text.slice(st.copyStart, pos));
  const chunkIndex = st.chunks.length;
  st.chunks.push('');
  if (eolMismatch) { st.chunks.push(st.eol); st.copyStart = nextPos; }
  else st.copyStart = rawEnd;

  const indent = spaces(st.depth * st.width);
  const idx = block.count++;
  if (idx < block.chunkIdx.length) {
    block.chunkIdx[idx] = chunkIndex;
    block.indent[idx] = indent;
    block.c0[idx] = c0;
    block.c1[idx] = c1;
    block.w0[idx] = hasWide ? displayWidth(c0) : c0.length;
    block.tight0[idx] = tight0;
    block.comment[idx] = '';
    block.commentGap[idx] = '';
    if (block.hasMulti) block.multi[idx] = null;
  } else {
    block.chunkIdx.push(chunkIndex);
    block.indent.push(indent);
    block.c0.push(c0);
    block.c1.push(c1);
    block.w0.push(hasWide ? displayWidth(c0) : c0.length);
    block.tight0.push(tight0);
    block.comment.push('');
    block.commentGap.push('');
    if (block.hasMulti) block.multi.push(null);
  }
  return true;
}

function formatLatexCore(text: string, width: number, alignColumns: boolean): string {
  const eol = detectEol(text);
  const isCrlf = eol === '\r\n';
  const len = text.length;

  const st: FormatterState = {
    width,
    alignColumns,
    eol,
    eolLen: isCrlf ? 2 : 1,
    chunks: [],
    copyStart: 0,
    stackEnvs: [],
    stackIsAlign: [],
    stackMathAlign: [],
    alignPool: [],
    depth: 0,
    tokKinds: [],
    tokEnvs: [],
    nextStructural: -2,
    nextAmp: -2,
  };

  let pos = 0;

  while (pos <= len) {
    const lf = text.indexOf('\n', pos);
    const lineEnd = lf === -1 ? len : lf;
    const hasCr = lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13;
    const rawEnd = hasCr ? lineEnd - 1 : lineEnd;
    const eolMismatch = lf !== -1 && (isCrlf !== hasCr);
    const nextPos = lf === -1 ? len + 1 : lf + 1;

    let tStart = pos;
    while (tStart < rawEnd) {
      const c = text.charCodeAt(tStart);
      if (c > 32 && c < 127) break;
      if (!isWsCode(c)) break;
      tStart++;
    }
    let tEnd = rawEnd;
    while (tEnd > tStart) {
      const c = text.charCodeAt(tEnd - 1);
      if (c > 32 && c < 127) break;
      if (!isWsCode(c)) break;
      tEnd--;
    }

    const tlen = tEnd - tStart;
    if (tlen === 0) {
      if (rawEnd > pos || eolMismatch) {
        if (pos > st.copyStart) st.chunks.push(pos - st.copyStart === st.eolLen ? eol : text.slice(st.copyStart, pos));
        if (eolMismatch) { st.chunks.push(eol); st.copyStart = nextPos; }
        else st.copyStart = rawEnd;
      }
      pos = nextPos;
      continue;
    }

    // Fast path for standalone `\begin{env}` or `\end{env}`
    if (text.charCodeAt(tStart) === 92 && text.charCodeAt(tEnd - 1) === 125) {
      const c1 = text.charCodeAt(tStart + 1);
      if (
        c1 === 98 && tlen > 8 &&
        text.charCodeAt(tStart + 2) === 101 && text.charCodeAt(tStart + 3) === 103 &&
        text.charCodeAt(tStart + 4) === 105 && text.charCodeAt(tStart + 5) === 110 &&
        text.charCodeAt(tStart + 6) === 123 && text.indexOf('}', tStart + 7) === tEnd - 1
      ) {
        const env = fastTrim(text.slice(tStart + 7, tEnd - 1));
        const isDoc = env.length === 8 && env === 'document';
        const needed = (isDoc ? 0 : st.depth) * width;
        if (eolMismatch || tEnd !== rawEnd || (tStart - pos !== needed) || (needed > 0 && !allAsciiSpaces(text, pos, tStart))) {
          emitIndentOnly(st, text, pos, tStart, tEnd, rawEnd, nextPos, eolMismatch, needed);
        }
        if (isDoc) {
          flushAllFrames(st);
          pos = nextPos;
        } else {
          const flag = ENV_FLAGS.get(env) ?? 0;
          if (flag === ENV_VERBATIM) {
            pos = skipVerbatimBlock(text, VERBATIM_END_MARKERS.get(env)!, nextPos, len);
          } else {
            pushEnvFrame(st, env, flag);
            pos = nextPos;
          }
        }
        continue;
      }
      if (
        c1 === 101 && tlen > 6 &&
        text.charCodeAt(tStart + 2) === 110 && text.charCodeAt(tStart + 3) === 100 &&
        text.charCodeAt(tStart + 4) === 123 && text.indexOf('}', tStart + 5) === tEnd - 1
      ) {
        const eStart = tStart + 5;
        const eLen = tEnd - 1 - eStart;
        if (st.depth > 0 && st.stackEnvs[st.depth - 1].length === eLen && text.startsWith(st.stackEnvs[st.depth - 1], eStart)) {
          const needed = (st.depth - 1) * width;
          if (eolMismatch || tEnd !== rawEnd || (tStart - pos !== needed) || (needed > 0 && !allAsciiSpaces(text, pos, tStart))) {
            emitIndentOnly(st, text, pos, tStart, tEnd, rawEnd, nextPos, eolMismatch, needed);
          }
          st.depth--;
          if (st.stackIsAlign[st.depth]) flushAlignBlock(st.alignPool[st.depth], st.chunks);
          pos = nextPos;
          continue;
        }
        const env = fastTrim(text.slice(eStart, tEnd - 1));
        const isDoc = env.length === 8 && env === 'document';
        const isVerb = !isDoc && (ENV_FLAGS.get(env) ?? 0) === ENV_VERBATIM;
        const needed = (isDoc ? 0 : (isVerb ? st.depth : (st.depth > 0 ? st.depth - 1 : 0))) * width;
        if (eolMismatch || tEnd !== rawEnd || (tStart - pos !== needed) || (needed > 0 && !allAsciiSpaces(text, pos, tStart))) {
          emitIndentOnly(st, text, pos, tStart, tEnd, rawEnd, nextPos, eolMismatch, needed);
        }
        if (isDoc) flushAllFrames(st);
        else if (!isVerb) popMatchingEnv(st, env);
        pos = nextPos;
        continue;
      }
    }

    const hasStructural = hasStructuralOnLine(st, text, tStart, tEnd);
    const inAlign = alignColumns && st.depth > 0 && st.stackIsAlign[st.depth - 1];
    let absAmp = -1;
    if (inAlign) {
      if (st.nextAmp === -2) st.nextAmp = text.indexOf('&', tStart);
      else if (st.nextAmp !== -1 && st.nextAmp < tStart) st.nextAmp = text.indexOf('&', tStart);
      if (st.nextAmp !== -1 && st.nextAmp < tEnd) absAmp = st.nextAmp;
    }

    if (!hasStructural) {
      if (absAmp === -1) {
        const needed = st.depth * width;
        if (eolMismatch || tEnd !== rawEnd || (tStart - pos !== needed) || (needed > 0 && !allAsciiSpaces(text, pos, tStart))) {
          emitIndentOnly(st, text, pos, tStart, tEnd, rawEnd, nextPos, eolMismatch, needed);
        }
        pos = nextPos;
        continue;
      }
      if (pushSimpleAlignRowDirect(st, text, pos, rawEnd, tStart, tEnd, nextPos, eolMismatch, absAmp)) {
        pos = nextPos;
        continue;
      }
    }

    pos = processComplexLine(st, text, pos, rawEnd, tStart, tEnd, nextPos, eolMismatch, hasStructural, absAmp === -1 ? -1 : absAmp - tStart);
  }

  flushAllFrames(st);
  if (st.copyStart === 0 && st.chunks.length === 0) return text;
  if (st.copyStart < len) st.chunks.push(text.slice(st.copyStart));
  return st.chunks.join('');
}

export function formatLatexBuiltin(
  text: string,
  indentWidthOrOpts: number | FormatLatexOptions = 2,
  options?: { alignColumns?: boolean },
): string {
  if (!text) return '';
  const rawWidth = typeof indentWidthOrOpts === 'number'
    ? indentWidthOrOpts
    : (indentWidthOrOpts && typeof indentWidthOrOpts === 'object' ? (indentWidthOrOpts.indentWidth ?? 2) : 2);
  const alignColumns = typeof indentWidthOrOpts === 'number'
    ? (options?.alignColumns ?? true)
    : (indentWidthOrOpts?.alignColumns ?? options?.alignColumns ?? true);
  const width = Number.isFinite(rawWidth) ? Math.max(1, Math.min(8, Math.round(rawWidth))) : 2;
  return formatLatexCore(text, width, Boolean(alignColumns));
}

export interface FormatLatexResult { formatted: string; usedExternal: boolean; changed: boolean; blocked?: boolean; }

// Validate both formatter backends before applying anything. A zero exit
// code is not evidence that latexindent returned a complete document.
export function preservesFormatContent(source: string, candidate: string): boolean {
  if (source === candidate) return true;
  if (!candidate || /\\(?:catcode|obeyspaces|obeylines|DefineVerbatimEnvironment|newminted|lstnewenvironment)\b/.test(source)) return false;
  // With a split or computed environment name, a line-oriented formatter
  // cannot safely decide whether the following indentation is executable code.
  if (/\\begin\b[ \t]*(?:%|\r?\n|\{[^}\r\n]*[%\\\r\n])/.test(source)) return false;
  const open = /\\begin\s*\{(verbatim|[BL]?Verbatim|VerbatimOut|SaveVerbatim|lstlisting|minted|comment|filecontents|alltt|code|pycode|luacode|asy|gnuplottex|tcblisting|Highlighting|sourcecode|Sinput|Soutput)\*?\}/;
  const ordinary = (s: string) => fastTrim(s.endsWith('\r') ? s.slice(0, -1) : s);
  const aligned = (s: string) => {
    const cells: string[] = [];
    let depth = 0, start = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '{') depth++;
      else if (s[i] === '}') depth--;
      else if (s[i] === '&' && !depth) {
        cells.push(fastTrim(s.slice(start, i)));
        start = i + 1;
      }
    }
    cells.push(ordinary(s.slice(start)));
    return cells.join('&');
  };
  let i = 0, j = 0, stop = '';
  for (;;) {
    const a = source.indexOf('\n', i), b = candidate.indexOf('\n', j);
    if ((a === -1) !== (b === -1)) return false;
    const before = source.slice(i, a < 0 ? source.length : a);
    const after = candidate.slice(j, b < 0 ? candidate.length : b);
    if (before.endsWith('\r') !== after.endsWith('\r')) return false;
    if (stop) {
      if (before !== after) return false;
      if (before.trim() === stop) stop = '';
    } else {
      const start = open.exec(before);
      if (start) stop = start[0].replace(/^\\begin\s*/, '\\end');
      if (before !== after) {
        if (/\\[ \t]+(?:&|\r?$)/.test(before) || /\\[ \t]+(?:&|\r?$)/.test(after)) return false;
        if (ordinary(before) !== ordinary(after)) {
          if (!before.includes('&') || /\\(?:&|verb|lstinline|mintinline|detokenize|path|url)/.test(before) ||
              aligned(before) !== aligned(after)) return false;
        }
        const percent = before.indexOf('%');
        if (percent >= 0 && before.slice(percent) !== after.slice(after.indexOf('%'))) return false;
      }
    }
    if (a === -1) return true;
    i = a + 1;
    j = b + 1;
  }
}

export async function formatLatexSource(
  workDir: string,
  content: string,
  indentWidth: number,
  isolateCache = false,
  options?: { alignColumns?: boolean },
): Promise<FormatLatexResult> {
  if (bridge.isNative) {
    const r = await bridge.invoke<{ ok: boolean; usedExternal?: boolean; formatted?: string }>('tex.formatLatex', { workDir, content, indentWidth, isolateCache }).catch(() => null);
    if (r?.ok && typeof r.formatted === 'string') {
      const eol = detectEol(content);
      const formatted = eol === '\r\n' && !r.formatted.includes('\r\n')
        ? r.formatted.replace(/\n/g, '\r\n')
        : r.formatted;
      if (preservesFormatContent(content, formatted))
        return { formatted, usedExternal: Boolean(r.usedExternal), changed: formatted !== content };
      return { formatted: content, usedExternal: Boolean(r.usedExternal), changed: false, blocked: true };
    }
  }
  const formatted = formatLatexBuiltin(content, indentWidth, options);
  if (!preservesFormatContent(content, formatted)) return { formatted: content, usedExternal: false, changed: false, blocked: true };
  return { formatted, usedExternal: false, changed: formatted !== content };
}
