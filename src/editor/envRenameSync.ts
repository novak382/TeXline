import { Annotation, EditorState, Extension, Text, Transaction } from '@codemirror/state';
import { findLatexCommentStart, isUnescapedControlSeq, maskLatexInlineVerb } from './ghostLabels';

export { maskLatexInlineVerb };

export interface EnvTagSpan {
  kind: 'begin' | 'end';
  name: string;
  tagFrom: number;
  tagTo: number;
  nameFrom: number;
  nameTo: number;
  lineNumber: number;
}

export interface EnvRenameSyncOptions {
  /** Optional predicate to disable sync rename (e.g. during Suggesting Mode). */
  isDisabled?: (state: EditorState) => boolean;
  /** Maximum lines to scan forward/backward when searching for a matching tag. */
  maxScanLines?: number;
}

export const envRenameSyncAnnotation = Annotation.define<boolean>();

const ENV_TAG_RE = /\\(begin|end)\{([A-Za-z0-9_@*.-]*)\}/g;
const ENV_NAME_RE = /^[A-Za-z0-9_@*.-]*$/;
const LITERAL_ENV_RE = /^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/;
const DEFAULT_MAX_SCAN_LINES = 5000;

const ALLOWED_USER_EVENTS = new Set<string>([
  'input.type',
  'input.paste',
  'delete',
  'delete.backward',
  'delete.forward',
  'delete.cut',
  'delete.selection',
]);

/**
 * Extracts all active (non-comment, non-`\verb`, unescaped) `\begin{...}` and `\end{...}`
 * tags on a single line with exact document offsets.
 */
export function scanLineEnvTags(lineText: string, lineFrom: number, lineNumber: number): EnvTagSpan[] {
  if (lineText.indexOf('\\begin{') === -1 && lineText.indexOf('\\end{') === -1) return [];

  const commentAt = findLatexCommentStart(lineText);
  let code = commentAt < lineText.length ? lineText.slice(0, commentAt) : lineText;
  if (code.indexOf('\\begin{') === -1 && code.indexOf('\\end{') === -1) return [];

  code = maskLatexInlineVerb(code);
  if (code.indexOf('\\begin{') === -1 && code.indexOf('\\end{') === -1) return [];

  const tags: EnvTagSpan[] = [];
  ENV_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = ENV_TAG_RE.exec(code)) !== null) {
    if (!isUnescapedControlSeq(code, match.index)) continue;
    const kind = match[1] as 'begin' | 'end';
    const name = match[2];
    const tagFrom = lineFrom + match.index;
    const tagTo = tagFrom + match[0].length;
    const nameFrom = tagFrom + 1 + kind.length + 1;
    const nameTo = nameFrom + name.length;
    tags.push({ kind, name, tagFrom, tagTo, nameFrom, nameTo, lineNumber });
  }

  return tags;
}

/**
 * Finds the balanced matching `\end{name}` (when `editedTag.kind === 'begin'`)
 * or `\begin{name}` (when `editedTag.kind === 'end'`), handling nested same-name
 * environments, multiple tags on the same line, and `%` comments.
 */
export function findMatchingEnvTag(
  doc: Text,
  editedTag: EnvTagSpan,
  maxScanLines = DEFAULT_MAX_SCAN_LINES,
): EnvTagSpan | null {
  const targetName = editedTag.name;
  const targetIsLiteral = LITERAL_ENV_RE.test(targetName);

  if (editedTag.kind === 'begin') {
    let depth = 1;
    let literalEnv: string | null = null;

    const visitForward = (tag: EnvTagSpan): EnvTagSpan | 'stop' | null => {
      if (literalEnv !== null) {
        if (tag.kind === 'end' && tag.name === literalEnv) literalEnv = null;
        return null;
      }
      if (!targetIsLiteral && tag.kind === 'begin' && LITERAL_ENV_RE.test(tag.name)) {
        literalEnv = tag.name;
        return null;
      }
      if (targetName !== 'document' && tag.kind === 'end' && tag.name === 'document') return 'stop';
      if (tag.name !== targetName) return null;
      if (tag.kind === 'begin') depth++;
      else if (--depth === 0) return tag;
      return null;
    };

    const startLine = doc.line(editedTag.lineNumber);
    for (const tag of scanLineEnvTags(startLine.text, startLine.from, startLine.number)) {
      if (tag.tagFrom < editedTag.tagTo) continue;
      const res = visitForward(tag);
      if (res === 'stop') return null;
      if (res) return res;
    }

    const limit = Math.min(doc.lines, editedTag.lineNumber + maxScanLines);
    for (let ln = editedTag.lineNumber + 1; ln <= limit; ln++) {
      const line = doc.line(ln);
      if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
      for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
        const res = visitForward(tag);
        if (res === 'stop') return null;
        if (res) return res;
      }
    }
    return null;
  }

  // editedTag.kind === 'end': scan backward
  let depth = 1;
  let literalEnv: string | null = null;

  const visitBackward = (tag: EnvTagSpan): EnvTagSpan | 'stop' | null => {
    if (literalEnv !== null) {
      if (tag.kind === 'begin' && tag.name === literalEnv) literalEnv = null;
      return null;
    }
    if (!targetIsLiteral && tag.kind === 'end' && LITERAL_ENV_RE.test(tag.name)) {
      literalEnv = tag.name;
      return null;
    }
    if (targetName !== 'document' && tag.kind === 'begin' && tag.name === 'document') return 'stop';
    if (tag.name !== targetName) return null;
    if (tag.kind === 'end') depth++;
    else if (--depth === 0) return tag;
    return null;
  };

  const startLine = doc.line(editedTag.lineNumber);
  const sameLineTags = scanLineEnvTags(startLine.text, startLine.from, startLine.number);
  for (let i = sameLineTags.length - 1; i >= 0; i--) {
    const tag = sameLineTags[i];
    if (tag.tagTo > editedTag.tagFrom) continue;
    const res = visitBackward(tag);
    if (res === 'stop') return null;
    if (res) return res;
  }

  const minLine = Math.max(1, editedTag.lineNumber - maxScanLines);
  for (let ln = editedTag.lineNumber - 1; ln >= minLine; ln--) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    const tags = scanLineEnvTags(line.text, line.from, ln);
    for (let i = tags.length - 1; i >= 0; i--) {
      const res = visitBackward(tags[i]);
      if (res === 'stop') return null;
      if (res) return res;
    }
  }

  return null;
}

/**
 * CodeMirror 6 transactionFilter extension that atomically mirrors single-cursor edits
 * inside `\begin{env}` or `\end{env}` onto its balanced matching tag in the same
 * undoable transaction (1-step Ctrl+Z undoes both tags cleanly).
 */
export function envRenameSyncExtension(options: EnvRenameSyncOptions = {}): Extension {
  const maxScanLines = options.maxScanLines ?? DEFAULT_MAX_SCAN_LINES;

  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    if (tr.annotation(envRenameSyncAnnotation) || tr.annotation(Transaction.remote)) return tr;
    if (options.isDisabled?.(tr.startState)) return tr;
    if (tr.isUserEvent('undo') || tr.isUserEvent('redo') || tr.isUserEvent('input.type.compose')) return tr;

    const userEvent = tr.annotation(Transaction.userEvent);
    if (!userEvent || !ALLOWED_USER_EVENTS.has(userEvent)) return tr;

    // Only single-cursor edits.
    if (tr.startState.selection.ranges.length !== 1) return tr;
    if (tr.selection && tr.selection.ranges.length !== 1) return tr;

    // Require exactly one contiguous, single-line edit hunk.
    let hunkCount = 0;
    let fromA = 0;
    let toA = 0;
    let insertedStr = '';
    let multiLine = false;

    tr.changes.iterChanges((fA, tA, _fB, _tB, inserted) => {
      hunkCount++;
      if (hunkCount > 1) return;
      if (inserted.lines !== 1) {
        multiLine = true;
        return;
      }
      fromA = fA;
      toA = tA;
      insertedStr = inserted.toString();
    });

    if (hunkCount !== 1 || multiLine) return tr;
    if (insertedStr.length > 0 && !ENV_NAME_RE.test(insertedStr)) return tr;

    const startDoc = tr.startState.doc;
    const startLine = startDoc.lineAt(fromA);
    if (toA > startLine.to) return tr;

    const lineTags = scanLineEnvTags(startLine.text, startLine.from, startLine.number);
    if (lineTags.length === 0) return tr;

    let editedTag: EnvTagSpan | null = null;
    for (const tag of lineTags) {
      if (fromA >= tag.nameFrom && toA <= tag.nameTo) {
        editedTag = tag;
        break;
      }
    }
    if (!editedTag) return tr;

    const relStart = fromA - editedTag.nameFrom;
    const relEnd = toA - editedTag.nameFrom;
    const newName = editedTag.name.slice(0, relStart) + insertedStr + editedTag.name.slice(relEnd);
    if (newName === editedTag.name || !ENV_NAME_RE.test(newName)) return tr;

    const partner = findMatchingEnvTag(startDoc, editedTag, maxScanLines);
    if (!partner) return tr;

    // Safety check: partner must be disjoint from the edited range and match the old name.
    if (partner.nameTo >= fromA && partner.nameFrom <= toA) return tr;
    if (startDoc.sliceString(partner.nameFrom, partner.nameTo) !== editedTag.name) return tr;

    const mappedFrom = tr.changes.mapPos(partner.nameFrom, 1);
    const mappedTo =
      partner.nameFrom === partner.nameTo ? mappedFrom : tr.changes.mapPos(partner.nameTo, -1);

    return [
      tr,
      {
        changes: { from: mappedFrom, to: mappedTo, insert: newName },
        sequential: true,
        annotations: envRenameSyncAnnotation.of(true),
      },
    ];
  });
}
