import { ChangeSpec, EditorSelection, Text, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { findLatexCommentStart, isUnescapedControlSeq, maskLatexInlineVerb } from './ghostLabels';
import { scanLineEnvTags } from './envRenameSync';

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

  for (let ln = winStart; ln <= curLine; ln++) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
      if (tag.tagTo > clampedPos) break;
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
