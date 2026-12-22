import { Extension, RangeSetBuilder, StateEffect, StateField, Text } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';

export type GhostLabelKind = 'equation' | 'theorem' | 'figure' | 'table' | 'section' | 'other';

export interface NormalizedGhostLabel {
  num: string;
  kind: GhostLabelKind;
  rawKind?: string;
}

export type GhostLabelEntry =
  | string
  | { num: string; kind?: string }
  | { numberText: string; kind?: string };

export type AuxLabelMapInput =
  | ReadonlyMap<string, GhostLabelEntry>
  | Readonly<Record<string, GhostLabelEntry>>
  | null
  | undefined;

export interface GhostLabelState {
  labels: ReadonlyMap<string, NormalizedGhostLabel>;
  docLabels: ReadonlySet<string>;
  visible: boolean;
  version: number;
}

export interface VisibleGhostLabel {
  lineNumber: number;
  pos: number;
  text: string;
  kind: GhostLabelKind;
}

export interface VisibleUnresolvedRef {
  lineNumber: number;
  from: number;
  to: number;
  key: string;
  command: string;
}

const EMPTY_LABEL_MAP: ReadonlyMap<string, NormalizedGhostLabel> = new Map();
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const LABEL_DECL_RE = /\\label\s*\{([^}]+)\}/g;
const REF_CALL_RE = /\\(ref|eqref|cref|Cref|autoref)\*?\s*\{([^}]+)\}/g;
const INLINE_DOC_LABEL_SCAN_LIMIT = 1500;
const INCREMENTAL_CHANGED_LINE_LIMIT = 250;
const UNRESOLVED_REF_DECO = Decoration.mark({ class: 'tl-ref-unresolved' });

const THEOREM_PREFIX_LABELS: Record<string, string> = {
  thm: 'Thm',
  theorem: 'Thm',
  lem: 'Lem',
  lemma: 'Lem',
  prop: 'Prop',
  proposition: 'Prop',
  cor: 'Cor',
  corollary: 'Cor',
  def: 'Def',
  defn: 'Def',
  definition: 'Def',
  rem: 'Rem',
  remark: 'Rem',
  ex: 'Ex',
  example: 'Ex',
  assump: 'Assump',
  assumption: 'Assump',
  conj: 'Conj',
  conjecture: 'Conj',
  claim: 'Claim',
  axiom: 'Axiom',
  fact: 'Fact',
  obs: 'Obs',
  observation: 'Obs',
  cond: 'Cond',
  condition: 'Cond',
  hyp: 'Hyp',
  hypothesis: 'Hyp',
};

const ALREADY_PREFIXED_RE = /^(?:Thm|Lem|Prop|Cor|Def|Rem|Ex|Fig|Tab|Assump|Conj|Claim|Axiom|Fact|Obs|Cond|Hyp|Sec|Eq)\b/i;

/**
 * Single left-to-right pass over a LaTeX line that masks inline `\verb<sep>...<sep>`
 * (and `\verb*<sep>...<sep>`) with spaces of identical length AND truncates at the first
 * unescaped `%` comment outside `\verb`. Preserves exact 1-to-1 character offsets so
 * `%` inside `\verb|100%|` never prematurely truncates `\label`, `\ref`, `\begin`, or `\end`.
 */
export function stripLatexCommentsAndVerb(line: string): string {
  const hasPct = line.indexOf('%') !== -1;
  const hasVerb = line.indexOf('\\verb') !== -1;
  if (!hasPct && !hasVerb) return line;

  let out = '';
  let last = 0;
  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line.charCodeAt(i);
    if (ch === 37 /* % */ && isUnescapedControlSeq(line, i)) {
      return last === 0 ? line.slice(0, i) : out + line.slice(last, i);
    }
    if (
      hasVerb &&
      ch === 92 /* \ */ &&
      i + 5 < len &&
      line.startsWith('\\verb', i) &&
      isUnescapedControlSeq(line, i)
    ) {
      let j = i + 5;
      const nextCode = line.charCodeAt(j);
      // Reject longer control sequences like \verbatim
      if (!((nextCode >= 65 && nextCode <= 90) || (nextCode >= 97 && nextCode <= 122) || nextCode === 64)) {
        if (nextCode === 42 /* * */) j++;
        if (j < len) {
          const delim = line[j];
          if (delim !== '\n' && delim !== '\r') {
            const closeIdx = line.indexOf(delim, j + 1);
            const endIdx = closeIdx >= 0 ? closeIdx + 1 : len;
            out += line.slice(last, i) + ' '.repeat(endIdx - i);
            last = i = endIdx;
            continue;
          }
        }
      }
    }
    i++;
  }

  return last === 0 ? line : out + line.slice(last);
}

/**
 * Returns the index of the first unescaped `%` comment marker outside `\verb|...|`
 * on a single LaTeX line, or `line.length` if no comment starts on this line.
 * Handles `\%` (escaped literal percent), `\\%` (line break + comment), and `\verb|%|`.
 */
export function findLatexCommentStart(line: string): number {
  if (line.indexOf('%') === -1) return line.length;
  if (line.indexOf('\\verb') !== -1) return stripLatexCommentsAndVerb(line).length;
  let backslashes = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch === 92 /* \ */) {
      backslashes++;
    } else if (ch === 37 /* % */) {
      if ((backslashes & 1) === 0) return i;
      backslashes = 0;
    } else {
      backslashes = 0;
    }
  }
  return line.length;
}

/**
 * Checks whether the backslash at `slashIdx` begins an actual TeX control sequence
 * rather than being escaped by a preceding `\` (e.g., `\\label{...}`).
 */
export function isUnescapedControlSeq(text: string, slashIdx: number): boolean {
  let backslashes = 0;
  for (let i = slashIdx - 1; i >= 0 && text.charCodeAt(i) === 92; i--) backslashes++;
  return (backslashes & 1) === 0;
}

/**
 * Replaces the body of inline `\verb<sep>...<sep>` (and `\verb*<sep>...<sep>`)
 * on a single line with spaces of identical length so character offsets stay exact.
 */
export function maskLatexInlineVerb(lineCode: string): string {
  if (lineCode.indexOf('\\verb') === -1) return lineCode;
  const re = /\\verb\*?(?![A-Za-z@])/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(lineCode)) !== null) {
    if (!isUnescapedControlSeq(lineCode, m.index)) continue;
    const delimIdx = re.lastIndex;
    const delim = lineCode[delimIdx];
    if (!delim || delim === '\n' || delim === '\r') continue;
    const closeIdx = lineCode.indexOf(delim, delimIdx + 1);
    const endIdx = closeIdx >= 0 ? closeIdx + 1 : lineCode.length;
    out += lineCode.slice(last, m.index) + ' '.repeat(endIdx - m.index);
    last = re.lastIndex = endIdx;
  }

  return last === 0 ? lineCode : out + lineCode.slice(last);
}

function extractKeyPrefix(key: string): string {
  const m = /^([a-zA-Z]+)[\s:._-]/.exec(key.trim());
  return m ? m[1].toLowerCase() : '';
}

function normalizeKindToken(raw?: string): GhostLabelKind {
  if (!raw) return 'other';
  const token = raw.trim().toLowerCase().replace(/\*$/, '');
  if (!token || token === 'other') return 'other';
  if (token === 'equation' || token === 'eq' || token === 'eqn' || token === 'align' || token === 'gather' || token === 'multline' || token === 'ams') {
    return 'equation';
  }
  if (token === 'figure' || token === 'fig' || token === 'subfigure') return 'figure';
  if (token === 'table' || token === 'tab' || token === 'tbl' || token === 'subtable') return 'table';
  if (token === 'section' || token === 'sec' || token === 'subsec' || token === 'subsection' || token === 'subsubsection' || token === 'chapter' || token === 'ch' || token === 'chap' || token === 'part' || token === 'appendix' || token === 'app') {
    return 'section';
  }
  if (token in THEOREM_PREFIX_LABELS) return 'theorem';
  return 'other';
}

export function normalizeAuxLabelMap(input: AuxLabelMapInput): ReadonlyMap<string, NormalizedGhostLabel> {
  if (!input) return EMPTY_LABEL_MAP;

  const out = new Map<string, NormalizedGhostLabel>();
  const isMapLike =
    input instanceof Map ||
    (typeof (input as ReadonlyMap<string, GhostLabelEntry>).entries === 'function' &&
      typeof (input as ReadonlyMap<string, GhostLabelEntry>).get === 'function');

  const pairs: Iterable<[string, GhostLabelEntry]> = isMapLike
    ? (input as ReadonlyMap<string, GhostLabelEntry>).entries()
    : Object.entries(input as Readonly<Record<string, GhostLabelEntry>>);

  for (const [rawKey, entry] of pairs) {
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key || entry == null) continue;

    let rawNum = '';
    let rawKind: string | undefined;

    if (typeof entry === 'string') {
      rawNum = entry.trim();
    } else if (typeof entry === 'object') {
      const candidate = 'num' in entry ? entry.num : entry.numberText;
      rawNum = typeof candidate === 'string' ? candidate.trim() : '';
      rawKind = typeof entry.kind === 'string' ? entry.kind.trim() : undefined;
    }

    if (!rawNum) continue;

    let kind = normalizeKindToken(rawKind);
    if (kind === 'other') {
      kind = normalizeKindToken(extractKeyPrefix(key));
    }

    out.set(key, rawKind ? { num: rawNum, kind, rawKind: rawKind.toLowerCase() } : { num: rawNum, kind });
  }

  return out;
}

export function formatGhostLabelText(key: string, entry: NormalizedGhostLabel): string {
  const num = entry.num.trim();
  if (!num) return '';

  switch (entry.kind) {
    case 'equation':
      if (num.startsWith('(') && num.endsWith(')')) return num;
      return `(${num})`;
    case 'section':
      if (num.startsWith('§')) return num;
      return `§${num}`;
    case 'figure':
      if (ALREADY_PREFIXED_RE.test(num)) return num;
      return `Fig ${num}`;
    case 'table':
      if (ALREADY_PREFIXED_RE.test(num)) return num;
      return `Tab ${num}`;
    case 'theorem': {
      if (ALREADY_PREFIXED_RE.test(num)) return num;
      const prefixKey = extractKeyPrefix(key);
      const rawKey = entry.rawKind?.replace(/\*$/, '') ?? '';
      const label =
        (prefixKey && THEOREM_PREFIX_LABELS[prefixKey]) ||
        (rawKey && THEOREM_PREFIX_LABELS[rawKey]) ||
        'Thm';
      return `${label} ${num}`;
    }
    default:
      return num;
  }
}

export const setAuxLabelsEffect = StateEffect.define<ReadonlyMap<string, NormalizedGhostLabel>>();
export const setDocLabelsEffect = StateEffect.define<ReadonlySet<string>>();
export const setGhostLabelsVisibleEffect = StateEffect.define<boolean>();

function extractLineLabelsInto(lineText: string, into: Set<string>): boolean {
  if (lineText.indexOf('\\label') === -1) return false;
  const code = stripLatexCommentsAndVerb(lineText);
  if (code.indexOf('\\label') === -1) return false;

  LABEL_DECL_RE.lastIndex = 0;
  let added = false;
  let match: RegExpExecArray | null;
  while ((match = LABEL_DECL_RE.exec(code)) !== null) {
    if (!isUnescapedControlSeq(code, match.index)) continue;
    const key = match[1].trim();
    if (key && !into.has(key)) {
      into.add(key);
      added = true;
    }
  }
  return added;
}

/**
 * Extracts all declared `\label{...}` keys from a document (skipping `%` comments,
 * `\verb`, and escaped `\\label`).
 */
export function extractDocLabelSet(doc: Text): Set<string> {
  const out = new Set<string>();
  const iter = doc.iterLines();
  while (!iter.next().done) {
    extractLineLabelsInto(iter.value, out);
  }
  return out;
}

function docLabelSetsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const k of a) if (!b.has(k)) return false;
  return true;
}

export const ghostLabelStateField = StateField.define<GhostLabelState>({
  create(state) {
    const docLabels = state.doc.lines <= INLINE_DOC_LABEL_SCAN_LIMIT ? extractDocLabelSet(state.doc) : EMPTY_STRING_SET;
    return { labels: EMPTY_LABEL_MAP, docLabels, visible: true, version: 0 };
  },
  update(val, tr) {
    let { labels, docLabels, visible, version } = val;
    let changed = false;
    let explicitDocLabels = false;

    for (const ef of tr.effects) {
      if (ef.is(setAuxLabelsEffect)) {
        labels = ef.value;
        changed = true;
      } else if (ef.is(setDocLabelsEffect)) {
        explicitDocLabels = true;
        if (!docLabelSetsEqual(docLabels, ef.value)) {
          docLabels = ef.value;
          changed = true;
        }
      } else if (ef.is(setGhostLabelsVisibleEffect)) {
        if (visible !== ef.value) {
          visible = ef.value;
          changed = true;
        }
      }
    }

    if (tr.docChanged && !explicitDocLabels) {
      const startDoc = tr.startState.doc;
      const newDoc = tr.state.doc;
      let touchesLabel = false;
      let inspectedLines = 0;

      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        if (touchesLabel || inspectedLines > INCREMENTAL_CHANGED_LINE_LIMIT) return;
        const sA = startDoc.lineAt(Math.max(0, Math.min(fromA, startDoc.length))).number;
        const eA = startDoc.lineAt(Math.max(0, Math.min(toA, startDoc.length))).number;
        for (let ln = sA; ln <= eA; ln++) {
          if (++inspectedLines > INCREMENTAL_CHANGED_LINE_LIMIT) break;
          if (startDoc.line(ln).text.indexOf('\\label') !== -1) {
            touchesLabel = true;
            return;
          }
        }
        const sB = newDoc.lineAt(Math.max(0, Math.min(fromB, newDoc.length))).number;
        const eB = newDoc.lineAt(Math.max(0, Math.min(toB, newDoc.length))).number;
        for (let ln = sB; ln <= eB; ln++) {
          if (++inspectedLines > INCREMENTAL_CHANGED_LINE_LIMIT) break;
          if (newDoc.line(ln).text.indexOf('\\label') !== -1) {
            touchesLabel = true;
            return;
          }
        }
      });

      if (touchesLabel) {
        if (newDoc.lines <= INLINE_DOC_LABEL_SCAN_LIMIT) {
          const nextDocLabels = extractDocLabelSet(newDoc);
          if (!docLabelSetsEqual(docLabels, nextDocLabels)) {
            docLabels = nextDocLabels;
            changed = true;
          }
        } else {
          // O(changed lines) incremental addition on 50k-line books; full reconciliation
          // follows asynchronously via LatexEditorController's idle outline refresh.
          const additions = new Set<string>();
          let count = 0;
          tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
            if (count > INCREMENTAL_CHANGED_LINE_LIMIT) return;
            const sB = newDoc.lineAt(Math.max(0, Math.min(fromB, newDoc.length))).number;
            const eB = newDoc.lineAt(Math.max(0, Math.min(toB, newDoc.length))).number;
            for (let ln = sB; ln <= eB && count <= INCREMENTAL_CHANGED_LINE_LIMIT; ln++, count++) {
              extractLineLabelsInto(newDoc.line(ln).text, additions);
            }
          });
          if (Array.from(additions).some(key => !docLabels.has(key))) {
            docLabels = new Set([...docLabels, ...additions]);
            changed = true;
          }
        }
      }
    }

    return changed ? { labels, docLabels, visible, version: version + 1 } : val;
  },
});

class GhostLabelWidget extends WidgetType {
  constructor(readonly text: string, readonly kind: GhostLabelKind) {
    super();
  }
  eq(other: GhostLabelWidget): boolean {
    return other.text === this.text && other.kind === this.kind;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'tl-ghost-label';
    span.setAttribute('aria-hidden', 'true');
    span.dataset.kind = this.kind;
    span.textContent = this.text;
    return span;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

export function collectVisibleGhostLabels(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[],
  state: Pick<GhostLabelState, 'labels' | 'visible'>,
): VisibleGhostLabel[] {
  if (!state.visible || state.labels.size === 0 || visibleRanges.length === 0) return [];

  const result: VisibleGhostLabel[] = [];
  let lastLine = 0;

  for (const range of visibleRanges) {
    const clampedFrom = Math.max(0, Math.min(range.from, doc.length));
    const clampedTo = Math.max(clampedFrom, Math.min(range.to, doc.length));
    const startLine = Math.max(lastLine + 1, doc.lineAt(clampedFrom).number);
    const endLine = doc.lineAt(clampedTo).number;

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = doc.line(ln);
      if (line.text.indexOf('\\label') === -1) continue;

      const code = stripLatexCommentsAndVerb(line.text);
      if (code.indexOf('\\label') === -1) continue;

      LABEL_DECL_RE.lastIndex = 0;
      const texts: string[] = [];
      let primaryKind: GhostLabelKind = 'other';
      let match: RegExpExecArray | null;

      while ((match = LABEL_DECL_RE.exec(code)) !== null) {
        if (!isUnescapedControlSeq(code, match.index)) continue;
        const key = match[1].trim();
        if (!key) continue;
        const entry = state.labels.get(key);
        if (!entry) continue;
        const formatted = formatGhostLabelText(key, entry);
        if (!formatted) continue;
        if (!texts.includes(formatted)) {
          if (texts.length === 0) primaryKind = entry.kind;
          texts.push(formatted);
        }
      }

      if (texts.length > 0) {
        result.push({
          lineNumber: ln,
          pos: line.to,
          text: texts.join(' · '),
          kind: primaryKind,
        });
      }
    }

    if (endLine > lastLine) lastLine = endLine;
  }

  return result;
}

export function collectVisibleUnresolvedRefs(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[],
  state: Pick<GhostLabelState, 'labels' | 'visible'> & { docLabels?: ReadonlySet<string> },
): VisibleUnresolvedRef[] {
  // Zero noisy unresolved marks before `.aux` labels are loaded or while hidden in Focus mode.
  if (!state.visible || state.labels.size === 0 || visibleRanges.length === 0) return [];

  const docLabels = state.docLabels ?? EMPTY_STRING_SET;
  const result: VisibleUnresolvedRef[] = [];
  let lastLine = 0;

  for (const range of visibleRanges) {
    const clampedFrom = Math.max(0, Math.min(range.from, doc.length));
    const clampedTo = Math.max(clampedFrom, Math.min(range.to, doc.length));
    const startLine = Math.max(lastLine + 1, doc.lineAt(clampedFrom).number);
    const endLine = doc.lineAt(clampedTo).number;

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = doc.line(ln);
      if (line.text.indexOf('ref') === -1) continue;

      const code = stripLatexCommentsAndVerb(line.text);
      if (code.indexOf('ref') === -1) continue;

      REF_CALL_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = REF_CALL_RE.exec(code)) !== null) {
        if (!isUnescapedControlSeq(code, match.index)) continue;
        const command = match[1];
        const rawBody = match[2];
        const openBraceOffset = match[0].indexOf('{');
        if (openBraceOffset < 0) continue;
        const bodyStart = line.from + match.index + openBraceOffset + 1;

        const isMultiKey = command === 'cref' || command === 'Cref';
        let segStart = 0;
        while (segStart <= rawBody.length) {
          const commaIdx = isMultiKey ? rawBody.indexOf(',', segStart) : -1;
          const segEnd = commaIdx >= 0 ? commaIdx : rawBody.length;

          let trimStart = segStart;
          let trimEnd = segEnd;
          while (trimStart < trimEnd && /\s/.test(rawBody[trimStart])) trimStart++;
          while (trimEnd > trimStart && /\s/.test(rawBody[trimEnd - 1])) trimEnd--;

          if (trimEnd > trimStart) {
            const key = rawBody.slice(trimStart, trimEnd);
            if (
              key.indexOf('\\') === -1 &&
              key.indexOf('#') === -1 &&
              !state.labels.has(key) &&
              !docLabels.has(key)
            ) {
              result.push({
                lineNumber: ln,
                from: bodyStart + trimStart,
                to: bodyStart + trimEnd,
                key,
                command,
              });
            }
          }

          if (commaIdx < 0) break;
          segStart = commaIdx + 1;
        }
      }
    }

    if (endLine > lastLine) lastLine = endLine;
  }

  return result;
}

export function buildGhostLabelDecorations(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[],
  state: Pick<GhostLabelState, 'labels' | 'visible'> & { docLabels?: ReadonlySet<string> },
): DecorationSet {
  const ghostItems = collectVisibleGhostLabels(doc, visibleRanges, state);
  const unresolvedRefs = collectVisibleUnresolvedRefs(doc, visibleRanges, state);
  if (ghostItems.length === 0 && unresolvedRefs.length === 0) return Decoration.none;

  const entries: { from: number; to: number; side: number; deco: Decoration }[] = [];
  for (const ref of unresolvedRefs) {
    entries.push({ from: ref.from, to: ref.to, side: 0, deco: UNRESOLVED_REF_DECO });
  }
  for (const item of ghostItems) {
    entries.push({
      from: item.pos,
      to: item.pos,
      side: 1,
      deco: Decoration.widget({
        widget: new GhostLabelWidget(item.text, item.kind),
        side: 1,
      }),
    });
  }

  entries.sort((a, b) => a.from - b.from || a.side - b.side || a.to - b.to);

  const builder = new RangeSetBuilder<Decoration>();
  for (const entry of entries) {
    builder.add(entry.from, entry.to, entry.deco);
  }
  return builder.finish();
}

const ghostLabelsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildGhostLabelDecorations(
        view.state.doc,
        view.visibleRanges,
        view.state.field(ghostLabelStateField),
      );
    }
    update(u: ViewUpdate) {
      const prev = u.startState.field(ghostLabelStateField);
      const next = u.state.field(ghostLabelStateField);
      if (u.docChanged || u.viewportChanged || prev !== next) {
        this.decorations = buildGhostLabelDecorations(u.state.doc, u.view.visibleRanges, next);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

export function ghostLabelsExtension(): Extension {
  return [ghostLabelStateField, ghostLabelsPlugin];
}
