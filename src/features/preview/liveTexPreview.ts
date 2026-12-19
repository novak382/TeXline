export interface PreviewBlock {
  kind: 'math' | 'theorem' | 'tikz' | 'frame';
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
  const head = mask(text.slice(0, 524288))!;
  const cls = /\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/.exec(head);
  const start = /\\begin\s*\{document\}/.exec(head);
  if (!cls || !start || start.index < cls.index || unsafe.test(head.slice(0, start.index))) return null;
  return { preamble: text.slice(cls.index, start.index).trimEnd(), bodyStart: start.index + start[0].length,
    slides: cls[1].trim() === 'beamer' };
}

function kindOf(name: string): PreviewBlock['kind'] | null {
  if (name === 'frame' || name === 'tikzpicture') return name === 'frame' ? 'frame' : 'tikz';
  if (name === '\\[' || name === '$$' || display.test(name)) return 'math';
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

export function extractPreviewBlock(text: string, cursor: number, header = extractPreamble(text)): PreviewBlock | null {
  if (!header || cursor < header.bodyStart || cursor > text.length) return null;
  const clean = mask(text, cursor);
  if (!clean || unsafe.test(clean.slice(0, cursor))) return null;
  const token = /\\(begin|end)\s*\{([^{}]+)\}|\\[\[\]]|\$\$|\\[{}$]|[{}]/g;
  token.lastIndex = header.bodyStart;
  const stack: { name: string; from: number; start: number; depth: number; blocked: boolean }[] = [];
  let depth = 0, chosen: PreviewBlock | null = null;
  for (let match; (match = token.exec(clean));) {
    const [raw, op, env] = match;
    const top = stack.at(-1);
    if (top && literal.test(top.name) && (op !== 'end' || env !== top.name)) continue;
    if (raw === '{') { depth++; continue; }
    if (raw === '}') { if (--depth < 0) return null; continue; }
    if (/^\\[{}$]$/.test(raw)) continue;
    if (env === 'document') return op === 'end' && !stack.length && depth === 0 ? chosen : null;
    if (op === 'begin' || raw === '\\[' || (raw === '$$' && top?.name !== '$$')) {
      stack.push({ name: env || raw, from: match.index, start: token.lastIndex, depth, blocked: literal.test(env) });
      continue;
    }
    if (!top || top.depth !== depth || top.name !== (env || (raw === '\\]' ? '\\[' : raw))) return null;
    stack.pop();
    if (top.blocked && stack.length) stack[stack.length - 1].blocked = true;
    const to = token.lastIndex;
    if (cursor < top.from || cursor > to) continue;
    if (top.blocked) return null;
    const kind = kindOf(top.name);
    if (!kind) continue;
    const body = clean.slice(top.start, match.index);
    if (!hasContent(top.name, body) || unsafe.test(body) || to - top.from > 262144) return null;
    if (kind === 'tikz' && /\b(?:remember\s+picture|overlay)\b/i.test(body)) return null;
    // Prefer the complete enclosing theorem or frame, preserving fragile line boundaries.
    chosen = { kind, environment: top.name, from: top.from, to, source: text.slice(top.from, to) };
  }
  return null; // No matching end of the document.
}

export function estimateCounters(prefix: string, aux?: Aux | null): Record<string, number> {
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
  clear(): void { this.entries.clear(); }
}
