import { group, spaces, type Group } from '../paperMap/texScan';

/** All offsets are UTF-16 offsets in raw, including comments and CRLF. */
export interface TableSpan { from: number; to: number }
interface Environment extends TableSpan { name: string; start: number; end: number; depth: number }
export interface TableField extends TableSpan { editable: boolean }
export interface TableCell extends TableField {
  source: TableSpan;
  column: number;
  colspan: number;
  rowspan: number;
}
export interface TableRow extends TableSpan {
  cells: TableCell[];
  terminator?: TableSpan;
  spacing?: TableSpan;
}
interface TableCaption extends TableField { short?: TableField }
export type TableMode = 'editable' | 'limited' | 'readonly' | 'source';
export interface TableSource {
  raw: string;
  mode: TableMode;
  environments: Environment[];
  grid?: Environment;
  columns?: TableSpan;
  aligns: ('l' | 'c' | 'r' | 'S')[];
  rows: TableRow[];
  rules: (TableSpan & { name: string })[];
  captions: TableCaption[];
  labels: TableSpan[];
  notes: TableSpan[];
  comments: TableSpan[];
  opaque: TableSpan[];
}
export interface TableChange extends TableSpan { insert: string }
export interface TablePatch { latex: string; changes: TableChange[] }

const MAX = 262144;
const MAX_COLUMNS = 64;
const grids = /^(?:tabular\*?|tabularx|tabulary|xltabular|longtable|array|(?:long|tall)?tblr)$/;
const wrappers = /^(?:table\*?|sidewaystable\*?|wraptable\*?|threeparttablex?|ThreePartTable|landscape|adjustbox|center|tablenotes|TableNotes|minipage)$/;
const ambiguous = /^(?:def|gdef|xdef|edef|catcode|let|futurelet|scantokens|obeylines|expandafter|noexpand|csname|if.*|else|fi|loop|repeat|unless|begingroup|endgroup|bgroup|egroup|input|include|verb|Verb|lstinline|mintinline|string|detokenize|newcommand|renewcommand|providecommand|DeclareRobustCommand|newenvironment|renewenvironment|halign|valign|omit|span|cr|crcr|noalign|endinput|everycr|ExplSyntaxOn|ExplSyntaxOff)$/;
const rules = /^(?:hline|cline|toprule|midrule|bottomrule|cmidrule|addlinespace|specialrule|morecmidrules|rowcolor|cellcolor|endhead|endfirsthead|endfoot|endlastfoot|insertTableNotes)$/;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unsupported table syntax');
}
function arg(s: string, i: number, open = '{'): Group {
  const value = group(s, i, open, MAX);
  check(value);
  return value;
}
function optional(s: string, i: number, open = '['): Group | undefined {
  return s[spaces(s, i)] === open ? arg(s, i, open) : undefined;
}
// TeX's lookahead ignores spaces and comment lines before a star. Keep
// indentation in the following field when there is no optional modifier.
function afterStar(s: string, i: number): number {
  const at = spaces(s, i);
  return s[at] === '*' ? at + 1 : i;
}
function bounds(s: string, from: number, to: number): TableSpan {
  while (from < to && /\s/.test(s[from])) from++;
  while (to > from && /\s/.test(s[to - 1])) to--;
  return { from, to };
}
export function tableText(model: TableSource, range: TableSpan): string {
  return model.raw.slice(range.from, range.to);
}

// A single-line field must never consume structural macros, hidden labels,
// comments or references. Opaque cells remain visible as source.
function literal(value: string): boolean {
  if (/[\r\n\0]|[\u0001-\u0008\u000b-\u001f]|\^\^/.test(value)) return false;
  const tokens = /\\([a-zA-Z@]+|.)|[{}%&#$\\_^]/g;
  let depth = 0, math = -1;
  for (const m of value.matchAll(tokens)) {
    if (m[1]) {
      if (/^(?:[&%#$_{} ,;:!]|pm|times|alpha|beta|gamma|delta|sigma|theta|mu|pi|le|ge|leq|geq|approx|cdot|ldots|dots|dagger|ast|LaTeX|TeX)$/.test(m[1])) continue;
      if (!/^(?:[~^]|textbf|textit|textnormal|textsf|texttt|textrm|emph|mathrm|mathbf|mathit|text|num|si|SI|qty|unit)$/.test(m[1])) return false;
      // A missing argument would cause TeX to consume the next alignment
      // token. Require all arguments inside this field, including nested ones.
      const first = group(value, m.index! + m[0].length, '{', MAX);
      if (!first || (/^(SI|qty)$/.test(m[1]) && !group(value, first.end, '{', MAX))) return false;
      continue;
    }
    if (m[0] === '{') depth++;
    else if (m[0] === '}') { if (--depth < 0 || depth < math) return false; }
    else if (m[0] === '$') {
      if (math !== -1 && math !== depth) return false;
      math = math === -1 ? depth : -1;
    } else if (m[0] === '^' || m[0] === '_') {
      if (math === -1 || !value[m.index! + 1] || /[}$^_\s]/.test(value[m.index! + 1])) return false;
    }
    else return false;
  }
  return !depth && math === -1;
}

function field(model: TableSource, s: string, from: number, to: number): TableField {
  const range = bounds(s, from, to);
  const editable = literal(tableText(model, range));
  if (!editable) model.opaque.push(range);
  return { ...range, editable };
}

// Keep metadata even when an unfamiliar grid cannot be represented faithfully.
function structure(model: TableSource, s: string): void {
  const stack: Environment[] = [];
  let depth = 0;
  const tokens = /\\([a-zA-Z@]+|[\s\S])|[{}]/g;
  let m: RegExpExecArray | null;
  while ((m = tokens.exec(s))) {
    const cmd = m[1], at = m.index;
    if (!cmd) {
      depth += m[0] === '{' ? 1 : -1;
      check(depth >= 0 && depth <= 96);
      continue;
    }
    check(!ambiguous.test(cmd));
    let i = tokens.lastIndex;
    if (cmd === 'begin' || cmd === 'end') {
      const g = arg(s, i), name = g.text.trim();
      check(/^[a-zA-Z@]+\*?$/.test(name) && !/^(?:verbatim|Verbatim|lstlisting|minted)\*?$/.test(name));
      tokens.lastIndex = g.end;
      if (cmd === 'begin') {
        const env = { name, depth, from: at, start: g.end, end: -1, to: -1 };
        stack.push(env);
        model.environments.push(env);
        check(stack.length <= 64);
      } else {
        const env = stack.pop();
        check(env && env.name === name && env.depth === depth);
        env.end = at;
        env.to = g.end;
        if (/^(?:tablenotes|TableNotes)$/.test(name)) model.notes.push(env);
      }
    } else if (cmd === 'caption' || cmd === 'captionof') {
      i = afterStar(s, i);
      if (cmd === 'captionof') {
        const kind = arg(s, i);
        check(kind.text === 'table');
        i = kind.end;
      }
      const short = optional(s, i);
      const title = arg(s, short?.end ?? i);
      const cap: TableCaption = field(model, s, title.start + 1, title.end - 1);
      if (short) cap.short = field(model, s, short.start + 1, short.end - 1);
      if (depth || stack.some(env => /^(?:tablenotes|TableNotes)$/.test(env.name))) {
        cap.editable = false;
        if (cap.short) cap.short.editable = false;
      }
      model.captions.push(cap);
    } else if (cmd === 'label') {
      const label = arg(s, i);
      model.labels.push(bounds(s, label.start + 1, label.end - 1));
    } else if (/^(?:tnote|footnote|footnotetext|tablefootnote)$/.test(cmd)) {
      model.notes.push({ from: at, to: arg(s, optional(s, i)?.end ?? i).end });
    }
  }
  check(!depth && !stack.length);
}

function columns(model: TableSource, s: string, env: Environment): number {
  let i = env.start;
  if (/^(?:tabular\*|tabularx|tabulary|xltabular)$/.test(env.name)) i = arg(s, i).end;
  const spec = arg(s, optional(s, i)?.end ?? i);
  check(spec.end <= env.end);
  model.columns = { from: spec.start + 1, to: spec.end - 1 };
  if (env.name.endsWith('tblr')) return spec.end;
  for (let j = spec.start + 1; j < spec.end - 1;) {
    let ch = s[j++];
    if (env.name === 'tabulary' && /[LCRJ]/.test(ch)) ch = ch === 'J' ? 'l' : ch.toLowerCase();
    if (/[\s|]/.test(ch)) continue;
    if (/[!@<>]/.test(ch)) { j = arg(s, j).end; continue; }
    if (/[pmb]/.test(ch)) j = arg(s, j).end;
    else if (ch === 'S') j = optional(s, j)?.end ?? j;
    else if (!/[lcrX]/.test(ch)) {
      model.opaque.push(model.columns);
      model.aligns = [];
      return spec.end;
    }
    model.aligns.push(ch === 'S' || ch === 'c' || ch === 'r' ? ch : 'l');
    check(j < spec.end && model.aligns.length <= MAX_COLUMNS);
  }
  return spec.end;
}

function ruleEnd(s: string, cmd: string, i: number) {
  if (/^(?:cline|cmidrule)$/.test(cmd)) {
    if (cmd === 'cmidrule') {
      i = optional(s, i)?.end ?? i;
      i = optional(s, i, '(')?.end ?? i;
    }
    return arg(s, i).end;
  }
  if (cmd === 'specialrule') return arg(s, arg(s, arg(s, i).end).end).end;
  if (/^(?:rowcolor|cellcolor)$/.test(cmd)) {
    i = arg(s, optional(s, i)?.end ?? i).end;
    if (cmd === 'rowcolor') {
      i = optional(s, i)?.end ?? i;
      i = optional(s, i)?.end ?? i;
    }
  } else if (/^(?:toprule|midrule|bottomrule|addlinespace)$/.test(cmd)) i = optional(s, i)?.end ?? i;
  return i;
}

function cell(model: TableSource, s: string, from: number, to: number, column: number): TableCell {
  const source = { from, to };
  const range = bounds(s, from, to);
  let value = field(model, s, from, to);
  let colspan = 1, rowspan = 1;
  const multi = /^\\(multirow|multicolumn)\b/.exec(s.slice(range.from, range.to));
  if (multi) {
    let i = range.from + multi[0].length;
    if (multi[1] === 'multirow') i = optional(s, i)?.end ?? i;
    const count = arg(s, i);
    check(/^-?\d+$/.test(count.text.trim()));
    if (multi[1] === 'multirow') {
      rowspan = Number(count.text);
      check(rowspan !== 0);
    } else {
      colspan = Number(count.text);
      check(colspan >= 1 && colspan <= MAX_COLUMNS);
      const body = arg(s, arg(s, count.end).end);
      check(body.end === range.to);
      value = field(model, s, body.start + 1, body.end - 1);
    }
  }
  return { ...value, source, column, colspan, rowspan };
}

function rows(model: TableSource, s: string, body: number, end: number): void {
  let start = body, from = start, column = 0, count = 0;
  let cells: TableCell[] = [];
  const flush = (to: number) => {
    const item = cell(model, s, from, to, column);
    cells.push(item);
    column += item.colspan;
    check(++count <= 2400 && column <= MAX_COLUMNS);
  };
  const row = (at: number, to: number, spacing?: TableSpan) => {
    if (cells.length || spaces(s, from) < at || to > at) {
      flush(at);
      model.rows.push({ from: start, to, cells, terminator: to > at ? { from: at, to } : undefined, spacing });
      check(model.rows.length <= 500);
    }
    cells = [];
    column = 0;
    start = from = to;
  };
  const tokens = /\\([a-zA-Z@]+|[\s\S])|[{}&]/g;
  tokens.lastIndex = body;
  let m: RegExpExecArray | null;
  while ((m = tokens.exec(s)) && m.index < end) {
    const at = m.index, cmd = m[1];
    let i = tokens.lastIndex;
    if (m[0] === '&') { flush(at); from = i; continue; }
    if (m[0] === '{') { tokens.lastIndex = arg(s, at).end; continue; }
    check(cmd && !/^(?:begin|end|newcolumntype)$/.test(cmd));
    if (cmd === '\\' || cmd === 'tabularnewline') {
      i = afterStar(s, i);
      const opt = optional(s, i);
      if (opt) i = opt.end;
      row(at, i, opt && { from: opt.start, to: opt.end });
    } else if (rules.test(cmd)) {
      check((cmd === 'cellcolor' || !cells.length) && spaces(s, from) === at);
      i = ruleEnd(s, cmd, i);
      model.rules.push({ from: at, to: i, name: cmd });
      from = i;
    } else if (cmd === 'caption' && /^(?:longtable|xltabular)$/.test(model.grid!.name)) {
      check(!cells.length && spaces(s, from) === at);
      i = afterStar(s, i);
      i = arg(s, optional(s, i)?.end ?? i).end;
      const tail = spaces(s, i);
      if (s.startsWith('\\label', tail)) i = arg(s, tail + 6).end;
      i = spaces(s, i);
      check(s.startsWith('\\\\', i));
      i = afterStar(s, i + 2);
      i = optional(s, i)?.end ?? i;
      model.opaque.push({ from: at, to: i });
      start = from = i;
    } else if (/^[a-zA-Z@]/.test(cmd) && s[spaces(s, i)] === '[') {
      // In an opaque macro, an alignment token in an optional argument
      // must not produce an independent, editable neighboring field.
      const option = arg(s, i, '[');
      check(!/&|\\\\/.test(option.text));
    }
    check(i <= end);
    tokens.lastIndex = i;
  }
  row(end, end);
}

export function parseTableSource(raw: string): TableSource {
  const model: TableSource = {
    raw, mode: 'source', environments: [], aligns: [], rows: [], rules: [],
    captions: [], labels: [], notes: [], comments: [], opaque: [],
  };
  if (raw.length > MAX || raw.includes('\0') || raw.includes('^^')) return model;
  try {
    const s = raw.replace(/\\[^\r\n]|%[^\r\n]*/g, (token, at) => {
      if (token[0] !== '%') return token;
      model.comments.push({ from: at, to: at + token.length });
      return ' '.repeat(token.length);
    });
    structure(model, s);
    const found = model.environments.filter(env => grids.test(env.name));
    if (!found.length) return model;
    model.mode = 'readonly';
    if (found.length !== 1 || model.environments.some(env => !grids.test(env.name) && !wrappers.test(env.name))) return model;
    const grid = model.grid = found[0];
    const body = columns(model, s, grid);
    if (grid.name.endsWith('tblr') || model.environments.some(env => env.from > grid.from && env.from < grid.to)) return model;
    rows(model, s, body, grid.end);
    if (!model.aligns.length || !model.rows.length || model.captions.length > 1 || /\\multirow\b/.test(s)) return model;
    if (model.rows.some(row => {
      const last = row.cells[row.cells.length - 1];
      return last.column + last.colspan !== model.aligns.length || row.cells.some(c => c.rowspan !== 1);
    })) return model;
    if (!model.rows.some(r => r.cells.some(c => c.editable))) return model;
    model.mode = model.opaque.length ? 'limited' : 'editable';
  } catch {
    model.mode = 'source';
  }
  return model;
}

export function canEditTable(model: TableSource): boolean {
  return model.mode === 'editable' || model.mode === 'limited';
}

function fields(model: TableSource): TableField[] {
  const result: TableField[] = model.rows.flatMap(r => r.cells);
  for (const cap of model.captions) {
    result.push(cap);
    if (cap.short) result.push(cap.short);
  }
  return result;
}

/** Apply only whitelisted field ranges. Reparse and match each edited field
 * by role and shifted offsets, so a delimiter cannot change its owner. */
export function patchTableSource(model: TableSource, edits: readonly TableChange[]): TablePatch | null {
  const { raw } = model;
  const changes = edits.filter(edit => tableText(model, edit) !== edit.insert).sort((a, b) => a.from - b.from);
  if (!changes.length) return { latex: raw, changes: [] };
  if (!canEditTable(model)) return null;
  const expected = fields(model).sort((a, b) => a.from - b.from);
  const allowed = new Map(expected.filter(f => f.editable).map(f => [f.from, f.to]));
  const parts: string[] = [];
  let pos = 0, size = raw.length, previous = -1;
  for (const { from, to, insert } of changes) {
    size += insert.length - (to - from);
    if (size > MAX || from < pos || from === previous || allowed.get(from) !== to || !literal(insert)) return null;
    parts.push(raw.slice(pos, from), insert);
    previous = from;
    pos = to;
  }
  parts.push(raw.slice(pos));
  const latex = parts.join('');
  const after = parseTableSource(latex);
  if (!canEditTable(after) || model.grid?.name !== after.grid?.name || after.rows.length !== model.rows.length ||
      after.captions.length !== model.captions.length || after.labels.length !== model.labels.length ||
      after.comments.length !== model.comments.length || after.rules.length !== model.rules.length) return null;
  for (let i = 0; i < after.rows.length; i++) {
    const before = model.rows[i].cells, current = after.rows[i].cells;
    if (before.length !== current.length || before.some((c, j) => c.colspan !== current[j].colspan)) return null;
  }
  const actual = fields(after).sort((a, b) => a.from - b.from);
  if (expected.length !== actual.length) return null;
  let offset = 0, change = 0;
  for (let i = 0; i < actual.length; i++) {
    const before = expected[i], result = actual[i];
    const edit = changes[change];
    if (edit && edit.from === before.from) {
      if (!result.editable || tableText(after, result) !== edit.insert.trim() ||
          result.from < before.from + offset || (edit.insert.trim() && result.to > before.from + offset + edit.insert.length)) return null;
      offset += edit.insert.length - (edit.to - edit.from);
      change++;
    } else if (result.from !== before.from + offset || result.to !== before.to + offset) return null;
  }
  return change === changes.length ? { latex, changes } : null;
}
