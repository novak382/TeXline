import { ChangeSpec, EditorSelection, EditorState, Text, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import {
  findLatexCommentStart, isUnescapedControlSeq, maskLatexInlineVerb, stripLatexCommentsAndVerb,
} from './ghostLabels';
import { scanLineEnvTags } from './envRenameSync';
import { findMathAtCursorInDoc } from './mathPreview';

export const ALIGN_HINT_ENVS: ReadonlySet<string> = new Set([
  'align',
  'align*',
  'aligned',
  'alignat',
  'alignat*',
  'flalign',
  'flalign*',
  'split',
  'eqnarray',
  'eqnarray*',
]);

export const MATH_LINEBREAK_ENVS: ReadonlySet<string> = new Set([
  ...ALIGN_HINT_ENVS,
  'gather',
  'gather*',
  'gathered',
  'cases',
  'dcases',
  'rcases',
  'matrix',
  'pmatrix',
  'bmatrix',
  'Bmatrix',
  'vmatrix',
  'Vmatrix',
  'smallmatrix',
]);

export interface SmartTabJumpOutOptions {
  /** Return true when a completion menu or active snippet session owns Tab. */
  isCompletionOpen?: () => boolean;
}

export interface EnclosingMathEnv {
  name: string;
  lineNumber: number;
}

export interface MathShiftEnterEdit {
  changes: ChangeSpec;
  cursorPos: number;
  envName: string;
}

const RIGHT_DELIM_RE = /^\\right(?:\)|\]|\\\}|\\\||\\rangle|\\rceil|\\rfloor|\||\.)/;
const BIGR_DELIM_RE = /^\\(?:big|Big|bigg|Bigg)r(?:\)|\]|\\\}|\\\||\\rangle|\\rceil|\\rfloor|\|)/;
const BEGIN_ONLY_LINE_RE = /^\s*\\begin\{[A-Za-z0-9_@*.-]+\}(?:\[[^\]]*\])?(?:\{[^}]*\})*(?:\\label\{[^}]*\})?\s*$/;
const LITERAL_ENV_RE = /^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/;
const ROW_BREAK_END_RE = /\\\\(?:\*)?(?:\[[^\]]*\])?$/;
const TRAILING_ROW_BREAK_RE = /^\s*\\\\(?:\*)?(?:\[[^\]]*\])?\s*$/;
const DEFAULT_ENV_SCAN_LINES = 160;

function countUnescapedDollarTokens(text: string): { singleCount: number; doubleCount: number } {
  let singleCount = 0;
  let doubleCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 36 /* $ */) continue;
    if (!isUnescapedControlSeq(text, i)) continue;
    if (i + 1 < text.length && text.charCodeAt(i + 1) === 36) {
      doubleCount++;
      i++;
    } else {
      singleCount++;
    }
  }
  return { singleCount, doubleCount };
}

function endsWithLatexRowBreak(trimmedCode: string): boolean {
  const m = ROW_BREAK_END_RE.exec(trimmedCode);
  if (!m) return false;
  return isUnescapedControlSeq(trimmedCode, m.index);
}

function detectAlignmentHint(lineCode: string): '' | '&= ' | '& ' {
  let foundAmp = false;
  for (let i = 0; i < lineCode.length; i++) {
    if (lineCode.charCodeAt(i) !== 38 /* & */) continue;
    if (!isUnescapedControlSeq(lineCode, i)) continue;
    foundAmp = true;
    const rest = lineCode.slice(i + 1);
    if (/^\s*=/.test(rest)) return '&= ';
  }
  return foundAmp ? '& ' : '';
}

/**
 * If an empty cursor at `head` sits immediately before a closing LaTeX delimiter
 * (`}`, `]`, `)`, `$`, `$$`, `\]`, `\}`, `\right)`, `\bigr)`, etc.) on the same line
 * and is NOT in leading line indentation or a `%` comment, returns the target offset
 * right after that closing delimiter; otherwise returns `null`.
 */
export function computeDelimiterJumpOut(doc: Text, head: number): number | null {
  if (head < 0 || head >= doc.length) return null;
  const line = doc.lineAt(head);
  const col = head - line.from;
  if (col <= 0 || col >= line.text.length) return null;

  const before = line.text.slice(0, col);
  // Preserve normal Tab indentation when cursor is in leading line whitespace.
  if (/^\s*$/.test(before)) return null;

  const commentAt = findLatexCommentStart(line.text);
  if (col >= commentAt) return null;

  const after = line.text.slice(col, commentAt);
  if (!after) return null;

  // Multi-character closing TeX delimiters first.
  if (after.charCodeAt(0) === 92 /* \ */ && isUnescapedControlSeq(line.text, col)) {
    const rightMatch = RIGHT_DELIM_RE.exec(after);
    if (rightMatch) return head + rightMatch[0].length;

    const bigrMatch = BIGR_DELIM_RE.exec(after);
    if (bigrMatch) return head + bigrMatch[0].length;

    if (after.startsWith('\\]') || after.startsWith('\\}')) return head + 2;
  }

  // Closing `$$` display math delimiter.
  if (after.startsWith('$$') && isUnescapedControlSeq(line.text, col)) {
    const { doubleCount } = countUnescapedDollarTokens(before);
    const nextCh = after[2];
    if ((doubleCount & 1) === 1 || (!/\s$/.test(before) && (!nextCh || /^[\s.,;:!?)\]}]/.test(nextCh)))) {
      return head + 2;
    }
    return null;
  }

  // Closing `$` inline math delimiter (avoid jumping over an opening `$` before math).
  if (after.charCodeAt(0) === 36 /* $ */ && isUnescapedControlSeq(line.text, col)) {
    const { singleCount } = countUnescapedDollarTokens(before);
    const nextCh = after[1];
    if ((singleCount & 1) === 1 || (!/\s$/.test(before) && (!nextCh || /^[\s.,;:!?)\]}]/.test(nextCh)))) {
      return head + 1;
    }
    return null;
  }

  // Single-character closing delimiters `}`, `]`, `)`.
  const ch = after[0];
  if (ch === '}' || ch === ']' || ch === ')') return head + 1;

  return null;
}

/**
 * CodeMirror 6 command for Smart `Tab` Delimiter Jump-Out.
 * Returns `false` whenever normal `indentWithTab` should handle the keystroke.
 */
export function smartTabJumpOut(
  view: Pick<EditorView, 'state' | 'dispatch' | 'composing'>,
  options: SmartTabJumpOutOptions = {},
): boolean {
  if (view.composing) return false;
  if (options.isCompletionOpen?.()) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const targetPos = computeDelimiterJumpOut(state.doc, sel.head);
  if (targetPos === null || targetPos <= sel.head) return false;

  view.dispatch({
    selection: EditorSelection.cursor(targetPos),
    scrollIntoView: true,
    annotations: Transaction.userEvent.of('select.jumpOut'),
  });
  return true;
}

/**
 * Finds the innermost enclosing LaTeX environment at `pos` within a bounded local
 * window (`O(1)` regardless of total document length) and returns it if it belongs
 * to `MATH_LINEBREAK_ENVS`.
 */
export function findEnclosingMathLinebreakEnv(
  doc: Text,
  pos: number,
  maxScanLines = DEFAULT_ENV_SCAN_LINES,
): EnclosingMathEnv | null {
  const clampedPos = Math.max(0, Math.min(pos, doc.length));
  const curLine = doc.lineAt(clampedPos).number;
  const winStart = Math.max(1, curLine - maxScanLines);
  const stack: EnclosingMathEnv[] = [];
  let literalEnv: string | null = null;

  for (let ln = winStart; ln <= curLine; ln++) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
      if (tag.tagTo > clampedPos) break;
      if (literalEnv !== null) {
        if (tag.kind === 'end' && tag.name === literalEnv) literalEnv = null;
        continue;
      }
      if (tag.kind === 'begin' && LITERAL_ENV_RE.test(tag.name)) {
        literalEnv = tag.name;
        continue;
      }
      if (tag.name === 'document') {
        stack.length = 0;
        continue;
      }
      if (tag.kind === 'begin') {
        stack.push({ name: tag.name, lineNumber: ln });
      } else {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name === tag.name) {
            stack.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  if (literalEnv !== null) return null;
  const top = stack[stack.length - 1];
  if (!top || !MATH_LINEBREAK_ENVS.has(top.name)) return null;
  return top;
}

/**
 * Computes a single atomic edit for `Shift+Enter` inside math alignment/matrix
 * environments (`align`, `align*`, `aligned`, `gather`, `gather*`, `cases`, `dcases`,
 * `pmatrix`, `bmatrix`, `vmatrix`, `matrix`, etc.). Returns `null` outside those
 * environments or on opener/empty lines.
 */
export function computeMathShiftEnter(
  doc: Text,
  head: number,
  indentUnitStr = '  ',
): MathShiftEnterEdit | null {
  const env = findEnclosingMathLinebreakEnv(doc, head);
  if (!env) return null;

  const line = doc.lineAt(head);
  const col = head - line.from;
  const commentAt = findLatexCommentStart(line.text);
  const beforeRaw = line.text.slice(0, col);
  const afterRaw = line.text.slice(col);

  const codeBeforeRaw = line.text.slice(0, Math.min(col, commentAt));
  const codeBeforeMasked = maskLatexInlineVerb(codeBeforeRaw);
  const codeBeforeTrimmed = codeBeforeMasked.trimEnd();
  if (!codeBeforeTrimmed.trim()) return null;
  if (BEGIN_ONLY_LINE_RE.test(codeBeforeTrimmed)) return null;

  const indentMatch = /^(\s*)/.exec(line.text);
  const baseIndent = indentMatch ? indentMatch[1] : '';
  const nextIndent = line.number === env.lineNumber ? baseIndent + indentUnitStr : baseIndent;

  const lineCodeForHint = maskLatexInlineVerb(line.text.slice(0, commentAt));
  const afterIsBlank = afterRaw.trim() === '';
  const afterIsTrailingBreak = !afterIsBlank && TRAILING_ROW_BREAK_RE.test(afterRaw);

  const hint =
    ALIGN_HINT_ENVS.has(env.name) && (afterIsBlank || afterIsTrailingBreak)
      ? detectAlignmentHint(lineCodeForHint)
      : '';

  // Case 1: Cursor sits immediately before an existing `\\` at line end — keep `\\` on line 1.
  if (afterIsTrailingBreak) {
    const insert = `\n${nextIndent}${hint}`;
    return {
      changes: { from: line.to, to: line.to, insert },
      cursorPos: line.to + insert.length,
      envName: env.name,
    };
  }

  const alreadyHasBreak = endsWithLatexRowBreak(codeBeforeTrimmed);

  // Case 2: Cursor is inside a trailing `%` comment — place `\\` before `%` if needed, newline at cursor.
  if (col > commentAt) {
    const insertNewline = `\n${nextIndent}${hint}`;
    if (alreadyHasBreak) {
      return {
        changes: { from: head, to: head, insert: insertNewline },
        cursorPos: head + insertNewline.length,
        envName: env.name,
      };
    }
    const codeEndPos = line.from + codeBeforeRaw.trimEnd().length;
    const rowBreak = ' \\\\';
    return {
      changes: [
        { from: codeEndPos, to: codeEndPos, insert: rowBreak },
        { from: head, to: head, insert: insertNewline },
      ],
      cursorPos: head + rowBreak.length + insertNewline.length,
      envName: env.name,
    };
  }

  // Case 3: Standard cursor in math code (end of line or splitting mid-line).
  const rowBreak = alreadyHasBreak
    ? ''
    : beforeRaw.endsWith(' ') || beforeRaw.endsWith('\t')
      ? '\\\\'
      : ' \\\\';
  const insert = `${rowBreak}\n${nextIndent}${hint}`;
  return {
    changes: { from: head, to: head, insert },
    cursorPos: head + insert.length,
    envName: env.name,
  };
}

/**
 * CodeMirror 6 command for `Shift+Enter` inside math alignment/matrix environments.
 */
export function smartMathShiftEnter(
  view: Pick<EditorView, 'state' | 'dispatch' | 'composing'>,
  indentUnitStr = '  ',
): boolean {
  if (view.composing) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const edit = computeMathShiftEnter(state.doc, sel.head, indentUnitStr);
  if (!edit) return false;

  view.dispatch({
    changes: edit.changes,
    selection: EditorSelection.cursor(edit.cursorPos),
    scrollIntoView: true,
    annotations: [Transaction.userEvent.of('input.mathNewline'), isolateHistory.of('full')],
  });
  return true;
}

const HTTP_URL_RE = /^https?:\/\/[^\s<>"'`{}]+$/i;
const FORBIDDEN_HREF_CMD_CTX_RE = /\\(?:href|url|cite[a-zA-Z]*|ref|eqref|cref|Cref|autoref|pageref|label|begin|end|input|include|includegraphics)\*?(?:\[[^\]]*\])*\{[^{}]*$/;

export interface SmartUrlPasteEdit {
  from: number;
  to: number;
  insert: string;
  cursorPos: number;
}

function hasBalancedBraces(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      if (depth === 0) return false;
      depth--;
    }
  }
  return depth === 0;
}

/**
 * Validates a pasted clipboard string as an `http://` or `https://` URL and
 * escapes TeX-active `%` and `#` characters for safe use inside `\href{...}{...}`.
 * Returns `null` if the clipboard text is not a clean single HTTP(S) URL.
 */
export function parseHttpUrlForHref(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 2048 || !HTTP_URL_RE.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) return null;
  // Escape unescaped `%` and `#` so `\href{url}{text}` always compiles cleanly in hyperref.
  return trimmed.replace(/(?<!\\)([%#])/g, '\\$1');
}

/**
 * Computes a `\href{url}{selection}` wrap edit when pasting an `http(s)://` URL
 * over a plain-text single-line selection outside math, `%` comments, existing URLs,
 * and command argument braces. Returns `null` when normal paste should run instead.
 */
export function computeSmartUrlPaste(
  doc: Text,
  from: number,
  to: number,
  rawClipboard: string,
): SmartUrlPasteEdit | null {
  if (to <= from || from < 0 || to > doc.length) return null;
  const escapedUrl = parseHttpUrlForHref(rawClipboard);
  if (!escapedUrl) return null;

  const startLine = doc.lineAt(from);
  const endLine = doc.lineAt(to);
  if (startLine.number !== endLine.number) return null;

  const relFrom = from - startLine.from;
  const relTo = to - startLine.from;
  const commentAt = findLatexCommentStart(startLine.text);
  if (relFrom >= commentAt || relTo > commentAt) return null;

  const selected = doc.sliceString(from, to);
  const core = selected.trim();
  if (!core || core.includes('$') || core.includes('\n') || core.includes('\r')) return null;
  // Replacing an existing URL with a new URL should overwrite it rather than nesting \href.
  if (HTTP_URL_RE.test(core)) return null;
  if (!hasBalancedBraces(core)) return null;

  // Do not wrap inside command arguments like \url{...}, \href{...}, \cite{...}, \label{...}.
  const beforeOnLine = startLine.text.slice(0, relFrom);
  if (FORBIDDEN_HREF_CMD_CTX_RE.test(beforeOnLine)) return null;

  // Outside inline/display math and alignment/matrix math environments.
  if (findMathAtCursorInDoc(doc, from) || findMathAtCursorInDoc(doc, to)) return null;
  if (findEnclosingMathLinebreakEnv(doc, from)) return null;

  const leadLen = selected.indexOf(core);
  const lead = selected.slice(0, leadLen);
  const trail = selected.slice(leadLen + core.length);
  const insert = `${lead}\\href{${escapedUrl}}{${core}}${trail}`;
  return {
    from,
    to,
    insert,
    cursorPos: from + insert.length - trail.length,
  };
}

/**
 * Applies Smart URL Paste (`\href{url}{selection}`) as a single undoable transaction.
 * Returns `false` when normal paste should proceed.
 */
export function applySmartUrlPaste(
  view: Pick<EditorView, 'state' | 'dispatch' | 'composing'>,
  rawClipboard: string,
): boolean {
  if (view.composing) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (sel.empty) return false;

  const edit = computeSmartUrlPaste(state.doc, sel.from, sel.to, rawClipboard);
  if (!edit) return false;

  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: EditorSelection.cursor(edit.cursorPos),
    scrollIntoView: true,
    annotations: [Transaction.userEvent.of('input.paste.href'), isolateHistory.of('full')],
  });
  return true;
}

export interface SmartMathSurroundOptions {
  /** Return true when Suggesting Mode or another mode should handle `$` instead. */
  isDisabled?: (state: EditorState) => boolean;
}

export interface SmartMathSurroundEdit {
  from: number;
  to: number;
  insert: string;
  selectionFrom: number;
  selectionTo: number;
}

/**
 * Checks whether `pos` lies inside a literal LaTeX environment (`verbatim`, `Verbatim`,
 * `lstlisting`, `minted`, `comment`) within a bounded local scan window (`O(1)`).
 */
export function isInsideLiteralLatexEnv(
  doc: Text,
  pos: number,
  maxScanLines = DEFAULT_ENV_SCAN_LINES,
): boolean {
  const clampedPos = Math.max(0, Math.min(pos, doc.length));
  const curLine = doc.lineAt(clampedPos).number;
  const winStart = Math.max(1, curLine - maxScanLines);
  let literalEnv: string | null = null;

  for (let ln = winStart; ln <= curLine; ln++) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
      if (tag.tagTo > clampedPos) break;
      if (literalEnv !== null) {
        if (tag.kind === 'end' && tag.name === literalEnv) literalEnv = null;
      } else if (tag.kind === 'begin' && LITERAL_ENV_RE.test(tag.name)) {
        literalEnv = tag.name;
      }
    }
  }
  return literalEnv !== null;
}

function selectionContainsMathDelimiter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 36 /* $ */ && isUnescapedControlSeq(text, i)) return true;
    if (ch === 92 /* \ */ && i + 1 < text.length && isUnescapedControlSeq(text, i)) {
      const next = text[i + 1];
      if (next === '[' || next === ']' || next === '(' || next === ')') return true;
    }
  }
  return false;
}

/**
 * Computes a `$selection$` math-surround edit for a non-empty single-line selection
 * outside `%` comments, inline `\verb`, literal environments (`verbatim`/`lstlisting`/`minted`/`comment`),
 * and existing math spans. Returns `null` if wrapping would corrupt math or literal text.
 */
export function computeSmartMathSurround(
  doc: Text,
  from: number,
  to: number,
): SmartMathSurroundEdit | null {
  if (to <= from || from < 0 || to > doc.length) return null;
  const startLine = doc.lineAt(from);
  const endLine = doc.lineAt(to);
  if (startLine.number !== endLine.number) return null;

  const relFrom = from - startLine.from;
  const relTo = to - startLine.from;
  const strippedLine = stripLatexCommentsAndVerb(startLine.text);
  // Outside `%` comments.
  if (relFrom >= strippedLine.length || relTo > strippedLine.length) return null;

  const selected = doc.sliceString(from, to);
  const core = selected.trim();
  if (!core) return null;

  // Reject selections inside inline `\verb|...|` (masked to spaces in strippedLine).
  if (!strippedLine.slice(relFrom, relTo).trim()) return null;

  // Never wrap text that already contains unescaped `$`, `\[`, `\]`, `\(`, `\)`.
  if (selectionContainsMathDelimiter(core)) return null;

  // Outside literal environments (`verbatim`, `lstlisting`, `minted`, `comment`).
  if (isInsideLiteralLatexEnv(doc, from)) return null;

  // Outside existing inline/display/environment math (and unclosed `$`/`$$` earlier on this line).
  const { singleCount, doubleCount } = countUnescapedDollarTokens(strippedLine.slice(0, relFrom));
  if ((singleCount & 1) === 1 || (doubleCount & 1) === 1) return null;
  if (findMathAtCursorInDoc(doc, from) || findMathAtCursorInDoc(doc, to)) return null;
  if (findEnclosingMathLinebreakEnv(doc, from)) return null;

  const leadLen = selected.indexOf(core);
  const lead = selected.slice(0, leadLen);
  const trail = selected.slice(leadLen + core.length);
  const insert = `${lead}$${core}$${trail}`;
  const selectionFrom = from + lead.length + 1;
  const selectionTo = selectionFrom + core.length;
  return { from, to, insert, selectionFrom, selectionTo };
}

/**
 * Applies Smart Math Surround (`$selection$`) as a single undoable transaction,
 * preserving the inner selection direction cleanly. Returns `false` when normal `$`
 * input should proceed instead.
 */
export function applySmartMathSurround(
  view: Pick<EditorView, 'state' | 'dispatch' | 'composing'>,
  options: SmartMathSurroundOptions = {},
): boolean {
  if (view.composing) return false;
  if (options.isDisabled?.(view.state)) return false;
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const sel = state.selection.main;
  if (sel.empty) return false;

  const edit = computeSmartMathSurround(state.doc, sel.from, sel.to);
  if (!edit) return false;

  const nextSel =
    sel.anchor <= sel.head
      ? EditorSelection.range(edit.selectionFrom, edit.selectionTo)
      : EditorSelection.range(edit.selectionTo, edit.selectionFrom);

  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: nextSel,
    scrollIntoView: true,
    annotations: [Transaction.userEvent.of('input.mathSurround'), isolateHistory.of('full')],
  });
  return true;
}
