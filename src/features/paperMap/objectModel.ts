import { group as readGroup, maskTex, citeCommand } from './texScan';

// Small presentation models, fed only bounded excerpts from the source index.
// No shell, TeX expansion, document scans or interpretation of user HTML.
const units: Record<string, string> = {
  metre: 'm', meter: 'm', gram: 'g', kilogram: 'kg', litre: 'L', liter: 'L', second: 's', minute: 'min', hour: 'h',
  mole: 'mol', kelvin: 'K', degreeCelsius: '°C', hertz: 'Hz', joule: 'J', volt: 'V', electronvolt: 'eV', watt: 'W',
  pascal: 'Pa', newton: 'N', ampere: 'A', ohm: 'Ω', percent: '%', radian: 'rad', degree: '°', candela: 'cd',
};
const prefixes: Record<string, string> = {
  tera: 'T', giga: 'G', mega: 'M', kilo: 'k', centi: 'c', milli: 'm', micro: 'µ', nano: 'n', pico: 'p', femto: 'f',
};

// Only literal SI symbols. An unsupported unit, option or custom definition
// stays source, rather than guessing a scientific value or changing its powers.
function simpleUnit(raw: string) {
  if (/^[a-zA-Z°µ%Ω0-9./ ·⁻²³]+$/.test(raw)) return raw;
  if (!/^(?:\s*\\[a-zA-Z]+)+\s*$/.test(raw)) return;
  let out = '', prefix = '', denominator = false;
  for (const [, token] of raw.matchAll(/\\([a-zA-Z]+)/g)) {
    if (token === 'per' && out && !prefix && !denominator) {
      denominator = true;
      out += '/';
    } else if (Object.hasOwn(prefixes, token) && !prefix) prefix = prefixes[token];
    else if (Object.hasOwn(units, token)) {
      if (denominator && !out.endsWith('/')) return;
      out += (out && !out.endsWith('/') ? '·' : '') + prefix + units[token];
      prefix = '';
    } else if (/^(?:squared|cubed)$/.test(token) && out && !prefix && !/[²³/]$/.test(out)) {
      out += token === 'squared' ? '²' : '³';
    } else return;
  }
  if (out && !out.endsWith('/') && !prefix) return out;
}

function citations(text: string) {
  const command = /\\\\|\\([a-zA-Z]+)\*?/g;
  let start = 0, out = '';
  for (let m; (m = command.exec(text));) {
    if (!m[1] || !citeCommand.test(m[1]) || /cites$|^citefield$/i.test(m[1])) continue;
    const first = readGroup(text, command.lastIndex, '[');
    const second = first && readGroup(text, first.end, '[');
    const at = (second || first)?.end ?? command.lastIndex;
    const volume = /^volcite$/i.test(m[1]) ? readGroup(text, at) : undefined;
    if (/^volcite$/i.test(m[1]) && !volume) continue;
    const page = volume && readGroup(text, volume.end, '[');
    const key = readGroup(text, (page || volume)?.end ?? at);
    if (!key || /[{}\\]/.test(key.text)) continue;
    const parts = [second ? first!.text : '', key.text, volume?.text, page?.text, (second || first)?.text];
    out += text.slice(start, m.index) + '[' + parts.filter(Boolean).join(', ') + ']';
    start = command.lastIndex = key.end;
  }
  return start ? out + text.slice(start) : text;
}

export function plainTex(text: string): string {
  return citations(text).replace(/\\(?:begin|end|label|index)\s*\{[^{}]*\}/g, ' ')
    .replace(/\\(?:SI|qty)\s*\{([+\-.\dEe(), ]+)\}\s*\{([^{}]*)\}/g,
      (all, value, unit) => { const symbol = simpleUnit(unit); return symbol ? value + ' ' + symbol : all; })
    .replace(/\\(?:si|unit)\s*\{([^{}]*)\}/g, (all, unit) => simpleUnit(unit) || all)
    .replace(/\\sym\s*\{([*†‡]+)\}/g, '$1')
    .replace(/\\tnote\s*\{([a-zA-Z0-9*†‡]+)\}/g, '[$1]')
    .replace(/\\href\s*\{[^{}]*\}/g, '')
    .replace(/\\(?:[cC]|auto|eq|page|name)?ref\*?\s*\{([^{}]+)\}/g, '[$1]')
    .replace(/\\(?:noindent|small|footnotesize|scriptsize|centering|raggedright|raggedleft|bfseries|itshape|it|rm|bf|em)\b/g, '')
    .replace(/\\(?:text(?:bf|it|sf|sl|sc|tt|normal|rm|up)|emph|mbox|url|enquote|LaTeXtext|num)\*?(?=\s*\{)/g, '')
    .replace(/\\textendash\b/g, '–').replace(/\\textemdash\b/g, '—')
    .replace(/\\(?:LaTeX|TeX)\b/g, s => s.slice(1))
    .replace(/\\([&$%_#{}])|[{}]/g, (_, escaped?: string) => escaped ?? '')
    .replace(/[~\s]+/g, ' ').trim();
}

function clean(text: string): string {
  return text.slice(0, 12288).replace(/\\[\\%]|%[^\n]*/g, m => m[0] === '\\' ? m : '');
}

function group(s: string, start: number, left = '{'): [string, number] | undefined {
  const arg = readGroup(s, start, left);
  return arg && [arg.text, arg.end];
}

export const mathRuns = /\\\$|\$\$([\s\S]*?)\$\$|\$((?:\\.|[^$\\])*)\$|\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g;
export function canCompose(s: string) {
  // Keep unsupported input visibly in source form, with all braces intact.
  const nonMath = s.replace(mathRuns, ' ');
  return !nonMath.includes('$') && !plainTex(nonMath).includes('\\');
}

export function noteText(raw: string): string {
  const source = clean(raw);
  const cmd = /\\(footnote(?:text)?|sidenote(?:text)?|endnote|thanks|marginpar|enquote|epigraph|(?:foreign|hyphen)?(?:text|block)c?quote|(?:foreign|hyphen)quote)\b\*?/.exec(source);
  const display = /^\s*\\begin\s*\{((?:foreign|hyphen)?displayc?quote)\*?\}/.exec(source);
  const command = display || cmd;
  if (!command) return excerptText(source);
  const name = command[1];
  let p = command.index + command[0].length;
  if (/^(?:foreign|hyphen)/.test(name)) p = group(source, p)?.[1] ?? p;
  p = group(source, p, '<')?.[1] ?? p;
  p = optional(source, optional(source, p));
  if (name.endsWith('cquote')) p = optional(source, group(source, p)?.[1] ?? p);
  if (display) return source.slice(p).replace(/\\end\s*\{[^{}]+\}\s*$/, '').trim();
  const text = group(source, p);
  if (!text) return source.slice(p);
  const credit = name === 'epigraph' && group(source, text[1]);
  return credit ? text[0] + ' — ' + credit[0] : text[0];
}

// Retain inline mathematics verbatim. The index's search summary intentionally
// omits delimiters, so it cannot be used to typeset a theorem or quotation.
export function excerptText(raw: string): string {
  return clean(raw).replace(/^\s*\\begin\s*\{[^{}]+\}\s*(?:\[[^\]]*\])?/, '')
    .replace(/^\s*\\bibitem(?:\s*\[[^\]]*\])?\s*\{[^{}]*\}/, '')
    .replace(/\\end\s*\{[^{}]+\}\s*$/, '').trim();
}

export interface TableCell {
  text: string;
  column: number;
  columns: number;
  rows: number;
  align: 'left' | 'center' | 'right';
  ruled?: boolean;
}
export interface PreviewTable {
  rows: TableCell[][];
  header: boolean;
  headerRows: number;
  more: boolean;
  wide: boolean;
  note?: string;
}

// Leave more room for headings than for short labels or numeric columns,
// without measuring or laying out a hidden table for each satellite.
export function columnWeights(data: PreviewTable): number[] {
  const weights: number[] = [];
  for (const row of data.rows) {
    for (const cell of row) {
      const size = plainTex(cell.text).replace(/[^\u0000-\u00ff]/g, 'xx').length;
      const weight = 2 + Math.max(3, Math.min(18, size / cell.columns));
      for (let col = cell.column; col < cell.column + cell.columns; col++) {
        weights[col] = Math.max(weights[col] || 0, weight);
      }
    }
  }
  if (data.wide) weights.push(2);
  return weights;
}

function columnSpec(spec: string, level = 0): string {
  let out = '';
  for (let i = 0; i < spec.length && out.length < 16; i++) {
    const c = spec[i];
    if (c === '{' || c === '[') {
      const part = group(spec, i, c);
      if (!part) return '';
      i = part[1] - 1;
    } else if (c === '*' && level < 2) {
      const count = group(spec, i + 1), sub = count && group(spec, count[1]);
      if (!count || !sub || !/^\s*\d{1,4}\s*$/.test(count[0])) return '';
      const nested = columnSpec(sub[0], level + 1);
      if (!nested) return '';
      out += nested.repeat(Math.min(16, Number(count[0])));
      i = sub[1] - 1;
    } else if (/[XQ]/.test(c)) {
      const opts = group(spec, i + 1, '[');
      out += opts?.[0].match(/(?:^|,)\s*(?:halign\s*=\s*)?([lcr])\b/)?.[1] || 'l';
      if (opts) i = opts[1] - 1;
    } else if (/[lcrSxpmbdDLCRJY]/.test(c)) out += c;
    else if (!/[\s|:!><@]/.test(c)) return '';
  }
  return out.slice(0, 16);
}

const optional = (s: string, i: number) => group(s, i, '[')?.[1] ?? i;
const alignOf = (c: string): TableCell['align'] =>
  /^[rRSdD]$/.test(c) ? 'right' : /^[cCY]$/.test(c) ? 'center' : 'left';

function tableCell(value: string, column: number, fmt: string) {
  let text = value, columns = 1, rows = 1, align = alignOf(fmt[column]), placeholders = false;
  // Support nested multicolumn/multirow in either order. Reject dynamic spans
  // and backward references instead of assigning a value to a different row.
  for (let i = 0; i < 3; i++) {
    const cmd = /^\\(multirow|multicolumn|SetCell|makecell|thead)\b\*?/.exec(text);
    if (!cmd) break;
    const at = cmd[0].length;
    const a = group(text, optional(text, at));
    if (!a) return;
    if (cmd[1] === 'SetCell') {
      const options = group(text, at, '[')?.[0] || '';
      for (const pair of options.split(',')) {
        const span = /^\s*([rc])\s*=\s*(\d+)\s*$/.exec(pair);
        if (!span && /^\s*[rc]\s*=/.test(pair)) return;
        if (span?.[1] === 'r') rows = Number(span[2]);
        if (span?.[1] === 'c') columns = Number(span[2]);
      }
      const alignment = a[0].match(/(?:^|,)\s*(?:halign\s*=\s*)?([lcr])\b/)?.[1];
      if (alignment) align = alignOf(alignment);
      placeholders = true;
      text = text.slice(a[1]).trim();
    } else if (cmd[1] === 'makecell' || cmd[1] === 'thead') {
      text = a[0].replace(/\\\\\*?(?:\[[^\]]*\])?/g, ' ') + text.slice(a[1]);
    } else {
      if (!/^\s*[1-9]\d{0,3}\s*$/.test(a[0])) return;
      const b = group(text, optional(text, a[1]));
      const c = b && group(text, optional(text, b[1]));
      if (!b || !c) return;
      if (cmd[1] === 'multirow') rows = Number(a[0]);
      else {
        columns = Number(a[0]);
        align = alignOf(columnSpec(b[0])[0] || fmt[column]);
      }
      text = c[0].trim() + text.slice(c[1]);
    }
  }
  if (!columns || !rows || columns > 9999 || rows > 9999 || text.length > 240 || !canCompose(text)) return;
  return { text, columns, rows, align, placeholders };
}

function stripDecorations(body: string, table: boolean) {
  const tokens = /\\([A-Za-z@]+)\*?|\\./g;
  let result = '', start = 0;
  for (let m; (m = tokens.exec(body));) {
    const name = m[1];
    if (!name) continue;
    let n: number;
    if (name === 'caption' || name === 'label') n = 1;
    else if (!table) continue;
    else if (/^(?:rowcolor|cellcolor|columncolor)$/.test(name)) n = 1;
    else if (name === 'specialrule') n = 3;
    else if (/^(?:addlinespace|centering|toprule|bottomrule|morecmidrules|arraybackslash)$/.test(name)) n = 0;
    else continue;
    let end = name === 'label' ? tokens.lastIndex : optional(body, tokens.lastIndex);
    for (let i = 0; i < n; ++i) {
      const part = group(body, end);
      if (!part) return;
      end = part[1];
    }
    result += body.slice(start, m.index);
    start = tokens.lastIndex = end;
  }
  return result + body.slice(start);
}

function tableBody(source: string) {
  const raw = clean(source);
  const startToken = /\\begin\s*\{(tabular\*?|tabularx|longtable|tabulary|xltabular|ltablex|array|(?:mp)?(?:super|x)tabular\*?|(?:long|tall)?tblr|(?:long)?tabu|NiceTabular[XW]?)\}/g;
  const m = startToken.exec(raw);
  if (!m || startToken.test(raw)) return;
  let p = m.index + m[0].length;
  if (m[1].endsWith('*') || /^(?:tabularx|tabulary|xltabular|ltablex|NiceTabular[XW])$/.test(m[1])) p = group(raw, p)?.[1] ?? p;
  if (m[1].endsWith('tabu')) p += /^\s*(?:to|spread)\s*[^{}]+/.exec(raw.slice(p))?.[0].length || 0;
  const spec = group(raw, optional(raw, p));
  if (!spec) return;
  // Font-only decoration does not change grid coordinates. Keep arbitrary
  // cell/row instructions and implicit spans out of a structural preview.
  const directives = spec[0].replace(/\brow\s*\{[\d,\s-]+\}\s*=\s*\{\s*font\s*=\s*\\(?:bfseries|itshape|small)\s*\}/g, '');
  if (/\b(?:cell|row|column)s?\s*[{=]/.test(directives)) return;
  const colspec = /\bcolspec\s*=\s*/.exec(spec[0]);
  const fmt = columnSpec(colspec ? group(spec[0], colspec.index + colspec[0].length)?.[0] || '' : spec[0]);
  if (!fmt) return;
  const start = m[1].startsWith('NiceTabular') ? optional(raw, spec[1]) : spec[1];
  const boundary = /\\end\s*\{([^{}]+)\}/g;
  boundary.lastIndex = start;
  const end = boundary.exec(raw);
  if (end ? end[1] !== m[1] : source.length < 8192) return;
  let body = raw.slice(start, end?.index);
  if (/\\(?:begin|verb|lstinline|mintinline|detokenize|string|input|include|csvreader|csvautotabular|pgfplotstabletypeset|multispan|noalign|Block|CodeBefore|CodeAfter)\b/.test(body)) return;
  // Longtable puts repeated headers and foot definitions before the actual data.
  const head = /\\end(?:firsthead|head)\b/.exec(body);
  if (head) {
    const rest = ['\\endlastfoot', '\\endfoot', '\\endhead', head[0]].find(marker => body.includes(marker))!;
    body = body.slice(0, head.index) + '\\midrule ' + body.slice(body.indexOf(rest) + rest.length);
  }
  const data = stripDecorations(body, true);
  if (!data || /\\end(?:firsthead|head|(?:last)?foot)\b/.test(data)) return;
  const notes = end && /\\begin\s*\{tablenotes\}(?:\s*\[[^\]]*\])?([\s\S]*?)\\end\s*\{tablenotes\}/.exec(raw.slice(end.index));
  const note = notes?.[1]?.replace(/\\(?:footnotesize|scriptsize|small)\b/g, '')
    .replace(/\\item\b(?:\s*\[([^\]]*)\])?\s*/g, (_, key) => key ? ' [' + key + '] ' : ' ').trim();
  return { fmt, body: data, partial: !end,
    note: note && note.length <= 480 && canCompose(note) ? note : undefined };
}

export function previewTable(source: string, limit: number, width: number): PreviewTable | null {
  const model = tableBody(source);
  if (!model || !Number.isSafeInteger(limit) || !Number.isSafeInteger(width) || limit <= 0 || width <= 0) return null;
  const { fmt, body, partial } = model;
  width = Math.min(width, 16);
  limit = Math.min(limit, 16);
  const rows: TableCell[][] = [], occupied: number[] = [];
  let row: TableCell[] = [], col = 0, from = 0, depth = 0, wide = false, headerRows = 0;
  const cell = (to: number) => {
    const value = body.slice(from, to).trim();
    if (!col && !value && body[to] !== '&') return true;
    if (col >= width) { wide = true; return fmt.length > width || width === 16; }
    const item = tableCell(value, col, fmt);
    if (!item) return false;
    const { text, columns, align, placeholders } = item;
    if (col + columns > fmt.length && fmt.length < 16) return false;
    if (col + columns > width) wide = true;
    const end = Math.min(col + columns, width);
    const covered = (occupied[col] ?? 0) > rows.length;
    for (let k = col; k < end; k++) {
      if (((occupied[k] ?? 0) > rows.length) !== covered) return false;
      if (!covered) occupied[k] = rows.length + item.rows;
    }
    if (covered && value) return false;
    if (!covered) row.push({ text, column: col, columns: end - col, rows: item.rows, align });
    col += placeholders ? 1 : columns;
    return true;
  };
  const finish = () => {
    if (row.length || col) rows.push(row);
    row = [];
    col = 0;
  };
  for (let i = 0; i < body.length && rows.length <= limit; i++) {
    const ch = body[i];
    if (!depth && ch === '&') {
      if (!cell(i)) return null;
      from = i + 1;
      continue;
    }
    if (ch === '\\') {
      if (!depth && col === 0 && !body.slice(from, i).trim()) {
        const rule = /^\\(midrule|hline|cline|cmidrule)\b(?:\[[^\]]*\])?(?:\([^)]*\))?(?:\s*\{(\d+)-(\d+)\})?/.exec(body.slice(i));
        if (rule) {
          if (rule[2] && rows.length) {
            for (const item of rows[rows.length - 1]) {
              if (item.column >= Number(rule[2]) - 1 && item.column + item.columns <= Number(rule[3])) item.ruled = true;
            }
          } else if (!headerRows && rows.length) headerRows = rows.length;
          from = i + rule[0].length;
          i = from - 1;
          continue;
        }
      }
      if (!depth && body.startsWith('\\begin', i)) return null;
      const br = !depth && (body[i + 1] === '\\' ? 2 : body.startsWith('\\tabularnewline', i) ? '\\tabularnewline'.length :
        /^\\cr\b/.test(body.slice(i, i + 4)) ? 3 : 0);
      if (br) {
        if (!cell(i)) return null;
        finish();
        const after = i + br;
        from = optional(body, body[after] === '*' ? after + 1 : after);
        i = from - 1;
      } else i++;
    } else if (ch === '{') {
      if (++depth > 64) return null;
    } else if (ch === '}' && --depth < 0) return null;
  }
  if (depth && !partial) return null;
  if (rows.length <= limit && from < body.length && !partial && !depth) {
    if (!cell(body.length)) return null;
    finish();
  }
  if (!rows.length) return null;
  if (headerRows === rows.length && !partial) headerRows = 0;
  const more = rows.length > limit || partial || depth > 0;
  rows.length = Math.min(limit, rows.length);
  for (const [i, cells] of rows.entries()) {
    for (const item of cells) item.rows = Math.min(item.rows, rows.length - i);
  }
  if (!headerRows && (/\\(?:thead|textbf)\b/.test(body) || (rows.length > 1 && rows[0].every(x => !/\d/.test(x.text))))) headerRows = 1;
  return { rows, header: !!headerRows, headerRows, wide, more, note: model.note };
}

export function codeExcerpt(raw: string): string[] {
  // Inspect the outer listing only. Its body can contain complete TeX examples.
  const text = raw.slice(0, 8192);
  const opening = /\\begin\s*\{((?:lstlistingx?|minted|tcblisting|[BL]?Verbatim|verbatim|alltt|Highlighting|Sinput|Soutput|(?:py|source)?code)\*?)\}/.exec(text);
  if (!opening) return text.split(/\r?\n/, 12);
  const name = opening[1];
  let start = opening.index + opening[0].length;
  const gap = /^[ \t]*/.exec(text.slice(start))![0].length;
  if (text[start + gap] === '[') {
    const opts = readGroup(text, start, '[');
    if (!opts) return [];
    start = opts.end;
  }
  if (/^(?:minted|tcblisting)\*?$/.test(name)) {
    const lang = readGroup(text, start);
    if (!lang) return [];
    start = lang.end;
  }
  const end = text.indexOf('\\end{' + name + '}', start);
  return text.slice(start, end < 0 ? undefined : end)
    .replace(/^[ \t]*\r?\n/, '').replace(/\r?\n[ \t]*$/, '').replace(/\t/g, '  ').split(/\r?\n/, 12);
}

const steps = ['Statex', 'State', 'Require', 'Ensure', 'Input', 'Output', 'KwIn', 'KwOut', 'KwData', 'KwResult',
  'ForAll', 'ForEach', 'For', 'While', 'Repeat', 'If', 'ElsIf', 'Else', 'Until', 'Loop', 'Return', 'Function', 'Procedure',
  'EndFor', 'EndIf', 'EndWhile', 'EndLoop', 'EndFunction', 'EndProcedure', 'Comment'] as const;
type Step = typeof steps[number];
const aliases = new Map<string, Step>([
  ['eIf', 'If'], ['uIf', 'If'], ['uElseIf', 'ElsIf'], ['ElseIf', 'ElsIf'], ['KwRet', 'Return'],
]);
export interface AlgorithmLine { indent: number; keyword: Exclude<Step, 'State' | 'Statex'> | ''; text: string }

export function algorithmExcerpt(raw: string): AlgorithmLine[] {
  const source = stripDecorations(clean(raw)
    .replace(/\\(?:begin|end)\s*\{(?:algorithm|algorithmicx?|algorithm2e|algorithme|(?:alg)?pseudocode|procedure|function)\*?\}(?:\s*\[[^\]]*\])?/g, '\n'), false);
  if (!source) return [];
  const result: AlgorithmLine[] = [];
  // Algorithmicx closes with explicit commands. Algorithm2e keeps a whole
  // block inside a second argument. Split neither groups nor math-spacing \;.
  function parse(text: string, base: number): boolean {
    const token = /\\([a-zA-Z@]+)|\\.|[{}\n$]/g;
    const math = new RegExp(mathRuns.source, 'y');
    let from = 0, depth = base, step: Step | undefined, either = false;
    function emit(stop: number): boolean {
      const rest = text.slice(from, stop).trim();
      const keyword = step && step !== 'State' && step !== 'Statex' ? step : '';
      if (!rest && !keyword) return true;
      const a = readGroup(rest, 0), b = a && readGroup(rest, a.end);
      const paired = step === 'Function' || step === 'Procedure';
      const block = !!step && /^(?:For|While|If|ElsIf|Else|Repeat|Loop|Function|Procedure)/.test(step);
      const body = !paired && block && (step === 'Else' ? a : b);
      const alternate = either && b && readGroup(rest, b.end);
      if (either ? !alternate || alternate.end !== rest.length : (body || paired) && (body || b)?.end !== rest.length) return false;
      if (!body && (step?.startsWith('End') || step === 'Else' || step === 'ElsIf' || step === 'Until')) depth--;
      if (depth < base || depth > 5) return false;
      const value = paired && a && b ? a.text + '(' + b.text + ')' :
        body ? (body === a ? '' : a!.text) : a?.end === rest.length ? a.text : rest;
      if (value.length > 260 || !canCompose(value)) return false;
      result.push({ indent: depth, keyword, text: value });
      if (body) {
        if (depth >= 5 || result.length < 12 && !parse(body.text, depth + 1)) return false;
        if (alternate && result.length < 12) {
          result.push({ indent: depth, keyword: 'Else', text: '' });
          if (result.length < 12 && !parse(alternate.text, depth + 1)) return false;
        }
        return true;
      }
      if (block) depth++;
      return true;
    }
    for (let m; result.length < 12 && (m = token.exec(text));) {
      if (m[0] === '{') {
        const part = readGroup(text, m.index);
        if (!part) return false;
        token.lastIndex = part.end;
        continue;
      }
      if (m[0] === '}') return false;
      if (m[0] === '$' || m[0] === '\\(' || m[0] === '\\[') {
        math.lastIndex = m.index;
        if (!math.exec(text)) return false;
        token.lastIndex = math.lastIndex;
        continue;
      }
      const name = m[1];
      const next = name ? aliases.get(name) ?? steps.find(s => s.toLowerCase() === name.toLowerCase()) : undefined;
      if (!next && m[0] !== '\n' && m[0] !== '\\;' && m[0] !== '\\\\') continue;
      if (!emit(m.index)) return false;
      from = token.lastIndex;
      step = next;
      either = name === 'eIf';
    }
    return result.length >= 12 || emit(text.length);
  }
  return parse(source, 0) ? result : [];
}

export interface GraphicPanel { file: string; page: number }

// Keep separate page selections from a single multipage PDF. When the graph
// has filtered a path or ignored a verbatim command, do not revive it here.
export function graphicPanels(src: string, known?: string[]): GraphicPanel[] {
  const panels: GraphicPanel[] = [];
  if (!src) return (known || []).slice(0, 9).map(file => ({ file, page: 1 }));
  const source = maskTex(src.slice(0, 12288));
  const token = /\\\\|\\(includegraphics|includesvg)\b\*?/g;
  for (let m; (m = token.exec(source));) {
    if (!m[1]) continue;
    const at = readGroup(source, token.lastIndex, '<')?.end ?? token.lastIndex;
    const options = readGroup(source, at, '[');
    const arg = readGroup(source, options?.end ?? at);
    if (!arg) continue;
    token.lastIndex = arg.end;
    const name = arg.text.trim().replace(/^"(.+)"$/, '$1').replace(/^(?:\.\/)+/, '');
    const file = m[1] === 'includesvg' && !/\.svg$/i.test(name) ? name + '.svg' : name;
    if (!name || /[{}\\\n]/.test(name) || known && !known.includes(name) && !known.includes(file)) continue;
    let page = 0, valid = true;
    for (const opt of options?.text.split(',') ?? []) {
      const value = opt.trim();
      if (!value || /^(?:(?:width|height|totalheight|scale)\s*=|keepaspectratio\b)/.test(value)) continue;
      const selected = /^page\s*=\s*(?:\{(\d{1,6})\}|(\d{1,6}))$/.exec(value);
      if (!selected || page || !(page = Number(selected[1] ?? selected[2]))) {
        valid = false;
        break;
      }
    }
    if (!valid) continue; // Crops, rotations, dynamic pages etc. require the actual PDF.
    page ||= 1;
    if (!panels.some(p => p.file === file && p.page === page)) panels.push({ file, page });
    if (panels.length >= 9) break;
  }
  return panels;
}

export function literalGraphics(src: string): string[] {
  return [...new Set(graphicPanels(src).map(p => p.file))];
}
