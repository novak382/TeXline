import {
  EditorSelection, EditorState, Compartment, StateEffect, StateField, RangeSet, RangeSetBuilder, Text, Transaction,
} from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, lineNumberMarkers, GutterMarker, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, dropCursor, Decoration, DecorationSet, ViewPlugin, ViewUpdate, hasHoverTooltips, closeHoverTooltips,
} from '@codemirror/view';
import {
  defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory,
  moveLineUp, moveLineDown, undo, redo, selectAll, insertNewline,
} from '@codemirror/commands';
import { bracketMatching, indentUnit, indentOnInput, foldGutter } from '@codemirror/language';
import { search } from '@codemirror/search';
import { externalChangeSet } from './externalSync';
import { sourceBytesExtension, diskBreaks } from './sourceBytes';
import type { LineDiffSummary } from '../features/collaboration/hunkDiff';
import { editorHighlight, latexStreamLanguage } from './latexLanguage';
import {
  livingManuscriptExtension, setManuscriptScopeEffect, setPreambleFoldedEffect,
  setPreambleLangEffect, preambleFoldField,
} from './manuscriptDecorations';
import { findMathAtCursorInDoc, liveMathExtension, setLiveMathConfigEffect, bumpMathMacrosEffect } from './mathPreview';
import { cancelObjectRequest, createHoverPeekExtension, HoverPeekProvider } from './hoverPeek';
import { createInlineDiagnosticsExtension, setDiagnosticsEffect } from './diagnostics';
import { cycleLatexDelimiterSize } from './delimiterCycle';
import { t } from '../ui/i18n';
import { checkedSourceEdits } from './sourceRanges';
import { CompletionController, CompletionMode, snippetHighlightField } from '../features/completion/completionEngine';
import {
  ActiveCommentMarker, ActiveSuggestionItem, CapturedSuggestChange, ReviewExtensionHost,
  acceptAllSuggestionsAtomic, acceptSingleSuggestion, rejectSuggestionsAtomic,
  reviewStateField, setReviewItemsEffect, setSuggestingModeEffect,
} from './reviewExtension';
import {
  AuxLabelMapInput, GhostLabelEntry, GhostLabelKind, NormalizedGhostLabel,
  ghostLabelStateField, ghostLabelsExtension, isUnescapedControlSeq,
  normalizeAuxLabelMap, setAuxLabelsEffect, setDocLabelsEffect, setGhostLabelsVisibleEffect,
  stripLatexCommentsAndVerb,
} from './ghostLabels';
import { envRenameSyncExtension } from './envRenameSync';
import {
  applySmartMathSurround, applySmartUrlPaste, smartMathShiftEnter, smartTabJumpOut,
} from './mathCraft';
import { AiPilotDecorationState, aiPilotExtension, setAiPilotDecoration } from './aiPilotExtension';
import type { CompileDoneEvent, Diagnostic } from '../bridge/nativeBridge';
import { LineMotion } from '../ui/lineMotion';
import type { Lang } from '../ui/i18n';

export type { AuxLabelMapInput, GhostLabelEntry, GhostLabelKind, NormalizedGhostLabel, AiPilotDecorationState };

export interface OutlineHeading { title: string; level: 1 | 2 | 3; line: number; endLine: number; cmd?: string; starred?: boolean; isPreamble?: boolean; }
export interface LabelAnchor { name: string; line: number; }
export interface CursorStats { line: number; totalLines: number; col: number; selectedChars: number; selectedLines: number; }
export interface EditorBufferSnapshot { state: EditorState; currentVersion: number; savedDoc: Text | null; scrollTop: number; scopeRange: { fromLine: number; toLine: number } | null; }
export interface EditorCallbacks {
  onDocChange: (dirty: boolean, edit?: { from: number; to: number }) => void;
  onReadingChange?: (update: ViewUpdate) => void;
  onSavePointChange: (dirty: boolean) => void;
  onCursorStats: (stats: CursorStats) => void;
  onOutlineChange: (headings: OutlineHeading[], labels: LabelAnchor[], activeHeading: OutlineHeading | null) => void;
  onActiveHeadingChange?: (activeHeading: OutlineHeading | null) => void;
  onCursorActivity?: (moved: boolean) => void;
  onEditorScroll?: () => void;
  onSyncBeam?: (view: EditorView, line: number, dir: SyncDirection) => (() => void) | undefined;
  onUserKeystroke: () => void;
  onContextMenu: (x: number, y: number) => void;
  onOpenFind: (replace?: boolean) => void;
  onScopeMapped?: (fromLine: number, toLine: number) => void;
  onFormatDocument?: () => void;
  onGotoDefinition?: (pos?: number) => void;
  onGutterDblClick?: (line: number) => void;
  onForwardSyncClick?: (line: number, col: number) => void;
  onRenameLabel?: () => boolean;
  onDelimiterCycled?: (tierLabel: string) => void;
  onMagicCommentClick?: (action: 'program' | 'root', anchorEl: HTMLElement) => void;
  onReviewInspect?: (id: string) => void;
  onReviewUserSuggest?: (edits: CapturedSuggestChange[]) => void;
  onReviewStatusTransitions?: (transitions: { id: string; status: 'pending' | 'accepted' | 'rejected' }[]) => void;
  hoverPeek: HoverPeekProvider;
}

const WRAP_PAIRS: Record<string, string> = { '{': '}', '(': ')', '[': ']', '$': '$' };
const MATH_BLOCK_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*',
  'flalign', 'flalign*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'subequations',
]);
const STRUCT_BLOCK_ENVS = new Set([
  'theorem', 'lemma', 'proposition', 'corollary', 'proof', 'definition',
  'remark', 'example', 'assumption', 'conjecture', 'claim', 'abstract',
]);
const SPOTLIGHT_TOKEN_RE = /\\(begin|end)\{([A-Za-z0-9_@*.-]+)\}|\\\[|\\\]|\$\$/g;
const LITERAL_SPOTLIGHT_ENV_RE = /^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/;
const HEADING_BOUNDARY_RE = /^\s*\\(?:part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{/;
const DOC_BOUNDARY_RE = /^\s*\\(?:begin|end)\{document\}/;
const SPOTLIGHT_SCAN_WINDOW = 160;
const MAX_COHESIVE_STRUCT_LINES = 60;
type SyncDirection = 'forward' | 'inverse';
const setPulseLineEffect = StateEffect.define<{ line: number; dir: SyncDirection } | null>();
const setCiteFlashEffect = StateEffect.define<{ from: number; to: number } | null>();
const setScopeRangeEffect = StateEffect.define<{ fromLine: number; toLine: number } | null>();

function selectedLineSpan(state: EditorState) {
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const endPos = sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
  return { sel, startLine, endLine: state.doc.lineAt(Math.max(sel.from, endPos)) };
}

// A class-only marker keeps CodeMirror's own numeral and fold hit target intact.
class SyncLineMarker extends GutterMarker {
  readonly elementClass: string;
  constructor(dir: SyncDirection) {
    super();
    this.elementClass = 'cm-synctex-pulse cm-synctex-' + dir;
  }
}

const pulseLineField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(markers, tr) {
    if (tr.docChanged) return RangeSet.empty;
    for (const e of tr.effects) {
      if (e.is(setPulseLineEffect)) {
        if (!e.value) return RangeSet.empty;
        const { line, dir } = e.value;
        return RangeSet.of(new SyncLineMarker(dir).range(tr.newDoc.line(line).from));
      }
    }
    return markers;
  },
  provide: (f) => [
    lineNumberMarkers.from(f),
    EditorView.editorAttributes.from(f, markers => ({ class: markers.size ? 'has-synctex-pulse' : '' })),
  ],
});

const citeFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setCiteFlashEffect)) {
        const v = e.value;
        next = (!v || v.from < 0 || v.to <= v.from || v.to > tr.state.doc.length)
          ? Decoration.none
          : Decoration.set([Decoration.mark({ class: 'cm-cite-flash' }).range(v.from, v.to)]);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const scopeField = StateField.define<{ range: { fromLine: number; toLine: number } | null; decos: DecorationSet }>({
  create: () => ({ range: null, decos: Decoration.none }),
  update(val, tr) {
    let range = val.range, changed = tr.docChanged;
    // Map the visible endpoints, not just their old line numbers. Deleting a
    // newline in this section must never expose the start of the next one.
    if (range && tr.docChanged) {
      const before = tr.startState.doc;
      const from = before.line(Math.max(1, Math.min(before.lines, range.fromLine))).from;
      const to = before.line(Math.max(1, Math.min(before.lines, range.toLine))).to;
      const fromLine = tr.newDoc.lineAt(tr.changes.mapPos(from, -1)).number;
      const toLine = tr.newDoc.lineAt(tr.changes.mapPos(to, 1)).number;
      if (fromLine !== range.fromLine || toLine !== range.toLine) range = { fromLine, toLine };
    }
    for (const e of tr.effects) if (e.is(setScopeRangeEffect)) { range = e.value; changed = true; }
    if (!changed) return val;
    if (!range) return { range: null, decos: Decoration.none };
    const doc = tr.state.doc;
    const fromLn = Math.max(1, Math.min(range.fromLine, doc.lines));
    const toLn = Math.max(fromLn, Math.min(range.toLine, doc.lines));
    const b = new RangeSetBuilder<Decoration>(), hide = Decoration.replace({ block: true });
    if (fromLn > 1) b.add(0, doc.line(fromLn).from - 1, hide);
    if (toLn < doc.lines) b.add(doc.line(toLn).to + 1, doc.length, hide);
    return { range, decos: b.finish() };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});

export interface LineBlockRange {
  startLine: number;
  endLine: number;
}

/**
 * Computes the cohesive active editorial block (1-based inclusive line range)
 * containing `curLine`, grouping contiguous prose with directly attached display
 * math (`\[...\]`, `$$...$$`, `\begin{align}...\end{align}`, `\begin{equation}...\end{equation}`)
 * and keeping theorem/proof environments cohesive. Bounded O(1) scan window so
 * 50k-line documents stay sub-millisecond.
 */
export function computeActiveParagraphBlock(doc: Text, curLine: number): LineBlockRange {
  const totalLines = doc.lines;
  const cur = Math.max(1, Math.min(curLine, totalLines));
  const winStart = Math.max(1, cur - SPOTLIGHT_SCAN_WINDOW);
  const winEnd = Math.min(totalLines, cur + SPOTLIGHT_SCAN_WINDOW);

  const mathBlocks: LineBlockRange[] = [];
  const structBlocks: LineBlockRange[] = [];
  const envStack: { name: string; startLine: number; isMath: boolean; isStruct: boolean }[] = [];
  let bracketMathStart: number | null = null;
  let dollarMathStart: number | null = null;
  let literalEnv: string | null = null;

  for (let ln = winStart; ln <= winEnd; ln++) {
    const raw = doc.line(ln).text;
    if (raw.indexOf('\\') === -1 && raw.indexOf('$$') === -1) continue;
    const code = stripLatexCommentsAndVerb(raw);
    if (code.indexOf('\\') === -1 && code.indexOf('$$') === -1) continue;

    SPOTLIGHT_TOKEN_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = SPOTLIGHT_TOKEN_RE.exec(code)) !== null) {
      if (!isUnescapedControlSeq(code, m.index)) continue;
      const tok = m[0];
      if (literalEnv !== null) {
        if (m[1] === 'end' && m[2] === literalEnv) literalEnv = null;
        continue;
      }
      if (tok === '\\[') {
        if (bracketMathStart === null) bracketMathStart = ln;
      } else if (tok === '\\]') {
        if (bracketMathStart !== null) {
          mathBlocks.push({ startLine: bracketMathStart, endLine: ln });
          bracketMathStart = null;
        }
      } else if (tok === '$$') {
        if (dollarMathStart === null) dollarMathStart = ln;
        else {
          mathBlocks.push({ startLine: dollarMathStart, endLine: ln });
          dollarMathStart = null;
        }
      } else {
        const kind = m[1];
        const envName = m[2];
        if (kind === 'begin' && LITERAL_SPOTLIGHT_ENV_RE.test(envName)) {
          literalEnv = envName;
          continue;
        }
        if (envName === 'document') {
          envStack.length = 0;
          bracketMathStart = null;
          dollarMathStart = null;
          continue;
        }
        const isMath = MATH_BLOCK_ENVS.has(envName);
        const isStruct = STRUCT_BLOCK_ENVS.has(envName);
        if (!isMath && !isStruct) continue;
        if (kind === 'begin') {
          envStack.push({ name: envName, startLine: ln, isMath, isStruct });
        } else {
          for (let i = envStack.length - 1; i >= 0; i--) {
            if (envStack[i].name === envName) {
              const opened = envStack[i];
              envStack.splice(i, 1);
              if (opened.isMath) mathBlocks.push({ startLine: opened.startLine, endLine: ln });
              else if (opened.isStruct) structBlocks.push({ startLine: opened.startLine, endLine: ln });
              break;
            }
          }
        }
      }
    }
  }

  const enclosingMath = (ln: number): LineBlockRange | null => {
    let best: LineBlockRange | null = null;
    for (const b of mathBlocks) {
      if (b.startLine <= ln && ln <= b.endLine) {
        if (!best || (b.endLine - b.startLine) > (best.endLine - best.startLine)) best = b;
      }
    }
    return best;
  };

  let enclosingStruct: LineBlockRange | null = null;
  for (const b of structBlocks) {
    if (b.startLine <= cur && cur <= b.endLine) {
      if (!enclosingStruct || (b.endLine - b.startLine) < (enclosingStruct.endLine - enclosingStruct.startLine)) {
        enclosingStruct = b;
      }
    }
  }

  if (enclosingStruct && enclosingStruct.endLine - enclosingStruct.startLine <= MAX_COHESIVE_STRUCT_LINES) {
    return enclosingStruct;
  }

  const curText = doc.line(cur).text;
  const curMath = enclosingMath(cur);

  if (!curMath && (DOC_BOUNDARY_RE.test(curText) || HEADING_BOUNDARY_RE.test(curText))) {
    return { startLine: cur, endLine: cur };
  }

  if (!curMath && curText.trim() === '') {
    return { startLine: cur, endLine: cur };
  }

  const minBound = enclosingStruct ? enclosingStruct.startLine : winStart;
  const maxBound = enclosingStruct ? enclosingStruct.endLine : winEnd;

  const isForeignStructLine = (ln: number): boolean => {
    for (const b of structBlocks) {
      if (b.startLine <= cur && cur <= b.endLine) continue;
      if (ln === b.startLine || ln === b.endLine) return true;
    }
    return false;
  };

  const isBoundary = (ln: number): boolean => {
    const t = doc.line(ln).text;
    if (t.trim() === '') return true;
    if (DOC_BOUNDARY_RE.test(t) || HEADING_BOUNDARY_RE.test(t)) return true;
    if (isForeignStructLine(ln)) return true;
    return false;
  };

  let start = curMath ? Math.max(minBound, curMath.startLine) : cur;
  let end = curMath ? Math.min(maxBound, curMath.endLine) : cur;

  while (start > minBound) {
    const prev = start - 1;
    if (isBoundary(prev)) break;
    start = prev;
    const m = enclosingMath(prev);
    if (m && m.startLine < start) start = Math.max(minBound, m.startLine);
  }

  while (end < maxBound) {
    const next = end + 1;
    if (isBoundary(next)) break;
    end = next;
    const m = enclosingMath(next);
    if (m && m.endLine > end) end = Math.min(maxBound, m.endLine);
  }

  return { startLine: start, endLine: end };
}

function computeActiveSemanticBlock(state: EditorState): LineBlockRange {
  const cur = state.doc.lineAt(state.selection.main.head).number;
  return computeActiveParagraphBlock(state.doc, cur);
}

const SPOTLIGHT_ACTIVE_DECO = Decoration.line({ class: 'cm-focus-para-active' });
const SPOTLIGHT_DIM_DECO = Decoration.line({ class: 'cm-spotlight-dim cm-focus-para-dim' });

export function buildSpotlightDecorations(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[],
  activeRange: LineBlockRange,
): DecorationSet {
  if (visibleRanges.length === 0) return Decoration.none;
  const b = new RangeSetBuilder<Decoration>();
  let lastLine = 0;
  for (const { from, to } of visibleRanges) {
    const clampedFrom = Math.max(0, Math.min(from, doc.length));
    const clampedTo = Math.max(clampedFrom, Math.min(to, doc.length));
    const startLn = Math.max(lastLine + 1, doc.lineAt(clampedFrom).number);
    const endLn = doc.lineAt(clampedTo).number;
    for (let ln = startLn; ln <= endLn; ln++) {
      const f = doc.line(ln).from;
      const isActive = ln >= activeRange.startLine && ln <= activeRange.endLine;
      b.add(f, f, isActive ? SPOTLIGHT_ACTIVE_DECO : SPOTLIGHT_DIM_DECO);
    }
    if (endLn > lastLine) lastLine = endLn;
  }
  return b.finish();
}

export function buildSpotlightExtension() {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    private active: LineBlockRange;
    constructor(view: EditorView) {
      this.active = computeActiveSemanticBlock(view.state);
      this.decorations = buildSpotlightDecorations(view.state.doc, view.visibleRanges, this.active);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet) this.active = computeActiveSemanticBlock(u.state);
      if (u.docChanged || u.selectionSet || u.viewportChanged)
        this.decorations = buildSpotlightDecorations(u.state.doc, u.view.visibleRanges, this.active);
    }
  }, { decorations: (v) => v.decorations });
}

export function resolveGutterLineNumber(
  view: Pick<EditorView, 'state' | 'documentTop' | 'lineBlockAtHeight'>,
  clientY: number,
  gutterEl?: HTMLElement | null,
): number | null {
  const rect = gutterEl?.getBoundingClientRect();
  const y = rect && rect.height > 0 ? (rect.top + rect.bottom) / 2 : clientY;
  const block = view.lineBlockAtHeight(y - view.documentTop);
  if (!block) return null;
  const pos = Math.max(0, Math.min(block.from, view.state.doc.length));
  return view.state.doc.lineAt(pos).number;
}

export function toggleLatexComment(view: EditorView): boolean {
  const { state } = view, { startLine, endLine } = selectedLineSpan(state);
  let allCommented = true, hasNonBlank = false;
  for (let ln = startLine.number; ln <= endLine.number; ln++) {
    const txt = state.doc.line(ln).text;
    if (!txt.trim()) continue;
    hasNonBlank = true;
    if (!/^\s*%/.test(txt)) { allCommented = false; break; }
  }
  if (!hasNonBlank) allCommented = /^\s*%/.test(startLine.text);
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let ln = startLine.number; ln <= endLine.number; ln++) {
    const line = state.doc.line(ln);
    if (allCommented) {
      const m = /^(\s*)% ?/.exec(line.text);
      if (m) changes.push({ from: line.from + m[1].length, to: line.from + m[0].length, insert: '' });
    } else if (line.text.trim() || startLine.number === endLine.number) {
      const ind = (/^(\s*)/.exec(line.text)?.[1] || '').length;
      changes.push({ from: line.from + ind, to: line.from + ind, insert: '% ' });
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, annotations: [Transaction.userEvent.of('input.comment'), isolateHistory.of('full')] });
  return true;
}

export function duplicateLines(view: EditorView, direction: 'down' | 'up' = 'down'): boolean {
  const { state } = view, { sel, startLine, endLine } = selectedLineSpan(state);
  const block = state.doc.sliceString(startLine.from, endLine.to);
  const shift = direction === 'down' ? block.length + 1 : 0;
  view.dispatch({
    changes: direction === 'down'
      ? { from: endLine.to, to: endLine.to, insert: '\n' + block }
      : { from: startLine.from, to: startLine.from, insert: block + '\n' },
    selection: EditorSelection.range(sel.anchor + shift, sel.head + shift),
    annotations: [Transaction.userEvent.of('input.duplicate'), isolateHistory.of('full')],
  });
  return true;
}

export function deleteSelectedLines(view: EditorView): boolean {
  const { state } = view, { startLine, endLine } = selectedLineSpan(state);
  const from = endLine.number < state.doc.lines || startLine.number === 1 ? startLine.from : startLine.from - 1;
  const to = endLine.number < state.doc.lines ? endLine.to + 1 : endLine.to;
  view.dispatch({
    changes: { from, to, insert: '' },
    selection: EditorSelection.cursor(Math.max(0, Math.min(from, state.doc.length - (to - from)))),
    annotations: [Transaction.userEvent.of('delete.line'), isolateHistory.of('full')],
  });
  return true;
}

export function wrapSelectionWithBracket(view: EditorView, openChar: string): boolean {
  const closeChar = WRAP_PAIRS[openChar];
  if (!closeChar || view.composing) return false;
  const { state } = view, ranges = state.selection.ranges;
  if (ranges.every((r) => r.empty)) return false;
  let delta = 0;
  const changes: { from: number; to: number; insert: string }[] = [];
  const nextRanges: { anchor: number; head: number }[] = [];
  for (const r of ranges) {
    if (r.empty) {
      changes.push({ from: r.from, to: r.to, insert: openChar });
      nextRanges.push({ anchor: r.from + delta + 1, head: r.from + delta + 1 });
      delta += 1;
    } else {
      changes.push({ from: r.from, to: r.to, insert: openChar + state.doc.sliceString(r.from, r.to) + closeChar });
      const nf = r.from + delta + 1, nt = r.to + delta + 1;
      delta += 2;
      nextRanges.push(r.anchor <= r.head ? { anchor: nf, head: nt } : { anchor: nt, head: nf });
    }
  }
  view.dispatch({
    changes,
    selection: EditorSelection.create(nextRanges.map((nr) => EditorSelection.range(nr.anchor, nr.head)), state.selection.mainIndex),
    annotations: [Transaction.userEvent.of('input.wrap'), isolateHistory.of('full')],
  });
  return true;
}

export function smartLatexEnter(view: EditorView, indentStr: string, autoIndent: boolean): boolean {
  const { state } = view, sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head), col = sel.head - line.from;
  const m = /^(\s*)\\begin\{([a-zA-Z*]+)\}(?:\[[^\]]*\])?(?:\\label\{[^}]*\})?\s*$/.exec(line.text.slice(0, col));
  if (m && line.text.slice(col).trim() === '') {
    const [, baseIndent, envName] = m, endTag = `\\end{${envName}}`;
    let balance = 1;
    for (let ln = line.number + 1; ln <= Math.min(state.doc.lines, line.number + 60); ln++) {
      const t = state.doc.line(ln).text;
      if (t.includes(`\\begin{${envName}}`)) balance++;
      if (t.includes(endTag) && --balance === 0) break;
    }
    if (balance > 0) {
      const inner = autoIndent ? baseIndent + indentStr : baseIndent;
      view.dispatch({
        changes: { from: sel.head, to: sel.head, insert: `\n${inner}\n${baseIndent}${endTag}` },
        selection: EditorSelection.cursor(sel.head + 1 + inner.length),
        annotations: [Transaction.userEvent.of('input.autoenv'), isolateHistory.of('full')],
      });
      return true;
    }
  }
  return !autoIndent ? insertNewline(view) : false;
}

export function toggleInlineDisplayMath(view: EditorView): boolean {
  const block = findMathAtCursorInDoc(view.state.doc, view.state.selection.main.head);
  if (!block) return false;
  const raw = view.state.sliceDoc(block.from, block.to);
  let insert = '', curOffset = 1;
  if (raw.startsWith('\\[') && raw.endsWith('\\]')) {
    insert = `$${raw.slice(2, -2).trim().replace(/\s*\n\s*/g, ' ')}$`;
  } else if (raw.startsWith('$') && !raw.startsWith('$$') && raw.endsWith('$')) {
    insert = `\n\\[\n  ${raw.slice(1, -1).trim()}\n\\]\n`;
    curOffset = 6;
  } else return false;
  view.dispatch({
    changes: { from: block.from, to: block.to, insert },
    selection: EditorSelection.cursor(block.from + curOffset),
    annotations: [Transaction.userEvent.of('input.mathToggle'), isolateHistory.of('full')],
  });
  return true;
}

const OUTLINE_LINE_RE = /^\s*\\(part|chapter|section|subsection|subsubsection)(\*)?(?:\[[^\]]*\])?\{([^}]*)\}/;
const LABEL_LINE_RE = /\\label\{([^}]+)\}/g;

export function extractOutlineAndLabelsFromDoc(doc: Text): { headings: OutlineHeading[]; labels: LabelAnchor[]; sig: string } {
  const headings: OutlineHeading[] = [], labels: LabelAnchor[] = [];
  const totalLines = doc.lines;
  const iter = doc.iterLines();
  let ln = 0, hasDocClass = false, pastPreamble = false;
  while (!iter.next().done) {
    ln++;
    const line = iter.value;
    if (line.indexOf('\\') === -1) continue;
    if (line.trimStart().startsWith('%')) continue;
    if (!pastPreamble && line.includes('\\begin{document}')) pastPreamble = true;
    if (!pastPreamble && !hasDocClass && line.includes('\\documentclass')) {
      hasDocClass = true;
      headings.push({ title: t('preambleLabel'), level: 1, line: 1, endLine: totalLines, isPreamble: true });
    }
    const m = OUTLINE_LINE_RE.exec(line);
    if (m) {
      const level: 1 | 2 | 3 = m[1] === 'part' || m[1] === 'chapter' || m[1] === 'section' ? 1 : m[1] === 'subsection' ? 2 : 3;
      const title = m[3].replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim() || t('editor.untitled');
      headings.push({ title, level, line: ln, endLine: totalLines, cmd: m[1], starred: Boolean(m[2]) });
    }
    if (line.includes('\\label{')) {
      const code = stripLatexCommentsAndVerb(line);
      LABEL_LINE_RE.lastIndex = 0;
      let lm: RegExpExecArray | null;
      while ((lm = LABEL_LINE_RE.exec(code)) !== null) {
        if (isUnescapedControlSeq(code, lm.index)) labels.push({ name: lm[1].trim(), line: ln });
      }
    }
  }
  for (let i = 0; i < headings.length; i++) {
    headings[i].endLine = i + 1 < headings.length ? Math.max(headings[i].line, headings[i + 1].line - 1) : totalLines;
  }
  let hHash = 2166136261;
  const mix = (s: string) => { for (let i = 0; i < s.length; i++) hHash = Math.imul(hHash ^ s.charCodeAt(i), 16777619); };
  for (const h of headings) mix(`${h.line}:${h.endLine}:${h.level}:${h.cmd || ''}:${h.starred ? 1 : 0}:${h.isPreamble ? 1 : 0}:${h.title}|`);
  for (const lb of labels) mix(`L${lb.line}:${lb.name}|`);
  return { headings, labels, sig: `${headings.length}:${labels.length}:${(hHash >>> 0).toString(16)}` };
}

export function extractOutline(text: string): OutlineHeading[] {
  return extractOutlineAndLabelsFromDoc(Text.of(text.split('\n'))).headings;
}

export function extractLabels(text: string): LabelAnchor[] {
  return extractOutlineAndLabelsFromDoc(Text.of(text.split('\n'))).labels;
}

const selectionContrastPlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) { if (u.selectionSet || u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view: EditorView): DecorationSet {
    const ranges = view.state.selection.ranges.filter((r) => !r.empty);
    if (!ranges.length) return Decoration.none;
    const doc = view.state.doc, mark = Decoration.mark({ class: 'cm-sel-ink' }), lineMark = Decoration.line({ class: 'cm-has-sel' });
    const items: { from: number; to: number; deco: Decoration }[] = [], seen = new Set<number>();
    for (const vr of view.visibleRanges) {
      for (const r of ranges) {
        const from = Math.max(r.from, vr.from), to = Math.min(r.to, vr.to);
        if (to <= from) continue;
        items.push({ from, to, deco: mark });
        const last = doc.lineAt(to - 1).number;
        for (let ln = doc.lineAt(from).number; ln <= last; ln++) {
          if (!seen.has(ln)) { seen.add(ln); const lf = doc.line(ln).from; items.push({ from: lf, to: lf, deco: lineMark }); }
        }
      }
    }
    items.sort((a, b) => a.from - b.from || (a.from === a.to ? -1 : b.from === b.to ? 1 : a.to - b.to));
    const b = new RangeSetBuilder<Decoration>();
    for (const it of items) b.add(it.from, it.to, it.deco);
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

export class LatexEditorController {
  public readonly view: EditorView;
  public readonly completion: CompletionController;
  private lineNumComp = new Compartment();
  private wrapComp = new Compartment();
  private indentComp = new Compartment();
  private autoIndentComp = new Compartment();
  private spotlightComp = new Compartment();
  private reviewHost: ReviewExtensionHost;
  private baseExtensions: any[] = [];
  private lineNumbersVisible = true;
  private wordWrapEnabled = true;
  private spotlightEnabled = false;
  private liveMathEnabled = false;
  private inflowPreviewEnabled = false;
  private ghostLabelsVisible = true;
  private currentLang: Lang = 'zh';
  private autoWrapEnabled = true;
  private autoIndentEnabled = true;
  private indentStr = '  ';
  private typewriterEnabled = false;
  private typewriterFrame = 0;
  private currentScopeRange: { fromLine: number; toLine: number } | null = null;
  public getVisibleScope(): Readonly<{ fromLine: number; toLine: number }> | null {
    return this.currentScopeRange;
  }
  public onFindUpdate?: (update: ViewUpdate, scopeSet: boolean) => void;
  // Versions guard asynchronous work. Undo creates a new version even when it
  // restores the exact saved text, so keep the immutable CodeMirror save point.
  private savedDoc: Text | null;
  private lastComparison?: { doc: WeakRef<Text>; saved: WeakRef<Text>; dirty: boolean };
  private currentVersion = 0;
  private readonly lineMotion: LineMotion;
  private pulseTimer: number | null = null;
  private removeSyncBeam?: () => void;
  private citeFlashTimer: number | null = null;
  private outlineTimer: number | null = null;
  private outlineIdleId: number | null = null;
  private lastOutlineSig = '';
  private cachedHeadings: OutlineHeading[] = [];
  private cachedLabels: LabelAnchor[] = [];
  private callbacks: EditorCallbacks;

  constructor(parent: HTMLElement, initialText: string, callbacks: EditorCallbacks) {
    this.callbacks = callbacks;
    this.reviewHost = new ReviewExtensionHost({
      onInspectItem: (id) => this.callbacks.onReviewInspect?.(id),
      onUserSuggestEdits: (edits) => this.callbacks.onReviewUserSuggest?.(edits),
      onReviewStatusTransitions: (tr) => this.callbacks.onReviewStatusTransitions?.(tr),
    });

    const cycle = (v: EditorView, dir: 1 | -1) => {
      const r = cycleLatexDelimiterSize(v, dir);
      if (r.cycled) this.callbacks.onDelimiterCycled?.(r.tierLabel);
      return r.cycled;
    };

    const customKeymap = keymap.of([
      { key: 'Shift-Enter', run: (v) => smartMathShiftEnter(v, this.indentStr) },
      { key: 'Enter', run: (v) => smartLatexEnter(v, this.indentStr, this.autoIndentEnabled) },
      { key: 'Alt-ArrowUp', run: moveLineUp },
      { key: 'Alt-ArrowDown', run: moveLineDown },
      { key: 'Shift-Alt-ArrowDown', run: (v) => duplicateLines(v, 'down') },
      { key: 'Shift-Alt-ArrowUp', run: (v) => duplicateLines(v, 'up') },
      { key: 'Mod-Shift-k', run: deleteSelectedLines },
      { key: 'Mod-/', run: toggleLatexComment },
      { key: 'Mod-Shift-m', run: toggleInlineDisplayMath },
      { key: 'Alt-]', run: (v) => cycle(v, 1) },
      { key: 'Alt-[', run: (v) => cycle(v, -1) },
      { key: 'Mod-f', run: () => { this.callbacks.onOpenFind(); return true; } },
      { key: 'Mod-h', run: () => { this.callbacks.onOpenFind(true); return true; } },
      { key: 'Shift-Alt-f', run: () => { this.callbacks.onFormatDocument?.(); return true; } },
      { key: 'F12', run: (v) => { this.callbacks.onGotoDefinition?.(v.state.selection.main.head); return true; } },
      { key: 'F2', run: () => Boolean(this.callbacks.onRenameLabel?.()) },
      {
        key: 'Tab',
        run: (v) => smartTabJumpOut(v, {
          isCompletionOpen: () => Boolean(this.completion?.isPopupVisible() || this.completion?.hasActiveSnippet()),
        }),
      },
      indentWithTab,
    ]);

    const wrapInputHandler = EditorView.inputHandler.of((view, _from, _to, text) => {
      if (!this.autoWrapEnabled || view.composing || this.isSuggestingMode() || text.length !== 1 || view.state.selection.main.empty) {
        return false;
      }
      if (text === '$') return applySmartMathSurround(view, { isDisabled: () => this.isSuggestingMode() });
      return text in WRAP_PAIRS ? wrapSelectionWithBracket(view, text) : false;
    });

    const domHandlers = EditorView.domEventHandlers({
      keydown: (ev, view) => {
        if (ev.isComposing || ev.keyCode === 229 || view.composing) return false;
        if (this.completion?.handleKeyDown(ev)) return true;
        if (this.currentScopeRange && (ev.ctrlKey || ev.metaKey)) {
          const doc = view.state.doc;
          const fromPos = doc.line(Math.max(1, Math.min(this.currentScopeRange.fromLine, doc.lines))).from;
          const toPos = doc.line(Math.max(1, Math.min(this.currentScopeRange.toLine, doc.lines))).to;
          if (ev.key.toLowerCase() === 'a') { ev.preventDefault(); view.dispatch({ selection: EditorSelection.range(fromPos, toPos) }); return true; }
          if (ev.key === 'Home' || ev.key === 'End') {
            ev.preventDefault();
            const pos = ev.key === 'Home' ? fromPos : toPos;
            view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos) });
            return true;
          }
        }
        if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.length === 1) this.callbacks.onUserKeystroke();
        if (this.autoWrapEnabled && !ev.isComposing && !view.composing && !this.isSuggestingMode()
            && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !view.state.selection.main.empty) {
          if (ev.key === '$') {
            if (applySmartMathSurround(view, { isDisabled: () => this.isSuggestingMode() })) {
              ev.preventDefault();
              return true;
            }
            return false;
          }
          if (ev.key in WRAP_PAIRS) {
            ev.preventDefault();
            return wrapSelectionWithBracket(view, ev.key);
          }
        }
        return false;
      },
      mousedown: (ev, view) => {
        const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>('.cm-magic-btn');
        if (btn && (btn.dataset.magicAction === 'program' || btn.dataset.magicAction === 'root')) {
          ev.preventDefault(); ev.stopPropagation();
          this.callbacks.onMagicCommentClick?.(btn.dataset.magicAction, btn);
          return true;
        }
        if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.button === 0 && this.callbacks.onForwardSyncClick) {
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos != null) {
            ev.preventDefault();
            ev.stopPropagation();
            const lineObj = view.state.doc.lineAt(pos);
            const col = Math.max(0, pos - lineObj.from);
            this.callbacks.onForwardSyncClick(lineObj.number, col);
            return true;
          }
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.button === 0 && !ev.altKey && !ev.shiftKey && this.callbacks.onGotoDefinition) {
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos != null) { ev.preventDefault(); this.callbacks.onGotoDefinition(pos); return true; }
        }
        return false;
      },
      paste: (ev, view) => {
        if (view.composing || this.isSuggestingMode()) return false;
        const text = ev.clipboardData?.getData('text/plain');
        if (!text) return false;
        if (applySmartUrlPaste(view, text)) {
          ev.preventDefault();
          return true;
        }
        return false;
      },
      contextmenu: (ev) => { ev.preventDefault(); this.callbacks.onContextMenu(ev.clientX, ev.clientY); return true; },
      scroll: () => { this.callbacks.onEditorScroll?.(); this.lineMotion?.onViewportChange(); return false; },
    });

    const updateListener = EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        const prior = this.currentScopeRange;
        const next = this.currentScopeRange = u.state.field(scopeField).range;
        if (prior && next && prior !== next) this.callbacks.onScopeMapped?.(next.fromLine, next.toLine);
      }
      if (this.onFindUpdate) {
        const scopeSet = u.transactions.some(t => t.effects.some(e => e.is(setScopeRangeEffect)));
        if (u.docChanged || u.selectionSet || scopeSet) this.onFindUpdate(u, scopeSet);
      }
      if (u.docChanged || u.selectionSet) this.cancelLineMotion();
      else if (u.viewportChanged) this.lineMotion?.onViewportChange();
      if (u.docChanged) {
        this.clearPulseTimer();
        this.currentVersion++;
        this.callbacks.onReadingChange?.(u);
        let from = u.state.doc.length, to = 0;
        u.changes.iterChangedRanges((_a, _b, start, end) => { from = Math.min(from, start); to = Math.max(to, end); });
        this.callbacks.onDocChange(this.isDirty(), u.transactions.some(tr => tr.isUserEvent('input.externalSync')) ? undefined : { from, to });
        const event = u.transactions.find(tr => tr.docChanged)?.annotation(Transaction.userEvent);
        if (event === 'undo') this.lineMotion?.cue('undo');
        else if (event === 'review.accept') this.lineMotion?.cue('accept', u.state.doc.lineAt(from).number);
        this.scheduleOutlineUpdate(u);
      }
      if (this.completion) {
        try { for (const tr of u.transactions) this.completion.handleDocUpdate(tr); }
        catch { this.completion.resetForDocumentSwitch(); }
      }
      if (u.docChanged || u.selectionSet) {
        this.emitCursorStats();
        this.emitActiveHeading(false);
        this.callbacks.onCursorActivity?.(u.selectionSet && !u.docChanged);
        if (this.typewriterEnabled && u.selectionSet && !u.transactions.some(tr => tr.isUserEvent('input.externalSync'))) {
          const doc = u.state.doc, head = u.state.selection.main.head;
          if (this.typewriterFrame) cancelAnimationFrame(this.typewriterFrame);
          this.typewriterFrame = requestAnimationFrame(() => {
            this.typewriterFrame = 0;
            if (this.typewriterEnabled && this.view.state.doc === doc && this.view.state.selection.main.head === head)
              this.view.dispatch({ effects: EditorView.scrollIntoView(head, { y: 'center' }) });
          });
        }
      }
    });

    this.baseExtensions = [
      createInlineDiagnosticsExtension(callbacks.hoverPeek.getLang), this.reviewHost.createExtension(),
      envRenameSyncExtension({ isDisabled: (s) => Boolean(s.field(reviewStateField, false)?.suggestingMode) }),
      this.lineNumComp.of(this.createLineNumbersExtension()), foldGutter({ openText: '▾', closedText: '▸' }),
      highlightActiveLineGutter(), highlightActiveLine(), history(), drawSelection(), dropCursor(),
      this.indentComp.of(indentUnit.of('  ')), this.autoIndentComp.of(indentOnInput()),
      bracketMatching(), this.wrapComp.of(this.wrapExtension()),
      search({ createPanel: () => ({ dom: document.createElement('div'), top: true }) }),
      latexStreamLanguage, livingManuscriptExtension, liveMathExtension, ghostLabelsExtension(),
      createHoverPeekExtension(callbacks.hoverPeek), pulseLineField, aiPilotExtension, citeFlashField, scopeField,
      snippetHighlightField, selectionContrastPlugin, this.spotlightComp.of([]),
      wrapInputHandler, domHandlers, customKeymap, keymap.of([...defaultKeymap, ...historyKeymap]), updateListener,
    ];

    this.view = new EditorView({ state: EditorState.create({ doc: initialText, extensions: [this.baseExtensions, editorHighlight(initialText.length), sourceBytesExtension(initialText)] }), parent });
    this.lineMotion = new LineMotion(this.view);
    this.savedDoc = this.view.state.doc;
    this.completion = new CompletionController(this.view);
    this.refreshOutlineNow();
  }

  private createLineNumbersExtension() {
    return lineNumbers({
      domEventHandlers: {
        mousedown: (_view, _line, ev) => {
          if (!this.callbacks.onGutterDblClick || (ev as MouseEvent).detail < 2) return false;
          const targetNode = ev.target as Node | null;
          const targetEl = targetNode instanceof Element ? targetNode : targetNode?.parentElement ?? null;
          const gutterEl = targetEl?.closest<HTMLElement>('.cm-lineNumbers .cm-gutterElement') ?? null;
          if (!gutterEl || !gutterEl.textContent?.trim()) return false;
          ev.preventDefault();
          return true;
        },
        dblclick: (view, line, ev) => {
          if (!this.callbacks.onGutterDblClick) return false;
          const targetNode = ev.target as Node | null;
          const targetEl = targetNode instanceof Element ? targetNode : targetNode?.parentElement ?? null;
          const gutterEl = targetEl?.closest<HTMLElement>('.cm-lineNumbers .cm-gutterElement') ?? null;
          if (!gutterEl || !gutterEl.textContent?.trim()) return false;
          ev.preventDefault();
          ev.stopPropagation();
          const mouseY = 'clientY' in ev ? (ev as MouseEvent).clientY : view.documentTop + line.top + line.height / 2;
          const fallbackLine = view.state.doc.lineAt(Math.max(0, Math.min(line.from, view.state.doc.length))).number;
          const lineNo = resolveGutterLineNumber(view, mouseY, gutterEl) ?? fallbackLine;
          this.callbacks.onGutterDblClick(lineNo);
          return true;
        },
      },
    });
  }

  private reapplyCompartments(extraEffects: StateEffect<unknown>[] = []): void {
    this.view.dispatch({
      effects: [
        this.lineNumComp.reconfigure(this.lineNumbersVisible ? this.createLineNumbersExtension() : []),
        this.wrapComp.reconfigure(this.wrapExtension()),
        this.autoIndentComp.reconfigure(this.autoIndentEnabled ? indentOnInput() : []),
        this.indentComp.reconfigure(indentUnit.of(this.indentStr)),
        this.spotlightComp.reconfigure(this.spotlightEnabled ? buildSpotlightExtension() : []),
        setLiveMathConfigEffect.of({ liveMathEnabled: this.liveMathEnabled, inflowPreviewEnabled: this.inflowPreviewEnabled }),
        setGhostLabelsVisibleEffect.of(this.ghostLabelsVisible),
        setPreambleLangEffect.of(this.currentLang),
        ...extraEffects,
      ],
    });
    this.reviewHost.syncPresentation(this.view);
  }

  private syncDocLabelsToGhostField(): void {
    const next = new Set<string>();
    for (const lb of this.cachedLabels) {
      const key = lb.name.trim();
      if (key) next.add(key);
    }
    const cur = this.view.state.field(ghostLabelStateField, false)?.docLabels;
    if (cur && cur.size === next.size) {
      let same = true;
      for (const k of next) {
        if (!cur.has(k)) { same = false; break; }
      }
      if (same) return;
    }
    this.view.dispatch({ effects: setDocLabelsEffect.of(next) });
  }

  private cancelOutlineUpdate(): void {
    if (this.outlineTimer !== null) window.clearTimeout(this.outlineTimer);
    if (this.outlineIdleId !== null) window.cancelIdleCallback(this.outlineIdleId);
    this.outlineTimer = this.outlineIdleId = null;
  }

  private refreshOutlineNow(): void {
    this.cancelOutlineUpdate();
    const parsed = extractOutlineAndLabelsFromDoc(this.view.state.doc);
    this.cachedHeadings = parsed.headings;
    this.cachedLabels = parsed.labels;
    this.lastOutlineSig = parsed.sig;
    this.syncDocLabelsToGhostField();
    this.emitCursorStats();
    this.emitActiveHeading(true);
  }

  setCompletionMode(mode: CompletionMode): void { this.completion.setMode(mode); }
  setReviewItems(suggestions: ActiveSuggestionItem[], comments: ActiveCommentMarker[], activeId?: string | null): void {
    this.view.dispatch({ effects: setReviewItemsEffect.of({ suggestions, comments, activeId }) });
  }
  setReviewPresentationVisible(visible: boolean): void { this.reviewHost.setPresentationVisible(this.view, visible); }
  setSuggestingMode(enabled: boolean): void { this.view.dispatch({ effects: setSuggestingModeEffect.of(enabled) }); }
  isSuggestingMode(): boolean { return Boolean(this.view.state.field(reviewStateField, false)?.suggestingMode); }
  acceptSuggestion(id: string) { return acceptSingleSuggestion(this.view, id); }
  acceptAllSuggestions() { return acceptAllSuggestionsAtomic(this.view); }
  rejectAllSuggestions(ids?: string[]) { return rejectSuggestionsAtomic(this.view, ids); }
  refreshCompletionSymbols(bibTexts: string[] = [], projectFiles?: readonly string[], text = this.getText()): void {
    if (projectFiles) this.completion.setProjectFiles(projectFiles);
    this.completion.scanDocumentSymbols(text, bibTexts);
  }
  setCompletionProjectFiles(projectFiles: readonly string[]): void {
    this.completion.setProjectFiles(projectFiles);
  }
  getText(): string { return this.view.state.doc.toString(); }
  getDocLength(): number { return this.view.state.doc.length; }
  getLineCount(): number { return this.view.state.doc.lines; }

  jumpToOffset(from: number, to: number): void {
    const len = this.view.state.doc.length, a = Math.max(0, Math.min(from, len)), b = Math.max(a, Math.min(to, len));
    this.view.dispatch({ selection: EditorSelection.range(a, b), effects: EditorView.scrollIntoView(a, { y: 'center' }) });
    this.view.focus();
  }

  dismissObjectPeek(): void {
    if (this.callbacks.hoverPeek?.getPaperGraph) cancelObjectRequest(this.view);
    if (hasHoverTooltips(this.view.state)) this.view.dispatch({ effects: closeHoverTooltips });
  }

  /** Create a pristine, undo-capable tab without touching the visible view. */
  createBufferSnapshot(text: string): EditorBufferSnapshot {
    const state = EditorState.create({ doc: text, extensions: [this.baseExtensions, editorHighlight(text.length), sourceBytesExtension(text)] });
    return { state, currentVersion: 0, savedDoc: state.doc, scrollTop: 0, scopeRange: null };
  }

  captureBufferState(): EditorBufferSnapshot {
    this.dismissObjectPeek();
    this.cancelLineMotion();
    if (this.pulseTimer !== null) this.highlightSyncLine(null);
    if (typeof setAiPilotDecoration === 'function') setAiPilotDecoration(this.view, null);
    return {
      state: this.view.state, currentVersion: this.currentVersion, savedDoc: this.savedDoc,
      scrollTop: this.view.scrollDOM.scrollTop, scopeRange: this.currentScopeRange ? { ...this.currentScopeRange } : null,
    };
  }

  restoreBufferState(snap: EditorBufferSnapshot): void {
    this.cancelLineMotion();
    this.clearPulseTimer();
    this.reviewHost.resetForDocumentSwitch();
    this.completion.resetForDocumentSwitch();
    this.currentVersion = snap.currentVersion; this.savedDoc = snap.savedDoc;
    this.currentScopeRange = snap.scopeRange ? { ...snap.scopeRange } : null;
    this.view.setState(snap.state);
    if (typeof setAiPilotDecoration === 'function') setAiPilotDecoration(this.view, null);
    this.reapplyCompartments();
    this.refreshOutlineNow();
    window.requestAnimationFrame(() => { if (this.view.state.doc === snap.state.doc) this.setScrollTop(snap.scrollTop); });
  }

  resetDocument(text: string, foldPreamble = false, recovered = false): void {
    this.cancelLineMotion();
    this.clearPulseTimer();
    this.reviewHost.resetForDocumentSwitch();
    this.completion.resetForDocumentSwitch();
    this.currentScopeRange = null; this.currentVersion = 0;
    this.view.setState(EditorState.create({ doc: text, extensions: [this.baseExtensions, editorHighlight(text.length), sourceBytesExtension(text)] }));
    this.savedDoc = recovered ? null : this.view.state.doc;
    this.reapplyCompartments([setPreambleFoldedEffect.of(foldPreamble), setDiagnosticsEffect.of([])]);
    this.callbacks.onDocChange(recovered);
    this.refreshOutlineNow();
  }

  setText(text: string, markClean = true, foldPreamble = false): void {
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: text },
      selection: EditorSelection.cursor(0),
      effects: [setScopeRangeEffect.of(null), setManuscriptScopeEffect.of(null), setDiagnosticsEffect.of([]), setPreambleFoldedEffect.of(foldPreamble)],
    });
    if (markClean) this.markSaved();
    this.refreshOutlineNow();
  }

  markSaved(doc = this.view.state.doc): void {
    this.savedDoc = doc;
    this.callbacks.onSavePointChange(this.isDirty());
  }
  getDocVersion(): number { return this.currentVersion; }
  isDirty(): boolean {
    const doc = this.view.state.doc, saved = this.savedDoc;
    if (!saved) return true;
    if (doc === saved) return false;
    if (doc.length !== saved.length || doc.lines !== saved.lines) return true;
    // Undo and equal-length replacements can require a full comparison.
    // Reuse only this exact immutable pair, including the async save point.
    const last = this.lastComparison;
    if (last?.doc.deref() === doc && last.saved.deref() === saved) return last.dirty;
    const dirty = !doc.eq(saved);
    if (typeof WeakRef === 'function') this.lastComparison = { doc: new WeakRef(doc), saved: new WeakRef(saved), dirty };
    return dirty;
  }

  setLineNumbersVisible(v: boolean): void { this.lineNumbersVisible = v; this.view.dispatch({ effects: this.lineNumComp.reconfigure(v ? this.createLineNumbersExtension() : []) }); }
  private wrapExtension() {
    return this.wordWrapEnabled ? [EditorView.lineWrapping, EditorView.editorAttributes.of({ class: 'is-wrapped' })] : [];
  }
  setWordWrap(v: boolean): void { this.wordWrapEnabled = v; this.view.dispatch({ effects: this.wrapComp.reconfigure(this.wrapExtension()) }); }
  setAutoIndent(v: boolean): void { this.autoIndentEnabled = v; this.view.dispatch({ effects: this.autoIndentComp.reconfigure(v ? indentOnInput() : []) }); }
  setIndentWidth(w: number): void { this.indentStr = ' '.repeat(Math.max(1, Math.min(8, w))); this.view.dispatch({ effects: this.indentComp.reconfigure(indentUnit.of(this.indentStr)) }); }
  setSpotlightEnabled(v: boolean): void { this.spotlightEnabled = v; this.view.dispatch({ effects: this.spotlightComp.reconfigure(v ? buildSpotlightExtension() : []) }); }
  setAuxLabels(map: AuxLabelMapInput): void { this.view.dispatch({ effects: setAuxLabelsEffect.of(normalizeAuxLabelMap(map)) }); }
  setGhostLabelsVisible(v: boolean): void { this.ghostLabelsVisible = v; this.view.dispatch({ effects: setGhostLabelsVisibleEffect.of(v) }); }
  setTypewriterEnabled(v: boolean): void { this.typewriterEnabled = v; }
  setAutoWrapEnabled(v: boolean): void { this.autoWrapEnabled = v; }
  setMathDisplayConfig(liveMathEnabled: boolean, inflowPreviewEnabled: boolean): void {
    this.liveMathEnabled = liveMathEnabled; this.inflowPreviewEnabled = inflowPreviewEnabled;
    this.view.dispatch({ effects: setLiveMathConfigEffect.of({ liveMathEnabled, inflowPreviewEnabled }) });
  }
  bumpMathMacros(version: number): void { this.view.dispatch({ effects: bumpMathMacrosEffect.of(version) }); }
  cycleDelimiterSize(dir: 1 | -1) { const r = cycleLatexDelimiterSize(this.view, dir); this.view.focus(); return r; }

  applyExternalSync(nextText: string, markClean: boolean, diff: LineDiffSummary, diskText?: string): void {
    const state = this.view.state, next = state.toText(nextText);
    const changes = externalChangeSet(state, next, diff);
    const scroll = this.view.scrollSnapshot().map(changes);
    this.view.dispatch({
      changes, selection: state.selection.map(changes, 1),
      effects: [...(scroll ? [scroll] : []), ...(diskText !== undefined ? [diskBreaks(diskText)] : [])],
      annotations: [Transaction.userEvent.of('input.externalSync'), isolateHistory.of('full')],
    });
    if (markClean) {
      // Share the editor tree with the save point, including unchanged lines.
      const applied = this.view.state.doc;
      this.markSaved(applied.eq(next) ? applied : next);
    }
    this.refreshOutlineNow();
  }

  updateMagicComment(key: 'program' | 'root', value: string): void {
    const doc = this.view.state.doc, nextLine = `% !TEX ${key} = ${value}`;
    const re = key === 'program' ? /^%\s*!TEX\s+(?:TS-)?program\s*=/i : /^%\s*!TEX\s+root\s*=/i;
    for (let ln = 1; ln <= Math.min(doc.lines, 15); ln++) {
      const lineObj = doc.line(ln);
      if (re.test(lineObj.text)) {
        this.view.dispatch({ changes: { from: lineObj.from, to: lineObj.to, insert: nextLine }, annotations: [Transaction.userEvent.of('input.magic'), isolateHistory.of('full')] });
        return;
      }
    }
    this.view.dispatch({ changes: { from: 0, to: 0, insert: `${nextLine}\n` }, annotations: [Transaction.userEvent.of('input.magic'), isolateHistory.of('full')] });
  }

  applyBatchEditsAtomic(
    edits: { from: number; to: number; replacement: string; expectedOriginal?: string }[],
    expectedVersion?: number,
    preserveFocus?: boolean,
  ): boolean;
  applyBatchEditsAtomic(
    edits: { from: number; to: number; replacement: string; expectedOriginal?: string }[],
    preserveFocus?: boolean,
  ): boolean;
  applyBatchEditsAtomic(
    edits: { from: number; to: number; replacement: string; expectedOriginal?: string }[],
    expectedVersionOrPreserveFocus?: number | boolean,
    preserveFocusArg = false,
  ): boolean {
    const expectedVersion = typeof expectedVersionOrPreserveFocus === 'number' ? expectedVersionOrPreserveFocus : undefined;
    const preserveFocus = typeof expectedVersionOrPreserveFocus === 'boolean' ? expectedVersionOrPreserveFocus : Boolean(preserveFocusArg);
    if (!edits.length || (expectedVersion !== undefined && this.currentVersion !== expectedVersion)) return false;
    const state = this.view.state;
    if (state.readOnly) return false;
    const checked = checkedSourceEdits(state.doc, edits);
    if (!checked) return false;
    if (!checked.length) return true;
    const changes = state.changes(checked.map((e) => ({ from: e.from, to: e.to, insert: e.replacement })));
    const tx = state.update({
      changes,
      annotations: [Transaction.userEvent.of('input.preflightFix'), isolateHistory.of('full')],
    });
    if (tx.changes !== changes && !tx.newDoc.eq(changes.apply(state.doc))) return false;
    this.view.dispatch(tx);
    if (this.view.state.doc !== tx.newDoc) return false;
    if (!preserveFocus) this.view.focus();
    return true;
  }

  setAiPilotState(state: AiPilotDecorationState | null): void {
    if (state?.active) this.cancelLineMotion();
    if (typeof setAiPilotDecoration === 'function') setAiPilotDecoration(this.view, state);
  }

  getLineVisualCoords(line: number): { top: number; bottom: number; left: number } | null {
    const doc = this.view.state.doc;
    if (!Number.isFinite(line) || doc.lines === 0) return null;
    const clamped = Math.max(1, Math.min(Math.round(line), doc.lines));
    const coords = this.view.coordsAtPos(doc.line(clamped).from);
    if (!coords) return null;
    const viewport = this.view.scrollDOM.getBoundingClientRect();
    if (viewport.height > 0 && (coords.bottom < viewport.top || coords.top > viewport.bottom)) return null;
    return { top: coords.top, bottom: coords.bottom, left: coords.left };
  }

  getScopeForLine(line: number): { startLine: number; endLine: number } | null {
    const doc = this.view.state.doc;
    if (!Number.isFinite(line) || doc.lines === 0) return null;
    return computeActiveParagraphBlock(doc, Math.max(1, Math.min(Math.round(line), doc.lines)));
  }

  getScrollTop(): number { return this.view.scrollDOM.scrollTop; }
  setScrollTop(top: number): void {
    const maxTop = Math.max(0, this.view.scrollDOM.scrollHeight - this.view.scrollDOM.clientHeight);
    this.view.scrollDOM.scrollTop = Math.max(0, Math.min(maxTop, top));
  }
  setCursorPosition(lineNo: number, col = 0): void {
    const doc = this.view.state.doc, line = doc.line(Math.max(1, Math.min(lineNo, doc.lines)));
    this.view.dispatch({ selection: EditorSelection.cursor(Math.min(line.to, line.from + Math.max(0, col))) });
  }
  setPreambleFolded(folded: boolean): void { this.view.dispatch({ effects: setPreambleFoldedEffect.of(folded) }); }
  isPreambleFolded(): boolean { return Boolean(this.view.state.field(preambleFoldField, false)?.folded); }
  togglePreambleFold(): boolean { const next = !this.isPreambleFolded(); this.setPreambleFolded(next); return next; }
  setLanguage(lang: Lang): void { this.currentLang = lang; this.view.dispatch({ effects: setPreambleLangEffect.of(lang) }); }
  setDiagnostics(diags: Diagnostic[]): void { this.view.dispatch({ effects: setDiagnosticsEffect.of(diags) }); }
  setSectionScope(range: { fromLine: number; toLine: number } | null, reveal?: boolean): void {
    this.currentScopeRange = range;
    this.view.dispatch({ effects: [setScopeRangeEffect.of(range), setManuscriptScopeEffect.of(range)] });
    if (range && reveal !== false) this.jumpToLine(range.fromLine, false, reveal === undefined);
  }

  replaceRangeAtomic(from: number, to: number, insert: string, cursorPos?: number, preserveFocus = false): void {
    const insLen = this.view.state.toText(insert).length;
    const nextLen = this.view.state.doc.length - (to - from) + insLen;
    this.view.dispatch({
      changes: { from, to, insert },
      selection: EditorSelection.cursor(Math.max(0, Math.min(cursorPos ?? from + insLen, nextLen))),
      annotations: [Transaction.userEvent.of('input.apply'), isolateHistory.of('full')],
    });
    if (!preserveFocus) this.view.focus();
  }

  restoreFileAtomic(content: string, preserveFocus = false): void {
    const state = this.view.state, insert = state.toText(content);
    this.view.dispatch({
      changes: { from: 0, to: state.doc.length, insert },
      selection: EditorSelection.cursor(insert.length),
      effects: diskBreaks(content),
      annotations: [Transaction.userEvent.of('input.apply'), isolateHistory.of('full')],
    });
    if (!preserveFocus) this.view.focus();
  }

  getCursorContext(beforeChars = 180, afterChars = 40): { from: number; to: number; before: string; after: string } {
    const doc = this.view.state.doc;
    const sel = this.view.state.selection.main;
    return {
      from: sel.from,
      to: sel.to,
      before: doc.sliceString(Math.max(0, sel.from - beforeChars), sel.from),
      after: doc.sliceString(sel.to, Math.min(doc.length, sel.to + afterChars)),
    };
  }

  insertCiteAtCursor(insertText: string): { from: number; to: number } {
    const sel = this.view.state.selection.main;
    const from = sel.from, to = sel.to;
    const insLen = this.view.state.toText(insertText).length;
    const endPos = from + insLen;
    const flashFrom = insertText.startsWith(' ') ? from + 1 : from;
    this.view.dispatch({
      changes: { from, to, insert: insertText },
      selection: EditorSelection.cursor(endPos),
      effects: [
        EditorView.scrollIntoView(endPos, { y: 'nearest' }),
        setCiteFlashEffect.of(endPos > flashFrom ? { from: flashFrom, to: endPos } : null),
      ],
      annotations: [Transaction.userEvent.of('input.cite'), isolateHistory.of('full')],
    });
    if (this.citeFlashTimer) window.clearTimeout(this.citeFlashTimer);
    this.citeFlashTimer = window.setTimeout(() => {
      this.citeFlashTimer = null;
      this.view.dispatch({ effects: setCiteFlashEffect.of(null) });
    }, 950);
    return { from: flashFrom, to: endPos };
  }

  getHeadings(): OutlineHeading[] { return this.cachedHeadings; }
  getLabels(): LabelAnchor[] { return this.cachedLabels; }
  getCurrentHeading(): OutlineHeading | null {
    const hs = this.cachedHeadings;
    if (!hs.length) return null;
    const curLine = this.view.state.doc.lineAt(this.view.state.selection.main.head).number;
    let lo = 0, hi = hs.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (hs[mid].line <= curLine) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans >= 0 ? hs[ans] : null;
  }
  getCurrentLineCol(): { line: number; col: number } {
    const pos = this.view.state.selection.main.head, lineObj = this.view.state.doc.lineAt(pos);
    return { line: lineObj.number, col: pos - lineObj.from };
  }

  beginLineCompile(): void { this.lineMotion.begin(); }
  finishLineCompile(ev: CompileDoneEvent, unchanged: boolean, file: string): void {
    this.lineMotion.finish(ev, unchanged, file);
  }
  cancelLineMotion(): void { this.lineMotion?.cancel(); }
  readingDeparture(back = false): void { this.lineMotion?.depart(back); }
  readingArrival(back = false): void { this.lineMotion?.cue(back ? 'back' : 'jump'); }

  jumpToLine(lineNo: number, pulse = false, focus = true): void {
    const clamped = Math.max(1, Math.min(lineNo, this.view.state.doc.lines)), line = this.view.state.doc.line(clamped);
    const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(line.from, { y: 'center' })];
    const pf = this.view.state.field(preambleFoldField, false);
    if (pf?.folded && pf.range && clamped <= pf.range.endLine) effects.push(setPreambleFoldedEffect.of(false));
    this.view.dispatch({ selection: EditorSelection.cursor(line.from), effects });
    if (focus) this.view.focus();
    if (pulse && focus) this.lineMotion?.cue('jump', clamped);
  }

  private clearPulseTimer(): void {
    if (this.pulseTimer !== null) window.clearTimeout(this.pulseTimer);
    this.pulseTimer = null;
    this.removeSyncBeam?.();
    this.removeSyncBeam = undefined;
  }

  highlightSyncLine(line: number | null, dir: SyncDirection = 'forward'): void {
    if (line !== null) this.cancelLineMotion();
    this.clearPulseTimer();
    if (this.view.state.field(pulseLineField).size) {
      this.view.dispatch({ effects: setPulseLineEffect.of(null) });
    }
    if (line === null || !Number.isInteger(line) || line < 1 || line > this.getLineCount()) return;
    this.view.dispatch({ effects: setPulseLineEffect.of({ line, dir }) });
    this.removeSyncBeam = this.callbacks.onSyncBeam?.(this.view, line, dir);
    this.pulseTimer = window.setTimeout(() => this.highlightSyncLine(null), dir === 'forward' ? 1200 : 680);
  }

  openFind(): void { this.callbacks.onOpenFind(); }
  undo(): void { undo(this.view); this.view.focus(); }
  redo(): void { redo(this.view); this.view.focus(); }
  selectAll(): void { selectAll(this.view); this.view.focus(); }
  moveLineUp(): void { moveLineUp(this.view); this.view.focus(); }
  moveLineDown(): void { moveLineDown(this.view); this.view.focus(); }
  duplicateDown(): void { duplicateLines(this.view, 'down'); this.view.focus(); }
  deleteLine(): void { deleteSelectedLines(this.view); this.view.focus(); }
  toggleComment(): void { toggleLatexComment(this.view); this.view.focus(); }
  toggleMathMode(): boolean { const ok = toggleInlineDisplayMath(this.view); this.view.focus(); return ok; }
  focus(): void { this.view.focus(); }

  private emitCursorStats(): void {
    const { state } = this.view, sel = state.selection.main, headLine = state.doc.lineAt(sel.head);
    this.callbacks.onCursorStats({
      line: headLine.number, totalLines: state.doc.lines, col: sel.head - headLine.from + 1,
      selectedChars: Math.abs(sel.to - sel.from),
      selectedLines: sel.empty ? 0 : state.doc.lineAt(sel.to).number - state.doc.lineAt(sel.from).number + 1,
    });
  }

  private scheduleOutlineUpdate(update: ViewUpdate): void {
    // Line-local grammar: ordinary single-line prose edits cannot move or rename an anchor.
    if (!this.outlineTimer && this.outlineIdleId === null) {
      const structural = /\\(?:part|chapter|section|subsection|subsubsection|label|documentclass|begin\{document\})/;
      let needed = false;
      update.changes.iterChangedRanges((a, b, c, d) => {
        if (needed) return;
        const before = update.startState.doc.lineAt(a), after = update.state.doc.lineAt(c);
        needed = b > before.to || d > after.to || structural.test(before.text) || structural.test(after.text);
      });
      if (!needed) return;
    }
    this.cancelOutlineUpdate();
    const lines = this.view.state.doc.lines;
    const delay = lines > 10000 ? 900 : lines > 2500 ? 540 : 300;
    const run = () => {
      const parsed = extractOutlineAndLabelsFromDoc(this.view.state.doc);
      this.cachedHeadings = parsed.headings;
      this.cachedLabels = parsed.labels;
      const changed = parsed.sig !== this.lastOutlineSig;
      this.lastOutlineSig = parsed.sig;
      this.syncDocLabelsToGhostField();
      this.emitActiveHeading(changed);
    };
    this.outlineTimer = window.setTimeout(() => {
      this.outlineTimer = null;
      if (lines > 1500 && typeof window.requestIdleCallback === 'function') {
        this.outlineIdleId = window.requestIdleCallback(() => { this.outlineIdleId = null; run(); }, { timeout: 500 });
      } else {
        run();
      }
    }, delay);
  }

  private emitActiveHeading(structureChanged = true): void {
    const active = this.getCurrentHeading();
    if (structureChanged || !this.callbacks.onActiveHeadingChange) this.callbacks.onOutlineChange(this.cachedHeadings, this.cachedLabels, active);
    else this.callbacks.onActiveHeadingChange(active);
  }
}
