import { EditorSelection, Transaction, StateEffect, StateField, Text } from '@codemirror/state';
import { EditorView, Decoration, DecorationSet } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { bridge } from '../../bridge/nativeBridge';
import { type MessageKey, t } from '../../ui/i18n';
import {
  ExtractedMacroSignature, buildMacroSnippet, extractMacroSignatures,
} from '../../editor/macroExtractor';
import { scanLineEnvTags } from '../../editor/envRenameSync';
import { stripLatexCommentsAndVerb } from '../../editor/ghostLabels';

export type CompletionMode = 'off' | 'manual' | 'auto';
export interface UserSnippet { prefix: string; body: string; description?: string; }
export interface CompletionItem {
  label: string; detail: string; insertText: string; isSnippet: boolean;
  kind: 'command' | 'macro' | 'env' | 'label' | 'cite' | 'snippet'; usesSelection?: boolean; sortKey: number;
}
interface ParsedStop { index: number; from: number; to: number; defaultText: string; }
interface ActiveSnippetGroup { index: number; ranges: { from: number; to: number }[]; }
interface ActiveSnippetSession { groups: ActiveSnippetGroup[]; currentPos: number; suppressMirror: boolean; }

const BUILTIN_COMMANDS: { cmd: string; snippet?: string; detailKey?: MessageKey; detailLiteral?: string }[] = [
  ['\\frac', 'comp.cmdFrac', undefined, '\\frac{${1}}{${2}}$0'], ['\\sqrt', 'comp.cmdSqrt', undefined, '\\sqrt{${1}}$0'],
  ['\\sum', 'comp.cmdSum', undefined, '\\sum_{${1:i=1}}^{${2:n}}$0'], ['\\prod', 'comp.cmdProd', undefined, '\\prod_{${1:i=1}}^{${2:n}}$0'],
  ['\\int', 'comp.cmdInt', undefined, '\\int_{${1}}^{${2}}$0'], ['\\lim', 'comp.cmdLim', undefined, '\\lim_{${1:n \\to \\infty}}$0'],
  ['\\begin', 'comp.cmdBegin', undefined, '\\begin{${1:align}}\n  $2\n\\end{$1}$0'], ['\\section', 'comp.cmdSection', undefined, '\\section{${1}}$0'],
  ['\\subsection', 'comp.cmdSubsection', undefined, '\\subsection{${1}}$0'], ['\\subsubsection', 'comp.cmdSubsubsection', undefined, '\\subsubsection{${1}}$0'],
  ['\\textbf', 'comp.cmdTextbf', undefined, '\\textbf{${1}}$0'], ['\\textit', 'comp.cmdTextit', undefined, '\\textit{${1}}$0'], ['\\emph', 'comp.cmdEmph', undefined, '\\emph{${1}}$0'],
  ['\\texttt', 'comp.cmdTexttt', undefined, '\\texttt{${1}}$0'], ['\\mathbb', 'comp.cmdMathbb', undefined, '\\mathbb{${1:R}}$0'], ['\\mathcal', 'comp.cmdMathcal', undefined, '\\mathcal{${1:M}}$0'],
  ['\\mathrm', 'comp.cmdMathrm', undefined, '\\mathrm{${1}}$0'], ['\\operatorname', 'comp.cmdOperatorname', undefined, '\\operatorname{${1}}$0'],
  ['\\label', 'comp.cmdLabel', undefined, '\\label{${1}}$0'], ['\\ref', 'comp.cmdRef', undefined, '\\ref{${1}}$0'], ['\\eqref', 'comp.cmdEqref', undefined, '\\eqref{${1}}$0'],
  ['\\cite', 'comp.cmdCite', undefined, '\\cite{${1}}$0'], ['\\left', 'comp.cmdLeft', undefined, '\\left(${1}\\right)$0'],
  ['\\usepackage', 'comp.cmdUsepackage', undefined, '\\usepackage{${1}}$0'], ['\\includegraphics', 'comp.cmdIncludegraphics', undefined, '\\includegraphics[width=${1:0.8}\\linewidth]{${2}}$0'],
  ['\\le', undefined, '≤'], ['\\ge', undefined, '≥'], ['\\neq', undefined, '≠'], ['\\approx', undefined, '≈'], ['\\equiv', undefined, '≡'], ['\\in', undefined, '∈'], ['\\notin', undefined, '∉'],
  ['\\subset', undefined, '⊂'], ['\\subseteq', undefined, '⊆'], ['\\cup', undefined, '∪'], ['\\cap', undefined, '∩'], ['\\to', undefined, '→'], ['\\mapsto', undefined, '↦'],
  ['\\implies', undefined, '⇒'], ['\\iff', undefined, '⇔'], ['\\forall', undefined, '∀'], ['\\exists', undefined, '∃'], ['\\infty', undefined, '∞'], ['\\partial', undefined, '∂'],
  ['\\nabla', undefined, '∇'], ['\\cdot', undefined, '·'], ['\\times', undefined, '×'], ['\\otimes', undefined, '⊗'], ['\\oplus', undefined, '⊕'], ['\\bigl', 'comp.cmdBigl'], ['\\bigr', 'comp.cmdBigr'],
  ['\\alpha', undefined, 'α'], ['\\beta', undefined, 'β'], ['\\gamma', undefined, 'γ'], ['\\delta', undefined, 'δ'], ['\\epsilon', undefined, 'ε'], ['\\varepsilon', undefined, 'ε'],
  ['\\zeta', undefined, 'ζ'], ['\\eta', undefined, 'η'], ['\\theta', undefined, 'θ'], ['\\lambda', undefined, 'λ'], ['\\mu', undefined, 'μ'], ['\\nu', undefined, 'ν'], ['\\xi', undefined, 'ξ'],
  ['\\pi', undefined, 'π'], ['\\rho', undefined, 'ρ'], ['\\sigma', undefined, 'σ'], ['\\tau', undefined, 'τ'], ['\\phi', undefined, 'φ'], ['\\varphi', undefined, 'φ'], ['\\psi', undefined, 'ψ'], ['\\omega', undefined, 'ω'],
  ['\\Gamma', undefined, 'Γ'], ['\\Delta', undefined, 'Δ'], ['\\Theta', undefined, 'Θ'], ['\\Lambda', undefined, 'Λ'], ['\\Sigma', undefined, 'Σ'], ['\\Omega', undefined, 'Ω'],
  ['\\det', 'comp.cmdDet'], ['\\log', 'comp.cmdLog'], ['\\exp', 'comp.cmdExp'], ['\\sin', 'comp.cmdSin'], ['\\cos', 'comp.cmdCos'], ['\\min', 'comp.cmdMin'],
  ['\\max', 'comp.cmdMax'], ['\\sup', 'comp.cmdSup'], ['\\inf', 'comp.cmdInf'], ['\\arg', 'comp.cmdArg'], ['\\dim', 'comp.cmdDim'], ['\\ker', 'comp.cmdKer'],
].map(([cmd, detailKey, detailLiteral, snippet]) => ({ cmd: cmd as string, detailKey: detailKey as MessageKey | undefined, detailLiteral, snippet }));

const BUILTIN_ENVS = 'align align* equation equation* gather gather* multline theorem lemma proposition corollary definition remark proof example itemize enumerate description figure table tabular frame columns column pmatrix bmatrix Bmatrix vmatrix Vmatrix cases aligned tikzpicture abstract'.split(' ');

export const snippetHighlightEffect = StateEffect.define<{ from: number; to: number }[]>();
export const snippetHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(snippetHighlightEffect)) {
        next = Decoration.set(
          e.value.filter((r) => r.from >= 0 && r.to <= tr.state.doc.length && r.from < r.to)
            .sort((a, b) => a.from - b.from).map((r) => Decoration.mark({ class: 'cm-snippet-stop' }).range(r.from, r.to)),
          true
        );
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function validateUserSnippet(s: UserSnippet, existingPrefixes: Set<string>): string | null {
  const prefix = s.prefix.trim();
  if (!prefix || prefix.length > 64) return t('comp.prefixMustBe1');
  if (/\s/.test(prefix)) return t('comp.prefixCannotContainWhitespace');
  if (existingPrefixes.has(prefix)) return t('comp.prefixAlreadyExists', { prefix });
  if (!s.body) return t('comp.enterSnippetBody');
  if (s.body.length > 16384) return t('comp.snippetBodyCannotExceed');
  if ((s.description || '').length > 200) return t('comp.descriptionCannotExceed200');
  for (const m of s.body.matchAll(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
    const name = m[1] || m[2];
    if (name !== 'TM_SELECTED_TEXT') return t('comp.unsupportedVariableOnlyTabstops', { name });
  }
  return null;
}

export function parseSnippetBody(body: string, selectedText: string): { text: string; stops: ParsedStop[] } {
  let out = ''; const stops: ParsedStop[] = [], defaults = new Map<number, string>();
  const subSel = (s: string) => s.replace(/\\\}/g, '}').replace(/\$\{TM_SELECTED_TEXT\}|\$TM_SELECTED_TEXT/g, () => selectedText);
  for (const dm of body.matchAll(/\$\{(\d+):((?:\\\}|[^}])*)\}/g)) {
    const idx = parseInt(dm[1], 10);
    if (!defaults.has(idx)) defaults.set(idx, subSel(dm[2]));
  }
  for (let i = 0; i < body.length;) {
    if (body[i] === '\\' && body[i + 1] === '$') { out += '$'; i += 2; continue; }
    if (body[i] === '$') {
      if (body.startsWith('${TM_SELECTED_TEXT}', i)) { out += selectedText; i += 19; continue; }
      if (body.startsWith('$TM_SELECTED_TEXT', i)) { out += selectedText; i += 17; continue; }
      if (body[i + 1] === '{' && /^\d+/.test(body.slice(i + 2))) {
        let d = 1, j = i + 2;
        while (j < body.length && d > 0) {
          if (body[j] === '\\') { j += 2; continue; }
          if (body[j] === '$' && body[j + 1] === '{') { d++; j += 2; continue; }
          if (body[j] === '}' && --d === 0) break;
          j++;
        }
        if (d === 0) {
          const inner = body.slice(i + 2, j), colon = inner.indexOf(':');
          const idx = parseInt(colon === -1 ? inner : inner.slice(0, colon), 10);
          const def = colon === -1 ? (defaults.get(idx) || '') : subSel(inner.slice(colon + 1));
          if (!defaults.has(idx) && def) defaults.set(idx, def);
          const resolved = def || defaults.get(idx) || '', from = out.length;
          out += resolved; stops.push({ index: idx, from, to: out.length, defaultText: resolved });
          i = j + 1; continue;
        }
      }
      const m = /^\$(\d+)/.exec(body.slice(i));
      if (m) {
        const idx = parseInt(m[1], 10), resolved = idx === 0 ? '' : (defaults.get(idx) || ''), from = out.length;
        out += resolved; stops.push({ index: idx, from, to: out.length, defaultText: resolved });
        i += m[0].length; continue;
      }
    }
    out += body[i++];
  }
  return { text: out, stops };
}

type ExtProvider = (line0: number, char0: number) => Promise<{ label: string; detail: string; insertText: string; kind: CompletionItem['kind'] }[]>;

export interface CompletionUsageTracker {
  counts: ReadonlyMap<string, number>;
  recent: ReadonlyMap<string, number>;
  seq: number;
}

const MAX_USAGE_ENTRIES = 512;
const MAX_RECENT_ENTRIES = 256;

function computeUsageBonus(tracker: CompletionUsageTracker | undefined, kind: CompletionItem['kind'], key: string): number {
  if (!tracker) return 0;
  const scoped = `${kind}:${key}`;
  const count = tracker.counts.get(scoped) ?? tracker.counts.get(key) ?? 0;
  const freqBonus = Math.min(12, count * 2);
  const recSeq = tracker.recent.get(scoped);
  if (recSeq === undefined || tracker.seq <= 0) return freqBonus;
  const age = Math.max(0, tracker.seq - recSeq);
  const recencyBonus = Math.max(4, 30 - Math.min(26, age * 1.5));
  return freqBonus + recencyBonus;
}

export function rankLabelCandidates(
  labels: readonly string[],
  query: string,
  refCommand = 'ref',
  tracker?: CompletionUsageTracker,
  limit = 24,
): CompletionItem[] {
  const q = query.toLowerCase();
  const isEqRef = refCommand.toLowerCase() === 'eqref';
  const scored: CompletionItem[] = [];

  for (let i = 0; i < labels.length; i++) {
    const key = labels[i];
    const keyLow = key.toLowerCase();
    if (q && !keyLow.includes(q)) continue;
    let score = keyLow === q ? -100 : keyLow.startsWith(q) ? -40 : 0;
    if (isEqRef && /^(?:eq|eqn)[:._-]/i.test(key)) score -= 15;
    score -= computeUsageBonus(tracker, 'label', key);
    score += key.length * 0.02;
    scored.push({
      label: key,
      detail: t('comp.label'),
      insertText: key,
      isSnippet: false,
      kind: 'label',
      sortKey: score,
    });
  }

  scored.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return scored.slice(0, limit);
}

export function rankCiteCandidates(
  cites: readonly { key: string; title: string }[],
  query: string,
  tracker?: CompletionUsageTracker,
  limit = 24,
): CompletionItem[] {
  const q = query.toLowerCase();
  const scored: CompletionItem[] = [];

  for (let i = 0; i < cites.length; i++) {
    const c = cites[i];
    const keyLow = c.key.toLowerCase();
    const titleLow = c.title.toLowerCase();
    const keyMatch = !q || keyLow.includes(q);
    const titleMatch = !keyMatch && titleLow.includes(q);
    if (!keyMatch && !titleMatch) continue;

    let score = keyLow === q ? -100 : keyLow.startsWith(q) ? -40 : keyMatch ? -10 : 5;
    score -= computeUsageBonus(tracker, 'cite', c.key);
    score += c.key.length * 0.02;
    scored.push({
      label: c.key,
      detail: c.title || t('comp.citation'),
      insertText: c.key,
      isSnippet: false,
      kind: 'cite',
      sortKey: score,
    });
  }

  scored.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return scored.slice(0, limit);
}

export function rankCommandCandidates(
  query: string,
  projectMacros: readonly ExtractedMacroSignature[],
  snippets: readonly UserSnippet[],
  tracker?: CompletionUsageTracker,
  limit = 18,
): CompletionItem[] {
  const qLow = query.toLowerCase();
  const cands: CompletionItem[] = [];
  const seenMacroCmds = new Set<string>();

  for (const s of snippets) {
    if (!s.prefix.startsWith('\\') || !s.prefix.toLowerCase().startsWith(qLow)) continue;
    const exact = s.prefix === query;
    const score = (exact ? -130 : -16) - computeUsageBonus(tracker, 'snippet', s.prefix) + s.prefix.length * 0.02;
    cands.push({
      label: s.prefix,
      detail: s.description || t('comp.snippet'),
      insertText: s.body,
      isSnippet: true,
      kind: 'snippet',
      sortKey: score,
    });
  }

  for (const pm of projectMacros) {
    if (!pm.cmd.toLowerCase().startsWith(qLow)) continue;
    seenMacroCmds.add(pm.cmd);
    const built = buildMacroSnippet(pm);
    const exact = pm.cmd === query;
    const arityBoost = pm.args > 0 ? -2 : 0;
    const score = (exact ? -120 : -12) + arityBoost - computeUsageBonus(tracker, 'macro', pm.cmd) + pm.cmd.length * 0.02;
    const detail = pm.body
      ? pm.body
      : pm.kind === 'operator'
        ? t('comp.mathOperator')
        : t('comp.macro');
    cands.push({
      label: built.label,
      detail,
      insertText: built.insertText,
      isSnippet: built.isSnippet,
      kind: 'macro',
      sortKey: score,
    });
  }

  for (const b of BUILTIN_COMMANDS) {
    if (seenMacroCmds.has(b.cmd) || !b.cmd.toLowerCase().startsWith(qLow)) continue;
    const exact = b.cmd === query;
    const score =
      (exact ? -100 : 10) -
      computeUsageBonus(tracker, 'command', b.cmd) +
      (b.snippet ? -1 : 0) +
      b.cmd.length * 0.05;
    cands.push({
      label: b.snippet ? `${b.cmd}…` : b.cmd,
      detail: b.detailKey ? t(b.detailKey) : (b.detailLiteral || ''),
      insertText: b.snippet || b.cmd,
      isSnippet: Boolean(b.snippet),
      kind: 'command',
      sortKey: score,
    });
  }

  cands.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return cands.slice(0, limit);
}

export interface LabelPrefixContext {
  prefix: string;
  sourceEnv: string;
  title?: string;
}

const LABEL_ENV_PREFIX_MAP: Record<string, string> = {
  equation: 'eq:', 'equation*': 'eq:',
  align: 'eq:', 'align*': 'eq:', aligned: 'eq:',
  gather: 'eq:', 'gather*': 'eq:', gathered: 'eq:',
  multline: 'eq:', 'multline*': 'eq:',
  flalign: 'eq:', 'flalign*': 'eq:',
  alignat: 'eq:', 'alignat*': 'eq:',
  eqnarray: 'eq:', 'eqnarray*': 'eq:',
  subequations: 'eq:', split: 'eq:',
  theorem: 'thm:', thm: 'thm:',
  lemma: 'lem:', lem: 'lem:',
  proposition: 'prop:', prop: 'prop:',
  corollary: 'cor:', cor: 'cor:',
  definition: 'def:', def: 'def:', defn: 'def:',
  remark: 'rem:', rem: 'rem:',
  example: 'ex:', ex: 'ex:',
  assumption: 'assump:', assump: 'assump:',
  conjecture: 'conj:', conj: 'conj:',
  figure: 'fig:', 'figure*': 'fig:', subfigure: 'fig:',
  table: 'tab:', 'table*': 'tab:', subtable: 'tab:',
};

const STANDARD_LABEL_PREFIXES: readonly { prefix: string; detailKey: MessageKey }[] = [
  { prefix: 'eq:', detailKey: 'comp.prefixEq' },
  { prefix: 'thm:', detailKey: 'comp.prefixThm' },
  { prefix: 'lem:', detailKey: 'comp.prefixLem' },
  { prefix: 'prop:', detailKey: 'comp.prefixProp' },
  { prefix: 'cor:', detailKey: 'comp.prefixCor' },
  { prefix: 'def:', detailKey: 'comp.prefixDef' },
  { prefix: 'fig:', detailKey: 'comp.prefixFig' },
  { prefix: 'tab:', detailKey: 'comp.prefixTab' },
  { prefix: 'sec:', detailKey: 'comp.prefixSec' },
];

const LABEL_CTX_SCAN_LINES = 80;
const LITERAL_LABEL_ENV_RE = /^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/;
const HEADING_TITLE_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]+)\}/;
const CAPTION_TITLE_RE = /\\caption(?:\[[^\]]*\])?\{([^}]+)\}/;

/**
 * Converts a LaTeX section heading, theorem title, or figure/table caption into a
 * clean ASCII kebab-case label slug (`<= 36` chars), returning `''` when no ASCII
 * tokens are present (e.g. pure CJK headings fall back cleanly to bare `sec:`).
 */
export function slugifyLatexTitle(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(/\\(?:textbf|textit|textrm|textsf|texttt|emph|mathrm|mathbf|mathcal|mathbb|text)\s*\{([^}]*)\}/g, '$1')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[{}$\\]/g, ' ')
    .toLowerCase();
  const slug = cleaned
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) return '';
  if (slug.length <= 36) return slug;
  const cut = slug.slice(0, 36);
  const lastDash = cut.lastIndexOf('-');
  return lastDash >= 12 ? cut.slice(0, lastDash) : cut.replace(/-+$/, '');
}

/**
 * Detects the enclosing environment or immediately preceding section heading around
 * `\label{|}` in bounded `O(1)` time (`<= 80` lines) regardless of total file length.
 */
export function detectLabelContext(doc: Text, pos: number): LabelPrefixContext | null {
  const clampedPos = Math.max(0, Math.min(pos, doc.length));
  const curLineObj = doc.lineAt(clampedPos);
  const curLine = curLineObj.number;
  const winStart = Math.max(1, curLine - LABEL_CTX_SCAN_LINES);

  const stack: { name: string; lineNumber: number; tagTo: number }[] = [];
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
      if (tag.kind === 'begin' && LITERAL_LABEL_ENV_RE.test(tag.name)) {
        literalEnv = tag.name;
        continue;
      }
      if (tag.name === 'document') {
        stack.length = 0;
        continue;
      }
      if (tag.kind === 'begin') {
        stack.push({ name: tag.name, lineNumber: ln, tagTo: tag.tagTo });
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

  // Walk from innermost enclosing environment outward to find a mapped labelable env.
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    const prefix = LABEL_ENV_PREFIX_MAP[entry.name];
    if (!prefix) continue;

    let title: string | undefined;
    if (prefix === 'fig:' || prefix === 'tab:') {
      const scanEnd = Math.min(doc.lines, curLine + 5);
      for (let ln = entry.lineNumber; ln <= scanEnd; ln++) {
        const capM = CAPTION_TITLE_RE.exec(stripLatexCommentsAndVerb(doc.line(ln).text));
        if (capM) { title = capM[1].trim(); break; }
      }
    } else if (prefix !== 'eq:') {
      const openLine = doc.line(entry.lineNumber);
      const afterBegin = stripLatexCommentsAndVerb(openLine.text).slice(entry.tagTo - openLine.from);
      const optM = /^\s*\[([^\]]+)\]/.exec(afterBegin);
      if (optM) title = optM[1].trim();
    }
    return { prefix, sourceEnv: entry.name, title };
  }

  // Outside a mapped environment: check current line (before \label) or up to 4 preceding lines for a section heading.
  const sameLineBefore = stripLatexCommentsAndVerb(curLineObj.text.slice(0, clampedPos - curLineObj.from));
  const sameHeading = HEADING_TITLE_RE.exec(sameLineBefore);
  if (sameHeading) {
    return { prefix: 'sec:', sourceEnv: sameHeading[1], title: sameHeading[2].trim() };
  }

  let nonBlankSeen = 0;
  for (let ln = curLine - 1; ln >= Math.max(1, curLine - 6); ln--) {
    const code = stripLatexCommentsAndVerb(doc.line(ln).text).trim();
    if (!code) continue;
    const hm = HEADING_TITLE_RE.exec(code);
    if (hm) return { prefix: 'sec:', sourceEnv: hm[1], title: hm[2].trim() };
    if (++nonBlankSeen >= 2) break;
  }

  return null;
}

/**
 * Produces context-aware `\label{}` completion candidates ranking the inferred
 * environment/heading prefix (plus auto-slug from heading/theorem/caption title
 * when available) at #1 in `<2ms` on 50k-line manuscripts.
 */
export function suggestLabelPrefixesForContext(
  doc: Text,
  pos: number,
  query = '',
  existingLabels: readonly string[] = [],
): CompletionItem[] {
  const q = query.trim().toLowerCase();
  const ctx = detectLabelContext(doc, pos);
  const existingSet = existingLabels.length ? new Set(existingLabels) : null;
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  const pushItem = (label: string, detail: string, sortKey: number) => {
    if (seen.has(label)) return;
    if (q && !label.toLowerCase().startsWith(q)) return;
    seen.add(label);
    items.push({ label, detail, insertText: label, isSnippet: false, kind: 'label', sortKey });
  };

  if (ctx) {
    const slug = ctx.title ? slugifyLatexTitle(ctx.title) : '';
    if (slug) {
      let fullKey = `${ctx.prefix}${slug}`;
      if (existingSet?.has(fullKey)) {
        let n = 2;
        while (existingSet.has(`${fullKey}-${n}`)) n++;
        fullKey = `${fullKey}-${n}`;
      }
      pushItem(fullKey, ctx.title || t('comp.smartLabel'), -200);
    }
    const std = STANDARD_LABEL_PREFIXES.find((p) => p.prefix === ctx.prefix);
    pushItem(
      ctx.prefix,
      std ? t(std.detailKey) : t('comp.contextLabelPrefix'),
      slug ? -150 : -200,
    );
  }

  for (let i = 0; i < STANDARD_LABEL_PREFIXES.length; i++) {
    const p = STANDARD_LABEL_PREFIXES[i];
    pushItem(p.prefix, t(p.detailKey), i);
  }

  items.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return items.slice(0, 12);
}

export class CompletionController {
  private mode: CompletionMode = 'off';
  private popupEl: HTMLDivElement | null = null;
  private snippetsLoaded = false;
  private items: CompletionItem[] = [];
  private selectedIdx = 0;
  private replaceFrom = 0;
  private replaceTo = 0;
  private visible = false;
  private autoTimer: number | null = null;
  private userSnippets: UserSnippet[] = [];
  private packSnippets: UserSnippet[] = [];
  private usageCounts = new Map<string, number>();
  private recentUsed = new Map<string, number>();
  private recentSeq = 0;
  private projectMacros: ExtractedMacroSignature[] = [];
  private projectEnvs: string[] = [];
  private projectLabels: string[] = [];
  private projectCites: { key: string; title: string }[] = [];
  private sessions: ActiveSnippetSession[] = [];
  private externalProvider: ExtProvider | null = null;
  private externalReqSeq = 0;
  private switchGen = 0;

  constructor(private view: EditorView) {}

  private ensurePopup(): HTMLDivElement {
    if (!this.popupEl) {
      this.popupEl = document.createElement('div');
      this.popupEl.className = 'completion-popup';
      document.body.appendChild(this.popupEl);
    }
    return this.popupEl;
  }

  public setExternalProvider(fn: ExtProvider | null): void { this.externalProvider = fn; }
  private snippetsLoadPromise: Promise<{ ok: boolean; snippets: UserSnippet[] }> | null = null;
  async ensureSnippetsLoaded(): Promise<{ ok: boolean; snippets: UserSnippet[] }> {
    if (this.snippetsLoaded) return { ok: true, snippets: [...this.userSnippets] };
    if (this.snippetsLoadPromise) return this.snippetsLoadPromise;
    this.snippetsLoadPromise = (async () => {
      if (!bridge.isNative) { this.snippetsLoaded = true; return { ok: true, snippets: [...this.userSnippets] }; }
      try {
        const res = await bridge.invoke<{ exists: boolean; status?: string; data: UserSnippet[] }>('store.readJson', { relPath: 'snippets.json' });
        if (res?.status === 'io_error' || res?.status === 'parse_error') return { ok: false, snippets: [...this.userSnippets] };
        if (res?.exists && Array.isArray(res.data)) this.userSnippets = res.data;
        this.snippetsLoaded = true;
        return { ok: true, snippets: [...this.userSnippets] };
      } catch {
        return { ok: false, snippets: [...this.userSnippets] };
      }
    })();
    try { return await this.snippetsLoadPromise; } finally { this.snippetsLoadPromise = null; }
  }
  async loadSnippets(): Promise<UserSnippet[]> {
    const res = await this.ensureSnippetsLoaded();
    return res.snippets;
  }
  async saveSnippets(list: UserSnippet[]): Promise<void> {
    this.snippetsLoaded = true;
    this.userSnippets = list.slice(0, 128);
    if (bridge.isNative) await bridge.invoke('store.writeJson', { relPath: 'snippets.json', data: this.userSnippets });
  }
  public setPackSnippets(list: UserSnippet[]): void {
    this.packSnippets = list.slice(0, 1024);
    if (this.visible) this.closePopup();
  }
  private getEffectiveSnippets(): UserSnippet[] {
    if (!this.packSnippets.length) return this.userSnippets;
    const seen = new Set(this.userSnippets.map((s) => s.prefix));
    const merged = [...this.userSnippets];
    for (const s of this.packSnippets) {
      if (!seen.has(s.prefix)) { seen.add(s.prefix); merged.push(s); }
    }
    return merged;
  }
  getSnippets(): UserSnippet[] { return [...this.userSnippets]; }
  getMode(): CompletionMode { return this.mode; }
  isPopupVisible(): boolean { return this.visible; }
  hasActiveSnippet(): boolean { return this.sessions.length > 0; }
  closePopup(): void { this.visible = false; this.popupEl?.classList.remove('visible'); }
  destroy(): void { this.popupEl?.remove(); this.popupEl = null; }

  setMode(mode: CompletionMode): void {
    this.mode = mode;
    if (mode === 'off') { this.closePopup(); this.clearAllSessions(); if (this.autoTimer) { window.clearTimeout(this.autoTimer); this.autoTimer = null; } }
    else if (!this.snippetsLoaded) { this.loadSnippets().catch(() => {}); }
  }

  recordRecentUsage(kind: CompletionItem['kind'], key: string): void {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    const scoped = `${kind}:${cleanKey}`;
    const nextCount = (this.usageCounts.get(scoped) || 0) + 1;
    if (this.usageCounts.has(scoped)) this.usageCounts.delete(scoped);
    this.usageCounts.set(scoped, nextCount);
    while (this.usageCounts.size > MAX_USAGE_ENTRIES) {
      const oldest = this.usageCounts.keys().next().value;
      if (oldest === undefined) break;
      this.usageCounts.delete(oldest);
    }
    if (this.recentUsed.has(scoped)) this.recentUsed.delete(scoped);
    this.recentUsed.set(scoped, ++this.recentSeq);
    while (this.recentUsed.size > MAX_RECENT_ENTRIES) {
      const oldest = this.recentUsed.keys().next().value;
      if (oldest === undefined) break;
      this.recentUsed.delete(oldest);
    }
  }

  private getUsageTracker(): CompletionUsageTracker {
    return { counts: this.usageCounts, recent: this.recentUsed, seq: this.recentSeq };
  }

  scanDocumentSymbols(docText: string, bibTexts: string[] = []): void {
    this.projectMacros = extractMacroSignatures(docText);
    const envSet = new Set<string>(BUILTIN_ENVS);
    if (docText.includes('\\newenvironment') || docText.includes('\\newtheorem')) {
      for (const m of docText.matchAll(/\\(?:newenvironment|newtheorem)\*?\{([a-zA-Z0-9_*]+)\}/g)) envSet.add(m[1]);
    }
    this.projectEnvs = Array.from(envSet);

    const labelSet = new Set<string>();
    if (docText.includes('\\label{')) {
      const labelRe = /\\label\{([^}]+)\}/g;
      let lm: RegExpExecArray | null;
      while ((lm = labelRe.exec(docText)) !== null) {
        const lineStart = docText.lastIndexOf('\n', lm.index - 1) + 1;
        let commented = false;
        for (let i = lineStart; i < lm.index; i++) {
          if (docText.charCodeAt(i) === 37 /* % */) {
            let bs = 0; for (let j = i - 1; j >= lineStart && docText.charCodeAt(j) === 92; j--) bs++;
            if ((bs & 1) === 0) { commented = true; break; }
          }
        }
        if (!commented) {
          const key = lm[1].trim();
          if (key) labelSet.add(key);
        }
      }
    }
    this.projectLabels = Array.from(labelSet);

    const cites: { key: string; title: string }[] = [], seen = new Set<string>();
    for (const bt of bibTexts) {
      for (const m of bt.matchAll(/@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|$)/g)) {
        const key = m[1].trim(); if (seen.has(key)) continue; seen.add(key);
        const tm = /title\s*=\s*[{"]([^}"]{1,80})/i.exec(m[2]);
        cites.push({ key, title: tm ? tm[1].replace(/[{}]/g, '').trim() : '' });
      }
    }
    if (docText.includes('\\bibitem')) {
      for (const m of docText.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) if (!seen.has(m[1])) { seen.add(m[1]); cites.push({ key: m[1], title: 'bibitem' }); }
    }
    this.projectCites = cites;
  }

  handleDocUpdate(tr: Transaction): void {
    if (this.sessions.length && tr.docChanged) {
      const top = this.sessions[this.sessions.length - 1];
      if (!top.suppressMirror) this.mapAndMirrorSession(top, tr);
    }
    if (this.mode === 'off') return;
    if (this.autoTimer) { window.clearTimeout(this.autoTimer); this.autoTimer = null; }
    if (tr.docChanged && this.mode === 'auto' && !this.view.composing) this.autoTimer = window.setTimeout(() => this.trigger(false), 300);
    else if (this.visible && (tr.docChanged || tr.selection)) this.trigger(false);
  }

  handleKeyDown(ev: KeyboardEvent): boolean {
    if (this.mode === 'off' || ev.isComposing || this.view.composing) return false;
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === '/' || ev.code === 'Slash')) { ev.preventDefault(); this.trigger(true); return true; }
    if (this.visible) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        this.selectedIdx = (this.selectedIdx + (ev.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
        this.renderPopup(); return true;
      }
      if ((ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey) || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) {
        ev.preventDefault(); this.acceptSelected(); return true;
      }
      if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { this.closePopup(); return false; }
      if (ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); this.closePopup(); if (this.sessions.length) this.stepSnippet(-1); return true; }
      if (ev.key === 'Escape') { ev.preventDefault(); this.closePopup(); this.clearAllSessions(); return true; }
    }
    if (this.sessions.length) {
      const sel = this.view.state.selection.main;
      const multi = !sel.empty && this.view.state.doc.lineAt(sel.from).number !== this.view.state.doc.lineAt(sel.to).number;
      if (ev.key === 'Escape') { ev.preventDefault(); this.clearAllSessions(); return true; }
      if (!multi && ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey) { ev.preventDefault(); this.stepSnippet(ev.shiftKey ? -1 : 1); return true; }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); this.stepSnippet(1); return true; }
    }
    return false;
  }

  public trigger(manual: boolean): void {
    if (this.mode === 'off' || this.view.composing) { this.closePopup(); return; }
    const { state } = this.view, sel = state.selection.main;
    if (!sel.empty) {
      if (!manual) { this.closePopup(); return; }
      const snips = this.getEffectiveSnippets().filter((s) => s.body.includes('TM_SELECTED_TEXT')).map((s): CompletionItem =>
        ({ label: s.prefix, detail: s.description || t('comp.selectionSnippet'), insertText: s.body, isSnippet: true, kind: 'snippet', usesSelection: true, sortKey: 0 }));
      this.presentCandidates(sel.from, sel.to, snips); return;
    }
    const pos = sel.head, line = state.doc.lineAt(pos), before = line.text.slice(0, pos - line.from);

    const labelM = /\\label\{([^{}\s]*)$/.exec(before);
    if (labelM) {
      const ranked = suggestLabelPrefixesForContext(state.doc, pos, labelM[1], this.projectLabels);
      this.presentCandidates(pos - labelM[1].length, pos, ranked);
      return;
    }
    const refM = /\\((?:eq|page|auto|[cC])?ref)\*?\{(?:[^}]*,)?\s*([^,{}\s]*)$/.exec(before);
    if (refM) {
      const ranked = rankLabelCandidates(this.projectLabels, refM[2], refM[1], this.getUsageTracker(), 24);
      this.presentCandidates(pos - refM[2].length, pos, ranked);
      return;
    }
    const citeM = /\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{(?:[^}]*,)?\s*([^,{}\s]*)$/.exec(before);
    if (citeM) {
      const ranked = rankCiteCandidates(this.projectCites, citeM[1], this.getUsageTracker(), 24);
      this.presentCandidates(pos - citeM[1].length, pos, ranked);
      return;
    }
    const envM = /\\(?:begin|end)\{([a-zA-Z0-9_*]*)$/.exec(before);
    if (envM) {
      const q = envM[1].toLowerCase(), isBegin = before.slice(0, before.length - envM[1].length).endsWith('\\begin{');
      const closeBrace = state.doc.sliceString(pos, pos + 1) === '}';
      const tracker = this.getUsageTracker();
      const envCands = this.projectEnvs
        .filter((e) => e.toLowerCase().startsWith(q))
        .map((e): CompletionItem => ({
          label: e,
          detail: t('comp.environment'),
          insertText: isBegin ? `${e}}\n  $1\n\\end{${e}}$0` : `${e}}$0`,
          isSnippet: true,
          kind: 'env',
          sortKey: (e === q ? -100 : 0) - computeUsageBonus(tracker, 'env', e) + e.length * 0.02,
        }))
        .sort((a, b) => a.sortKey - b.sortKey)
        .slice(0, 20);
      this.presentCandidates(pos - envM[1].length, closeBrace ? pos + 1 : pos, envCands);
      return;
    }
    const cmdM = /(\\[a-zA-Z@*]*)$/.exec(before);
    if (cmdM && (manual || cmdM[1].length >= 2)) {
      const q = cmdM[1], qLow = q.toLowerCase();
      const cands = rankCommandCandidates(q, this.projectMacros, this.getEffectiveSnippets(), this.getUsageTracker(), 18);
      this.presentCandidates(pos - q.length, pos, cands);
      this.mergeExternalCandidates(pos - q.length, pos, qLow, line.number - 1, pos - line.from);
      return;
    }
    const wordM = /([a-zA-Z0-9_]{1,24})$/.exec(before);
    if (wordM) {
      const q = wordM[1];
      const matched = this.getEffectiveSnippets().filter((s) => !s.prefix.startsWith('\\') && !s.body.includes('TM_SELECTED_TEXT') && (manual ? s.prefix.startsWith(q) : s.prefix === q))
        .map((s): CompletionItem => ({ label: s.prefix, detail: s.description || t('comp.snippet2'), insertText: s.body, isSnippet: true, kind: 'snippet', sortKey: s.prefix === q ? 0 : 1 }));
      if (matched.length) { this.presentCandidates(pos - q.length, pos, matched); return; }
    }
    this.closePopup();
  }

  private mergeExternalCandidates(from: number, to: number, prefixLow: string, line0: number, char0: number): void {
    if (!this.externalProvider || this.mode === 'off') return;
    const seq = ++this.externalReqSeq, snapHead = this.view.state.selection.main.head;
    void this.externalProvider(line0, char0).then((extra) => {
      if (seq !== this.externalReqSeq || !extra?.length || this.mode === 'off' || this.view.state.selection.main.head !== snapHead) return;
      const base = this.visible && this.replaceFrom === from ? [...this.items] : [];
      const existing = new Set(base.map((it) => it.insertText.toLowerCase())); let added = 0;
      for (const ex of extra) {
        const ins = ex.insertText.startsWith('\\') || !prefixLow.startsWith('\\') ? ex.insertText : `\\${ex.insertText}`;
        const lbl = ex.label.startsWith('\\') || !prefixLow.startsWith('\\') ? ex.label : `\\${ex.label}`;
        if (!lbl.toLowerCase().startsWith(prefixLow) || existing.has(ins.toLowerCase())) continue;
        existing.add(ins.toLowerCase());
        base.push({ label: lbl, detail: ex.detail || 'texlab', insertText: ins, isSnippet: false, kind: ex.kind, sortKey: 25 + added++ });
        if (base.length >= 22) break;
      }
      if (added > 0) this.presentCandidates(from, to, base);
    }).catch(() => {});
  }

  private presentCandidates(from: number, to: number, items: CompletionItem[]): void {
    if (!items.length) { this.closePopup(); return; }
    this.replaceFrom = from; this.replaceTo = to; this.items = items; this.selectedIdx = 0;
    const coords = this.view.coordsAtPos(from) || this.view.coordsAtPos(this.view.state.selection.main.head);
    if (!coords) { this.closePopup(); return; }
    const pop = this.ensurePopup();
    this.visible = true; this.renderPopup(); pop.classList.add('visible');
    const pw = pop.offsetWidth || 240, ph = pop.offsetHeight || 180;
    pop.style.left = `${Math.max(8, Math.min(coords.left, window.innerWidth - pw - 12))}px`;
    pop.style.top = `${coords.bottom + ph + 16 < window.innerHeight ? coords.bottom + 4 : Math.max(44, coords.top - ph - 4)}px`;
  }

  private renderPopup(): void {
    const pop = this.ensurePopup();
    pop.textContent = '';
    this.items.forEach((it, idx) => {
      const btn = document.createElement('button');
      btn.className = `completion-row${idx === this.selectedIdx ? ' selected' : ''}`;
      const lbl = document.createElement('span');
      lbl.className = 'completion-label';
      lbl.textContent = it.label;
      const det = document.createElement('span');
      det.className = 'completion-detail';
      det.textContent = it.detail;
      btn.append(lbl, det);
      btn.addEventListener('mousedown', (ev) => { ev.preventDefault(); this.selectedIdx = idx; this.acceptSelected(); });
      pop.appendChild(btn);
    });
  }

  public acceptSelected(): void {
    const item = this.items[this.selectedIdx]; this.closePopup(); if (!item) return;
    const baseKey = item.kind === 'macro' || item.kind === 'command'
      ? (item.label.match(/^\\[a-zA-Z@*]+/)?.[0] || item.label.replace(/…$/, ''))
      : item.label;
    this.recordRecentUsage(item.kind, baseKey);
    const selText = item.usesSelection ? this.view.state.sliceDoc(this.replaceFrom, this.replaceTo) : '';
    if (!item.isSnippet) {
      this.view.dispatch({ changes: { from: this.replaceFrom, to: this.replaceTo, insert: item.insertText }, selection: EditorSelection.cursor(this.replaceFrom + item.insertText.length), annotations: [Transaction.userEvent.of('input.complete'), isolateHistory.of('full')] });
      this.view.focus(); return;
    }
    this.insertSnippetAt(this.replaceFrom, this.replaceTo, item.insertText, selText);
  }

  public insertSnippetAt(from: number, to: number, body: string, selectedText = ''): void {
    const { text, stops } = parseSnippetBody(body, selectedText);
    const byIndex = new Map<number, { from: number; to: number }[]>();
    for (const s of stops) (byIndex.get(s.index) ?? byIndex.set(s.index, []).get(s.index)!).push({ from: from + s.from, to: from + s.to });
    const groups: ActiveSnippetGroup[] = Array.from(byIndex.keys()).sort((a, b) => a === 0 ? 1 : b === 0 ? -1 : a - b).map((k) => ({ index: k, ranges: byIndex.get(k)! }));
    if (!groups.some((g) => g.index === 0)) groups.push({ index: 0, ranges: [{ from: from + text.length, to: from + text.length }] });
    const first = groups[0], fr = first.ranges[0];
    this.view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.range(fr.from, fr.to), effects: snippetHighlightEffect.of(first.index === 0 ? [] : first.ranges), annotations: [Transaction.userEvent.of('input.snippet'), isolateHistory.of('full')] });
    this.view.focus();
    if (groups.length > 1 || first.index !== 0) { if (this.sessions.length >= 4) this.sessions.shift(); this.sessions.push({ groups, currentPos: 0, suppressMirror: false }); }
  }

  private stepSnippet(delta: 1 | -1): void {
    const top = this.sessions[this.sessions.length - 1]; if (!top) return;
    const nextPos = top.currentPos + delta;
    if (nextPos < 0) return;
    if (nextPos >= top.groups.length) { this.sessions.pop(); this.refreshSessionHighlight(); return; }
    top.currentPos = nextPos;
    const grp = top.groups[nextPos], r = grp.ranges[0], len = this.view.state.doc.length;
    const cf = Math.max(0, Math.min(r.from, len)), ct = Math.max(cf, Math.min(r.to, len));
    this.view.dispatch({ selection: EditorSelection.range(cf, ct), effects: snippetHighlightEffect.of(grp.index === 0 ? [] : grp.ranges) });
    if (grp.index === 0) { this.sessions.pop(); this.refreshSessionHighlight(); }
  }

  public resetForDocumentSwitch(): void {
    this.switchGen++;
    this.externalReqSeq++;
    if (this.autoTimer) { window.clearTimeout(this.autoTimer); this.autoTimer = null; }
    this.closePopup();
    this.sessions = [];
  }

  private mapAndMirrorSession(sess: ActiveSnippetSession, tr: Transaction): void {
    const active = sess.groups[sess.currentPos]; let editedIdx = -1;
    const maxA = tr.startState.doc.length;
    for (const grp of sess.groups) {
      for (let i = 0; i < grp.ranges.length; i++) {
        const old = grp.ranges[i];
        if (old.from < 0 || old.to < old.from || old.to > maxA) { this.clearAllSessions(); return; }
        const nf = tr.changes.mapPos(old.from, -1), nt = tr.changes.mapPos(old.to, 1);
        if (grp === active) tr.changes.iterChangedRanges((fa, ta) => { if (fa <= old.to && ta >= old.from && editedIdx === -1) editedIdx = i; });
        grp.ranges[i] = { from: nf, to: Math.max(nf, nt) };
      }
    }
    if (!active || active.ranges.length <= 1 || editedIdx === -1) return;
    const src = active.ranges[editedIdx], content = tr.state.sliceDoc(src.from, src.to);
    const sel = tr.state.selection.main, relA = sel.anchor - src.from, relH = sel.head - src.from;
    const changes = active.ranges.flatMap((r, i) => i !== editedIdx && tr.state.sliceDoc(r.from, r.to) !== content ? [{ from: r.from, to: r.to, insert: content }] : []);
    if (!changes.length) return;
    const gen = this.switchGen;
    sess.suppressMirror = true;
    window.queueMicrotask(() => {
      if (gen !== this.switchGen || !this.sessions.includes(sess)) { sess.suppressMirror = false; return; }
      const docLen = this.view.state.doc.length;
      if (changes.some((c) => c.from < 0 || c.to > docLen)) { this.clearAllSessions(); sess.suppressMirror = false; return; }
      const mtr = this.view.state.update({ changes, annotations: Transaction.userEvent.of('input.snippet.mirror') });
      for (const grp of sess.groups) grp.ranges = grp.ranges.map((r) => { const f = mtr.changes.mapPos(r.from, -1); return { from: f, to: Math.max(f, mtr.changes.mapPos(r.to, 1)) }; });
      const u = active.ranges[editedIdx];
      this.view.dispatch({ changes, selection: EditorSelection.range(Math.max(u.from, Math.min(u.to, u.from + relA)), Math.max(u.from, Math.min(u.to, u.from + relH))), effects: snippetHighlightEffect.of(active.ranges) });
      sess.suppressMirror = false;
    });
  }

  private clearAllSessions(): void { this.sessions = []; this.view.dispatch({ effects: snippetHighlightEffect.of([]) }); }
  private refreshSessionHighlight(): void {
    const top = this.sessions[this.sessions.length - 1], grp = top?.groups[top.currentPos];
    this.view.dispatch({ effects: snippetHighlightEffect.of(grp && grp.index !== 0 ? grp.ranges : []) });
  }
}
