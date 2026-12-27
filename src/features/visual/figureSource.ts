import { group, maskTex, spaces } from '../paperMap/texScan';

interface Span { from: number; to: number }
interface Field extends Span { value: string; command?: Span }
interface Captions { caption?: Field; label?: Field; end: number }
interface Panel extends Captions, Span {
  env: 'subfigure' | 'minipage' | '';
  path: Field;
  width?: Field;
  trim?: Field;
  trimPair?: Span;
  clip?: boolean;
  cropConflict?: boolean;
  options?: number;
  imageEnd: number;
}
interface Source extends Captions {
  raw: string;
  panels: Panel[];
  reflow: boolean;
  reorder: boolean;
  readOnly: boolean;
  columns: number;
}

// Keep identity on each movable panel, as well as on the list for empty or
// unsupported figures. Symbols survive ordinary object spread without adding
// metadata to serialised user data. No global map or retained source cache.
const owner = Symbol('figureSource');
const index = Symbol('panelIndex');
export interface FigureEntry {
  srcPath: string;
  relPath?: string;
  caption: string;
  trim: string;
  label?: string;
  width?: string;
  cropLocked?: boolean;
  needsImport: boolean;
  [owner]?: Source;
  [index]?: number;
}
type Entries = FigureEntry[] & { [owner]?: Source };
export interface ParsedFigureLayout {
  entries: Entries;
  mainCaption: string;
  mainLabel: string;
  readOnly: boolean;
  columns: number;
  canReflow: boolean;
  canReorder: boolean;
  mode: Panel['env'];
  [owner]: Source;
}
export interface FigureLayoutInput {
  entries: Entries;
  mainCaption: string;
  mainLabel: string;
  columns?: number;
  uniformWidth?: number;
  // Legacy defaults (2 columns, .48) never imply an edit on an existing figure.
  reflowColumns?: number;
  [owner]?: Source;
}
export class FigureEditError extends Error {}
function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw new FigureEditError('Unsupported figure structure');
}

const unsafe = /\\(?:begin|end|verb|Verb|label|caption|subcaption|includegraphics|input|catcode|(?:re)?newcommand|providecommand|DeclareRobustCommand|[egx]?def|if\w*|else|fi)(?![a-zA-Z@])|\^\^|\0/;
const simpleGap = /^(?:\s|\\(?:hfill|par|medskip|smallskip|bigskip|quad|qquad)(?![a-zA-Z@]))*$/;
const rowBreak = /\\(?:par(?![a-zA-Z@])|\\|newline(?![a-zA-Z@]))|\n[ \t]*\r?\n/;
const MAX = 131072;

// A cursor hit can originate in a comment, macro definition or listing. Never
// treat such literal examples as live markup, even if the raw slice parses.
export function isFigureSourceRange(prefixThroughEnd: string, from: number) {
  if (from < 0 || from >= prefixThroughEnd.length) return false;
  let start = from;
  while (start > 0 && prefixThroughEnd[start - 1] === '\\') start--;
  if ((from - start) % 2) return false;
  // The containing command definition, if any, may end after the matched
  // figure. Supply closing delimiters only to the scanner for this prefix.
  const active = maskTex(prefixThroughEnd + '}'.repeat(64)).slice(0, prefixThroughEnd.length);
  return /^\s*\\begin\s*\{figure\*?\}/.test(active.slice(from)) && /\\end\s*\{figure\*?\}\s*$/.test(active);
}

// Keep every offset in the original UTF-16 coordinate system, including CRLF.
function maskComments(raw: string) {
  return raw.replace(/\\[^\r\n]|%[^\r\n]*/g, token => token[0] === '%' ? ' '.repeat(token.length) : token);
}

function scan(raw: string): Source {
  requireSafe(raw.length <= MAX && !raw.includes('^^'));
  const masked = maskComments(raw);
  let at = 0;
  const next = () => at = spaces(masked, at);
  const read = (delim = '{'): Field => {
    const g = group(masked, at, delim, MAX);
    requireSafe(g);
    at = g.end;
    const text = raw.slice(g.start + 1, g.end - 1);
    // Editing a value must never erase a trailing TeX comment or embedded label.
    requireSafe(text === g.text && !unsafe.test(text));
    const value = text.trim();
    const from = g.start + 1 + text.length - text.trimStart().length;
    return { from, to: from + value.length, value };
  };
  const option = () => masked[next()] === '[' ? read('[') : undefined;
  const word = /\\([a-zA-Z@]+|\\)/y;
  const command = () => {
    word.lastIndex = next();
    const cmd = word.exec(masked);
    requireSafe(cmd);
    at = word.lastIndex;
    return cmd[1];
  };
  requireSafe(command() === 'begin');
  const outer = read().value;
  requireSafe(outer === 'figure' || outer === 'figure*');
  option();
  const panels: Panel[] = [];
  const result: Source = { raw, panels, end: 0, reflow: false, reorder: false, readOnly: false, columns: 1 };
  let current: Partial<Panel> | undefined;
  for (;;) {
    const from = next(), cmd = command();
    const block = current || result;
    if (cmd === 'end') {
      const name = read().value;
      if (current) {
        requireSafe(current.env === name && current.path);
        current.end = from;
        current.to = at;
        panels.push(current as Panel);
        current = undefined;
      } else {
        requireSafe(name === outer && next() === masked.length);
        result.end = from;
        break;
      }
    } else if (cmd === 'begin') {
      requireSafe(!current);
      const env = read().value;
      requireSafe(env === 'subfigure' || env === 'minipage');
      option(); option(); option();
      const width = read();
      requireSafe(width.value);
      current = { from, env, width };
    } else if (cmd === 'caption' || cmd === 'subcaption' || cmd === 'label') {
      const prop = cmd === 'label' ? 'label' : 'caption';
      requireSafe(!block[prop] && (cmd !== 'subcaption' || current));
      if (prop === 'caption') {
        if (masked[at] === '*') at++;
        option();
      }
      block[prop] = { ...read(), command: { from, to: at } };
    } else if (cmd === 'includegraphics') {
      requireSafe(!current?.path);
      if (masked[at] === '*') at++;
      const imageEnd = at, options = option();
      const optionsEnd = options ? at - 1 : undefined;
      const path = read();
      requireSafe(path.value);
      const target: Partial<Panel> = current ?? { from, to: at, end: at, env: '' };
      Object.assign(target, { path, imageEnd, options: optionsEnd, clip: masked[imageEnd - 1] === '*' });
      if (options) parseOptions(target, options);
      if (!current) panels.push(target as Panel);
    } else if (cmd === 'hspace' || cmd === 'vspace') {
      if (masked[at] === '*') at++;
      read();
    } else if (cmd === '\\') {
      if (masked[at] === '*') at++;
      option();
    } else requireSafe(/^(?:centering|raggedleft|raggedright|small|footnotesize|scriptsize|hfill|vfill|par|newline|medskip|smallskip|bigskip|quad|qquad|noindent)$/.test(cmd));
    requireSafe(panels.length <= 24);
  }
  requireSafe(panels.length && panels.every(p => p.env === panels[0].env));
  const gaps = panels.slice(1).map((p, i) => raw.slice(panels[i].to, p.from));
  const newline = gaps.findIndex(gap => rowBreak.test(maskComments(gap)));
  result.columns = Math.min(4, newline === -1 ? panels.length : newline + 1);
  result.reflow = gaps.every(g => simpleGap.test(g));
  result.reorder = gaps.every(g => maskComments(g) === g && !/\\(?:caption|label|subcaption)\b/.test(g));
  return result;
}

function parseOptions(panel: Partial<Panel>, opts: Field) {
  const s = opts.value;
  let start = 0, depth = 0;
  const seen = new Set<string>();
  for (let i = 0; i <= s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '{') depth++;
    if (s[i] === '}') depth--;
    if (depth || (i < s.length && s[i] !== ',')) continue;
    const segment = s.slice(start, i);
    const prop = segment.split('=', 1)[0].trim();
    if (/^(?:clip|width|trim)$/.test(prop)) {
      requireSafe(!seen.has(prop));
      seen.add(prop);
    }
    // Adding trim beside viewport changes which option wins. Respect explicit
    // clip=false and dynamic values rather than showing a crop that TeX ignores.
    if (prop === 'clip') {
      if (/^\s*clip\s*(?:=\s*(?:true|\{true\})\s*)?$/.test(segment)) panel.clip = true;
      else panel.cropConflict = true;
    }
    if (/^(?:viewport|bb|bbllx|bblly|bburx|bbury)$/.test(prop)) panel.cropConflict = true;
    const match = /^\s*(trim|width)\s*=\s*/.exec(segment);
    if (match && (match[1] !== 'width' || !panel.env)) {
      const key = match[1] as 'trim' | 'width';
      const value = segment.slice(match[0].length).trimEnd();
      requireSafe(value && !panel[key]);
      const from = opts.from + start + match[0].length;
      panel[key] = { value, from, to: from + value.length };
      if (key === 'trim') panel.trimPair = {
        from: opts.from + (start ? start - 1 : start),
        to: opts.from + i + (!start && i < s.length ? 1 : 0),
      };
    }
    start = i + 1;
  }
}

export function parseExistingFigureEnv(raw: string): ParsedFigureLayout {
  let source: Source;
  try { source = scan(raw); }
  catch (err) {
    if (!(err instanceof FigureEditError)) throw err;
    source = { raw, panels: [], end: 0, reflow: false, reorder: false, readOnly: true, columns: 1 };
  }
  const entries: Entries = source.panels.map((p, i) => ({
    srcPath: p.path.value, relPath: p.path.value, needsImport: false,
    caption: p.caption?.value ?? '', label: p.label?.value ?? '',
    width: p.width?.value ?? '', trim: p.trim?.value ?? '',
    cropLocked: p.cropConflict,
    [owner]: source, [index]: i,
  }));
  entries[owner] = source;
  const mode = source.panels[0]?.env ?? '';
  return {
    entries, mainCaption: source.caption?.value ?? '', mainLabel: source.label?.value ?? '',
    readOnly: source.readOnly, columns: source.columns,
    canReflow: source.reflow, canReorder: source.reorder, mode, [owner]: source,
  };
}

interface Change extends Span { insert: string }
function patch(raw: string, edits: Change[], from = 0, to = raw.length) {
  if (!edits.length) return raw.slice(from, to);
  let out = '';
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    requireSafe(edit.from >= from && edit.to <= to && edit.from <= edit.to);
    out += raw.slice(from, edit.from) + edit.insert;
    from = edit.to;
  }
  return out + raw.slice(from, to);
}

function validValue(value: string) {
  requireSafe(value.length < MAX && !unsafe.test(value) && maskComments(value) === value);
  const wrapped = '{' + value + '}';
  requireSafe(group(wrapped, 0, '{', MAX)?.end === wrapped.length);
}

function editTitles(raw: string, edits: Change[], block: Captions, caption: string, label: string) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  for (const key of ['caption', 'label'] as const) {
    const field = block[key];
    const insert = key === 'caption' ? caption : label;
    if (insert === (field?.value ?? '')) continue;
    validValue(insert);
    if (key === 'label') requireSafe(!/[\\\s{},#]/.test(insert));
    if (field) {
      const command = field.command;
      if (key === 'label' && !insert && command) {
        const before = raw.slice(command.from, command.to);
        requireSafe(maskComments(before) === before);
        edits.push({ ...command, insert: '' });
      } else edits.push({ ...field, insert });
    } else {
      const pos = key === 'caption' ? block.label?.command?.from ?? block.end : block.end;
      const indent = raw.slice(raw.lastIndexOf('\n', pos - 1) + 1, pos).match(/^[\t ]*/)?.[0] ?? '';
      edits.push({ from: pos, to: pos, insert: `\\${key}{${insert}}${eol}${indent}` });
    }
  }
}

function imagePath(e: FigureEntry, previous?: string) {
  // Before an asset has been copied the selected source may have changed
  // independently of its old project-relative path.
  const value = (e.relPath === previous ? undefined : e.relPath) || e.srcPath;
  if (value === previous) return value;
  const path = value.replace(/\\/g, '/');
  requireSafe(path.trim() && !/[{}%#$\0\r\n]/.test(path));
  return path;
}

function validTrim(value: string) {
  if (!value) return;
  const parts = value.trim().replace(/^\{([^{}]+)\}$/, '$1').trim().split(/\s+/);
  requireSafe(parts.length === 4 && parts.every(n => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:bp|cm|mm|in|pt|pc|dd|cc|sp|em|ex)?$/i.test(n)));
}

function editPanel(source: Source, p: Panel, e: FigureEntry) {
  const edits: Change[] = [];
  const path = imagePath(e, p.path.value);
  if (path !== p.path.value) edits.push({ ...p.path, insert: path });
  if (p.env) editTitles(source.raw, edits, p, e.caption, e.label ?? p.label?.value ?? '');
  else requireSafe(!e.caption && !e.label);
  const additions: string[] = [];
  if (e.width !== undefined && e.width !== (p.width?.value ?? '')) {
    validValue(e.width);
    requireSafe(e.width.trim() && !/[\[\],\r\n]/.test(e.width));
    if (p.width) edits.push({ ...p.width, insert: e.width });
    else additions.push('width=' + e.width);
  }
  if (e.trim !== (p.trim?.value ?? '')) {
    validValue(e.trim);
    validTrim(e.trim);
    requireSafe(!p.cropConflict && !/[\[\],\r\n]/.test(e.trim));
    if (p.trim && p.trimPair) edits.push({ ...(e.trim ? p.trim : p.trimPair), insert: e.trim });
    else {
      additions.push('trim=' + e.trim);
      if (!p.clip) additions.push('clip');
    }
  }
  if (additions.length) {
    const at = p.options ?? p.imageEnd;
    const values = additions.join(',');
    const insert = p.options !== undefined ? (/[[,]\s*$/.test(source.raw.slice(0, at)) ? '' : ',') + values : '[' + values + ']';
    edits.push({ from: at, to: at, insert });
  }
  return patch(source.raw, edits, p.from, p.to);
}

function freshPanel(entry: FigureEntry, env: Panel['env'], width: number) {
  const { caption, label = '', trim } = entry;
  const dim = entry.width || width + '\\linewidth';
  for (const part of [caption, label, trim, dim]) validValue(part);
  validTrim(trim);
  requireSafe(!/[\[\],\r\n]/.test(trim + dim) && !/[\\\s{},#]/.test(label));
  const image = `\\includegraphics[width=${env ? '\\linewidth' : dim}${trim ? `,trim=${trim},clip` : ''}]{${imagePath(entry)}}`;
  if (!env) { requireSafe(!caption && !label); return image; }
  const lines = [`\\begin{${env}}[b]{${dim}}`, '    \\centering', '    ' + image];
  if (caption) lines.push(`    \\caption{${caption}}`);
  if (label) lines.push(`    \\label{${label}}`);
  lines.push(`  \\end{${env}}`);
  return lines.join('\n');
}

function columnCount(value = 2) {
  return Number.isFinite(value) ? Math.max(1, Math.min(4, Math.round(value))) : 2;
}
function gap(index: number, columns: number) {
  return (index + 1) % columns === 0 ? '\\par\\medskip' : '\\hfill';
}

function revise(source: Source, opts: FigureLayoutInput, width: number) {
  const { entries, mainCaption, mainLabel } = opts;
  const { raw, panels } = source;
  if (source.readOnly) {
    requireSafe(!entries.length && !mainCaption && !mainLabel && opts.reflowColumns === undefined);
    return raw;
  }
  requireSafe(entries.length > 0 && entries.length <= 24);
  const edits: Change[] = [];
  editTitles(raw, edits, source, mainCaption, mainLabel);
  const used = new Set<number>();
  const blocks = entries.map((e, i) => {
    const id = e[index];
    if (id === undefined) {
      requireSafe(source.reflow && !e[owner]);
      const block = freshPanel(e, panels[0].env, width);
      return raw.includes('\r\n') ? block.replace(/\n/g, '\r\n') : block;
    }
    requireSafe(e[owner] === source && !used.has(id) && (id === i || source.reorder));
    used.add(id);
    return editPanel(source, panels[id], e);
  });
  if (blocks.length !== panels.length || (opts.reflowColumns !== undefined && opts.reflowColumns !== source.columns)) {
    requireSafe(source.reflow);
    const columns = columnCount(opts.reflowColumns ?? source.columns);
    const newline = raw.includes('\r\n') ? '\r\n' : '\n';
    const withoutReflow = opts.reflowColumns === undefined || opts.reflowColumns === source.columns;
    const pieces = blocks.map((block, i) => {
      if (i === blocks.length - 1) return block;
      if (withoutReflow && panels[i + 1]) return block + raw.slice(panels[i].to, panels[i + 1].from);
      return block + newline + '  ' + gap(i, columns) + newline + '  ';
    });
    edits.push({ from: panels[0].from, to: panels.at(-1)!.to, insert: pieces.join('') });
  } else {
    for (const [i, p] of panels.entries()) {
      if (blocks[i] !== raw.slice(p.from, p.to)) edits.push({ from: p.from, to: p.to, insert: blocks[i] });
    }
  }
  if (!edits.length) return raw;
  const result = patch(raw, edits);
  verify(result, opts, panels[0].env, panels);
  return result;
}

// Verify the *whole* layout again before it can be written back.
function verify(result: string, opts: FigureLayoutInput, env: Panel['env'], panels: Panel[] = []) {
  const { entries, mainCaption, mainLabel } = opts;
  const checked = scan(result);
  const matches = (field: Field | undefined, expected: string) => (field?.value ?? '') === expected.trim();
  requireSafe(checked.panels.length === entries.length && matches(checked.caption, mainCaption) && matches(checked.label, mainLabel));
  for (const [i, p] of checked.panels.entries()) {
    const e = entries[i], id = e[index], prev = id === undefined ? undefined : panels[id];
    requireSafe(p.env === env && matches(p.path, imagePath(e, prev?.path.value)) &&
      matches(p.caption, e.caption) && matches(p.label, e.label ?? prev?.label?.value ?? '') &&
      matches(p.trim, e.trim) && (!e.width || matches(p.width, e.width)));
  }
}

export function buildMultiFigureLatex(opts: FigureLayoutInput): string {
  const width = Number.isFinite(opts.uniformWidth) ? Math.max(.15, Math.min(1, opts.uniformWidth!)) : .48;
  const source = opts[owner] ?? opts.entries[owner] ?? opts.entries.find(e => e[owner])?.[owner];
  if (source) return revise(source, opts, width);

  const cols = columnCount(opts.columns);
  const lines = ['\\begin{figure}[htbp]', '  \\centering'];
  const sub = opts.entries.length > 1 || opts.entries.some(e => e.caption || e.label);
  opts.entries.forEach((e, i) => {
    if (i > 0) lines.push('  ' + gap(i - 1, cols));
    lines.push('  ' + freshPanel(e, sub ? 'subfigure' : '', width));
  });
  if (opts.mainCaption) {
    validValue(opts.mainCaption);
    lines.push(`  \\caption{${opts.mainCaption}}`);
  }
  if (opts.mainLabel) {
    validValue(opts.mainLabel);
    requireSafe(!/[\\\s{},#]/.test(opts.mainLabel));
    lines.push(`  \\label{${opts.mainLabel}}`);
  }
  lines.push('\\end{figure}\n');
  const result = lines.join('\n');
  verify(result, opts, sub ? 'subfigure' : '');
  return result;
}
