export type CiteTargetKind =
  | 'equation'
  | 'theorem'
  | 'figure'
  | 'table'
  | 'section'
  | 'other';

export interface AuxLabelRecord {
  key: string;
  numberText: string;
  pageText: string;
  titleText: string;
  hyperAnchor: string;
  kind: CiteTargetKind;
}

export interface CiteCandidate {
  key: string;
  kind: CiteTargetKind;
  numberText: string;
  displayLabel: string;
  sourceLine: number;
  filePath: string;
  score: number;
  previewText?: string;
}

export function sanitizePreviewSnippet(raw: string, maxLen = 56): string {
  if (!raw) return '';
  let s = raw
    .replace(/\0/g, ' ')
    .replace(/\\label\s*\{[^{}]*\}/g, ' ')
    .replace(/\\(?:nonumber|notag)(?![A-Za-z@])/g, ' ')
    .replace(/\\\\\*?(?:\s*\[[^\]]*\])?/g, ' ')
    .replace(/\s*&\s*=\s*/g, ' = ')
    .replace(/\s*&\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, Math.max(1, maxLen - 1)).trimEnd();
  if (cut.endsWith('\\')) cut = cut.slice(0, -1).trimEnd();
  return cut ? `${cut}…` : '';
}

type Group = {
  value: string;
  end: number;
};

function skipSpace(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  return i;
}

// Control symbols such as \{ consume their following character.
// Braces inside an optional argument protect literal closing brackets.
function group(s: string, pos: number, open = '{'): Group | undefined {
  const start = skipSpace(s, pos);

  if (s[start] !== open) return;

  let depth = 0;

  for (let i = start + 1; i < s.length; i++) {
    const c = s[i];

    if (c === '\\') {
      i++;
      continue;
    }

    if (depth === 0 && c === (open === '{' ? '}' : ']')) {
      return {
        value: s.slice(start + 1, i),
        end: i + 1
      };
    }

    if (c === '{') depth++;
    if (c === '}' && depth > 0) depth--;
  }

  return;
}

// Bounded brace-group parser for .aux records so malformed/unterminated groups
// recover cleanly in linear time instead of scanning to EOF quadratically.
function groupAux(s: string, pos: number, maxSpan = 8192, maxDepth = 32): Group | undefined {
  const start = skipSpace(s, pos);
  if (s[start] !== '{') return;

  let depth = 0;
  const limit = Math.min(s.length, start + 1 + maxSpan);

  for (let i = start + 1; i < limit; i++) {
    const c = s[i];
    if (c === '\\') {
      // A fresh \newlabel at the start of a line indicates an unterminated previous record.
      if (s.startsWith('\\newlabel', i) && (i === start + 1 || s[i - 1] === '\n')) {
        return;
      }
      i++;
      continue;
    }
    if (depth === 0 && c === '}') {
      return { value: s.slice(start + 1, i), end: i + 1 };
    }
    if (c === '{') {
      depth++;
      if (depth > maxDepth) return;
    } else if (c === '}' && depth > 0) {
      depth--;
    }
  }
  return;
}

// Consume escaped percent signs and paired backslashes as TeX control
// symbols. Retain physical line numbers across comments and literal blocks.
function visibleText(input: string): string {
  const s = input.replace(/\r\n?/g, '\n');
  const re = /%|\\(?:[A-Za-z@]+|[^\n])/g;

  let out = '';
  let from = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(s))) {
    const token = m[0];
    let end: number;

    if (token === '%') {
      const nl = s.indexOf('\n', re.lastIndex);
      end = nl < 0 ? s.length : nl;
    } else if (token === '\\verb') {
      const at = re.lastIndex + Number(s[re.lastIndex] === '*');
      const sep = s[at];

      if (!sep || sep === '\n') continue;

      const nl = s.indexOf('\n', at + 1);
      const close = s.indexOf(sep, at + 1);

      end = close >= 0 && (nl < 0 || close < nl)
        ? close + 1
        : nl < 0 ? s.length : nl;
    } else if (token === '\\begin') {
      const env = group(s, re.lastIndex)?.value.trim();

      if (!env || !/^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/.test(env)) {
        continue;
      }

      const close = /\\end\s*\{([^{}]+)\}/g;
      close.lastIndex = re.lastIndex;

      let match: RegExpExecArray | null;

      while ((match = close.exec(s)) && match[1]!.trim() !== env) {
        // Ignore unrelated environment endings inside literal content.
      }

      end = match ? close.lastIndex : s.length;
    } else {
      continue;
    }

    out += s.slice(from, m.index);

    if (token !== '%') {
      out += s.slice(m.index, end).replace(/[^\n]+/g, '\0');
    }

    from = re.lastIndex = end;
  }

  return out + s.slice(from);
}

// Remove presentation wrappers while preserving unrecognized TeX content.
function plain(value: string): string {
  let s = value
    .replace(/\\(?:relax|protect)(?![A-Za-z@])\s*/g, '')
    .trim();

  while (s.startsWith('{')) {
    const outer = group(s, 0);

    if (!outer || outer.end !== s.length) break;

    s = outer.value.trim();
  }

  const re = /\\(?:textit|textbf|textrm|textsf|texttt|textnormal|emph|mathrm|mathbf|mbox)(?![A-Za-z@])/g;

  let out = '';
  let from = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(s))) {
    const arg = group(s, re.lastIndex);
    if (!arg) continue;

    out += s.slice(from, m.index) + plain(arg.value);
    from = re.lastIndex = arg.end;
  }

  return (out + s.slice(from)).trim();
}

const math = new Set([
  'equation',
  'align',
  'gather',
  'multline',
  'flalign',
  'alignat',
  'eqnarray',
  'subequations'
]);

const multi = new Set([
  'align',
  'gather',
  'flalign',
  'alignat',
  'eqnarray'
]);

const theorems = new Set([
  'theorem', 'lemma', 'corollary', 'proposition', 'definition',
  'assumption', 'claim', 'conjecture', 'example', 'remark',
  'axiom', 'fact', 'observation', 'condition', 'hypothesis',
  'thm', 'lem', 'prop', 'cor', 'def', 'defn'
]);

const headings = new Set([
  'section',
  'subsection',
  'subsubsection',
  'chapter',
  'appendix',
  'paragraph',
  'subparagraph'
]);

function envKind(name: string): CiteTargetKind {
  if (math.has(name)) return 'equation';
  if (theorems.has(name)) return 'theorem';
  if (name === 'figure' || name === 'subfigure') return 'figure';
  if (name === 'table' || name === 'subtable') return 'table';
  if (headings.has(name)) return 'section';

  return 'other';
}

function hintKind(name: string): CiteTargetKind {
  const prefix = name
    .trim()
    .toLowerCase()
    .split(/[.:]/, 1)[0]!
    .replace(/\*$/, '');

  switch (prefix) {
    case 'eq':
    case 'ams':
      return 'equation';

    case 'fig':
      return 'figure';

    case 'tab':
      return 'table';

    case 'sec':
      return 'section';

    default:
      return envKind(prefix);
  }
}

function commands(): RegExp {
  return /\\(?:[A-Za-z@]+|[^\n])/g;
}

export function parseAuxLabels(
  auxTexts: string[]
): Map<string, AuxLabelRecord> {
  const labels = new Map<string, AuxLabelRecord>();
  const hints = new Map<string, CiteTargetKind>();

  for (const input of auxTexts) {
    const s = visibleText(input);
    const re = commands();

    let m: RegExpExecArray | null;

    while ((m = re.exec(s))) {
      if (m[0] !== '\\newlabel') continue;

      const keyArg = groupAux(s, re.lastIndex, 512, 8);
      if (!keyArg) continue;

      const key = keyArg.value.trim();
      const body = groupAux(s, keyArg.end, 8192, 32);

      if (!key || !body) continue;

      re.lastIndex = body.end;

      const fields: string[] = [];
      let at = 0;

      while (fields.length < 5) {
        const arg = groupAux(body.value, at, 4096, 24);
        if (!arg) break;

        fields.push(arg.value);
        at = arg.end;
      }

      const numberText = plain(fields[0] ?? '');

      if (key.endsWith('@cref')) {
        const hint = /^\[([^\]]+)\]/.exec(numberText);
        const kind = hintKind(hint?.[1] ?? '');

        if (kind !== 'other') {
          hints.set(key.slice(0, -5), kind);
        }

        continue;
      }

      if (fields.length < 2) continue;

      const hyperAnchor = (fields[3] ?? '').trim();
      const kind = hintKind(hyperAnchor);

      labels.set(key, {
        key,
        numberText,
        pageText: plain(fields[1]!),
        titleText: plain(fields[2] ?? ''),
        hyperAnchor,
        kind: kind === 'other' ? hintKind(key) : kind
      });
    }
  }

  // Apply hints only after all files have been processed. A cleveref
  // shadow record may precede its primary record or live in another .aux.
  for (const [key, kind] of hints) {
    const label = labels.get(key);
    if (label) label.kind = kind;
  }

  return labels;
}

const titles: Record<CiteTargetKind, string> = {
  equation: '',
  theorem: 'Theorem',
  figure: 'Figure',
  table: 'Table',
  section: 'Section',
  other: ''
};

function candidate(
  key: string,
  record: AuxLabelRecord | undefined,
  fallback: CiteTargetKind,
  filePath: string,
  sourceLine: number,
  score: number,
  previewText?: string
): CiteCandidate {
  const kind = record && record.kind !== 'other'
    ? record.kind
    : fallback !== 'other' ? fallback : hintKind(key);

  const numberText = record?.numberText ?? '';

  const displayLabel = !numberText
    ? key
    : kind === 'equation'
      ? '(' + numberText + ')'
      : titles[kind]
        ? titles[kind] + ' ' + numberText
        : numberText;

  const cleanedPreview = sanitizePreviewSnippet(previewText || record?.titleText || '');

  const out: CiteCandidate = {
    key,
    kind,
    numberText,
    displayLabel,
    filePath,
    sourceLine,
    score
  };
  if (cleanedPreview) out.previewText = cleanedPreview;
  return out;
}

function normalizeDest(name: string): string {
  let s = name.trim().replace(/^#/, '');

  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep literal percent signs in destinations with invalid URL escapes.
  }

  return s.trim().normalize('NFC').toLowerCase();
}

export function resolveLabelsByDestName(
  destName: string,
  auxMap: Map<string, AuxLabelRecord>
): CiteCandidate[] {
  const dest = normalizeDest(destName);
  if (!dest) return [];

  const records = [...auxMap.values()];
  const exact = records.filter(r => r.hyperAnchor === destName);

  const hits = exact.length
    ? exact
    : records.filter(r => normalizeDest(r.hyperAnchor) === dest);

  // Destination-only matches have no source position until SyncTeX resolves
  // one. Zero is reserved for that unknown 1-based line number.
  return hits.map(r =>
    candidate(r.key, r, r.kind, '', 0, exact.length ? 100 : 90)
  );
}

type SourceOptions = {
  sourceText: string;
  filePath: string;
  lineNumber: number;
  auxMap: Map<string, AuxLabelRecord>;
  customTheoremEnvs?: string[];
};

type Label = {
  key: string;
  line: number;
  row: number;
};

type Scope = {
  kind: CiteTargetKind;
  start: number;
  end: number;
  multi: boolean;
  depth: number;
  row: number;
  firstRow: number;
  lastRow: number;
  optTitle?: string;
  labels: Label[];
};

function stripEnvWrappers(line: string): string {
  return line
    .replace(/\\begin\s*\{[^{}]*\}(?:\s*\[[^\]]*\])?/g, ' ')
    .replace(/\\end\s*\{[^{}]*\}/g, ' ')
    .trim();
}

function extractScopePreview(
  lines: string[],
  labelLine: number,
  scope: Scope,
  record: AuxLabelRecord | undefined
): string {
  const lo = Math.max(1, scope.start);
  const hi = Math.min(lines.length, Math.max(scope.start, scope.end));

  if (scope.kind === 'equation') {
    const probes = [labelLine, labelLine - 1, labelLine + 1];
    for (const ln of probes) {
      if (ln < lo || ln > hi) continue;
      const body = sanitizePreviewSnippet(stripEnvWrappers(lines[ln - 1] ?? ''));
      if (body) return body;
    }
    for (let ln = lo; ln <= hi; ln++) {
      const body = sanitizePreviewSnippet(stripEnvWrappers(lines[ln - 1] ?? ''));
      if (body) return body;
    }
    return sanitizePreviewSnippet(record?.titleText ?? '');
  }

  if (scope.kind === 'figure' || scope.kind === 'table') {
    const block = lines.slice(lo - 1, hi).join('\n');
    const capRe = /\\caption(?![A-Za-z@])/g;
    const cm = capRe.exec(block);
    if (cm) {
      let at = skipSpace(block, capRe.lastIndex);
      if (block[at] === '*') at++;
      const short = group(block, at, '[');
      const full = group(block, short?.end ?? at);
      const cap = sanitizePreviewSnippet(plain(full?.value ?? short?.value ?? ''));
      if (cap) return cap;
    }
    return sanitizePreviewSnippet(record?.titleText ?? '');
  }

  if (scope.kind === 'theorem') {
    if (scope.optTitle) {
      const t = sanitizePreviewSnippet(plain(scope.optTitle));
      if (t) return t;
    }
    if (record?.titleText) {
      const t = sanitizePreviewSnippet(record.titleText);
      if (t) return t;
    }
    for (let ln = lo; ln <= hi; ln++) {
      const cleaned = sanitizePreviewSnippet(plain(stripEnvWrappers(lines[ln - 1] ?? '')));
      if (cleaned) return cleaned;
    }
  }

  return sanitizePreviewSnippet(record?.titleText ?? stripEnvWrappers(lines[labelLine - 1] ?? ''));
}

type Frame = {
  name: string;
  scope?: Scope;
};

export function resolveLabelsAtSourceLine(
  opts: SourceOptions
): CiteCandidate[] {
  const { lineNumber: target, auxMap, filePath } = opts;

  const s = visibleText(opts.sourceText);
  const lines = s.split('\n');

  if (
    !Number.isInteger(target) ||
    target < 1 ||
    target > lines.length
  ) {
    return [];
  }

  if (lines[target - 1]!.trim() === '\0') return [];

  const custom = new Set(
    opts.customTheoremEnvs?.map(n => n.replace(/\*$/, ''))
  );

  const stack: Frame[] = [];
  const nearby: CiteCandidate[] = [];

  let enclosing: Scope | undefined;
  let heading: { line: number; end: number; titleText: string } | undefined;

  const tokens = /\\(?:[A-Za-z@]+|[^\n])|[{}]/g;

  let line = 1;
  let start = 0;
  let depth = 0;
  let m: RegExpExecArray | null;

  while ((m = tokens.exec(s))) {
    // Move monotonically through physical lines, including any skipped
    // multiline command arguments.
    while (
      line < lines.length &&
      start + lines[line - 1]!.length < m.index
    ) {
      start += lines[line - 1]!.length + 1;
      line++;
    }

    const token = m[0];

    if (token === '{') {
      depth++;
      continue;
    }

    if (token === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }

    if (token === '\\begin' || token === '\\end') {
      const arg = group(s, tokens.lastIndex);
      if (!arg) continue;

      tokens.lastIndex = arg.end;

      const name = arg.value.trim();

      if (token === '\\begin') {
        const base = name.replace(/\*$/, '');
        const kind = custom.has(base) ? 'theorem' : envKind(base);

        const frame: Frame = { name };

        if (kind !== 'other' && kind !== 'section') {
          const optArg = kind === 'theorem' ? group(s, arg.end, '[') : undefined;
          frame.scope = {
            kind,
            start: line,
            end: line,
            depth,
            multi: multi.has(base),
            row: 0,
            firstRow: 0,
            lastRow: 0,
            labels: []
          };
          if (optArg?.value.trim()) frame.scope.optTitle = optArg.value.trim();
        }

        // Retain unnumbered environments as nesting barriers for row breaks.
        stack.push(frame);
      } else if (stack.at(-1)?.name === name) {
        const scope = stack.pop()!.scope;

        // Matching scopes close from the inside out. The first labeled
        // scope covering the target is consequently the tightest one.
        if (
          scope &&
          scope.start <= target &&
          target <= line &&
          scope.labels.length &&
          !enclosing
        ) {
          scope.end = line;
          enclosing = scope;
        }
      }

      continue;
    }

    if (token === '\\\\') {
      const scope = stack.at(-1)?.scope;

      // A matrix, cases, array, aligned or any other nested environment
      // occupies the top frame and therefore shields its own row breaks.
      if (!scope?.multi || depth !== scope.depth) continue;

      scope.row++;

      if (line < target) {
        scope.firstRow = scope.lastRow = scope.row;
      } else if (line === target) {
        const current = lines[line - 1]!;
        const suffix = current.slice(tokens.lastIndex - start);

        // A physical source line can contain several logical equations.
        // A trailing \\ or \\[2pt] alone still belongs to the preceding row.
        if (suffix.replace(/^\*?\s*(?:\[[^\]]*\])?\s*/, '')) {
          if (!current.slice(0, m.index - start).trim()) {
            scope.firstRow = scope.row;
          }

          scope.lastRow = scope.row;
        }
      }

      continue;
    }

    if (headings.has(token.slice(1))) {
      let at = skipSpace(s, tokens.lastIndex);

      if (s[at] === '*') at++;

      const short = group(s, at, '[');
      const title = group(s, short?.end ?? at);

      heading = title ? { line, end: title.end, titleText: plain(title.value) } : undefined;
      continue;
    }

    if (token !== '\\label') continue;

    const arg = group(s, tokens.lastIndex);
    if (!arg) continue;

    tokens.lastIndex = arg.end;

    const key = arg.value.trim();
    if (!key) continue;

    // Assign each label to its nearest recognized owner. A theorem's
    // nested equation therefore cannot become the theorem's primary label.
    let owner: Scope | undefined;

    for (let j = stack.length - 1; j >= 0 && !owner; j--) {
      owner = stack[j]!.scope;
    }

    if (owner) {
      owner.labels.push({
        key,
        line,
        row: owner.row
      });

      continue;
    }

    const attached = heading &&
      heading.line >= target - 2 &&
      heading.line <= target + 3 &&
      line <= target + 3 &&
      (
        m.index < heading.end ||
        !s.slice(heading.end, m.index).trim()
      );

    if (attached) {
      nearby.push(
        candidate(key, auxMap.get(key), 'section', filePath, line, 90, heading?.titleText)
      );
    } else if (Math.abs(line - target) <= 1) {
      nearby.push(
        candidate(
          key,
          auxMap.get(key),
          'other',
          filePath,
          line,
          line === target ? 85 : 70,
          sanitizePreviewSnippet(plain(stripEnvWrappers(lines[line - 1] ?? '')))
        )
      );
    }
  }

  let hits = nearby;

  if (enclosing) {
    const scope = enclosing;
    let labels = scope.labels;
    let score = 100;

    if (scope.multi) {
      if (target === scope.start || target === scope.end) {
        // A boundary provides no evidence for one particular equation.
        score = 90;
      } else {
        const same = labels.filter(
          l => l.row >= scope.firstRow && l.row <= scope.lastRow
        );

        if (same.length) {
          labels = same;
        } else {
          // Preserve all siblings when the clicked row has no label.
          score = 80;
        }
      }
    }

    hits = labels.map(l => {
      const rec = auxMap.get(l.key);
      return candidate(
        l.key,
        rec,
        scope.kind,
        filePath,
        l.line,
        score,
        extractScopePreview(lines, l.line, scope, rec)
      );
    });
  }

  hits.sort((a, b) =>
    b.score - a.score ||
    Math.abs(a.sourceLine - target) - Math.abs(b.sourceLine - target) ||
    a.sourceLine - b.sourceLine
  );

  const seen = new Set<string>();

  return hits.filter(hit => {
    if (seen.has(hit.key)) return false;

    seen.add(hit.key);
    return true;
  });
}

export function detectDocumentUsesCleveref(
  preambleOrText: string
): boolean {
  const s = visibleText(
    preambleOrText.split(/\r\n?|\n/, 400).join('\n')
  );

  const re = commands();
  let m: RegExpExecArray | null;

  while ((m = re.exec(s))) {
    if (
      m[0] === '\\begin' &&
      group(s, re.lastIndex)?.value.trim() === 'document'
    ) {
      break;
    }

    if (m[0] !== '\\usepackage') continue;

    const options = group(s, re.lastIndex, '[');
    const list = group(s, options?.end ?? re.lastIndex);

    if (list?.value.split(',').some(pkg => pkg.trim() === 'cleveref')) {
      return true;
    }

    if (list) re.lastIndex = list.end;
  }

  return false;
}

type InsertionOptions = {
  key: string;
  kind: CiteTargetKind;
  hasCleveref?: boolean;
  textBeforeCursor: string;
  textAfterCursor: string;
};

export interface CiteInsertionResult {
  insertText: string;
  commandUsed: 'bare' | 'eqref' | 'cref' | 'ref' | 'cite' | 'duplicate';
  replaceBefore: number;
  replaceAfter: number;
  duplicate: boolean;
  merged: boolean;
  displayText: string;
  cursorOffset?: number;
}

const MULTI_CITE_CMDS = new Set([
  'cite', 'citep', 'citet', 'citealt', 'citealp', 'citeauthor', 'citeyear', 'citeyearpar',
  'autocite', 'parencite', 'textcite', 'footcite', 'smartcite', 'supercite', 'nocite',
  'fullcite', 'footfullcite',
  'Cite', 'Citep', 'Citet', 'Autocite', 'Parencite', 'Textcite', 'Footcite', 'Smartcite',
]);

const MULTI_REF_CMDS = new Set([
  'cref', 'Cref', 'cpageref', 'Cpageref', 'labelcref', 'labelcpageref',
]);

const SINGLE_REF_CMDS = new Set([
  'eqref', 'ref', 'pageref', 'autoref', 'nameref', 'vref', 'vpageref',
]);

function parseCommaKeyList(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function findSameArgCloseBrace(after: string): number {
  for (let i = 0; i < after.length; i++) {
    const ch = after[i]!;
    if (ch === '}') return i;
    if (ch === '{' || ch === '\n' || ch === '\r') return -1;
  }
  return -1;
}

function collectPrecedingSingleRefChainKeys(before: string): string[] {
  const keys: string[] = [];
  let slice = before;
  const tailRe = /(?:^|[^\\])(?:\\\\)*\\([A-Za-z]+)\*?\s*\{([^{}]*)\}$/;
  while (slice.length > 0) {
    const m = tailRe.exec(slice);
    if (!m) break;
    const cmd = m[1]!;
    if (!SINGLE_REF_CMDS.has(cmd)) break;
    for (const k of parseCommaKeyList(m[2] ?? '')) keys.push(k);
    const cmdStart = slice.indexOf('\\' + cmd, m.index);
    if (cmdStart <= 0) break;
    const prefix = slice.slice(0, cmdStart);
    const sepMatch = /(?:\s*,\s*|\s+(?:and|&)\s+)$/i.exec(prefix);
    if (!sepMatch) break;
    slice = prefix.slice(0, prefix.length - sepMatch[0].length);
  }
  return keys;
}

function chooseSinglePairCommand(
  prevCmd: string,
  kind: CiteTargetKind,
  hasCleveref?: boolean
): 'eqref' | 'cref' | 'ref' {
  if (kind === 'equation') return 'eqref';
  if (prevCmd === 'eqref' && kind === 'other') return 'eqref';
  if (hasCleveref) return 'cref';
  return 'ref';
}

export function buildCiteInsertion(opts: InsertionOptions): CiteInsertionResult {
  const { key, kind, textBeforeCursor: before, textAfterCursor: after = '' } = opts;

  // 1. Cursor INSIDE an open citation/reference command: \cite{a|}, \citep{a|, b}, \cref{a|}, \eqref{a|}
  const open = /(?:^|[^\\])(?:\\\\)*\\([A-Za-z]+)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^{}]*)$/.exec(before);
  if (open) {
    const cmd = open[1]!;
    const insideBefore = open[2] ?? '';
    const isMultiCite = MULTI_CITE_CMDS.has(cmd);
    const isMultiRef = MULTI_REF_CMDS.has(cmd);
    const isSingleRef = SINGLE_REF_CMDS.has(cmd);

    if (isMultiCite || isMultiRef || isSingleRef) {
      const closeIdx = findSameArgCloseBrace(after);
      const insideAfter = closeIdx >= 0 ? after.slice(0, closeIdx) : '';
      const fullInside = insideBefore + insideAfter;
      const existing = parseCommaKeyList(fullInside);

      // Single-label commands (\eqref, \ref, etc.): keep paired `\eqref{a}, \eqref{b}` when non-empty
      if (isSingleRef) {
        if (existing.length === 0) {
          return {
            insertText: key,
            commandUsed: 'bare',
            replaceBefore: 0,
            replaceAfter: 0,
            duplicate: false,
            merged: false,
            displayText: `\\${cmd}{${key}}`,
          };
        }
        const cmdIdx = before.indexOf('\\' + cmd, open.index);
        const priorPrefix = cmdIdx > 0 ? before.slice(0, cmdIdx).replace(/(?:\s*,\s*|\s+(?:and|&)\s+)$/i, '') : '';
        const chainKeys = [...existing, ...(priorPrefix.length < cmdIdx ? collectPrecedingSingleRefChainKeys(priorPrefix) : [])];
        if (chainKeys.includes(key)) {
          return {
            insertText: '',
            commandUsed: 'duplicate',
            replaceBefore: 0,
            replaceAfter: 0,
            duplicate: true,
            merged: false,
            displayText: `\\${cmd}{${key}}`,
          };
        }
        const pairCmd = chooseSinglePairCommand(cmd, kind, opts.hasCleveref);
        const replaceAfter = closeIdx >= 0 ? closeIdx + 1 : 0;
        const insertText = `${insideAfter}}, \\${pairCmd}{${key}}`;
        return {
          insertText,
          commandUsed: pairCmd,
          replaceBefore: 0,
          replaceAfter,
          duplicate: false,
          merged: true,
          displayText: `\\${pairCmd}{${key}}`,
        };
      }

      // Multi-key commands (\cite, \citep, \cref, ...)
      if (existing.includes(key)) {
        return {
          insertText: '',
          commandUsed: 'duplicate',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: true,
          merged: false,
          displayText: `\\${cmd}{${existing.join(isMultiRef ? ',' : ', ')}}`,
        };
      }

      const sep = isMultiRef ? ',' : (/,[^\s]/.test(fullInside) ? ',' : ', ');

      if (existing.length === 0) {
        return {
          insertText: key,
          commandUsed: 'bare',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: false,
          merged: false,
          displayText: `\\${cmd}{${key}}`,
        };
      }

      const mergedDisplay = `\\${cmd}{${[...existing, key].join(sep)}}`;

      // Cursor before first existing key: \cite{|a} -> \cite{b, |a}
      if (!insideBefore.trim() && insideAfter.trim()) {
        return {
          insertText: key + sep,
          commandUsed: 'bare',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: false,
          merged: true,
          displayText: mergedDisplay,
        };
      }

      // Cursor after trailing comma: \cite{a, |} or \cite{a,|b}
      if (/,\s*$/.test(insideBefore)) {
        const leadingSpace = !isMultiRef && insideBefore.endsWith(',') ? ' ' : '';
        const trailingSep = insideAfter.trim() ? sep : '';
        return {
          insertText: leadingSpace + key + trailingSep,
          commandUsed: 'bare',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: false,
          merged: true,
          displayText: mergedDisplay,
        };
      }

      // Cursor in the middle of a key token: \cite{smi|th2024} -> advance past token tail so key stays intact
      const midKeyBefore = /[A-Za-z0-9:._-]$/.test(insideBefore);
      const midKeyAfterMatch = /^[A-Za-z0-9:._-]+/.exec(insideAfter);
      if (midKeyBefore && midKeyAfterMatch) {
        const tail = midKeyAfterMatch[0];
        return {
          insertText: tail + sep + key,
          commandUsed: 'bare',
          replaceBefore: 0,
          replaceAfter: tail.length,
          duplicate: false,
          merged: true,
          displayText: mergedDisplay,
        };
      }

      return {
        insertText: sep + key,
        commandUsed: 'bare',
        replaceBefore: 0,
        replaceAfter: 0,
        duplicate: false,
        merged: true,
        displayText: mergedDisplay,
      };
    }
  }

  // 2. Cursor IMMEDIATELY ADJACENT to a closed command: \cite{a}|, \citep{a}|, \cref{a}|, \eqref{a}|
  const closed = /(?:^|[^\\])(?:\\\\)*\\([A-Za-z]+)\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^{}]*)\}$/.exec(before);
  if (closed) {
    const cmd = closed[1]!;
    const inside = closed[2] ?? '';
    const isMultiCite = MULTI_CITE_CMDS.has(cmd);
    const isMultiRef = MULTI_REF_CMDS.has(cmd);
    const isSingleRef = SINGLE_REF_CMDS.has(cmd);

    if (isMultiCite || isMultiRef) {
      const existing = parseCommaKeyList(inside);
      const sep = isMultiRef ? ',' : (/,[^\s]/.test(inside) ? ',' : ', ');

      if (existing.includes(key)) {
        return {
          insertText: '',
          commandUsed: 'duplicate',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: true,
          merged: false,
          displayText: `\\${cmd}{${existing.join(sep)}}`,
        };
      }

      const trailingWs = inside.length - inside.trimEnd().length;
      const replaceBefore = 1 + trailingWs;
      const trimmedInside = inside.trimEnd();
      const prefix = existing.length === 0
        ? ''
        : trimmedInside.endsWith(',')
          ? (isMultiRef ? '' : ' ')
          : sep;

      return {
        insertText: `${prefix}${key}}`,
        commandUsed: isMultiRef ? 'cref' : 'cite',
        replaceBefore,
        replaceAfter: 0,
        duplicate: false,
        merged: true,
        displayText: `\\${cmd}{${[...existing, key].join(sep)}}`,
      };
    }

    if (isSingleRef) {
      const chainKeys = collectPrecedingSingleRefChainKeys(before);
      if (chainKeys.includes(key)) {
        return {
          insertText: '',
          commandUsed: 'duplicate',
          replaceBefore: 0,
          replaceAfter: 0,
          duplicate: true,
          merged: false,
          displayText: `\\${cmd}{${key}}`,
        };
      }
      const pairCmd = chooseSinglePairCommand(cmd, kind, opts.hasCleveref);
      return {
        insertText: `, \\${pairCmd}{${key}}`,
        commandUsed: pairCmd,
        replaceBefore: 0,
        replaceAfter: 0,
        duplicate: false,
        merged: true,
        displayText: `\\${pairCmd}{${key}}`,
      };
    }
  }

  // 3. Default standalone insertion
  const commandUsed = kind === 'equation'
    ? 'eqref'
    : opts.hasCleveref ? 'cref' : 'ref';

  const space = /[A-Za-z0-9.,;:!?)]$/.test(before) ? ' ' : '';
  const token = `\\${commandUsed}{${key}}`;

  return {
    insertText: space + token,
    commandUsed,
    replaceBefore: 0,
    replaceAfter: 0,
    duplicate: false,
    merged: false,
    displayText: token,
  };
}

export function applyCiteInsertionToText(
  text: string,
  cursorPos: number,
  ins: CiteInsertionResult
): { text: string; cursorPos: number } {
  const safeCursor = Math.max(0, Math.min(text.length, Math.trunc(cursorPos)));
  if (ins.duplicate) {
    return { text, cursorPos: safeCursor };
  }
  const from = Math.max(0, safeCursor - Math.max(0, ins.replaceBefore));
  const to = Math.min(text.length, safeCursor + Math.max(0, ins.replaceAfter));
  const nextText = text.slice(0, from) + ins.insertText + text.slice(to);
  const nextCursor = from + (ins.cursorOffset ?? ins.insertText.length);
  return { text: nextText, cursorPos: nextCursor };
}
