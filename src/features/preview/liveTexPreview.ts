import type { Text } from '@codemirror/state';

export interface PreviewBlock {
  kind: 'math' | 'theorem' | 'tikz' | 'frame' | 'paragraph';
  environment: string;
  from: number;
  to: number;
  source: string;
}
export interface PreviewPreamble {
  preamble: string;
  bodyStart: number;
  slides: boolean;
}
type Aux = ReadonlyMap<string, { numberText: string; hyperAnchor?: string; kind?: string }>;
const display = /^(?:equation|align|alignat|gather|multline|flalign)\*?$/;
const theorem = /^(?:theorem|lemma|proposition|corollary|definition|remark|proof|example)$/;
const literal = /^(?:verbatim\*?|Verbatim|lstlisting|minted|comment|filecontents\*?)$/;
const unsafe = /\\(?:catcode|write\s*18|openout|directlua|latelua|immediate\s*\\write|read|endofdump)(?![a-zA-Z])/;

// Preserve UTF-16 offsets, including double backslashes immediately before a percent.
function mask(text: string, cursor = -1): string | null {
  let inComment = false;
  const result = text.replace(/\\(?:\\|%|verb\*?([^\sA-Za-z])[^\r\n]*?\1)|%[^\r\n]*/g, (raw, _delim, i) => {
    if (raw === '\\%') return raw;
    if (raw === '\\\\') return '\u0001\u0001';
    if (i <= cursor && cursor <= i + raw.length) inComment = true;
    return ' '.repeat(raw.length);
  });
  return inComment ? null : result;
}

export function extractPreamble(text: string): PreviewPreamble | null {
  // Stop on a whole line so a commented or verbatim delimiter cannot
  // change the meaning of the preamble. Fall back on ambiguous headers.
  const limit = Math.min(text.length, 524288);
  const raw = /\\begin\s*\{document\}/.exec(text.slice(0, limit));
  const nl = raw ? text.indexOf('\n', raw.index + raw[0].length) : -1;
  let head = mask(text.slice(0, nl < 0 ? limit : Math.min(limit, nl)))!;
  if (nl >= 0 && nl < limit && !/\\begin\s*\{document\}/.test(head)) head = mask(text.slice(0, limit))!;
  const cls = /\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/.exec(head);
  const start = /\\begin\s*\{document\}/.exec(head);
  if (!cls || !start || start.index < cls.index || unsafe.test(head.slice(0, start.index))) return null;
  return { preamble: text.slice(cls.index, start.index).trimEnd(), bodyStart: start.index + start[0].length,
    slides: /^(?:ctex)?beamer$/.test(cls[1].trim()) };
}

function kindOf(name: string): PreviewBlock['kind'] | null {
  if (name === 'frame' || name === 'tikzpicture') return name === 'frame' ? 'frame' : 'tikz';
  if (name === '\\[' || name === '\\(' || name === '$' || name === '$$' || display.test(name)) return 'math';
  return theorem.test(name) ? 'theorem' : null;
}

function hasContent(name: string, body: string): boolean {
  let content = body.replace(/\\label\s*\{[^{}]*\}/g, '').trim();
  // A leading interval [a,b] is mathematical content, even in alignat.
  if (/^alignat\*?$/.test(name)) {
    if (!/^\{\s*[1-9]\d*\s*\}/.test(content)) return false;
    content = content.replace(/^\{\s*\d+\s*\}/, '');
  } else if (name === 'frame') {
    content = content.replace(/^(?:(?:<[^>]*>|\[[^\]]*\])\s*)+/, '');
  } else if (theorem.test(name) || name === 'tikzpicture') {
    content = content.replace(/^\[[^\]]*\]/, '');
  }
  return !!content.replace(/[\s{}&]/g, '');
}

// Prose is explicit (Alt+P) only. Never detach an arbitrary macro,
// list item, command argument or literal line from its enclosing context.
function proseLine(source: string): boolean {
  if (!source.trim() || /[%#&]|\$\$|\\(?:begin|end|verb|input|include|label|section|item|write|read|catcode|def)/.test(source) ||
      unsafe.test(source)) return false;
  return !/[\\{}$]/.test(source.replace(/\\[$%{}]|\$(?:\\.|[^$\\\n])+\$|\\\(.+?\\\)/g, ''));
}

function paragraph(text: string, cursor: number, lo: number, hi: number): PreviewBlock | null {
  if (cursor < lo || cursor > hi) return null;
  const start = (pos: number) => Math.max(lo, text.lastIndexOf('\n', pos - 1) + 1);
  const end = (pos: number) => {
    const nl = text.indexOf('\n', pos);
    return nl < 0 ? hi : Math.min(hi, nl);
  };
  let from = start(cursor), to = end(cursor);
  if (to - from > 2048 || !proseLine(text.slice(from, to))) return null;
  for (let i = 0; i < 3 && from > lo; i++) {
    const prev = start(from - 1);
    if (to - prev > 2048 || !proseLine(text.slice(prev, from - 1))) break;
    from = prev;
  }
  for (let i = 0; i < 3 && to < hi; i++) {
    const next = end(to + 1);
    if (next - from > 2048 || !proseLine(text.slice(to + 1, next))) break;
    to = next;
  }
  const source = text.slice(from, to);
  if (!/[\p{L}\p{N}]/u.test(source)) return null;
  return { kind: 'paragraph', environment: '', from, to, source };
}

export function draftFormula(block: PreviewBlock): string | null {
  if (block.kind !== 'math' || block.source.length > 4096 || /(^|[^\\])%/.test(block.source)) return null;
  const env = block.environment.replace(/\*$/, '');
  let text = block.source.replace(/\\label\s*\{[^{}]*\}/g, '');
  if (env === '$') text = text.slice(1, -1);
  else if (env === '\\[' || env === '$$' || env === '\\(') text = text.slice(2, -2);
  else {
    text = text.replace(/^\\begin\s*\{[^{}]*\}/, '').replace(/\\end\s*\{[^{}]*\}$/, '');
    const inner = env === 'align' ? 'aligned' : env === 'gather' ? 'gathered' : env === 'alignat' ? 'alignedat' : '';
    if (inner) text = '\\begin{' + inner + '}' + text + '\\end{' + inner + '}';
    else if (env !== 'equation') return null;
  }
  return text.trim() || null;
}

// Keep one bounded snapshot. Only reuse the outer stack if both sides are
// byte-for-byte unchanged. Rescan the complete math environment (including
// comments and labels), never splice offsets across arbitrary edits.
interface ValidRegion { text: string | Text; start: number; from: number; to: number; math: boolean }
let recent: ValidRegion | undefined;
export function extractPreviewBlock(text: string | Text, cursor: number, header = extractPreamble(text.toString()), manual = false): PreviewBlock | null {
  const old = recent;
  recent = undefined;
  if (!header || manual || (typeof text === 'string' && text.length > 2097152) || cursor < header.bodyStart || cursor > text.length)
    return scanBlock(text.toString(), cursor, header, manual);
  if (old && old.start === header.bodyStart && cursor >= old.from) {
    const to = old.to + text.length - old.text.length;
    // CodeMirror immutable slices share unchanged subtrees. No whole-book
    // string allocation is needed after the first validated edit.
    const sameSides = () => typeof text === 'string'
      ? typeof old.text === 'string' && text.startsWith(old.text.slice(0, old.from)) && text.endsWith(old.text.slice(old.to))
      : typeof old.text !== 'string' && text.slice(0, old.from).eq(old.text.slice(0, old.from)) && text.slice(to).eq(old.text.slice(old.to));
    if (cursor <= to && to - old.from < 8192 && sameSides()) {
      const run = text.slice(old.from, to).toString();
      if (!old.math && !/[\\$%{}\n\r]/.test(run)) {
        recent = { ...old, text, to };
        return null;
      }
      // The opening and closing delimiters are part of the slice. If the
      // boundary changes (including a new adjacent dollar) recheck globally.
      if (old.math && run[0] === old.text.slice(old.from, old.from + 1).toString() && run.at(-1) === old.text.slice(old.to - 1, old.to).toString() &&
          !run.includes('%') && !run.includes('\\verb') && !run.includes('\\end{document}') &&
          !/\\(?:begin|end)\s*\{document\}/.test(run)) {
        const block = scanBlock(run + '\n\\end{document}', cursor - old.from, { ...header, bodyStart: 0 }, false);
        if (block?.kind === 'math' && !block.from && block.to === run.length) {
          recent = { ...old, text, to };
          return { ...block, from: old.from, to };
        }
      }
    }
  }
  const source = text.toString();
  const block = scanBlock(source, cursor, header, manual, (from, to) => {
    recent = { text, start: header.bodyStart, from, to, math: false };
  });
  if (block?.kind === 'math' && block.source.length < 8192 && !block.source.includes('%') && !block.source.includes('\\verb') &&
      !/[$\\]/.test(source[block.from - 1]) && source[block.to] !== '$') {
    recent = { text, start: header.bodyStart, from: block.from, to: block.to, math: true };
  }
  return block;
}

function scanBlock(text: string, cursor: number, header = extractPreamble(text), manual = false, plain?: (from: number, to: number) => void): PreviewBlock | null {
  if (!header || cursor < header.bodyStart || cursor > text.length) return null;
  const clean = mask(text, cursor);
  if (!clean || unsafe.test(clean.slice(0, cursor))) return null;
  const token = /\\(begin|end)\s*\{([^{}]+)\}|\\[\[\]()]|\$\$?|\\[{}$]|[{}]/g;
  token.lastIndex = header.bodyStart;
  const stack: { name: string; from: number; start: number; depth: number; blocked: boolean }[] = [];
  let depth = 0, chosen: PreviewBlock | null = null, nested: boolean | undefined;
  for (let match; (match = token.exec(clean));) {
    const [raw, op, env] = match;
    const top = stack.at(-1);
    if (match.index >= cursor) nested ??= Boolean(top) || depth > 0;
    if (top && literal.test(top.name) && (op !== 'end' || env !== top.name)) continue;
    if (raw === '{') { depth++; continue; }
    if (raw === '}') { if (--depth < 0) return null; continue; }
    if (/^\\[{}$]$/.test(raw)) continue;
    if (env === 'document') {
      if (op !== 'end' || stack.length || depth !== 0) return null;
      if (plain && !chosen && !nested && cursor < match.index) {
        const from = text.lastIndexOf('\n', cursor - 1) + 1, to = text.indexOf('\n', cursor);
        if (from >= header.bodyStart && to > from && to < match.index && to - from < 8192 &&
            !/[\\$%{}\r]/.test(text.slice(from, to))) plain(from, to);
      }
      return chosen ?? (manual && !nested && !header.slides ? paragraph(text, cursor, header.bodyStart, match.index) : null);
    }
    if (op === 'begin' || raw === '\\[' || raw === '\\(' || ((raw === '$$' || raw === '$') && top?.name !== raw)) {
      stack.push({ name: env || raw, from: match.index, start: token.lastIndex, depth, blocked: literal.test(env) });
      continue;
    }
    if (!top || top.depth !== depth || top.name !== (env || (raw === '\\]' ? '\\[' : raw === '\\)' ? '\\(' : raw))) return null;
    stack.pop();
    if (top.blocked && stack.length) stack[stack.length - 1].blocked = true;
    const to = token.lastIndex;
    if (cursor < top.from || cursor > to) continue;
    if (top.blocked) return null;
    const kind = kindOf(top.name);
    if (!kind || (!manual && (kind === 'theorem' || kind === 'frame'))) continue;
    if ((top.name === '$' || top.name === '\\(') && (cursor <= top.from || /\n\s*\n/.test(clean.slice(top.start, match.index)))) continue;
    const body = clean.slice(top.start, match.index);
    if (!hasContent(top.name, body) || unsafe.test(body) || to - top.from > 262144) return null;
    if (kind === 'tikz' && /\b(?:remember\s+picture|overlay)\b/i.test(body)) return null;
    // Only an explicit request expands a formula to the enclosing theorem or frame.
    chosen = { kind, environment: top.name, from: top.from, to, source: text.slice(top.from, to) };
  }
  return null; // No matching end of the document.
}

let lastCounts: { prefix: string; counts: Record<string, number> } | undefined;
export function estimateCounters(prefix: string, aux?: Aux | null): Record<string, number> {
  // Aux maps may be mutated by callers. Only reuse counts independent of labels.
  if (lastCounts?.prefix === prefix) return { ...lastCounts.counts };
  const clean = mask(prefix)!;
  const header = extractPreamble(prefix);
  const pre = clean.slice(0, header?.bodyStart ?? 0);
  const body = clean.slice(header?.bodyStart ?? 0)
    .replace(/\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment)\}[\s\S]*?\\end\{\1\}/g, '');
  const counts: Record<string, number> = { section: 0, subsection: 0, subsubsection: 0, equation: 0, theorem: 0, framenumber: 0 };
  const aliases = new Map<string, string>(), within = new Map<string, string>([['subsection', 'section'], ['subsubsection', 'subsection']]);
  const unnumbered = new Set(['proof']);
  for (const [, star, name, shared, parent] of pre.matchAll(/\\newtheorem(\*?)\s*\{(\w+)\}\s*(?:\[(\w+)\])?\s*\{[^{}]*\}\s*(?:\[(\w+)\])?/g)) {
    if (star) unnumbered.add(name);
    if (shared) aliases.set(name, shared);
    else if (theorem.test(name)) counts[name] = 0;
    if (parent) within.set(name, parent);
  }
  for (const [, name, parent] of pre.matchAll(/\\(?:numberwithin|counterwithin)\s*\{(\w+)\}\s*\{(\w+)\}/g)) within.set(name, parent);
  const reset = (parent: string, seen = new Set<string>()) => {
    if (seen.has(parent)) return;
    seen.add(parent);
    for (const [child, owner] of within) if (owner === parent) { counts[child] = 0; reset(child, seen); }
  };
  const events = /\\(subsubsection|subsection|section|chapter)\b(?!\s*\*)|\\begin\s*\{(\w+\*?)\}|\\(setcounter|addtocounter)\s*\{([a-zA-Z]+)\}\s*\{(-?\d+)\}|\\label\s*\{([^{}]+)\}/g;
  let current = '';
  for (let m; (m = events.exec(body));) {
    const [, section, name, op, counter, number, label] = m;
    if (op) {
      if (Object.hasOwn(counts, counter)) counts[counter] = (op === 'addtocounter' ? counts[counter] : 0) + Number(number);
      continue;
    }
    if (label) {
      const ref = aux?.get(label);
      const value = ref?.numberText.match(/(?:^|\.)(\d+)$/);
      const anchor = ref?.hyperAnchor?.split('.')[0];
      if (value && current && (!anchor || anchor === current)) counts[current] = Number(value[1]);
      continue;
    }
    let inc = 1;
    if (section) { current = section; reset(section); }
    else if (name === 'frame') current = 'framenumber';
    else if (theorem.test(name) && !unnumbered.has(name)) current = aliases.get(name) || name;
    else if (display.test(name) && !name.endsWith('*')) {
      current = 'equation';
      const end = body.indexOf('\\end{' + name + '}', events.lastIndex);
      if (end >= 0) {
        const math = body.slice(events.lastIndex, end);
        if (/^(?:align|gather|flalign)/.test(name)) {
          inc = math.split(/\u0001\u0001(?:\[[^\]]*\])?/).filter(row => row.trim() && !/\\(?:notag|nonumber|tag)\b/.test(row)).length;
        } else if (/\\(?:notag|nonumber|tag)\b/.test(math)) inc = 0;
      }
    } else { current = ''; continue; }
    counts[current] = (counts[current] || 0) + inc;
  }
  lastCounts = prefix.length <= 1048576 && !/\\label\b/.test(prefix) ? { prefix, counts: { ...counts } } : undefined;
  return counts;
}

export class FragmentCache {
  static readonly MAX = 32;
  private entries = new Map<string, string>();
  get size(): number { return this.entries.size; }
  get(key: string): string | undefined {
    const path = this.entries.get(key);
    if (path) this.set(key, path);
    return path;
  }
  set(key: string, pdfPath: string): void {
    this.entries.delete(key);
    this.entries.set(key, pdfPath);
    if (this.size > FragmentCache.MAX) this.entries.delete(this.entries.keys().next().value!);
  }
  clear(): void { this.entries.clear(); recent = undefined; lastCounts = undefined; }
}
