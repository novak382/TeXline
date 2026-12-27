/** Source coordinates are UTF-16 offsets, relative to the original selection. */
export const FORMULA_ENVS = ['pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'matrix', 'cases', 'aligned', 'align', 'align*'] as const;
export type FormulaEnvKind = typeof FORMULA_ENVS[number];
export interface FormulaGrid { env: FormulaEnvKind; rows: string[][] }
export interface FormulaChange { from: number; to: number; insert: string }
export interface FormulaPlan { latex: string; preview: string; changes: FormulaChange[] }

interface Cell { from: number; to: number }
interface Row { cells: Cell[]; start: number; end: number; visiblePrefix?: string }
interface Source {
  raw: string;
  env: FormulaEnvKind;
  begin: number;
  end: number;
  rows: Row[];
  marks: Cell[];
  annotated: boolean;
  option: boolean;
}

// Keep the public parse → build pair lossless, including when callers edit rows
// in place. Neither a closed workbench nor a discarded parse retains its source.
const originals = new WeakMap<string[][], Source>();

// TeX drops comments before looking ahead for an optional argument. Keep
// these tokens outside the first editable cell, even across several lines.
function afterTrivia(raw: string, at: number, end: number): number {
  while (at < end) {
    if (/\s/.test(raw[at])) at++;
    else if (raw[at] === '%') {
      const next = raw.indexOf('\n', at);
      if (next < 0) return end;
      at = next + 1;
    } else break;
  }
  return at;
}

// amsmath's row lookahead does not consume an ordinary space. In particular
// "\\ [0,1]" starts a visible interval, whereas "\\%...\n [2pt]" is a skip.
function rowArg(raw: string, at: number, end: number) {
  return raw[at] === '%' ? afterTrivia(raw, at, end) : at;
}

// Labels and tags are immutable, including nested formatting commands.
function markEnd(raw: string, at: number, stop: number) {
  let depth = 0;
  if (raw[at] !== '{') return -1;
  for (; at < stop; at++) {
    if (raw[at] === '\\') at++;
    else if (raw[at] === '%') return -1;
    else if (raw[at] === '{') {
      if (++depth > 80) return -1;
    } else if (raw[at] === '}' && !--depth) return at + 1;
  }
  return -1;
}

function scan(raw: string): Source | null {
  if (raw.length > 196608 || raw.includes('\0') || raw.includes('^^')) return null;
  const open = /\\begin\{(pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|aligned|align\*?)\}/.exec(raw);
  if (!open) return null;
  const prefixLine = raw.slice(raw.lastIndexOf('\n', open.index) + 1, open.index).replace(/\\./g, '');
  if (prefixLine.includes('%') || prefixLine.endsWith('\\')) return null;
  const env = open[1] as FormulaEnvKind;
  const begin = open.index + '\\begin{'.length;
  let i = open.index + open[0].length;
  const end = raw.indexOf('\\end{' + env + '}', i);
  if (end < 0 || /\\begin\{(?:pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|aligned|align\*?)\}/.test(raw.slice(end))) return null;
  const positionAt = env === 'aligned' ? afterTrivia(raw, i, end) : i;
  const position = env === 'aligned' && raw[positionAt] === '[';
  if (position) {
    if (!/^\[[tbc]\]$/.test(raw.slice(positionAt, positionAt + 3))) return null;
    i = positionAt + 3;
  }
  const marks: Cell[] = [];
  const rows: Row[] = [];
  let visiblePrefix: string | undefined;
  let cells: Cell[] = [];
  let rowStart = i, from = -1, to = -1, prefix = -1;
  let depth = 0, width = 0, annotated = false, suffix = false, option = !!position;
  const flush = (at: number) => {
    if (from < 0) from = to = prefix >= 0 ? prefix : at;
    cells.push({ from, to });
    width = Math.max(width, cells.length);
    from = to = prefix = -1;
    suffix = false;
  };
  const meta = (at: number) => {
    annotated = true;
    if (from >= 0) suffix = true;
    else if (prefix < 0) prefix = at;
  };
  const control = /\\([A-Za-z@]+|[^\r\n])/y;
  const space = /\[(?:[^\[\]%{}\\]|\\[a-zA-Z]+)*\]/y;
  const literalSize = /\[[ \t]*[+-]?(?:\d+\.?\d*|\.\d+)(?:bp|cm|mm|in|pt|pc|dd|cc|sp|em|ex)[ \t]*\](?=[ \t]+[^\s%&])/y;
  // Skip control symbols as a unit. Only top-level alignment tabs and row
  // separators count. Never try to expand macros or infer their TeX catcodes.
  while (i < end) {
    const at = i, ch = raw[i++];
    if (/\s/.test(ch)) continue;
    if (ch === '%') {
      if (depth) return null;
      meta(at);
      i = raw.indexOf('\n', i);
      if (i < 0 || i >= end) return null;
      continue;
    }
    if (ch === '\\') {
      control.lastIndex = at;
      const cmd = control.exec(raw)?.[1];
      if (!cmd) return null;
      i = control.lastIndex;
      if (/^(?:begin|end|verb|Verb|lstinline|mintinline|detokenize|string|intertext|shortintertext|multicolumn|multirow|hline|cline|noalign|span|omit|cr|crcr|tabularnewline|newline|raise|halign|valign|displaybreak|hdotsfor|catcode|[egx]?def|let|(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand|csname|begingroup|endgroup|bgroup|egroup|if.*|else|fi)$/.test(cmd)) return null;
      if (/^(?:label|tag|nonumber|notag)$/.test(cmd)) {
        if (depth) return null;
        meta(at);
        if (cmd === 'tag' && raw[i] === '*') i++;
        if (cmd === 'label' || cmd === 'tag') {
          i = markEnd(raw, afterTrivia(raw, i, end), end);
          if (i < 0) return null;
        }
        marks.push({ from: at, to: i });
        continue;
      }
      if (cmd === '\\' && !depth) {
        flush(at);
        rows.push({ cells, start: rowStart, end: at, visiblePrefix });
        visiblePrefix = undefined;
        let arg = rowArg(raw, i, end);
        if (raw[arg] === '*') {
          option = true;
          i = arg + 1;
          arg = rowArg(raw, i, end);
        }
        if (raw[arg] === '[') {
          space.lastIndex = arg;
          if (!space.exec(raw)) return null;
          option = true;
          i = space.lastIndex;
        } else if (/\s/.test(raw[arg])) {
          // A spaced dimension followed by a value was historically treated
          // as decoration. Preserve it and expose it visibly beside the field.
          // Arbitrary brackets, intervals and stars remain editable cell data.
          literalSize.lastIndex = afterTrivia(raw, arg, end);
          const size = literalSize.exec(raw);
          if (size) {
            visiblePrefix = size[0];
            option = true;
            i = literalSize.lastIndex;
          }
        }
        if (i > end || rows.length > 500) return null;
        rowStart = i;
        cells = [];
        continue;
      }
    } else if (ch === '&' && !depth) {
      flush(at);
      if (cells.length >= 24) return null;
      continue;
    } else if (ch === '{') {
      if (++depth > 80) return null;
    } else if (ch === '}') {
      if (--depth < 0) return null;
    } else if (ch === '$' && !depth) return null;
    if (suffix) return null;
    if (from < 0) from = at;
    to = i;
  }
  if (depth || i !== end) return null;
  if (from >= 0 || cells.length || !rows.length) {
    flush(end);
    rows.push({ cells, start: rowStart, end, visiblePrefix });
  }
  if (width > 24 || rows.length > 500 || rows.length * width > 2400) return null;
  return { env, begin, end, raw, rows, marks, annotated, option };
}

function values(source: Source): string[][] {
  const cols = Math.max(...source.rows.map(r => r.cells.length));
  return source.rows.map(row => Array.from({ length: cols }, (_, col) => {
    const cell = row.cells[col];
    return cell ? source.raw.slice(cell.from, cell.to) : '';
  }));
}

export function parseExistingFormulaEnv(src: string): FormulaGrid | null {
  const source = scan(src);
  if (!source) return null;
  const rows = values(source);
  originals.set(rows, source);
  return { env: source.env, rows };
}

export function formulaStructure(rows: string[][]) {
  const s = originals.get(rows);
  const rectangular = !s || s.rows.every(r => r.cells.length === s.rows[0].cells.length);
  return {
    remove: rectangular && !s?.annotated && !s?.option,
    display: !!s && (s.env === 'align' || s.env === 'align*'),
    annotated: !!s?.annotated,
    positioned: s?.env === 'aligned' && s.option,
    prefixes: s?.rows.map(row => row.visiblePrefix),
  };
}

function validCell(text: string) {
  if (text.length > 196608 || /[\r\n]/.test(text)) return false;
  // A cell must not introduce a comment, a label, a new column, an optional
  // row argument or an environment boundary in the surrounding source.
  const start = '\\begin{matrix}', raw = start + text + '\\end{matrix}';
  const s = scan(raw);
  return !!s && !s.annotated && s.rows.length === 1 && s.rows[0].cells.length === 1 &&
    s.rows[0].end === start.length + text.length;
}

function changesFor(s: Source, env: FormulaEnvKind, rows: string[][]): FormulaChange[] | null {
  const changes: FormulaChange[] = [];
  const put = (from: number, to: number, insert: string) => changes.push({ from, to, insert });
  if (env !== s.env) {
    if (s.annotated || (s.option && s.env === 'aligned') ||
        /^align\*?$/.test(env) !== /^align\*?$/.test(s.env)) return null;
    const name = s.end + '\\end{'.length;
    put(s.begin, s.begin + s.env.length, env);
    put(name, name + s.env.length, env);
  }
  const height = rows.length, width = rows[0].length;
  const oldWidth = Math.max(...s.rows.map(r => r.cells.length));
  if ((height < s.rows.length || width < oldWidth) && (s.annotated || s.option ||
    s.rows.some(row => row.cells.length !== oldWidth))) return null;
  for (let r = 0; r < Math.min(height, s.rows.length); r++) {
    const row = s.rows[r], cells = row.cells;
    for (let c = 0; c < Math.min(width, cells.length); c++) {
      const { from, to } = cells[c];
      const value = rows[r][c];
      if (s.raw.slice(from, to) === value) continue;
      if (!validCell(value)) return null;
      put(from, to, value);
    }
    if (width < cells.length) {
      put(cells[width - 1].to, cells[cells.length - 1].to, '');
    } else if (width > cells.length) {
      const extra = rows[r].slice(cells.length);
      if (width > oldWidth || extra.some(Boolean)) {
        if (!extra.every(validCell)) return null;
        const at = cells[cells.length - 1].to;
        put(at, at, ' & ' + extra.join(' & '));
      }
    }
  }
  const last = s.rows[s.rows.length - 1];
  if (height < s.rows.length) {
    put(s.rows[height - 1].end, last.cells[last.cells.length - 1].to, '');
  } else if (height > s.rows.length) {
    const extra = rows.slice(s.rows.length);
    if (!extra.every(row => row.every(validCell))) return null;
    // Never duplicate annotations in the indentation, or move a terminal
    // \\[skip] onto a newly inserted row. An inline % must keep its newline.
    const prefix = s.raw.slice(last.start, last.cells[0].from);
    const indent = prefix.slice(prefix.trimEnd().length) || ' ';
    const trailing = last.end < s.end;
    const suffix = s.raw.slice(last.cells[last.cells.length - 1].to, s.end);
    const at = suffix.includes('%') ? s.end : s.end - suffix.length + suffix.trimEnd().length;
    const separator = ' \\\\' + indent;
    const body = extra.map(row => row.join(' & ')).join(separator);
    put(at, at, (trailing ? indent : separator) + body + (trailing ? ' \\\\' : ''));
  }
  return changes.sort((a, b) => a.from - b.from || a.to - b.to);
}

function preview(s: Source): string {
  const env = /^align\*?$/.test(s.env) ? 'aligned' : s.env;
  let body = '', at = s.begin + s.env.length + 1;
  for (const mark of s.marks) {
    body += s.raw.slice(at, mark.from);
    at = mark.to;
  }
  body += s.raw.slice(at, s.end);
  return `\\begin{${env}}${body}\\end{${env}}`;
}

function sameGrid(s: Source, rows: string[][]): boolean {
  const actual = values(s);
  return actual.length === rows.length && rows.every((row, r) =>
    row.every((value, c) => (actual[r][c] ?? '').trim() === value.trim()));
}

export function planFormula(env: FormulaEnvKind, rows: string[][], wrapDisplayMath: boolean, original = rows): FormulaPlan | null {
  if (!FORMULA_ENVS.includes(env)) return null;
  const source = originals.get(original);
  if (!source) {
    const body = rows.length ? rows : [['']];
    if (body.length > 500 || !body.every(row => row.length <= 24 && row.every(validCell))) return null;
    const inner = `\\begin{${env}}\n${body.map(r => '  ' + r.join(' & ')).join(' \\\\\n')}\n\\end{${env}}`;
    const latex = !wrapDisplayMath || /^align\*?$/.test(env) ? inner : `\\[\n${inner}\n\\]`;
    const rendered = scan(inner);
    return rendered && sameGrid(rendered, body) ? { latex, preview: preview(rendered), changes: [] } : null;
  }
  const cols = rows[0]?.length;
  if (!cols || rows.length > 500 || cols > 24 || rows.length * cols > 2400 ||
      rows.some(row => row.length !== cols) || (env === 'cases' && cols > 2 && source.env !== 'cases')) return null;
  const changes = changesFor(source, env, rows);
  if (!changes) return null;
  if (!changes.length) return { latex: source.raw, preview: preview(source), changes };
  let offset = 0, latex = '';
  for (const change of changes) {
    if (change.from < offset) return null;
    latex += source.raw.slice(offset, change.from) + change.insert;
    offset = change.to;
  }
  latex += source.raw.slice(offset);
  const verified = scan(latex);
  if (!verified || verified.env !== env) return null;
  // Re-read the patched grid to catch boundary effects such as "[1]" becoming
  // a row skip, or an escaped separator consuming the next cell.
  if (!sameGrid(verified, rows)) return null;
  return { latex, preview: preview(verified), changes };
}

export function buildFormulaLatex(env: FormulaEnvKind, rows: string[][], wrapDisplayMath: boolean, original = rows): string {
  const plan = planFormula(env, rows, wrapDisplayMath, original);
  if (!plan) throw new Error('Unsafe formula edit');
  return plan.latex;
}
