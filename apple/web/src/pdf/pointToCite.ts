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

function commands(): RegExp {
  return /\\(?:[A-Za-z@]+|[^\n])/g;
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

      const keyArg = group(s, re.lastIndex);
      if (!keyArg) continue;

      const key = keyArg.value.trim();
      const body = group(s, keyArg.end);

      if (!key || !body) continue;

      re.lastIndex = body.end;

      const fields: string[] = [];
      let at = 0;

      while (fields.length < 5) {
        const arg = group(body.value, at);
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
  score: number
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

  return {
    key,
    kind,
    numberText,
    displayLabel,
    filePath,
    sourceLine,
    score
  };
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
  labels: Label[];
};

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
  let heading: { line: number; end: number } | undefined;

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

      heading = title ? { line, end: title.end } : undefined;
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
        candidate(key, auxMap.get(key), 'section', filePath, line, 90)
      );
    } else if (Math.abs(line - target) <= 1) {
      nearby.push(
        candidate(
          key,
          auxMap.get(key),
          'other',
          filePath,
          line,
          line === target ? 85 : 70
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

    hits = labels.map(l =>
      candidate(
        l.key,
        auxMap.get(l.key),
        scope.kind,
        filePath,
        l.line,
        score
      )
    );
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

export function buildCiteInsertion(opts: InsertionOptions): {
  insertText: string;
  commandUsed: 'bare' | 'eqref' | 'cref' | 'ref';
} {
  const { key, kind, textBeforeCursor: before } = opts;

  // Account for paired backslashes before the command. An unfinished
  // reference also qualifies when its closing brace has not yet been typed.
  const open = /(?:^|[^\\])(?:\\\\)*\\(?:eq|page|auto|c|C|name|v)?ref\*?\s*\{([^{}]*)$/.exec(before);

  if (open) {
    const prev = open[1]!.trim();

    return {
      insertText: prev && !prev.endsWith(',') ? ', ' + key : key,
      commandUsed: 'bare'
    };
  }

  const commandUsed = kind === 'equation'
    ? 'eqref'
    : opts.hasCleveref ? 'cref' : 'ref';

  const space = /[A-Za-z0-9.,;:!?)]$/.test(before) ? ' ' : '';

  return {
    insertText: space + '\\' + commandUsed + '{' + key + '}',
    commandUsed
  };
}
