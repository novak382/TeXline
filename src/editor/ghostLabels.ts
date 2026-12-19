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
  visible: boolean;
  version: number;
}

export interface VisibleGhostLabel {
  lineNumber: number;
  pos: number;
  text: string;
  kind: GhostLabelKind;
}

const EMPTY_LABEL_MAP: ReadonlyMap<string, NormalizedGhostLabel> = new Map();
const LABEL_DECL_RE = /\\label\s*\{([^}]+)\}/g;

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
 * Returns the index of the first unescaped `%` comment marker on a single LaTeX line,
 * or `line.length` if no comment starts on this line.
 * Handles `\%` (escaped literal percent) and `\\%` (line break followed by comment).
 */
export function findLatexCommentStart(line: string): number {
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
export const setGhostLabelsVisibleEffect = StateEffect.define<boolean>();

export const ghostLabelStateField = StateField.define<GhostLabelState>({
  create: () => ({ labels: EMPTY_LABEL_MAP, visible: true, version: 0 }),
  update(val, tr) {
    let { labels, visible, version } = val;
    let changed = false;
    for (const ef of tr.effects) {
      if (ef.is(setAuxLabelsEffect)) {
        labels = ef.value;
        changed = true;
      } else if (ef.is(setGhostLabelsVisibleEffect)) {
        if (visible !== ef.value) {
          visible = ef.value;
          changed = true;
        }
      }
    }
    return changed ? { labels, visible, version: version + 1 } : val;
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

      const commentAt = findLatexCommentStart(line.text);
      let code = commentAt < line.text.length ? line.text.slice(0, commentAt) : line.text;
      if (code.indexOf('\\label') === -1) continue;
      code = maskLatexInlineVerb(code);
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

export function buildGhostLabelDecorations(
  doc: Text,
  visibleRanges: readonly { from: number; to: number }[],
  state: Pick<GhostLabelState, 'labels' | 'visible'>,
): DecorationSet {
  const items = collectVisibleGhostLabels(doc, visibleRanges, state);
  if (items.length === 0) return Decoration.none;

  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(
      item.pos,
      item.pos,
      Decoration.widget({
        widget: new GhostLabelWidget(item.text, item.kind),
        side: 1,
      }),
    );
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
